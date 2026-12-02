#include <metal_stdlib>
using namespace metal;

// Native port of the studio's flat glyph fields, including Ripple and Wake.
// Compute the surface once per character and then draw the glyph at full size.
struct FieldUniforms {
    float4 geometry; // aspect, animated time, seed, form
    float4 pointer;
    float4 audio;
    float4 ink;
    float4 accent;
    float4 shading; // glow, grid height, original water palette
    float4 musicInk; // Copper, violet and cyan weights
};

struct FieldVertex {
    float4 position [[position]];
    float2 uv;
};

vertex FieldVertex field_fullscreen(uint index [[vertex_id]]) {
    float2 corner = float2((index << 1) & 2, index & 2);
    return {float4(corner * 2.0 - 1.0, 0.0, 1.0), float2(corner.x, 1.0 - corner.y)};
}

float2 field_rotate(float2 point, float angle) {
    float c = cos(angle), s = sin(angle);
    return float2(c * point.x + s * point.y, -s * point.x + c * point.y);
}

float field_gaussian(float x) { return exp(-x * x); }

// Luminance, palette blend, and contour direction.
float3 field_ribbon(float2 p, float time, float treble) {
    p = field_rotate(p, -0.13);
    float3 surface = 0.0;
    for (int index = 0; index < 3; ++index) {
        float layer = float(index), x = p.x + layer * 0.16;
        float arch = sin(x * 1.42 + time * 0.64 + layer * 0.53);
        float fold = sin(x * 2.34 - time * 0.43 + layer * 1.03);
        float middle = arch * 0.23 + fold * 0.12 + (layer - 1.0) * 0.09;
        float width = 0.13 + 0.115 * (0.5 + 0.5 * cos(x * 2.12 + time * 0.55 + layer * 1.2));
        float y = (p.y - middle) / width;
        float envelope = 1.0 - smoothstep(1.02, 1.68, abs(x));
        float edge = 1.0 - smoothstep(0.92, 1.025, abs(y));
        float normal = sqrt(max(0.0, 1.0 - y * y));
        float rib = 0.5 + 0.5 * sin(y * (22.0 + treble * 11.0) + x * 8.0 - time * 0.65 + layer);
        float facing = 0.16 + 0.72 * pow(max(0.0, normal * 0.76 + y * 0.48), 1.4);
        float glint = pow(max(0.0, normal * 0.47 - y * 0.88), 12.0) * 0.48;
        float ripple = sin(x * 1.3 + time + layer);
        float light = (facing + glint) * (0.74 + 0.26 * rib) * edge * envelope * (0.7 + 0.3 * ripple * ripple);
        if (light > surface.x) {
            surface = float3(light, smoothstep(-0.7, 0.95, x) * (0.25 + 0.6 * (1.0 - normal)),
                             cos(x * 1.42 + time * 0.64 + layer * 0.53) * 0.32);
        }
    }
    return surface;
}

float3 field_vortex(float2 p, float time, float treble) {
    p = field_rotate(p, -0.28);
    float2 q = float2(p.x, p.y * 1.62);
    float radius = length(q), angle = atan2(q.y, q.x);
    float warped = radius + 0.045 * sin(angle * 3.0 + time * 0.67) + 0.021 * sin(angle * 7.0 - time * 0.41);
    float body = smoothstep(0.31, 0.43, warped) * (1.0 - smoothstep(0.91, 1.13, warped));
    float threads = 0.5 + 0.5 * sin(warped * (43.0 + treble * 13.0) + angle * 2.0 - time * 1.35 + sin(angle * 3.0 + time) * 1.6);
    float inner = field_gaussian((warped - 0.405) * 17.0);
    float face = 0.5 + 0.5 * sin(angle - 0.4);
    float light = body * (0.09 + threads * threads * 0.65 + inner * 0.29) * (0.48 + 0.52 * face * face);
    float arc = field_gaussian((warped - 1.27) * 60.0) * (0.5 + 0.5 * sin(angle * 2.0 - time * 0.2));
    light += arc * 0.18;
    float filament = field_gaussian((p.y + 0.08 * sin(p.x * 2.0 - time)) / 0.017);
    filament *= (1.0 - smoothstep(0.95, 1.5, abs(p.x))) * (1.0 - smoothstep(0.22, 0.48, abs(p.x)));
    light = max(light, filament * 0.38 * smoothstep(0.31, 0.4, radius));
    return float3(light, smoothstep(-0.3, 0.9, q.x) * 0.78, cos(angle));
}

float3 field_contour(float2 p, float time, float treble) {
    p = field_rotate(p, 0.12);
    float x = p.x, y = p.y;
    float drift = sin(x * 1.8 + time * 0.43) * 0.24 + cos(y * 2.1 - time * 0.31) * 0.13;
    float phase = sin(x * 2.2 + drift + time * 0.32) + cos(y * 2.75 + drift * 2.0 - time * 0.24);
    phase += 0.38 * sin(x * 4.3 - y * 2.6 + time * 0.17) + 0.17 * cos(y * 6.1 + x * 2.3 - time * 0.21);
    float lines = pow(0.5 + 0.5 * cos(phase * (13.0 + treble * 6.0)), 5.0);
    float broad = 0.5 + 0.5 * sin(phase * 2.2 - 0.6);
    float shape = 1.0 - smoothstep(0.58, 1.15, length(float2(x * 0.65, y * 1.01)));
    float cut = smoothstep(-1.15, -0.62, x - y * 0.36);
    return float3((lines * 0.64 + broad * 0.12) * shape * cut, smoothstep(-0.4, 0.9, phase) * 0.55,
                  cos(x * 2.2 + drift));
}

float4 field_cell_output(float3 sample, float2 position, constant FieldUniforms &u) {
    // Match the studio hash, whose origin is the lower left of the grid.
    float2 cell = floor(position);
    cell.y = u.shading.y - 1.0 - cell.y;
    float grain = fract(sin(dot(cell, float2(127.1, 311.7)) + u.geometry.z * 0.371) * 43758.5453123);
    float level = clamp(pow(saturate(sample.x), 0.7) * 13.2 + (grain - 0.5) * 0.62, 0.0, 12.0);
    return float4(sample, level);
}

fragment float4 field_cells(FieldVertex in [[stage_in]], constant FieldUniforms &u [[buffer(0)]]) {
    const float aspect = u.geometry.x;
    const float time = u.geometry.y * 0.19 + u.geometry.z * 0.013;
    float2 p = (in.uv * 2.0 - 1.0) * float2(aspect, -1.0);
    float2 delta = p - (u.pointer.xy * 2.0 - 1.0) * float2(aspect, -1.0);
    float radius2 = dot(delta, delta);
    float pressure = exp(-radius2 * 1.85) * u.pointer.z;
    switch (int(u.geometry.w)) {
        case 0:
            p.y -= pressure * (0.42 + 0.62 * delta.x);
            break;
        case 1: {
            float turn = pressure * 1.85;
            float c = cos(turn), s = sin(turn);
            p += float2(c * delta.x - s * delta.y, s * delta.x + c * delta.y) - delta;
            break;
        }
        default:
            p -= delta * pressure * (0.86 + 0.22 * cos(radius2 * 12.0));
    }
    p.y += sin(p.x * 2.0 + time * 0.3) * u.audio.y * 0.19;
    p *= 1.0 - u.audio.x * 0.105;
    float3 sample;
    switch (int(u.geometry.w)) {
        case 0: sample = field_ribbon(p, time, u.audio.z); break;
        case 1: sample = field_vortex(p, time, u.audio.z); break;
        default: sample = field_contour(p, time, u.audio.z); break;
    }
    return field_cell_output(sample, in.position.xy, u);
}

fragment float4 field_wave_cells(FieldVertex in [[stage_in]], constant FieldUniforms &u [[buffer(0)]],
                                 const device float4 *samples [[buffer(1)]], constant uint2 &size [[buffer(2)]]) {
    float2 position = saturate(in.uv) * float2(size - 1);
    uint2 lower = uint2(position);
    uint2 upper = min(lower + 1, size - 1);
    float2 f = fract(position);
    float4 top = mix(samples[lower.y * size.x + lower.x], samples[lower.y * size.x + upper.x], f.x);
    float4 bottom = mix(samples[upper.y * size.x + lower.x], samples[upper.y * size.x + upper.x], f.x);
    float4 wave = mix(top, bottom, f.y);
    float slope = length(wave.zw), facing = wave.z * 0.78 - wave.w * 0.62;
    float light = saturate(abs(facing) * 5.4 + slope * 2.5 + abs(wave.y) * 1.7 + abs(wave.x) * 0.1);
    light = saturate((light + 0.14 * sqrt(light) * (1.0 - light)) * (1.0 + u.audio.x * 0.25 + u.audio.z * 0.18));
    float warm = smoothstep(0.025, 0.11, facing) * smoothstep(0.02, 0.12, slope);
    return field_cell_output(float3(light, warm, (wave.z - wave.w) / (slope + 0.00001)), in.position.xy, u);
}

fragment float4 field_ink(FieldVertex in [[stage_in]], texture2d<float, access::read> cells [[texture(0)]],
                          texture2d<float> atlas [[texture(1)]], constant FieldUniforms &u [[buffer(0)]]) {
    float2 grid = float2(cells.get_width(), cells.get_height());
    float2 cell = clamp(in.uv * grid, 0.0, grid - 0.0001);
    float2 local = fract(cell);
    float4 sample = cells.read(uint2(cell));
    float lum = saturate(sample.x);
    float level = sample.w;
    float low = floor(level), blend = smoothstep(0.23, 0.77, fract(level));
    float band = sample.z > 0.35 ? 0.0 : (sample.z < -0.35 ? 1.0 : 2.0);
    float2 tile = float2(low, band);
    float2 glyphPixels = float2(atlas.get_width() / 16, atlas.get_height() / 3);
    float2 inset = (0.5 + local * (glyphPixels - 1.0)) / glyphPixels;
    constexpr sampler glyphSampler(coord::normalized, address::clamp_to_edge, filter::linear);
    float3 glyph = atlas.sample(glyphSampler, (tile + inset) / float2(16.0, 3.0)).rgb;
    float ink = mix(glyph.r, glyph.g, blend);
    float contour = (1.0 - smoothstep(0.15, 0.35, lum)) * smoothstep(0.025, 0.13, lum);
    ink = mix(ink, glyph.b, contour * 0.48);
    float3 paper = float3(0.016, 0.021, 0.026);
    float3 tone = mix(u.ink.rgb, u.accent.rgb, saturate(sample.y + u.audio.z * 0.22 + u.audio.w * 0.12));
    if (u.shading.z != 0.0) {
        tone = mix(float3(0.32, 0.54, 0.79), float3(0.93, 0.95, 0.88), smoothstep(0.07, 0.6, lum));
        tone = mix(tone, float3(1.0, 0.4, 0.28), saturate(sample.y * 0.86 + u.audio.z * 0.16));
    }
    if (any(u.musicInk.xyz > 0.0)) {
        float ridge = smoothstep(0.035, 0.33, lum), front = saturate(0.5 + 0.5 * sample.z);
        float copper = ridge * u.musicInk.x * (0.78 + 0.2 * front);
        float violet = ridge * u.musicInk.y * 0.9;
        float cyan = ridge * u.musicInk.z * (0.94 - 0.63 * u.musicInk.x * front);
        tone = mix(mix(mix(tone, float3(1.0, 0.29, 0.085), copper), float3(0.65, 0.22, 1.0), violet), float3(0.055, 0.78, 1.0), cyan);
    }
    float2 centered = (local - 0.5) * float2(1.0, 0.74);
    float halo = exp(-dot(centered, centered) * 12.0);
    float3 color = paper + tone * (ink * pow(lum, 0.45) * 1.55 + lum * halo * u.shading.x * 0.075);
    float2 distance = in.uv - 0.5;
    return float4(color * (1.0 - 0.14 * dot(distance, distance)), 1.0);
}
