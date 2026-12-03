const ACCENT: [u8; 3] = [255, 77, 48];
const BAYER: [u32; 16] = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

fn luminance(rgb: &[u8]) -> u32 {
    u32::from(rgb[0]) * 299 + u32::from(rgb[1]) * 587 + u32::from(rgb[2]) * 114
}

fn warm_accent(rgb: &[u8]) -> bool {
    let [r, g, b] = [rgb[0], rgb[1], rgb[2]].map(u32::from);
    r > 105 && r * 100 > g * 132 && r * 100 > b * 148 && r > g.min(b) + 55
}

fn photo_palette(pixels: &[u8]) -> [[u8; 3]; 4] {
    let mut bands = [[0u32; 4]; 4];
    let stride = (pixels.len() / 4).div_ceil(16_384).max(1);
    for pixel in pixels.chunks_exact(4).step_by(stride) {
        if !warm_accent(pixel) {
            let band = &mut bands[(luminance(pixel) / 64_000) as usize];
            for channel in 0..3 {
                band[channel] += u32::from(pixel[channel]);
            }
            band[3] += 1;
        }
    }
    let mut colors = std::array::from_fn(|index| {
        let [r, g, b, count] = bands[index];
        if count == 0 {
            [(index * 85) as u8; 3]
        } else {
            [r, g, b].map(|sum| ((sum + count / 2) / count) as u8)
        }
    });
    colors.sort_by_key(|color| luminance(color));
    colors
}

fn quantize(pixels: &[u8], indices: &mut [u8], width: usize, colors: &[[u8; 3]; 4], accent: bool) {
    let tones = colors.map(|color| luminance(&color));
    for (offset, (pixel, index)) in pixels.chunks_exact(4).zip(indices).enumerate() {
        if accent && warm_accent(pixel) {
            *index = 4;
            continue;
        }
        let light = luminance(pixel);
        let mut tone = 0;
        while tone < 3 && light > tones[tone + 1] {
            tone += 1;
        }
        if tone < 3 {
            let threshold = BAYER[((offset / width) & 3) * 4 + ((offset % width) & 3)];
            if light.saturating_sub(tones[tone]) * 32 > (tones[tone + 1] - tones[tone]) * (threshold * 2 + 1) {
                tone += 1;
            }
        }
        *index = tone as u8;
    }
}

/// Writes four 128 × 128 monochrome grain tiles in the studio's seeded order.
/// The caller must supply a writable buffer of 65,536 bytes.
#[no_mangle]
pub unsafe extern "C" fn typescape_photo_grain(pixels: *mut u8) {
    let mut seed = 9317u32;
    // SAFETY: Swift passes the explicit 128 × 512 byte backing array.
    let pixels = unsafe { std::slice::from_raw_parts_mut(pixels, 128 * 512) };
    for pixel in pixels {
        *pixel = (super::seeded_sample(&mut seed) >> 24) as u8;
    }
}

/// Writes four random components per particle in the studio's seeded order.
/// The caller must supply a writable buffer of 272 integers.
#[no_mangle]
pub unsafe extern "C" fn typescape_photo_particle_seeds(mut seed: u32, samples: *mut u32) {
    // SAFETY: Swift passes its 68 × 4 backing array for the duration of the call.
    let samples = unsafe { std::slice::from_raw_parts_mut(samples, 68 * 4) };
    for sample in samples {
        *sample = super::seeded_sample(&mut seed);
    }
}

/// Rasterizes the photo palette and indices for the Metal texture.
///
/// The caller supplies opaque RGBA pixels, one output byte per pixel, and a
/// fifteen-byte RGB palette. All three buffers must be disjoint.
#[no_mangle]
pub unsafe extern "C" fn typescape_photo_dither(
    rgba: *const u8,
    indices: *mut u8,
    width: usize,
    height: usize,
    palette: *mut [u8; 15],
    original: bool,
    accent: bool,
) -> bool {
    if !(1..=640).contains(&width) || !(1..=640).contains(&height)
        || rgba.is_null() || indices.is_null() || palette.is_null()
    {
        return false;
    }
    // SAFETY: the Swift caller passes buffers with checked dimensions and
    // keeps them alive and non-overlapping throughout the synchronous call.
    let rgba = unsafe { std::slice::from_raw_parts(rgba, width * height * 4) };
    let indices = unsafe { std::slice::from_raw_parts_mut(indices, width * height) };
    let palette = unsafe { &mut *palette };
    if original && !accent {
        // Use one byte per cell for a six-level RGB cube. The shader decodes
        // the three channel indices directly instead of indexing a four-ink palette.
        for (offset, (pixel, index)) in rgba.chunks_exact(4).zip(indices).enumerate() {
            let bayer = BAYER[((offset / width) & 3) * 4 + ((offset % width) & 3)];
            let level = |channel: u8| channel / 51
                + u8::from(u32::from(channel % 51) * 32 > (2 * bayer + 1) * 51);
            *index = level(pixel[0]) * 36 + level(pixel[1]) * 6 + level(pixel[2]);
        }
        return true;
    }
    let colors = if original {
        photo_palette(rgba)
    } else {
        std::array::from_fn(|i| [palette[i * 3], palette[i * 3 + 1], palette[i * 3 + 2]])
    };
    quantize(rgba, indices, width, &colors, accent);
    for (out, color) in palette.chunks_exact_mut(3).zip(colors.into_iter().chain([ACCENT])) {
        out.copy_from_slice(&color);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_bayer_coordinates_and_accent_separate() {
        let pixels = [[42, 42, 42, 255], [42, 42, 42, 255], [200, 12, 10, 255]].concat();
        let mut indices = [0; 3];
        quantize(&pixels, &mut indices, 3, &[[0; 3], [85; 3], [170; 3], [255; 3]], true);
        assert_eq!(indices, [1, 0, 4]);
    }

    #[test]
    fn original_color_bands_ignore_warm_accents() {
        let pixels = [[10, 20, 30, 255], [150, 15, 5, 255], [100, 150, 200, 255]].concat();
        assert_eq!(photo_palette(&pixels), [[10, 20, 30], [85; 3], [100, 150, 200], [255; 3]]);
    }

    #[test]
    fn original_print_packs_local_rgb_with_one_byte_per_cell() {
        for color in [[208, 139, 82], [70, 211, 73], [72, 133, 232]] {
            let [r, g, b] = color;
            let pixels = [r, g, b, 255].repeat(16);
            let mut indices = [0; 16];
            let mut palette = [0; 15];
            // All three arrays match the 4 × 4 ABI contract and are disjoint.
            assert!(unsafe { typescape_photo_dither(pixels.as_ptr(), indices.as_mut_ptr(),
                4, 4, &mut palette, true, false) });
            let mut sums = [0i32; 3];
            for code in indices {
                assert!(code < 216);
                let levels = [code / 36, (code / 6) % 6, code % 6];
                for (sum, level) in sums.iter_mut().zip(levels) {
                    *sum += i32::from(level) * 51;
                }
            }
            for (sum, source) in sums.into_iter().zip(color) {
                assert!((sum - i32::from(source) * 16).abs() <= 25);
            }
        }
    }

    #[test]
    fn grain_matches_studio_seed_and_rotates_tiles() {
        let mut pixels = vec![0; 128 * 512];
        unsafe { typescape_photo_grain(pixels.as_mut_ptr()) };
        assert_eq!(&pixels[..12], &[66, 54, 83, 109, 134, 209, 116, 55, 223, 66, 213, 199]);
        assert_ne!(&pixels[..128], &pixels[128 * 128..129 * 128]);
    }

    #[test]
    fn atmosphere_initial_positions_match_the_studio_seed() {
        let mut samples = [0; 68 * 4];
        unsafe { typescape_photo_particle_seeds(120, samples.as_mut_ptr()) };
        assert_eq!(&samples[..8], &[4059697750, 44963739, 1954297034, 776105935,
            4070791688, 2166292634, 287798116, 1741663029]);
    }
}
