#include "../../src-tauri/native/system_audio_pcm.h"
#include <assert.h>

enum { chunk = 256 };
typedef struct { UInt32 count; AudioBuffer channels[2]; } StereoList;

static TSAudioEnergy tone(double frequency, double right, bool planar) {
    TSFilter filter = TSFilterForRate(48000);
    TSAudioEnergy sum = {0};
    float left[chunk], other[chunk], stereo[2 * chunk];
    for (size_t start = 0; start < 48000; start += chunk) {
        for (size_t i = 0; i < chunk; i++) {
            left[i] = 0.12 * sin(2 * M_PI * frequency * (start + i) / 48000);
            other[i] = right * left[i];
            stereo[2 * i] = left[i]; stereo[2 * i + 1] = other[i];
        }
        StereoList separate = {2, {{1, sizeof(left), left}, {1, sizeof(other), other}}};
        AudioBufferList packed = {1, {{2, sizeof(stereo), stereo}}};
        const AudioBufferList *input = planar ? (const AudioBufferList *)&separate : &packed;
        TSAddEnergy(&sum, TSAnalyzePCM(&filter, input, chunk));
    }
    return sum;
}

int main(void) {
    const double frequencies[] = {68, 780, 6200};
    for (size_t f = 0; f < 3; ++f) {
        TSAudioEnergy center = tone(frequencies[f], 1, false);
        const double reference[] = {center.low, center.mid, center.high};
        assert(reference[f] > reference[(f + 1) % 3] && reference[f] > reference[(f + 2) % 3]);
        for (int planar = 0; planar <= 1; ++planar) {
            TSAudioEnergy inverted = tone(frequencies[f], -1, planar);
            TSAudioEnergy panned = tone(frequencies[f], 0, planar);
            assert(inverted.samples == center.samples);
            assert(fabs(inverted.total - center.total) < 1e-8);
            assert(fabs(inverted.low - center.low) < 1e-8);
            assert(fabs(inverted.mid - center.mid) < 1e-8);
            assert(fabs(inverted.high - center.high) < 1e-8);
            assert(fabs(2.0 * panned.total - center.total) < 1e-8);
        }
    }
    assert(tone(0, -1, false).total == 0);
    float dc[chunk];
    for (size_t i = 0; i < chunk; ++i) dc[i] = 0.012;
    AudioBufferList offset = {1, {{1, sizeof(dc), dc}}};
    TSFilter filter = TSFilterForRate(48000);
    assert(TSAnalyzePCM(&filter, &offset, chunk).total == 0);
    for (size_t i = 0; i < chunk; ++i) dc[i] = 0.12 * cos(2 * M_PI * 6200 * i / 48000.0);
    filter = TSFilterForRate(48000);
    TSAudioEnvelope brightStart = {0};
    TSUpdateAudioEnvelope(&brightStart, TSAnalyzePCM(&filter, &offset, chunk), 1.0 / 30.0);
    assert(brightStart.beat == 0);
    assert(TSVisualBand(0) == 0 && TSVisualBand(0.0008) == 0);
    assert(fabs(TSVisualBand(pow(10.0, -42.0 / 20.0)) - 1.0 / 3.0) < 1e-8);
    for (size_t f = 0; f < 3; ++f) {
        TSAudioEnvelope state = {0};
        TSAudioEnergy e = tone(frequencies[f], -1, true);
        TSUpdateAudioEnvelope(&state, e, 1.0 / 30.0);
        assert(f == 0 ? state.beat > 0.3 : state.beat == 0);
        for (int n = 0; n < 90; n++) TSUpdateAudioEnvelope(&state, e, 1.0 / 30.0);
        const double bands[] = {state.bass, state.mid, state.high};
        assert(bands[f] > bands[(f + 1) % 3] && bands[f] > bands[(f + 2) % 3]);
        assert(state.level > 0.69 && state.level < 0.73 && state.beat == 0);
        for (int n = 0; n < 75; n++) TSUpdateAudioEnvelope(&state, (TSAudioEnergy){0}, 1.0 / 30.0);
        assert(state.bass == 0 && state.mid == 0 && state.high == 0 && state.level == 0 && state.beat == 0);
    }
    const double nonKicks[] = {400, 500, 800, 6500};
    for (size_t n = 0; n < 4; ++n) {
        TSAudioEnvelope state = {0};
        TSUpdateAudioEnvelope(&state, tone(nonKicks[n], 1, true), 1.0 / 30.0);
        assert(state.beat == 0);
    }
    // A low drum added to a sustained bright chord should still register.
    TSAudioEnergy chord = {.low=.01*.01, .mid=.08*.08, .high=.02*.02, .total=.10*.10, .samples=1};
    TSAudioEnvelope state = {0};
    for (int n = 0; n < 30; ++n) TSUpdateAudioEnvelope(&state, chord, 1.0 / 30.0);
    assert(state.beat == 0);
    chord.low += .04*.04;
    chord.total += .04*.04;
    TSUpdateAudioEnvelope(&state, chord, 1.0 / 30.0);
    assert(state.beat > 0.1);
    return 0;
}
