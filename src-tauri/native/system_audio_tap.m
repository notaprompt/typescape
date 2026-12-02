#import <CoreAudio/CoreAudio.h>
#import <CoreAudio/AudioHardwareTapping.h>
#import <CoreAudio/CATapDescription.h>
#include <stdatomic.h>
#include <unistd.h>
#import "system_audio_tap.h"

enum { TSEnergySlots = 32 };

typedef struct {
    atomic_uint generation;
    atomic_uint readIndex, writeIndex;
    AudioStreamBasicDescription format;
    TSFilter filter;
    unsigned filterGeneration;
    struct { unsigned generation; TSAudioEnergy energy; } slot[TSEnergySlots];
} TSTapSamples;

static OSStatus TSTapInput(AudioObjectID device, const AudioTimeStamp *now, const AudioBufferList *input,
    const AudioTimeStamp *inputTime, AudioBufferList *output, const AudioTimeStamp *outputTime, void *context) {
    TSTapSamples *samples = context;
    const unsigned generation = atomic_load_explicit(&samples->generation, memory_order_acquire);
    if ((generation & 1u) == 0) return noErr;
    const unsigned write = atomic_load_explicit(&samples->writeIndex, memory_order_relaxed);
    const unsigned read = atomic_load_explicit(&samples->readIndex, memory_order_acquire);
    if (write - read >= TSEnergySlots) return noErr;
    if (samples->filterGeneration != generation) {
        samples->filterGeneration = generation;
        samples->filter = TSFilterForRate(samples->format.mSampleRate);
    }
    const TSAudioEnergy energy = TSAnalyzePCM(&samples->filter, input, TSFrameCount(input, &samples->format));
    if (!energy.samples) return noErr;
    samples->slot[write % TSEnergySlots].generation = generation;
    samples->slot[write % TSEnergySlots].energy = energy;
    atomic_store_explicit(&samples->writeIndex, write + 1, memory_order_release);
    return noErr;
}

static AudioObjectPropertyAddress TSProperty(AudioObjectPropertySelector selector) {
    return (AudioObjectPropertyAddress){ selector, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
}

static bool TSReleased(OSStatus status) {
    return status == noErr || status == kAudioHardwareBadObjectError || status == kAudioHardwareBadDeviceError;
}

@implementation TSAudioTap {
    AudioObjectID _tap, _device;
    AudioDeviceIOProcID _procedure;
    BOOL _running;
    TSTapSamples _samples;
}

- (instancetype)init {
    if ((self = [super init])) {
        atomic_init(&_samples.generation, 0);
        atomic_init(&_samples.readIndex, 0);
        atomic_init(&_samples.writeIndex, 0);
    }
    return self;
}

- (OSStatus)start {
    if (@available(macOS 14.2, *)) {
        const pid_t pid = getpid();
        AudioObjectID ownProcess = kAudioObjectUnknown;
        UInt32 size = sizeof(ownProcess);
        AudioObjectPropertyAddress process = TSProperty(kAudioHardwarePropertyTranslatePIDToProcessObject);
        const OSStatus lookup = AudioObjectGetPropertyData(kAudioObjectSystemObject, &process, sizeof(pid), &pid, &size, &ownProcess);
        NSArray<NSNumber *> *exclude = lookup == noErr && ownProcess != kAudioObjectUnknown ? @[@(ownProcess)] : @[];
        CATapDescription *description = [[CATapDescription alloc] initMonoGlobalTapButExcludeProcesses:exclude];
        description.name = @"Typescape System Audio";
        description.privateTap = YES;
        description.muteBehavior = CATapUnmuted;

        OSStatus status = AudioHardwareCreateProcessTap(description, &_tap);
        if (status != noErr) return status;
        AudioObjectPropertyAddress format = TSProperty(kAudioTapPropertyFormat);
        size = sizeof(_samples.format);
        status = AudioObjectGetPropertyData(_tap, &format, 0, NULL, &size, &_samples.format);
        if (status != noErr) return status;
        if (!TSFloatPCM(&_samples.format)) return kAudioHardwareUnsupportedOperationError;

        AudioObjectPropertyAddress uid = TSProperty(kAudioTapPropertyUID);
        CFStringRef identifier = NULL;
        size = sizeof(identifier);
        status = AudioObjectGetPropertyData(_tap, &uid, 0, NULL, &size, &identifier);
        NSString *tapUID = CFBridgingRelease(identifier);
        if (status != noErr || !tapUID.length) return status == noErr ? kAudioHardwareBadObjectError : status;
        NSDictionary *configuration = @{
            @kAudioAggregateDeviceNameKey: @"Typescape System Audio",
            @kAudioAggregateDeviceUIDKey: NSUUID.UUID.UUIDString,
            @kAudioAggregateDeviceIsPrivateKey: @YES,
            @kAudioAggregateDeviceTapListKey: @[@{ @kAudioSubTapUIDKey: tapUID, @kAudioSubTapDriftCompensationKey: @YES }],
        };
        status = AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)configuration, &_device);
        if (status != noErr) return status;
        status = AudioDeviceCreateIOProcID(_device, TSTapInput, &_samples, &_procedure);
        if (status != noErr) return status;
        // This is the only operation that can request system-audio consent.
        status = AudioDeviceStart(_device, _procedure);
        _running = status == noErr;
        return status;
    }
    return kAudioHardwareUnsupportedOperationError;
}

- (BOOL)stop {
    [self setAnalyzing:NO];
    if (_running && !TSReleased(AudioDeviceStop(_device, _procedure))) return NO;
    _running = NO;
    if (_procedure && !TSReleased(AudioDeviceDestroyIOProcID(_device, _procedure))) return NO;
    _procedure = NULL;
    if (_device && !TSReleased(AudioHardwareDestroyAggregateDevice(_device))) return NO;
    _device = kAudioObjectUnknown;
    if (@available(macOS 14.2, *)) {
        if (_tap && !TSReleased(AudioHardwareDestroyProcessTap(_tap))) return NO;
        _tap = kAudioObjectUnknown;
    }
    return YES;
}

- (void)setAnalyzing:(BOOL)analyzing {
    // Odd generations analyze. A late pre-pause callback can publish, but
    // its generation prevents the next session from using that energy.
    unsigned current = atomic_load_explicit(&_samples.generation, memory_order_relaxed);
    while ((current & 1u) != (unsigned)(analyzing != NO)
        && !atomic_compare_exchange_weak_explicit(&_samples.generation, &current, current + 1,
                                                 memory_order_release, memory_order_relaxed)) {}
}

- (TSAudioEnergy)takeEnergy {
    TSAudioEnergy total = {0};
    const unsigned generation = atomic_load_explicit(&_samples.generation, memory_order_acquire);
    unsigned read = atomic_load_explicit(&_samples.readIndex, memory_order_relaxed);
    const unsigned write = atomic_load_explicit(&_samples.writeIndex, memory_order_acquire);
    for (; read != write; ++read) {
        const unsigned index = read % TSEnergySlots;
        if (_samples.slot[index].generation == generation) TSAddEnergy(&total, _samples.slot[index].energy);
    }
    atomic_store_explicit(&_samples.readIndex, read, memory_order_release);
    return total;
}
@end
