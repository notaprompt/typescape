#[path = "../../src/native_donut.rs"]
#[allow(dead_code)]
mod donut;

use std::{env, fs, io, path::PathBuf};

fn main() -> io::Result<()> {
    let resources = PathBuf::from(env::args_os().nth(1).expect("expected resources directory"));
    for style in [
        donut::Sculpture::Donut,
        donut::Sculpture::Trefoil,
        donut::Sculpture::Mobius,
    ] {
        write_mesh(&resources, style)?;
    }
    Ok(())
}

fn write_mesh(resources: &std::path::Path, style: donut::Sculpture) -> io::Result<()> {
    let mesh = donut::Mesh::sculpture(style);
    let vertices: Vec<u8> = mesh
        .vertices
        .iter()
        .flat_map(|v| v.position.into_iter().chain(v.normal))
        .flat_map(f32::to_le_bytes)
        .collect();
    let indices: Vec<u8> = mesh.indices.iter().flat_map(|i| i.to_le_bytes()).collect();
    fs::write(
        resources.join(format!("{}.vertices", style.name())),
        vertices,
    )?;
    fs::write(resources.join(format!("{}.indices", style.name())), indices)?;
    Ok(())
}
