// System output is analyzed in memory. Older macOS versions use an audio-only
// ScreenCaptureKit output; newer versions use a Core Audio process tap.
#import <Foundation/Foundation.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreGraphics/CoreGraphics.h>
#import <AudioToolbox/AudioToolbox.h>
#import "system_audio_tap.h"

typedef void (*TSFeaturesCallback)(double, double, double, double, double);
typedef void (*TSStateCallback)(int, const char *);
typedef bool (*TSAnalysisNeeded)(void);
typedef NS_ENUM(int, TSAudioState) {
    TSAudioIdle, TSAudioPlaying, TSAudioError, TSAudioStopError, TSAudioStarting, TSAudioStopping,
};

@interface TSAudioCapture : NSObject <SCStreamOutput, SCStreamDelegate> {
    dispatch_queue_t _queue;
    dispatch_queue_t _tapQueue;
    dispatch_source_t _silenceTimer;
    SCStream *_stream;
    TSAudioTap *_tap;
    uint64_t _generation;
    BOOL _active, _analyzing, _requesting, _starting, _stopping, _stopRequested;
    TSFeaturesCallback _features;
    TSStateCallback _state;
    TSAnalysisNeeded _analysisNeeded;
    TSFilter _filter;
    double _filterRate;
    TSAudioEnergy _energy;
    double _bass, _mid, _high, _level, _beat, _previousBass, _lastEmission, _lastSample;
}
- (void)startWithFeatures:(TSFeaturesCallback)features state:(TSStateCallback)state needsAnalysis:(TSAnalysisNeeded)needsAnalysis;
- (void)refreshAnalysis;
- (void)stopCurrentStream;
- (void)stopTap;
- (void)stop;
@end

static double TSBound(double n) { return isfinite(n) ? fmax(0.0, fmin(1.0, n)) : 0.0; }
static double TSFollow(double old, double target, double dt) {
    double seconds = target > old ? 0.045 : 0.22;
    return old + (target - old) * (1.0 - exp(-dt / seconds));
}

@implementation TSAudioCapture
- (instancetype)init {
    if ((self = [super init])) {
        _queue = dispatch_queue_create("studio.typescape.system-audio", DISPATCH_QUEUE_SERIAL);
    }
    return self;
}

- (void)resetAnalysis {
    _filter = (TSFilter){0};
    _filterRate = 0;
    _energy = (TSAudioEnergy){0};
    _bass = _mid = _high = _level = _beat = _previousBass = 0;
    _lastEmission = NSProcessInfo.processInfo.systemUptime;
    _lastSample = _lastEmission;
}

- (void)stopSilenceTimer {
    if (_silenceTimer) { dispatch_source_cancel(_silenceTimer); _silenceTimer = nil; }
}

- (void)startSilenceTimer {
    [self stopSilenceTimer];
    _silenceTimer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, _queue);
    dispatch_source_set_timer(_silenceTimer, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 30),
        NSEC_PER_SEC / 30, NSEC_PER_MSEC * 2);
    dispatch_source_set_event_handler(_silenceTimer, ^{
        if (!self->_analyzing) return;
        double now = NSProcessInfo.processInfo.systemUptime;
        if (self->_tap) [self acceptEnergy:[self->_tap takeEnergy] now:now];
        double dt = now - self->_lastEmission;
        // Output can suspend while silent. Keep the envelope decaying.
        if (now - self->_lastSample < 0.15 || dt < 1.0 / 30.0) return;
        self->_bass = TSFollow(self->_bass, 0, dt);
        self->_mid = TSFollow(self->_mid, 0, dt);
        self->_high = TSFollow(self->_high, 0, dt);
        self->_level = TSFollow(self->_level, 0, dt);
        self->_beat *= exp(-dt / 0.14);
        self->_previousBass = 0;
        self->_lastEmission = now;
        if (self->_features) self->_features(TSBound(self->_bass), TSBound(self->_mid),
            TSBound(self->_high), TSBound(self->_level), TSBound(self->_beat));
    });
    dispatch_resume(_silenceTimer);
}

- (void)sendState:(TSAudioState)status message:(const char *)message {
    if (_state) _state(status, message);
}

- (void)clearFeatures {
    [self resetAnalysis];
    if (_features) _features(0, 0, 0, 0, 0);
}

- (void)syncAnalysis {
    const BOOL analyze = _active && _analysisNeeded && _analysisNeeded();
    if (analyze == _analyzing) return;
    _analyzing = analyze;
    [_tap setAnalyzing:analyze];
    [self clearFeatures];
    if (analyze) [self startSilenceTimer];
    else [self stopSilenceTimer];
}

- (void)refreshAnalysis {
    dispatch_async(_queue, ^{ [self syncAnalysis]; });
}

- (void)startTapForRequest:(uint64_t)request {
    _requesting = NO;
    _starting = YES;
    if (!_tapQueue) _tapQueue = dispatch_queue_create("studio.typescape.audio-device", DISPATCH_QUEUE_SERIAL);
    TSAudioTap *tap = [TSAudioTap new];
    _tap = tap;
    // HAL can wait for consent. Leave the control queue available for Stop.
    dispatch_async(_tapQueue, ^{
        const OSStatus status = [tap start];
        const BOOL released = status != noErr && [tap stop];
        dispatch_async(self->_queue, ^{
            self->_starting = NO;
            const BOOL cancelled = self->_stopRequested || request != self->_generation;
            if (released) self->_tap = nil;
            if (cancelled) {
                if (self->_tap) [self stopTap];
                else { self->_stopRequested = NO; [self sendState:TSAudioIdle message:NULL]; }
            } else if (status != noErr) {
                if (!released) {
                    [self sendState:TSAudioStopError message:"System audio could not clean up after starting. Choose Stop or quit Typescape."];
                } else {
                    [self sendState:TSAudioError message:"System audio could not start. Check Typescape’s System Audio Recording permission in macOS Privacy & Security, then try again."];
                }
            } else {
                self->_active = YES;
                [self syncAnalysis];
                [self sendState:TSAudioPlaying message:NULL];
            }
        });
    });
}

- (void)startWithFeatures:(TSFeaturesCallback)features state:(TSStateCallback)state needsAnalysis:(TSAnalysisNeeded)needsAnalysis {
    dispatch_async(_queue, ^{
        // At most one stream may exist. A new source must await the previous
        // stop's idle event, including when a prior stop needs retrying.
        if (self->_requesting || self->_starting) return;
        if (self->_tap && !self->_active) { [self stopTap]; return; }
        if (self->_stream || self->_tap) {
            [self sendState:self->_active ? TSAudioPlaying : TSAudioStopError message:self->_active ? NULL :
                "System audio is still stopping. Choose Stop before starting it again."];
            return;
        }
        uint64_t request = ++self->_generation;
        self->_active = NO;
        self->_requesting = YES;
        self->_stopRequested = NO;
        [self stopSilenceTimer];
        self->_features = features;
        self->_state = state;
        self->_analysisNeeded = needsAnalysis;
        [self sendState:TSAudioStarting message:NULL];
        [self clearFeatures];

        if (@available(macOS 14.2, *)) {
            [self startTapForRequest:request];
            return;
        }

        // This is reached only after the user's explicit Start action. On
        // macOS 13 it may present the system Screen Recording permission flow.
        [SCShareableContent getShareableContentExcludingDesktopWindows:YES
            onScreenWindowsOnly:NO completionHandler:^(SCShareableContent *content, NSError *error) {
            dispatch_async(self->_queue, ^{
                if (request != self->_generation) return;
                self->_requesting = NO;
                if (error || !content.displays.count) {
                    [self sendState:TSAudioError message:"System audio could not start. Allow Typescape in macOS Screen & System Audio Recording settings, then try again."];
                    return;
                }
                SCDisplay *display = content.displays.firstObject;
                for (SCDisplay *candidate in content.displays) {
                    if (candidate.displayID == CGMainDisplayID()) { display = candidate; break; }
                }
                SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:@[]];
                SCStreamConfiguration *config = [SCStreamConfiguration new];
                config.width = 2;
                config.height = 2;
                config.minimumFrameInterval = CMTimeMake(1, 1);
                config.queueDepth = 3;
                config.showsCursor = NO;
                config.capturesAudio = YES;
                config.excludesCurrentProcessAudio = YES;
                config.sampleRate = 48000;
                config.channelCount = 1;

                SCStream *stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:self];
                NSError *outputError = nil;
                if (![stream addStreamOutput:self type:SCStreamOutputTypeAudio
                    sampleHandlerQueue:self->_queue error:&outputError]) {
                    [self sendState:TSAudioError message:"System audio capture is unavailable on this Mac."];
                    return;
                }
                self->_stream = stream;
                self->_starting = YES;
                [stream startCaptureWithCompletionHandler:^(NSError *startError) {
                    dispatch_async(self->_queue, ^{
                        if (stream != self->_stream) return;
                        self->_starting = NO;
                        if (startError) {
                            self->_stream = nil;
                            NSError *ignored = nil;
                            [stream removeStreamOutput:self type:SCStreamOutputTypeAudio error:&ignored];
                            BOOL cancelled = self->_stopRequested;
                            self->_stopRequested = NO;
                            [self sendState:cancelled ? TSAudioIdle : TSAudioError message:cancelled ? NULL :
                                "System audio could not start. Check macOS recording permissions, then try again."];
                            return;
                        }
                        if (self->_stopRequested || request != self->_generation) {
                            // Stop requested while startCapture was pending:
                            // wait for this stop before reporting idle.
                            [self stopCurrentStream];
                            return;
                        }
                        self->_active = YES;
                        [self syncAnalysis];
                        [self sendState:TSAudioPlaying message:NULL];
                    });
                }];
            });
        }];
    });
}

- (void)stopCurrentStream {
    // This method and all completion handling run on the private serial queue.
    // Keep _stream until the framework confirms its stop; duplicate requests
    // must not report idle while this asynchronous operation is still pending.
    if (!_stream || _stopping) return;
    _stopping = YES;
    SCStream *stream = _stream;
    [stream stopCaptureWithCompletionHandler:^(NSError *error) {
        dispatch_async(self->_queue, ^{
            if (stream != self->_stream) return;
            self->_stopping = NO;
            self->_stopRequested = NO;
            if (error) {
                // Retain the stream so an explicit Stop can retry. Samples
                // remain disabled even when ScreenCaptureKit rejects a stop.
                [self sendState:TSAudioStopError message:"System audio could not finish stopping. Try Stop again, or quit Typescape."];
            } else {
                NSError *ignored = nil;
                [stream removeStreamOutput:self type:SCStreamOutputTypeAudio error:&ignored];
                self->_stream = nil;
                [self sendState:TSAudioIdle message:NULL];
            }
        });
    }];
}

- (void)stopTap {
    if (!_tap || _stopping) return;
    _stopping = YES;
    TSAudioTap *tap = _tap;
    dispatch_async(_tapQueue, ^{
        const BOOL stopped = [tap stop];
        dispatch_async(self->_queue, ^{
            self->_stopping = self->_stopRequested = NO;
            if (stopped) {
                self->_tap = nil;
                [self sendState:TSAudioIdle message:NULL];
            } else {
                [self sendState:TSAudioStopError message:"System audio could not finish stopping. Try Stop again, or quit Typescape."];
            }
        });
    });
}

- (void)stop {
    dispatch_async(_queue, ^{
        if (self->_stopping || self->_stopRequested) return;
        ++self->_generation;
        self->_active = NO;
        self->_requesting = NO;
        [self syncAnalysis];
        if (!self->_stream && !self->_tap) { [self sendState:TSAudioIdle message:NULL]; return; }
        self->_stopRequested = YES;
        [self sendState:TSAudioStopping message:NULL];
        if (!self->_starting) {
            if (self->_tap) [self stopTap];
            else [self stopCurrentStream];
        }
    });
}

- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    dispatch_async(_queue, ^{
        if (stream != self->_stream) return;
        ++self->_generation;
        self->_active = NO;
        BOOL requested = self->_stopRequested || self->_stopping;
        self->_starting = self->_stopping = self->_stopRequested = NO;
        [self syncAnalysis];
        self->_stream = nil;
        [self sendState:requested ? TSAudioIdle : TSAudioError message:requested ? NULL :
            "System audio capture stopped. Choose System audio to start again."];
    });
}

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer ofType:(SCStreamOutputType)type {
    if (!_analyzing || stream != _stream || type != SCStreamOutputTypeAudio
        || !CMSampleBufferIsValid(sampleBuffer) || !CMSampleBufferDataIsReady(sampleBuffer)) return;
    const AudioStreamBasicDescription *format = CMAudioFormatDescriptionGetStreamBasicDescription(CMSampleBufferGetFormatDescription(sampleBuffer));
    if (!TSFloatPCM(format)) return;
    CMItemCount frames = CMSampleBufferGetNumSamples(sampleBuffer);
    if (frames <= 0 || frames > 16384) return;
    struct { AudioBufferList list; AudioBuffer extra; } storage = {0};
    CMBlockBufferRef block = NULL;
    OSStatus status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
        sampleBuffer, NULL, &storage.list, sizeof(storage), kCFAllocatorDefault,
        kCFAllocatorDefault, kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment, &block);
    if (status != noErr || storage.list.mNumberBuffers < 1 || storage.list.mNumberBuffers > 2) {
        if (block) CFRelease(block);
        return;
    }
    if (_filterRate != format->mSampleRate) {
        _filterRate = format->mSampleRate;
        _filter = TSFilterForRate(_filterRate);
    }
    const TSAudioEnergy energy = TSAnalyzePCM(&_filter, &storage.list, frames);
    if (block) CFRelease(block);
    [self acceptEnergy:energy now:NSProcessInfo.processInfo.systemUptime];
}

- (void)acceptEnergy:(TSAudioEnergy)energy now:(double)now {
    if (energy.samples) _lastSample = now;
    TSAddEnergy(&_energy, energy);
    double dt = now - _lastEmission;
    if (!_energy.samples || dt < 1.0 / 30.0) return;
    double bass = TSBound(sqrt(_energy.low / _energy.samples) * 5.0);
    double mid = TSBound(sqrt(_energy.mid / _energy.samples) * 6.0);
    double high = TSBound(sqrt(_energy.high / _energy.samples) * 8.0);
    double level = TSBound(sqrt(_energy.total / _energy.samples) * 4.5);
    double onset = fmax(0, bass - _previousBass - 0.025) * 5.0;
    _bass = TSFollow(_bass, bass, dt);
    _mid = TSFollow(_mid, mid, dt);
    _high = TSFollow(_high, high, dt);
    _level = TSFollow(_level, level, dt);
    _beat = TSBound(fmax(_beat * exp(-dt / 0.14), onset));
    _previousBass = bass;
    _lastEmission = now;
    _energy = (TSAudioEnergy){0};
    if (_features) _features(TSBound(_bass), TSBound(_mid), TSBound(_high), TSBound(_level), TSBound(_beat));
}
@end

static TSAudioCapture *TSCapture(void) {
    static TSAudioCapture *capture;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ capture = [TSAudioCapture new]; });
    return capture;
}

void typescape_audio_start(TSFeaturesCallback features, TSStateCallback state, TSAnalysisNeeded needsAnalysis) {
    [TSCapture() startWithFeatures:features state:state needsAnalysis:needsAnalysis];
}
void typescape_audio_refresh_analysis(void) { [TSCapture() refreshAnalysis]; }
void typescape_audio_stop(void) { [TSCapture() stop]; }
