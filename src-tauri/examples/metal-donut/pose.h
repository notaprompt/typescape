#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "../../native/wallpaper_window.h"
#include "../../native/wallpaper_power.h"

typedef struct {
    float x, y, z, scale;
} TypescapeDonutPose;

TypescapeDonutPose typescape_donut_pose(float seconds, unsigned int seed, float pointerX, float pointerY, float energy, float bass, float mid);
bool typescape_photo_dither(const uint8_t *rgba, uint8_t *indices, size_t width, size_t height, uint8_t *palette, bool original, bool accent);
void typescape_photo_grain(uint8_t *pixels);
void typescape_photo_particle_seeds(uint32_t seed, uint32_t *samples);
bool typescape_photo_glyphs(const uint8_t *rgba, uint8_t *cells, size_t columns, size_t rows,
                            const uint8_t *atlas, const uint8_t *tint, uint8_t mode,
                            uint32_t seed, bool preserveAccent, float glow);

typedef struct TypescapeWave TypescapeWave;
typedef struct { uint32_t width, height; } TypescapeWaveSize;
TypescapeWave *typescape_wave_new(uint32_t seed, bool wake, double aspect, TypescapeWaveSize *size);
void typescape_wave_free(TypescapeWave *wave);
void typescape_wave_pointer(TypescapeWave *wave, double x, double y, double now);
void typescape_wave_music(TypescapeWave *wave, double bass, double mid, double high, double beat, double now);
bool typescape_wave_hold(TypescapeWave *wave, double time);
bool typescape_wave_frame(TypescapeWave *wave, double time, float *output, size_t cells);
