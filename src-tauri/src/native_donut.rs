//! Geometry and pose shared by the native sculpture renderer and its verification.

use std::f32::consts::TAU;

pub const LOOP_SECONDS: f32 = 16.0;

#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(C)]
pub struct Vertex {
    pub position: [f32; 3],
    pub normal: [f32; 3],
}

pub struct Mesh {
    pub vertices: Vec<Vertex>,
    pub indices: Vec<u16>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Sculpture {
    Donut,
    Trefoil,
    Mobius,
}

impl Sculpture {
    pub fn name(self) -> &'static str {
        match self {
            Self::Donut => "donut",
            Self::Trefoil => "knot",
            Self::Mobius => "mobius",
        }
    }
}

fn unit(vector: [f64; 3]) -> [f64; 3] {
    let length = vector.iter().map(|value| value * value).sum::<f64>().sqrt();
    vector.map(|value| value / length)
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn surface(style: Sculpture, u: f64, v: f64) -> [f64; 3] {
    if style == Sculpture::Mobius {
        let (sin_u, cos_u) = u.sin_cos();
        let (sin_half, cos_half) = (u / 2.0).sin_cos();
        let radius = 1.0 + v * cos_half;
        return [radius * cos_u, radius * sin_u, v * sin_half];
    }
    let (s2, c2) = (2.0 * u).sin_cos();
    let (s3, c3) = (3.0 * u).sin_cos();
    let radius = 2.0 + c3;
    let center = [radius * c2 * 0.43, radius * s2 * 0.43, s3 * 0.43];
    let tangent = unit([
        -3.0 * s3 * c2 - 2.0 * radius * s2,
        -3.0 * s3 * s2 + 2.0 * radius * c2,
        3.0 * c3,
    ]);
    let second = [
        -9.0 * c3 * c2 + 12.0 * s3 * s2 - 4.0 * radius * c2,
        -9.0 * c3 * s2 - 12.0 * s3 * c2 - 4.0 * radius * s2,
        -9.0 * s3,
    ];
    let along = second.iter().zip(tangent).map(|(a, b)| a * b).sum::<f64>();
    let normal = unit(std::array::from_fn(|i| second[i] - along * tangent[i]));
    let binormal = cross(tangent, normal);
    let (sin_v, cos_v) = v.sin_cos();
    std::array::from_fn(|i| center[i] + 0.205 * (normal[i] * cos_v + binormal[i] * sin_v))
}

fn grid_indices(rings: usize, sides: usize) -> Vec<u16> {
    let mut indices = Vec::with_capacity(rings * sides * 6);
    for ring in 0..rings {
        for side in 0..sides {
            let a = (ring * (sides + 1) + side) as u16;
            let b = a + (sides + 1) as u16;
            indices.extend_from_slice(&[a, b, a + 1, a + 1, b, b + 1]);
        }
    }
    indices
}

impl Mesh {
    pub fn sculpture(style: Sculpture) -> Self {
        if style == Sculpture::Donut {
            return Self::donut();
        }
        const RINGS: usize = 176;
        const SIDES: usize = 24;
        const EPSILON: f64 = 0.0001;
        let tau = std::f64::consts::TAU;
        let mut vertices = Vec::with_capacity((RINGS + 1) * (SIDES + 1));
        for ring in 0..RINGS {
            let u = tau * ring as f64 / RINGS as f64;
            for side in 0..=SIDES {
                let v = if style == Sculpture::Mobius {
                    (side as f64 / SIDES as f64 - 0.5) * 1.08
                } else {
                    tau * (side % SIDES) as f64 / SIDES as f64
                };
                let point = surface(style, u, v);
                let pu = surface(style, u + EPSILON, v);
                let pv = surface(style, u, v + EPSILON);
                let normal = unit(cross(
                    std::array::from_fn(|i| pu[i] - point[i]),
                    std::array::from_fn(|i| pv[i] - point[i]),
                ));
                let winding = if style == Sculpture::Trefoil {
                    -1.0
                } else {
                    1.0
                };
                vertices.push(Vertex {
                    position: point.map(|n| n as f32),
                    normal: normal.map(|n| n as f32 * winding),
                });
            }
        }
        for side in 0..=SIDES {
            // The Möbius seam joins the opposite edge of the strip.
            let mut vertex = vertices[if style == Sculpture::Mobius {
                SIDES - side
            } else {
                side
            }];
            if style == Sculpture::Mobius {
                vertex.normal = vertex.normal.map(|n| -n);
            }
            vertices.push(vertex);
        }
        Self {
            vertices,
            indices: grid_indices(RINGS, SIDES),
        }
    }

    pub fn donut() -> Self {
        const RINGS: usize = 144;
        const SIDES: usize = 32;
        let mut vertices = Vec::with_capacity((RINGS + 1) * (SIDES + 1));
        for ring in 0..=RINGS {
            let (sin_u, cos_u) = (TAU * (ring % RINGS) as f32 / RINGS as f32).sin_cos();
            for side in 0..=SIDES {
                let (sin_v, cos_v) = (TAU * (side % SIDES) as f32 / SIDES as f32).sin_cos();
                let radius = 1.0 + 0.43 * cos_v;
                vertices.push(Vertex {
                    position: [radius * cos_u, radius * sin_u, 0.43 * sin_v],
                    normal: [cos_v * cos_u, cos_v * sin_u, sin_v],
                });
            }
        }
        Self {
            vertices,
            indices: grid_indices(RINGS, SIDES),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(C)]
pub struct Pose {
    pub angles: [f32; 3],
    pub scale: f32,
}

impl Pose {
    pub fn at(seconds: f32, seed: u32, pointer: [f32; 3], audio: [f32; 2]) -> Self {
        let phase = seconds.rem_euclid(LOOP_SECONDS) / LOOP_SECONDS * TAU;
        let drift = phase.sin();
        let variation =
            ((seed.wrapping_mul(2_654_435_761) as f64 / 4_294_967_296.0 - 0.5) * 0.8) as f32;
        let [pointer_x, pointer_y, energy] = pointer;
        let [bass, mid] = audio.map(|band| band.clamp(0.0, 1.0));
        let energy = energy.clamp(0.0, 1.0);
        Self {
            angles: [
                0.48 + 0.22 * drift + (pointer_y.clamp(0.0, 1.0) - 0.5) * energy * 2.85 + bass * 0.28,
                phase - 0.22 + variation + (pointer_x.clamp(0.0, 1.0) - 0.5) * energy * 4.20 + mid * 0.34,
                -0.22 + 0.21 * drift + mid * 0.32,
            ],
            scale: 1.0 + bass * 0.12,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mesh_has_welded_seam_positions_and_valid_indices() {
        let mesh = Mesh::donut();
        assert_eq!(mesh.vertices.len(), 4_785);
        assert_eq!(mesh.indices.len(), 27_648);
        assert_eq!(&mesh.vertices[..33], &mesh.vertices[144 * 33..]);
        for ring in mesh.vertices.chunks_exact(33) {
            assert_eq!(ring[0], ring[32]);
        }
        assert!(mesh
            .indices
            .iter()
            .all(|&i| usize::from(i) < mesh.vertices.len()));
    }

    #[test]
    fn normals_face_out_and_preserve_the_torus_opening() {
        let mesh = Mesh::donut();
        for vertex in &mesh.vertices {
            let [x, y, z] = vertex.position;
            let radial_distance = x.hypot(y);
            assert!(radial_distance >= 0.56999);
            let center = [x / radial_distance, y / radial_distance, 0.0];
            let radial = [x - center[0], y - center[1], z];
            let outward: f32 = vertex.normal.iter().zip(radial).map(|(a, b)| a * b).sum();
            assert!((outward - 0.43).abs() < 0.0001);
        }
    }

    #[test]
    fn trefoil_and_mobius_have_the_expected_seams_and_finite_normals() {
        for style in [Sculpture::Trefoil, Sculpture::Mobius] {
            let mesh = Mesh::sculpture(style);
            assert_eq!(mesh.vertices.len(), 177 * 25);
            assert_eq!(mesh.indices.len(), 176 * 24 * 6);
            for (j, vertex) in mesh.vertices[..25].iter().enumerate() {
                let across = if style == Sculpture::Mobius {
                    24 - j
                } else {
                    j
                };
                assert_eq!(vertex.position, mesh.vertices[176 * 25 + across].position);
            }
            assert!(mesh.vertices.iter().all(|vertex| {
                let length = vertex.normal.iter().map(|n| n * n).sum::<f32>();
                (length - 1.0).abs() < 0.0001
            }));
        }
    }

    #[test]
    fn motion_loops_at_sixteen_scene_seconds_and_responds_to_input() {
        let center = [0.5, 0.5, 0.0];
        let quiet = [0.0; 2];
        let first = Pose::at(0.0, 17, center, quiet);
        assert_eq!(first, Pose::at(16.0, 17, center, quiet));
        assert_ne!(first, Pose::at(4.0, 17, center, quiet));
        let reacted = Pose::at(0.0, 17, [1.0, 0.0, 1.0], [1.0, 1.0]);
        assert!(reacted.angles[0] < first.angles[0]);
        assert!(reacted.angles[1] > first.angles[1]);
        assert_eq!(reacted.scale, 1.12);
    }
}
