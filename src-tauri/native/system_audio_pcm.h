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
    double low, high, lowCoefficient, highCoefficient;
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
    return (TSFilter){ .lowCoefficient = 1.0 - exp(-2.0 * M_PI * 180.0 / rate),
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
    for (size_t i = 0; i < frames; ++i) {
        double value = 0;
        unsigned channels = 0;
        for (UInt32 b = 0; b < buffers->mNumberBuffers; ++b) {
            AudioBuffer buffer = buffers->mBuffers[b];
            if (!buffer.mData || buffer.mNumberChannels < 1 || buffer.mNumberChannels > 2) continue;
            const float *pcm = buffer.mData;
            const size_t count = buffer.mDataByteSize / sizeof(float);
            for (UInt32 ch = 0; ch < buffer.mNumberChannels; ++ch) {
                const size_t index = i * buffer.mNumberChannels + ch;
                if (index < count) { value += isfinite(pcm[index]) ? pcm[index] : 0; ++channels; }
            }
        }
        if (!channels) continue;
        value /= channels;
        filter->low += filter->lowCoefficient * (value - filter->low);
        filter->high += filter->highCoefficient * (value - filter->high);
        const double mid = filter->high - filter->low, high = value - filter->high;
        energy.low += filter->low * filter->low;
        energy.mid += mid * mid;
        energy.high += high * high;
        energy.total += value * value;
        ++energy.samples;
    }
    return energy;
}

#endif
