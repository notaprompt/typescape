#[path = "../../src/native_donut.rs"]
#[allow(dead_code)]
mod donut;
mod photo;
mod glyphs;
mod wave;

fn seeded_sample(seed: &mut u32) -> u32 {
    *seed = seed.wrapping_add(0x6d2b79f5);
    let mut value = (*seed ^ (*seed >> 15)).wrapping_mul(*seed | 1);
    value ^= value.wrapping_add((value ^ (value >> 7)).wrapping_mul(value | 61));
    value ^ (value >> 14)
}

#[no_mangle]
pub extern "C" fn typescape_donut_pose(
    seconds: f32,
    seed: u32,
    pointer_x: f32,
    pointer_y: f32,
    energy: f32,
    bass: f32,
    mid: f32,
) -> donut::Pose {
    donut::Pose::at(seconds, seed, [pointer_x, pointer_y, energy], [bass, mid])
}
