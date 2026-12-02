#ifndef TYPESCAPE_SYSTEM_AUDIO_PCM_H
#define TYPESCAPE_SYSTEM_AUDIO_PCM_H

#include <CoreAudio/CoreAudioTypes.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>

typedef struct {
    double low, mid, high, total;
    uint64_t samples;
} TSAudioEnergy;

typedef struct {
    double dc[2], low[2], high[2], dcCoefficient, lowCoefficient, highCoefficient;
    bool primed[2];
} TSFilter;

static inline bool TSFloatPCM(const AudioStreamBasicDescription *format) {
    if (!format || format->mFormatID != kAudioFormatLinearPCM || format->mBitsPerChannel != 32
        || !(format->mFormatFlags & kAudioFormatFlagIsFloat) || (format->mFormatFlags & kAudioFormatFlagIsBigEndian)
        || !isfinite(format->mSampleRate) || format->mSampleRate < 8000
        || format->mChannelsPerFrame < 1 || format->mChannelsPerFrame > 2) return false;
    const bool planar = (format->mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0;
    return format->mBytesPerFrame == sizeof(float) * (planar ? 1 : format->mChannelsPerFrame);
}

static inline TSFilter TSFilterForRate(double rate) {
    return (TSFilter){ .dcCoefficient = 1.0 - exp(-2.0 * M_PI * 20.0 / rate),
                       .lowCoefficient = 1.0 - exp(-2.0 * M_PI * 180.0 / rate),
                       .highCoefficient = 1.0 - exp(-2.0 * M_PI * 2200.0 / rate) };
}

static inline size_t TSFrameCount(const AudioBufferList *buffers, const AudioStreamBasicDescription *format) {
    if (!buffers || buffers->mNumberBuffers < 1 || buffers->mNumberBuffers > 2 || !format->mBytesPerFrame) return 0;
    return buffers->mBuffers[0].mDataByteSize / format->mBytesPerFrame;
}

static inline void TSAddEnergy(TSAudioEnergy *energy, TSAudioEnergy addition) {
    energy->low += addition.low;
    energy->mid += addition.mid;
    energy->high += addition.high;
    energy->total += addition.total;
    energy->samples += addition.samples;
}

// Runs with borrowed PCM only. No allocation, locks or framework calls.
static inline TSAudioEnergy TSAnalyzePCM(TSFilter *filter, const AudioBufferList *buffers, size_t frames) {
    TSAudioEnergy energy = {0};
    if (!buffers || buffers->mNumberBuffers < 1 || buffers->mNumberBuffers > 2 || frames > 16384) return energy;
    // Filter each channel before summing power; stereo width and polarity
    // must not cancel an audible signal when measuring its energy.
    for (UInt32 b = 0; b < buffers->mNumberBuffers; ++b) {
        const AudioBuffer buffer = buffers->mBuffers[b];
        const UInt32 channels = buffer.mNumberChannels;
        if (!buffer.mData || channels < 1 || channels > 2 || (buffers->mNumberBuffers == 2 && channels != 1)) continue;
        const float *pcm = buffer.mData;
        const size_t available = buffer.mDataByteSize / (sizeof(float) * channels);
        const size_t count = frames < available ? frames : available;
        for (UInt32 ch = 0; ch < channels; ++ch) {
            const UInt32 channel = buffers->mNumberBuffers == 1 ? ch : b;
            if (count && !filter->primed[channel]) {
                double total = 0;
                for (size_t i = 0; i < count; ++i) {
                    const double sample = pcm[i * channels + ch];
                    if (isfinite(sample)) total += sample;
                }
                filter->dc[channel] = total / count;
                filter->primed[channel] = true;
            }
            double dc = filter->dc[channel], low = filter->low[channel], upper = filter->high[channel];
            for (size_t i = 0; i < count; ++i) {
                const double sample = pcm[i * channels + ch];
                const double input = isfinite(sample) ? sample : 0.0;
                dc += filter->dcCoefficient * (input - dc);
                const double value = input - dc;
                low += filter->lowCoefficient * (value - low);
                upper += filter->highCoefficient * (value - upper);
                const double mid = upper - low, high = value - upper;
                energy.low += low * low;
                energy.mid += mid * mid;
                energy.high += high * high;
                energy.total += value * value;
            }
            filter->dc[channel] = dc;
            filter->low[channel] = low;
            filter->high[channel] = upper;
            energy.samples += count;
        }
    }
    return energy;
}

typedef struct {
    double bass, mid, high, level, beat;
    double bassAverage, previousBass, previousMid, previousHigh, cooldown;
} TSAudioEnvelope;

static inline double TSVisualBand(double rms) {
    return rms > 0.001 ? fmin(1.0, (20.0 * log10(rms) + 60.0) / 54.0) : 0.0;
}

static inline double TSFollow(double old, double target, double dt) {
    const double seconds = target > old ? 0.045 : 0.22;
    const double next = target + (old - target) * exp(-dt / seconds);
    return target == 0 && next < 0.001 ? 0 : next;
}

// Called on the serial analysis queue at the reporting rate, outside the audio I/O callback.
static inline void TSUpdateAudioEnvelope(TSAudioEnvelope *state, TSAudioEnergy energy, double dt) {
    dt = fmax(1.0 / 240.0, fmin(dt, 0.2));
    const double count = energy.samples ? (double)energy.samples : 1.0;
    const double bassRMS = sqrt(energy.low / count), midRMS = sqrt(energy.mid / count);
    const double highRMS = sqrt(energy.high / count), totalRMS = sqrt(energy.total / count);
    const double bass = TSVisualBand(bassRMS), mid = TSVisualBand(midRMS);
    const double high = TSVisualBand(highRMS), level = TSVisualBand(totalRMS);
    const double excess = bass - state->bassAverage, rise = bass - state->previousBass;
    state->cooldown = fmax(0.0, state->cooldown - dt);
    double hit = 0.0;
    const double otherRise = fmax(0.0, fmax(mid - state->previousMid, high - state->previousHigh));
    const bool bassLed = bassRMS >= 0.65 * fmax(midRMS, highRMS) || rise > otherRise + 0.045;
    if (state->cooldown <= 0 && level > 0.12 && bassRMS >= totalRMS * 0.25 && bassLed && excess > 0.055 && rise > 0.025) {
        hit = fmin(1.0, (excess - 0.035) * 3.6 + (rise - 0.025) * 1.2);
        state->cooldown = 0.16;
    }
    state->bass = TSFollow(state->bass, bass, dt);
    state->mid = TSFollow(state->mid, mid, dt);
    state->high = TSFollow(state->high, high, dt);
    state->level = TSFollow(state->level, level, dt);
    state->beat = fmax(hit, state->beat * exp(-dt / 0.14));
    if (state->beat < 0.001) state->beat = 0.0;
    state->bassAverage += (bass - state->bassAverage) * (1.0 - exp(-dt / 0.32));
    state->previousBass = bass;
    state->previousMid = mid;
    state->previousHigh = high;
}

#endif
