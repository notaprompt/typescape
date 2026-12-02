fn main() {
    build_macos_bridges();
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "provider_generate",
                "provider_image",
                "list_image_models",
                "list_ollama_models",
                "check_ollama_model",
                "resize_camera_photo",
                "take_opened_pack",
                "apply_wallpaper",
                "get_wallpaper_preview_size",
                "get_still_wallpaper_size",
                "prepare_still_scene",
                "finish_still_scene",
                "set_still_wallpaper",
                "begin_matching_wallpaper",
                "set_automatic_matching",
                "wallpaper_display",
                "set_matching_wallpaper",
                "get_wallpaper_scene",
                "get_live_wallpaper_status",
                "get_studio_visibility",
                "get_wallpaper_motion",
                "get_wallpaper_pointer",
                "get_pending_web_wallpaper",
                "claim_web_wallpaper",
                "finish_web_wallpaper",
                "start_system_audio",
                "stop_system_audio",
                "set_wallpaper_audio",
                "stop_wallpaper",
            ]),
        ),
    )
    .expect("failed to build Tauri application manifest");
}

fn build_macos_bridges() {
    println!("cargo:rerun-if-changed=native/system_audio.m");
    println!("cargo:rerun-if-changed=native/system_audio_tap.m");
    println!("cargo:rerun-if-changed=native/system_audio_tap.h");
    println!("cargo:rerun-if-changed=native/system_audio_pcm.h");
    println!("cargo:rerun-if-changed=native/wallpaper_window.m");
    println!("cargo:rerun-if-changed=native/wallpaper_window.h");
    println!("cargo:rerun-if-changed=native/wallpaper_power.m");
    println!("cargo:rerun-if-changed=native/wallpaper_power.h");
    println!("cargo:rerun-if-changed=native/still_wallpaper.m");
    println!("cargo:rerun-if-changed=native/photo_import.m");
    println!("cargo:rerun-if-changed=native/playback_menu.m");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    let target = std::env::var("CARGO_CFG_TARGET_ARCH").expect("missing target architecture");
    let arch = match target.as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        _ => panic!("Typescape supports arm64 and x86_64 macOS builds"),
    };
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").expect("missing build output"));
    let archive = out.join("libtypescape_native.a");
    let sdk = std::process::Command::new("xcrun")
        .args(["--sdk", "macosx", "--show-sdk-path"])
        .output().expect("Install Xcode Command Line Tools to build Typescape");
    assert!(sdk.status.success(), "Could not locate the macOS SDK");
    let sdk = String::from_utf8(sdk.stdout).expect("invalid macOS SDK path");
    let mut objects = Vec::new();
    for name in ["system_audio", "system_audio_tap", "wallpaper_window", "wallpaper_power", "still_wallpaper", "photo_import", "playback_menu"] {
        let object = out.join(format!("{name}.o"));
        let status = std::process::Command::new("xcrun")
            .args(["--sdk", "macosx", "clang", "-arch", arch, "-isysroot", sdk.trim(),
                "-mmacosx-version-min=13.0", "-fobjc-arc", "-fblocks", "-O2",
                "-Wall", "-Wextra", "-Wno-unused-parameter", "-c"])
            .arg(format!("native/{name}.m")).arg("-o").arg(&object)
            .status().expect("Could not start the macOS bridge compiler");
        assert!(status.success(), "Could not compile {name}");
        objects.push(object);
    }
    let status = std::process::Command::new("xcrun")
        .args(["ar", "rcs"]).arg(&archive).args(&objects)
        .status().expect("Could not archive the macOS bridges");
    assert!(status.success(), "macOS bridge archive failed");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=typescape_native");
    // Rust suppresses Clang's default libraries. The Objective-C availability
    // checks need the macOS compiler runtime selected by the same toolchain.
    let runtime = std::process::Command::new("xcrun")
        .args(["--sdk", "macosx", "clang", "-arch", arch, "--print-file-name=libclang_rt.osx.a"])
        .output().expect("Could not locate the macOS compiler runtime");
    assert!(runtime.status.success(), "Could not locate the macOS compiler runtime");
    let runtime = String::from_utf8(runtime.stdout).expect("invalid macOS compiler runtime path");
    let runtime = std::path::Path::new(runtime.trim());
    assert!(runtime.is_file(), "Missing macOS compiler runtime: {}", runtime.display());
    println!("cargo:rustc-link-search=native={}", runtime.parent().unwrap().display());
    println!("cargo:rustc-link-lib=static=clang_rt.osx");
    for framework in ["AppKit", "Foundation", "ScreenCaptureKit", "CoreAudio", "CoreMedia", "CoreGraphics", "ImageIO", "AudioToolbox"] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
    println!("cargo:rustc-link-lib=dylib=objc");
}
