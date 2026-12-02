// Photo treatments mirror the browser's luminance, palette, and glyph rules.
// The Sobel contour step is adapted from ju3adotdev/asciify (MIT).
// See THIRD_PARTY_NOTICES.md for the license.
const GROUPS: [&[u8]; 6] = [
    b".,'`:_-",
    b";:!i|/\\-~^",
    b"/\\|()[]{}<>+*=vxy",
    b"iljtfcrsuvxyz237",
    b"acdehknopqsu4569",
    b"ABDEFGHKLMNPQRSTUVWXZ028@%#",
];
const GLYPH_COLUMNS: usize = 16;
const MASK_COUNT: usize = 95;
const TILE_WIDTH: usize = 32;
const TILE_HEIGHT: usize = 48;
const ATLAS_WIDTH: usize = TILE_WIDTH * GLYPH_COLUMNS;

fn luma([red, green, blue]: [f32; 3]) -> f32 {
    red * 0.299 + green * 0.587 + blue * 0.114
}

fn rgb([red, green, blue, _]: [u8; 4]) -> [f32; 3] {
    [red.into(), green.into(), blue.into()]
}

fn average(samples: &[[u8; 4]]) -> [f32; 3] {
    let mut sum = [0u32; 3];
    for &[red, green, blue, _] in samples {
        sum[0] += u32::from(red);
        sum[1] += u32::from(green);
        sum[2] += u32::from(blue);
    }
    sum.map(|channel| channel as f32 / samples.len() as f32)
}

fn glyph_color(
    color: [f32; 3],
    mean: f32,
    tone: f32,
    tint: Option<[f32; 3]>,
    preserve: bool,
    glow: f32,
) -> [u8; 3] {
    let [red, green, blue] = color;
    let accent = preserve
        && red > 105.0
        && red > green * 1.32
        && red > blue * 1.48
        && red - green.min(blue) > 55.0;
    let color = match tint {
        Some(tint) if !accent => tint.map(|channel| (channel * 0.8 + 51.0) * mean),
        _ => color,
    };
    let lum = luma(color);
    let (saturation, lift) = if accent {
        (1.0, 1.65)
    } else {
        (0.74, 1.27 + glow * 0.12)
    };
    color.map(|channel| {
        ((lum * (1.0 - saturation) + channel * saturation) * lift + tone * 8.0).round() as u8
    })
}

fn ascii_cell(samples: &[[u8; 4]]) -> (u8, f32) {
    let ramp = b" .,:;i+=xX#%@";
    let tone = (luma(rgb(samples[4])) / 255.0).powf(0.7);
    let glyph = ramp[(tone * (ramp.len() - 1) as f32) as usize];
    (if glyph == b' ' { 0 } else { glyph }, tone)
}

fn braille_cell(samples: &[[u8; 4]]) -> (u8, f32) {
    let bits = [1, 8, 2, 16, 4, 32, 64, 128];
    let thresholds = [0.0, 0.5, 0.75, 0.25, 0.1875, 0.6875, 0.9375, 0.4375];
    let mut mask = 0;
    let mut total = 0.0;
    for (i, &pixel) in samples.iter().enumerate() {
        let light = luma(rgb(pixel)) / 255.0;
        total += light;
        if light > 0.055 + thresholds[i] * 0.72 {
            mask |= bits[i];
        }
    }
    (mask, (total / 8.0).powf(0.76))
}

fn normalize(values: &mut [f32; 24], mean: f32) -> f32 {
    for value in values.iter_mut() {
        *value -= mean;
    }
    let norm = values.iter().map(|value| value * value).sum::<f32>().sqrt();
    if norm > 1e-5 {
        for value in values {
            *value /= norm;
        }
    } else {
        values.fill(0.0);
    }
    norm
}

fn match_masks(atlas: &[u8]) -> [[f32; 24]; MASK_COUNT] {
    std::array::from_fn(|index| {
        let left = index % GLYPH_COLUMNS * TILE_WIDTH;
        let top = index / GLYPH_COLUMNS * TILE_HEIGHT;
        let mut values = std::array::from_fn(|sample| {
            let origin = (top + sample / 4 * 8) * ATLAS_WIDTH + left + sample % 4 * 8;
            let mut ink = 0u32;
            for y in 0..8 {
                let row = origin + y * ATLAS_WIDTH;
                ink += atlas[row..row + 8]
                    .iter()
                    .map(|&pixel| u32::from(pixel))
                    .sum::<u32>();
            }
            ink as f32 / (64.0 * 255.0)
        });
        let mean = values.iter().sum::<f32>() / 24.0;
        normalize(&mut values, mean);
        values
    })
}

fn mixed_glyph(
    tile: &[f32; 24],
    contrast: f32,
    tone: f32,
    masks: &[[f32; 24]],
    x: usize,
    y: usize,
    seed: u32,
) -> u8 {
    let group = [0.13, 0.27, 0.44, 0.60, 0.77].partition_point(|limit| tone >= *limit);
    let mut best = b'.';
    let mut best_score = f32::NEG_INFINITY;
    for &glyph in GROUPS[group] {
        let shape: f32 = tile
            .iter()
            .zip(&masks[usize::from(glyph - b' ')])
            .map(|(sample, ink)| sample * ink)
            .sum();
        let mut hash = ((x as u32 + 1 + u32::from(glyph) * 13).wrapping_mul(374_761_393))
            ^ ((y as u32 + 1).wrapping_mul(668_265_263))
            ^ seed;
        hash = (hash ^ (hash >> 13)).wrapping_mul(1_274_126_177);
        let variation = (hash ^ (hash >> 16)) as f32 * (0.035 / 4_294_967_296.0);
        let score = shape * contrast + variation;
        if score > best_score {
            best = glyph;
            best_score = score;
        }
    }
    best
}

fn edge_glyph(
    means: &[f32],
    cols: usize,
    rows: usize,
    x: usize,
    y: usize,
    tone: f32,
) -> Option<u8> {
    if x == 0 || y == 0 || x + 1 == cols || y + 1 == rows || tone <= 0.12 || tone >= 0.82 {
        return None;
    }
    let i = y * cols + x;
    let [a, b, c] = [means[i - cols - 1], means[i - cols], means[i - cols + 1]];
    let [d, f] = [means[i - 1], means[i + 1]];
    let [g, h, j] = [means[i + cols - 1], means[i + cols], means[i + cols + 1]];
    let gx = -a + c - 2.0 * d + 2.0 * f - g + j;
    let gy = -a - 2.0 * b - c + g + 2.0 * h + j;
    if gx.hypot(gy) <= 0.19 * 4.0 {
        return None;
    }
    let tangent = (gy.atan2(gx) / std::f32::consts::PI + 0.5).rem_euclid(1.0);
    Some(match tangent {
        t if !(0.125..0.875).contains(&t) => b'-',
        t if t < 0.375 => b'\\',
        t if t < 0.625 => b'|',
        _ => b'/',
    })
}

/// Each output cell packs its ink RGB and glyph code or Braille dot mask.
/// Swift supplies disjoint buffers of the checked grid size, a 512×288 atlas
/// for mixed glyphs, and an optional three-byte tint color.
#[no_mangle]
pub unsafe extern "C" fn typescape_photo_glyphs(
    rgba: *const [u8; 4],
    cells: *mut [u8; 4],
    cols: usize,
    rows: usize,
    atlas: *const u8,
    tint: *const [u8; 3],
    mode: u8,
    seed: u32,
    preserve: bool,
    glow: f32,
) -> bool {
    let (tile_w, tile_h) = match mode {
        0 => (3, 3),
        1 if !atlas.is_null() => (4, 6),
        2 => (2, 4),
        _ => return false,
    };
    if !(1..=320).contains(&cols)
        || !(1..=512).contains(&rows)
        || rgba.is_null()
        || cells.is_null()
        || !glow.is_finite()
    {
        return false;
    }
    let tile_count = tile_w * tile_h;
    // SAFETY: The caller owns the validated source, destination, and atlas.
    let source = unsafe { std::slice::from_raw_parts(rgba, cols * rows * tile_count) };
    let cells = unsafe { std::slice::from_raw_parts_mut(cells, cols * rows) };
    let tint = unsafe { tint.as_ref() }.map(|color| color.map(f32::from));
    let masks = (mode == 1).then(|| {
        let atlas = unsafe { std::slice::from_raw_parts(atlas, ATLAS_WIDTH * TILE_HEIGHT * 6) };
        match_masks(atlas)
    });
    let samples = |index: usize| {
        let x = index % cols * tile_w;
        let y = index / cols * tile_h;
        let mut tile = [[0; 4]; 24];
        for row in 0..tile_h {
            let start = (y + row) * cols * tile_w + x;
            tile[row * tile_w..(row + 1) * tile_w].copy_from_slice(&source[start..start + tile_w]);
        }
        tile
    };
    let means: Vec<_> = if mode == 1 {
        (0..cells.len())
            .map(|index| luma(average(&samples(index))) / 255.0)
            .collect()
    } else {
        Vec::new()
    };
    for (index, cell) in cells.iter_mut().enumerate() {
        let tile = samples(index);
        let samples = &tile[..tile_count];
        let color = if mode == 0 {
            rgb(samples[4])
        } else {
            average(samples)
        };
        let mean = luma(color) / 255.0;
        let (glyph, tone) = match mode {
            0 => ascii_cell(samples),
            2 => braille_cell(samples),
            _ => {
                let x = index % cols;
                let y = index / cols;
                let tone = ((mean - 0.014) / 0.88).clamp(0.0, 1.0).powf(0.76);
                if tone < 0.032 {
                    *cell = [0; 4];
                    continue;
                }
                let glyph = edge_glyph(&means, cols, rows, x, y, tone).unwrap_or_else(|| {
                    let mut light = tile.map(|sample| luma(rgb(sample)) / 255.0);
                    let contrast = (normalize(&mut light, mean) * 2.6).min(1.0);
                    mixed_glyph(&light, contrast, tone, masks.as_ref().unwrap(), x, y, seed)
                });
                (glyph, tone)
            }
        };
        if glyph == 0 {
            *cell = [0; 4];
        } else {
            let [red, green, blue] =
                glyph_color(color, mean, tone, tint, preserve, glow.clamp(0.0, 1.0));
            *cell = [red, green, blue, glyph];
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn braille_uses_unicode_dot_order_and_keeps_warm_accents() {
        let mut samples = [[0, 0, 0, 255]; 8];
        samples[1] = [255, 255, 0, 255];
        samples[6] = [255, 255, 255, 255];
        let (glyph, _) = braille_cell(&samples);
        assert_eq!(glyph, 8 | 64);
        let mean = luma([200.0, 60.0, 40.0]) / 255.0;
        let untinted = glyph_color([200.0, 60.0, 40.0], mean, 0.6, None, true, 0.35);
        let accent = glyph_color(
            [200.0, 60.0, 40.0],
            mean,
            0.6,
            Some([90.0, 180.0, 255.0]),
            true,
            0.35,
        );
        let tinted = glyph_color(
            [200.0, 60.0, 40.0],
            mean,
            0.6,
            Some([90.0, 180.0, 255.0]),
            false,
            0.35,
        );
        assert_eq!(accent, untinted);
        assert!(tinted[2] > tinted[0]);
    }

    #[test]
    fn photo_edges_follow_the_tangent_in_canvas_coordinates() {
        let horizontal = [0.0, 0.0, 0.0, 0.5, 0.5, 0.5, 1.0, 1.0, 1.0];
        let vertical = [0.0, 0.5, 1.0, 0.0, 0.5, 1.0, 0.0, 0.5, 1.0];
        assert_eq!(edge_glyph(&horizontal, 3, 3, 1, 1, 0.5), Some(b'-'));
        assert_eq!(edge_glyph(&vertical, 3, 3, 1, 1, 0.5), Some(b'|'));
        assert_eq!(edge_glyph(&horizontal, 3, 3, 0, 1, 0.5), None);
        assert_eq!(edge_glyph(&horizontal, 3, 3, 1, 1, 0.85), None);
    }

    #[test]
    fn classic_ascii_skips_dark_cells_and_uses_the_brightness_ramp() {
        let mut samples = [[0, 0, 0, 255]; 9];
        assert_eq!(ascii_cell(&samples).0, 0);
        samples[4] = [255, 255, 255, 255];
        assert_eq!(ascii_cell(&samples).0, b'@');
    }
}
