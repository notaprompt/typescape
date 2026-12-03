use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{atomic::{AtomicBool, Ordering}, mpsc::SyncSender, Arc, Mutex},
    time::{Duration, Instant},
};

const MAX_SETTINGS_BYTES: usize = 16_384;
const MAX_PHOTO_DATA_BYTES: usize = 4_000_000;
const HELPER_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Default)]
pub struct MetalPlayer(Mutex<Option<StartedPlayer>>);

struct RunningPlayer {
    child: Child,
    audio: Option<SyncSender<[f64; 5]>>,
}

impl Drop for RunningPlayer {
    fn drop(&mut self) {
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

pub fn supports(scene: &Value) -> bool {
    if scene["kind"] == "image" {
        let simple_photo = matches!(scene["animation"].as_str(), Some("still" | "drift" | "breathe"));
        let supported_motion = match scene["artMotion"].as_str() {
            None | Some("none") => true,
            Some("courtyard-cat") => {
                // WebKit keeps grain and eye glow above the cat. Leave that
                // compositing order intact for edits that introduce either.
                let painted_effects = scene["renderMode"] == "painted" && (scene["grain"].as_f64() != Some(0.0)
                    || scene["eyePoints"].as_array().is_some_and(|points| !points.is_empty()));
                simple_photo && !painted_effects
            }
            Some("torii-flurry") => simple_photo,
            Some("reef-pulse") => simple_photo && supports_reef_look(scene),
            Some("delay-line") => simple_photo && scene["renderMode"] == "painted"
                && scene["palette"] == "original" && scene["grain"].as_f64() == Some(0.0)
                && scene["atmosphere"] == "none"
                && !scene["eyePoints"].as_array().is_some_and(|points| !points.is_empty())
                && !scene["frames"].as_array().is_some_and(|frames| !frames.is_empty()),
            Some("atlas-spiral") => simple_photo && matches!(scene["renderMode"].as_str(), Some("painted" | "dither")),
            Some(_) => false,
        };
        return matches!(scene["renderMode"].as_str(), Some("dither" | "painted" | "ascii" | "creature"))
            && supported_motion
            && !matches!(scene["vegetationWind"].as_str(), Some("ambient" | "pointer"))
            && scene["butterflyPass"] != true
            && !(scene["renderMode"] == "creature" && scene["charset"] == "dots")
            && scene["interaction"] == "ambient"
            && matches!(scene["atmosphere"].as_str(), Some("none" | "snow" | "embers" | "glitter"))
            && (matches!(scene["animation"].as_str(), Some("still" | "drift" | "breathe" | "growl"))
                || scene["animation"] == "wingbeat" && scene["wingRig"] == "luna")
            && supports_photo_assets(scene);
    }
    let style = scene["fieldStyle"].as_str();
    let mode = scene["renderMode"].as_str();
    let supported_field = match style {
        Some("ribbon" | "vortex" | "contour" | "ripple" | "wake") => mode == Some("ascii"),
        Some("donut" | "knot" | "mobius") => matches!(mode, Some("ascii" | "dither")),
        _ => false,
    };
    scene["kind"] == "field"
        && supported_field
        && matches!(
            scene["interaction"].as_str(),
            Some("ambient" | "pointer" | "music")
        )
        && scene["atmosphere"] == "none"
        && matches!(
            scene["animation"].as_str(),
            Some("still" | "drift" | "breathe")
        )
}

// Edited looks and still exports keep their renderer. Only these bundled
// moving originals can be presented directly by the macOS video layer.
pub fn film_asset(scene: &Value) -> Option<&'static str> {
    if scene["kind"] != "image" || scene["renderMode"] != "painted" || scene["palette"] != "original"
        || scene["blackAndWhite"] == true
        || matches!(scene["vegetationWind"].as_str(), Some("ambient" | "pointer"))
        || scene["butterflyPass"] == true
        || scene["grain"].as_f64() != Some(0.0) || scene["atmosphere"] != "none"
        || scene["interaction"] != "ambient" || !matches!(scene["animation"].as_str(), Some("drift" | "breathe"))
        || !scene["speed"].as_f64().is_some_and(|rate| rate > 0.0 && rate <= 2.0) {
        return None;
    }
    let path = match scene["artMotion"].as_str()? {
        "hollow-current" => "art/hollow-current.mp4",
        "last-service" => "art/last-service.mp4",
        "argent-reach" => "art/argent-reach.mp4",
        "herbarium" => "art/herbarium.mp4",
        _ => return None,
    };
    supports_photo_assets(scene).then_some(path)
}

fn supports_reef_look(scene: &Value) -> bool {
    use sha2::{Digest, Sha256};
    // The curl hinges and light tracks are registered to this exact bundled image.
    const REEF_DATA_URL_HASH: &str = "6b401368ee336718579023e4fbcce99a83ddff054fe8147dfda273b0fbcb897d";
    let stock_look = match scene["renderMode"].as_str() {
        Some("painted") => scene["palette"] == "original" && scene["grain"].as_f64() == Some(0.0),
        Some("dither") => scene["palette"] == "ice",
        _ => false,
    };
    stock_look && scene["atmosphere"] == "none"
        && !scene["eyePoints"].as_array().is_some_and(|points| !points.is_empty())
        && !scene["frames"].as_array().is_some_and(|frames| !frames.is_empty())
        && scene["image"].as_str().is_some_and(|source| source.len() == 275_327 &&
            format!("{:x}", Sha256::digest(source.as_bytes())) == REEF_DATA_URL_HASH)
}

fn supports_photo_assets(scene: &Value) -> bool {
    let Some(image) = scene["image"].as_str() else { return false };
    let valid_asset = |source: &str| {
        source.len() <= MAX_PHOTO_DATA_BYTES && super::image_base64(source).is_ok()
    };
    if scene["animation"] != "growl" {
        return valid_asset(image);
    }
    let Some([snarl, growl]) = scene["frames"].as_array().map(Vec::as_slice) else { return false };
    let (Some(snarl), Some(growl)) = (snarl.as_str(), growl.as_str()) else { return false };
    let sources = [image, snarl, growl];
    sources.iter().map(|source| source.len()).sum::<usize>() <= MAX_PHOTO_DATA_BYTES
        && sources.into_iter().all(valid_asset)
}

#[derive(serde::Serialize)]
struct PhotoInput<'a> {
    image: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    frames: Option<&'a Value>,
    #[serde(flatten)]
    settings: Value,
}

fn photo_input(scene: &Value) -> Option<PhotoInput<'_>> {
    let image = scene["image"].as_str()?;
    let frames = (scene["animation"] == "growl").then(|| &scene["frames"]);
    let mut settings = json!({
        "renderMode": scene["renderMode"].as_str()?,
        "animation": scene["animation"].as_str()?,
        "palette": if scene["blackAndWhite"] == true { "mono" } else { scene["palette"].as_str()? },
        "density": scene["density"].as_number()?,
        "speed": scene["speed"].as_number()?,
        "atmosphere": scene["atmosphere"].as_str().unwrap_or("none"),
        "seed": scene["seed"].as_u64().unwrap_or(17).min(999_999),
        "preserveAccent": scene["blackAndWhite"] != true && scene["preserveAccent"].as_bool().unwrap_or(true),
    });
    if scene["animation"] == "wingbeat" && scene["wingRig"] == "luna" {
        settings["wingRig"] = json!("luna");
    }
    if let Some(motion @ ("courtyard-cat" | "atlas-spiral" | "torii-flurry" | "reef-pulse" | "delay-line")) = scene["artMotion"].as_str() {
        settings["artMotion"] = json!(motion);
    }
    if let Some([x, y, zoom]) = scene["framing"].as_array().map(Vec::as_slice) {
        if let (Some(x), Some(y), Some(zoom)) = (x.as_f64(), y.as_f64(), zoom.as_f64()) {
            settings["framing"] = json!([x.clamp(0.0, 1.0), y.clamp(0.0, 1.0), zoom.clamp(1.0, 2.5)]);
        }
    }
    if scene["renderMode"] == "painted" {
        let eyes = scene["eyePoints"].as_array()
            .filter(|_| !scene["frames"].as_array().is_some_and(|frames| !frames.is_empty()))
            .into_iter().flatten().take(12)
            .filter(|eye| eye.as_array().is_some_and(|pair| {
                pair.len() == 2 && pair.iter().all(|n| n.as_f64().is_some_and(|n| (0.0..=1.0).contains(&n)))
            })).cloned().collect::<Vec<_>>();
        settings["eyePoints"] = json!(eyes);
        settings["grain"] = json!(scene["grain"].as_f64().unwrap_or(0.25));
        settings["glow"] = json!(scene["glow"].as_f64().unwrap_or(0.35));
    } else if matches!(scene["renderMode"].as_str(), Some("ascii" | "creature")) {
        settings["charset"] = json!(if scene["renderMode"] == "creature" && scene["charset"] == "braille" {
            "braille"
        } else {
            "mixed"
        });
        settings["glow"] = json!(scene["glow"].as_f64().unwrap_or(0.35));
    }
    Some(PhotoInput { image, frames, settings })
}

fn helper_path() -> Option<PathBuf> {
    let executable = std::env::current_exe().ok()?;
    Some(executable.parent()?.parent()?
        .join("Helpers/Typescape Metal Donut.app/Contents/MacOS/TypescapeMetalDonut"))
}

fn scene_input(scene: &Value) -> Option<(bool, Vec<u8>)> {
    if !supports(scene) {
        return None;
    }
    let photo = scene["kind"] == "image";
    let serialized = if photo {
        let input = photo_input(scene)?;
        let frame_bytes = input.frames.and_then(Value::as_array).into_iter().flatten()
            .filter_map(Value::as_str).map(str::len).sum::<usize>();
        // The validated data URLs need no JSON escapes. Size the pipe packet
        // once, using the same bytes the caller already owns.
        let mut bytes = Vec::with_capacity(input.image.len() + frame_bytes + MAX_SETTINGS_BYTES);
        serde_json::to_writer(&mut bytes, &input).ok()?;
        bytes
    } else {
        serde_json::to_vec(scene).ok()?
    };
    let limit = MAX_SETTINGS_BYTES + if photo { MAX_PHOTO_DATA_BYTES } else { 0 };
    if serialized.len() > limit {
        return None;
    }
    Some((photo, serialized))
}

pub fn render_still_scene(scene: &Value, [width, height]: [u32; 2], phase: f64, growl_offset: f64, backing_scale: f64) -> Option<Vec<u8>> {
    let (photo, serialized) = scene_input(scene)?;
    let mut command = Command::new(helper_path()?);
    command.arg("--studio").arg("--snapshot")
        .args([width.to_string(), height.to_string(), phase.to_string()]);
    if photo {
        command.arg("--photo").arg("--growl-offset").arg(growl_offset.to_string());
        if backing_scale != 1.0 {
            command.arg("--backing-scale").arg(backing_scale.to_string());
        }
    }
    let mut player = RunningPlayer {
        child: command
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
            .spawn().ok()?,
        audio: None,
    };
    let mut input = player.child.stdin.take()?;
    let output = player.child.stdout.take()?;
    let (send, reply) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        if input.write_all(&serialized).and_then(|_| input.write_all(b"\n")).is_err() { return; }
        drop(input);
        let mut png = Vec::new();
        let limit = super::still_wallpaper::MAX_PNG_BYTES;
        if output.take(limit as u64 + 1).read_to_end(&mut png).is_ok() && png.len() <= limit {
            let _ = send.send(png);
        }
    });
    // The guard terminates a timed-out helper, releasing its GPU surface
    // and unblocking the pipe reader even when no PNG was produced.
    reply.recv_timeout(HELPER_TIMEOUT).ok()
}

impl MetalPlayer {
    pub fn start(app: &tauri::AppHandle, scene: &Value, on_music_change: fn(), on_exit: impl FnOnce(Arc<()>) + Send + 'static) -> Option<StartedPlayer> {
        let mut command = Command::new(helper_path()?);
        command.arg("--studio");
        #[cfg(target_os = "macos")]
        if unsafe { super::typescape_prefers_builtin_display() } {
            command.arg("--built-in-display");
        }
        let serialized = if let Some(path) = film_asset(scene) {
            let bytes = app.asset_resolver().get(path.to_owned())?.bytes;
            if bytes.len() > 42 * 1024 * 1024 || bytes.get(4..8)? != b"ftyp" { return None; }
            let framing = serde_json::from_value::<[f64; 3]>(scene["framing"].clone()).unwrap_or([0.5, 0.5, 1.0]);
            command.arg("--film").arg(bytes.len().to_string()).arg(scene["speed"].as_f64()?.to_string())
                .args(framing.map(|value| value.to_string()));
            bytes
        } else {
            let (photo, bytes) = scene_input(scene)?;
            if photo { command.arg("--photo"); }
            bytes
        };
        let mut player = RunningPlayer {
            child: command
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .ok()?,
            audio: None,
        };

        let mut input = player.child.stdin.take()?;
        let output = player.child.stdout.take()?;
        let (wrote, writer) = std::sync::mpsc::sync_channel(1);
        // A photo can exceed the pipe capacity. Keep the deadline active even
        // if the child stalls before it consumes the scene.
        let deadline = Instant::now() + HELPER_TIMEOUT;
        std::thread::spawn(move || {
            if input.write_all(&serialized).and_then(|_| input.write_all(b"\n")).is_ok() {
                let _ = wrote.send(input);
            }
        });
        let (send, reply) = std::sync::mpsc::sync_channel(1);
        let identity = Arc::new(());
        let watched = Arc::clone(&identity);
        let music = Arc::new(AtomicBool::new(false));
        let observed_music = Arc::clone(&music);
        std::thread::spawn(move || {
            let mut output = BufReader::new(output);
            let mut line = String::new();
            let ready = output.read_line(&mut line).is_ok() && line.trim_end() == "ready";
            if send.send(ready).is_ok() && ready {
                // After readiness the same pipe stays open until the helper
                // exits. The reader sleeps in the OS between messages.
                for line in output.lines().map_while(Result::ok) {
                    let needed = match line.as_str() {
                        "music on" => true,
                        "music off" => false,
                        _ => continue,
                    };
                    if observed_music.swap(needed, Ordering::Relaxed) != needed { on_music_change(); }
                }
                on_exit(watched);
            }
        });
        if reply.recv_timeout(deadline.saturating_duration_since(Instant::now())) != Ok(true) {
            return None;
        }
        let mut input = writer.recv_timeout(deadline.saturating_duration_since(Instant::now())).ok()?;
        if scene["interaction"] == "music" {
            let (send, pending) = std::sync::mpsc::sync_channel(1);
            std::thread::spawn(move || {
                for levels in pending {
                    if serde_json::to_writer(&mut input, &levels).is_err()
                        || input.write_all(b"\n").is_err()
                    {
                        break;
                    }
                }
            });
            player.audio = Some(send);
        } else {
            player.child.stdin = Some(input);
        }
        Some(StartedPlayer { player, identity, music })
    }

    pub fn replace(&self, player: StartedPlayer) {
        *self.0.lock().unwrap_or_else(|error| error.into_inner()) = Some(player);
    }

    pub fn stop(&self) {
        self.0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take();
    }

    pub fn send_audio(&self, levels: [f64; 5]) {
        if let Ok(current) = self.0.try_lock() {
            if let Some(sender) = current.as_ref().and_then(|started| started.player.audio.as_ref()) {
                // The capture and studio threads never wait for the player.
                let _ = sender.try_send(levels);
            }
        }
    }

    pub fn is_running(&self) -> bool {
        self.0.lock().unwrap_or_else(|error| error.into_inner())
            .as_mut().is_some_and(|started| matches!(started.player.child.try_wait(), Ok(None)))
    }

    pub fn needs_music(&self) -> bool {
        self.0.lock().unwrap_or_else(|error| error.into_inner())
            .as_ref().is_some_and(|started| started.music.load(Ordering::Relaxed))
    }

    pub fn remove_exited(&self, identity: &Arc<()>) -> bool {
        let mut current = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if current.as_ref().is_some_and(|started| Arc::ptr_eq(&started.identity, identity)) {
            current.take();
            true
        } else {
            false
        }
    }
}

pub struct StartedPlayer {
    player: RunningPlayer,
    identity: Arc<()>,
    music: Arc<AtomicBool>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn photo_payload(scene: &Value) -> Option<Value> {
        let (photo, bytes) = scene_input(scene)?;
        assert!(photo);
        serde_json::from_slice(&bytes).ok()
    }

    #[test]
    fn original_moving_films_can_play_without_a_wallpaper_webview() {
        let scene = json!({
            "kind":"image", "artMotion":"herbarium", "renderMode":"painted", "animation":"breathe",
            "palette":"original", "grain":0, "atmosphere":"none", "interaction":"ambient",
            "speed":0.75, "framing":[0.8, 0.2, 1.4], "image":"data:image/webp;base64,AAAA"
        });
        for (id, asset) in [("herbarium", "art/herbarium.mp4"), ("argent-reach", "art/argent-reach.mp4"),
                            ("hollow-current", "art/hollow-current.mp4"), ("last-service", "art/last-service.mp4")] {
            let mut film = scene.clone();
            film["artMotion"] = json!(id);
            assert_eq!(film_asset(&film), Some(asset));
            assert!(scene_input(&film).is_none(), "still export keeps its existing render path");
        }
        for (key, value) in [("renderMode",json!("dither")), ("speed",json!(0)), ("speed",json!(3)),
            ("palette",json!("ice")), ("grain",json!(0.2)), ("atmosphere",json!("snow")),
            ("animation",json!("still")), ("interaction",json!("music")), ("artMotion",json!("user.mp4"))] {
            let mut edited = scene.clone();
            edited[key] = value;
            assert_eq!(film_asset(&edited), None, "{key}");
        }
    }

    #[test]
    fn ascii_fields_route_to_metal_with_their_supported_controls() {
        let mut scene = json!({
            "kind": "field", "fieldStyle": "ribbon", "renderMode": "ascii", "interaction": "pointer",
            "animation": "drift", "palette": "ice", "density": 220, "speed": 0.6,
            "atmosphere": "none", "glow": 0.35, "seed": 17,
        });
        for style in ["ribbon", "vortex", "contour", "ripple", "wake"] {
            scene["fieldStyle"] = json!(style);
            for interaction in ["ambient", "pointer", "music"] {
                scene["interaction"] = json!(interaction);
                assert!(supports(&scene), "{style} with {interaction}");
            }
        }
        for (key, value) in [
            ("fieldStyle", "unknown"), ("renderMode", "dither"),
            ("atmosphere", "snow"), ("animation", "growl"),
        ] {
            let mut fallback = scene.clone();
            fallback[key] = json!(value);
            assert!(!supports(&fallback), "{key}: {value}");
        }
    }

    #[test]
    fn routes_bounded_photo_dither_and_sends_only_the_static_source() {
        let scene = json!({
            "kind": "image", "renderMode": "dither", "interaction": "ambient", "atmosphere": "none",
            "animation": "breathe", "palette": "original", "density": 280, "speed": 0.6,
            "preserveAccent": true, "image": "data:image/png;base64,AAAA", "frames": ["unused", "unused"],
        });
        assert!(supports(&scene));
        let input = photo_payload(&scene).unwrap();
        assert_eq!(input["image"], scene["image"]);
        assert_eq!(input["density"], 280);
        assert!(input.get("frames").is_none());
        for atmosphere in ["none", "snow", "embers", "glitter"] {
            let mut accented = scene.clone();
            accented["atmosphere"] = json!(atmosphere);
            accented["seed"] = json!(120);
            assert!(supports(&accented), "{atmosphere}");
            let input = photo_payload(&accented).unwrap();
            assert_eq!(input["atmosphere"], atmosphere);
            assert_eq!(input["seed"], 120);
        }
        for (key, value) in [
            ("image", "https://example.com/photo.jpg"), ("image", "data:image/png;base64,howdy!"),
            ("atmosphere", "fog"), ("animation", "growl"), ("renderMode", "unsupported"),
            ("interaction", "music"), ("vegetationWind", "ambient"), ("vegetationWind", "pointer"),
            ("artMotion", "lantern-light"), ("artMotion", "reef-pulse"),
            ("artMotion", "sky-stair"), ("artMotion", "card-glint"), ("artMotion", "vinyl-reflection"),
            ("artMotion", "vinyl-collar"),
        ] {
            let mut unsupported = scene.clone();
            unsupported[key] = json!(value);
            assert!(!supports(&unsupported), "{key}: {value}");
        }
    }

    #[test]
    fn monochrome_filter_keeps_the_editable_photo_palette() {
        let mut scene = json!({"kind":"image", "image":"data:image/jpeg;base64,AAAA", "palette":"original",
            "renderMode":"dither", "animation":"still", "speed":0.0, "density":220,
            "interaction":"ambient", "atmosphere":"none", "preserveAccent":true, "blackAndWhite":true});
        let gray = photo_payload(&scene).unwrap();
        assert_eq!(gray["palette"], "mono");
        assert_eq!(gray["preserveAccent"], false);
        assert_eq!(scene["palette"], "original");
        scene["blackAndWhite"] = json!(false);
        let color = photo_payload(&scene).unwrap();
        assert_eq!(color["palette"], "original");
        assert_eq!(color["preserveAccent"], true);
    }

    #[test]
    fn courtyard_cat_uses_native_photo_playback_with_its_crop() {
        let mut scene = json!({
            "kind": "image", "renderMode": "painted", "interaction": "ambient", "atmosphere": "none",
            "animation": "breathe", "palette": "original", "density": 140, "speed": 1,
            "image": "data:image/webp;base64,AAAA", "artMotion": "courtyard-cat", "framing": [0.8, 0.5, 1], "grain": 0,
        });
        let input = photo_payload(&scene).expect("Cypress Court should reach the native photo renderer");
        assert_eq!(input["artMotion"], "courtyard-cat");
        assert_eq!(input["framing"], json!([0.8, 0.5, 1.0]));
        scene["grain"] = json!(0.25);
        assert!(!supports(&scene));
        scene["renderMode"] = json!("dither");
        assert!(supports(&scene));
        scene["animation"] = json!("wingbeat");
        scene["wingRig"] = json!("luna");
        assert!(!supports(&scene));
    }

    #[test]
    fn delay_line_routes_only_its_painted_ambient_look_and_preserves_framing() {
        let mut scene = json!({
            "kind":"image", "renderMode":"painted", "interaction":"ambient", "atmosphere":"none",
            "animation":"breathe", "palette":"original", "artMotion":"delay-line", "grain":0,
            "image":"data:image/webp;base64,AAAA", "framing":[0.85,0.25,1.75], "speed":0.6,
            "density":220, "title":"My receiver"
        });
        for (animation, speed) in [("still", 1.0), ("breathe", 0.0), ("drift", 0.6), ("breathe", 2.0)] {
            scene["animation"] = json!(animation);
            scene["speed"] = json!(speed);
            let input = photo_payload(&scene).expect("Painted Delay Line should reach Metal");
            for key in ["artMotion", "image", "framing", "animation", "speed"] {
                assert_eq!(input[key], scene[key], "{key}");
            }
        }
        for (key, value) in [
            ("palette", json!("amber")), ("renderMode", json!("dither")), ("renderMode", json!("creature")),
            ("grain", json!(0.2)), ("atmosphere", json!("snow")), ("interaction", json!("pointer")),
            ("eyePoints", json!([[0.4, 0.6]])), ("frames", json!(["alternate"])), ("animation", json!("growl")),
        ] {
            let mut edited = scene.clone();
            edited[key] = value;
            assert!(scene_input(&edited).is_none(), "{key} should keep the WebKit treatment");
        }
    }

    #[test]
    fn reef_only_routes_its_registered_plate_and_matched_looks() {
        use base64::Engine;
        let bytes = include_bytes!("../../dist/art/lantern-reef.webp");
        let source = format!("data:image/webp;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes));
        let mut scene = json!({
            "kind":"image", "renderMode":"painted", "artMotion":"reef-pulse", "animation":"breathe",
            "palette":"original", "grain":0, "glow":0, "atmosphere":"none", "interaction":"ambient",
            "image":source, "density":220, "speed":0.6, "framing":[0.8,0.2,1.4]
        });
        let input = photo_payload(&scene).expect("the registered Painted Reef should use Metal");
        assert_eq!(input["artMotion"], "reef-pulse");
        assert_eq!(input["speed"], 0.6);
        assert_eq!(input["framing"], scene["framing"]);
        for (key, value) in [("palette",json!("mint")), ("grain",json!(0.2)), ("atmosphere",json!("snow")),
                             ("eyePoints",json!([[0.4,0.6]])), ("frames",json!(["unused"])),
                             ("image",json!("data:image/png;base64,AAAA")), ("renderMode",json!("creature"))] {
            let mut edited = scene.clone();
            edited[key] = value;
            assert!(!supports(&edited), "{key}");
        }
        scene["renderMode"] = json!("dither");
        scene["palette"] = json!("ice");
        for animation in ["still","drift","breathe"] {
            scene["animation"] = json!(animation);
            assert!(supports(&scene));
        }
        scene["artMotion"] = Value::Null;
        assert!(photo_payload(&scene).unwrap().get("artMotion").is_none());
    }

    #[test]
    fn tide_atlas_preserves_the_spiral_and_crop_in_native_photo_modes() {
        let mut scene = json!({
            "kind": "image", "renderMode": "painted", "interaction": "ambient", "atmosphere": "none",
            "animation": "breathe", "palette": "original", "density": 140, "speed": 0.8,
            "image": "data:image/webp;base64,AAAA", "artMotion": "atlas-spiral", "framing": [1, 0.5, 1], "grain": 0,
        });
        let input = photo_payload(&scene).expect("Tide Atlas should reach the native photo renderer");
        assert_eq!(input["artMotion"], "atlas-spiral");
        assert_eq!(input["framing"], json!([1.0, 0.5, 1.0]));
        scene["grain"] = json!(0.25);
        assert!(supports(&scene));
        scene["renderMode"] = json!("dither");
        assert!(supports(&scene));
        scene["renderMode"] = json!("creature");
        scene["charset"] = json!("dots");
        assert!(!supports(&scene));
        scene["renderMode"] = json!("painted");
        scene["animation"] = json!("wingbeat");
        scene["wingRig"] = json!("luna");
        assert!(!supports(&scene));
    }

    #[test]
    fn photo_wingbeat_requires_its_rig_and_one_source() {
        let mut scene = json!({
            "kind": "image", "renderMode": "painted", "interaction": "ambient", "atmosphere": "none",
            "animation": "wingbeat", "palette": "original", "density": 140, "speed": 1,
            "image": "data:image/webp;base64,AAAA", "frames": ["unused", "unused"],
        });
        assert!(!supports(&scene));
        scene["wingRig"] = json!("luna");
        assert!(supports(&scene));
        let input = photo_payload(&scene).unwrap();
        assert_eq!(input["wingRig"], "luna");
        assert_eq!(input["image"], scene["image"]);
        assert!(input.get("frames").is_none());
    }

    #[test]
    fn photo_framing_crosses_the_player_bridge_with_bounded_values() {
        let mut scene = json!({
            "kind": "image", "renderMode": "dither", "animation": "still", "palette": "mono",
            "density": 220, "speed": 0, "image": "data:image/webp;base64,AAAA",
            "interaction": "ambient", "atmosphere": "none",
            "framing": [-2, 0.82, 3],
        });
        assert_eq!(photo_payload(&scene).unwrap()["framing"], json!([0.0, 0.82, 2.5]));
        scene["framing"] = json!([1, "center", 2]);
        assert!(photo_payload(&scene).unwrap().get("framing").is_none());
    }

    #[test]
    fn growl_requires_two_valid_expression_frames_within_the_combined_budget() {
        let asset = "data:image/png;base64,AAAA";
        let mut scene = json!({
            "kind": "image", "renderMode": "creature", "interaction": "ambient", "atmosphere": "snow",
            "animation": "growl", "palette": "original", "density": 220, "speed": 1,
            "image": asset, "frames": [asset, asset],
        });
        assert!(supports(&scene));
        assert_eq!(photo_payload(&scene).unwrap()["frames"], json!([asset, asset]));
        for frames in [json!([asset]), json!([asset, asset, asset]), json!([asset, "https://example.com/cel.png"])] {
            scene["frames"] = frames;
            assert!(!supports(&scene));
        }
        let over_budget = format!("data:image/png;base64,{}", "A".repeat(2_000_000));
        scene["frames"] = json!([over_budget, over_budget]);
        assert!(!supports(&scene));
    }

    #[test]
    fn routes_photo_glyph_modes_and_preserves_character_controls() {
        let mut scene = json!({
            "kind": "image", "renderMode": "creature", "interaction": "ambient", "atmosphere": "none",
            "animation": "breathe", "palette": "ice", "density": 215, "speed": 0.4,
            "image": "data:image/webp;base64,AAAA", "charset": "braille", "seed": 367, "glow": 0.19,
        });
        assert!(supports(&scene));
        let input = photo_payload(&scene).unwrap();
        assert_eq!(input["charset"], "braille");
        assert_eq!(input["seed"], 367);
        assert_eq!(input["glow"], 0.19);
        scene["charset"] = json!("dots");
        assert!(!supports(&scene));
        scene["renderMode"] = json!("ascii");
        assert!(supports(&scene));
        assert_eq!(photo_payload(&scene).unwrap()["charset"], "mixed");
        scene["animation"] = json!("growl");
        assert!(!supports(&scene));
    }

    #[test]
    fn projects_painted_photo_controls_and_omits_deferred_expression_glow() {
        let mut scene = json!({
            "kind": "image", "renderMode": "painted", "interaction": "ambient", "atmosphere": "none",
            "animation": "drift", "palette": "mint", "density": 110, "speed": 0.6,
            "image": "data:image/webp;base64,AAAA", "grain": 0.8, "glow": 0.7,
            "eyePoints": [[0.4, 0.5], [1.1, 0.4], [0.6, 0.5], [0.5]],
        });
        assert!(supports(&scene));
        let input = photo_payload(&scene).unwrap();
        assert_eq!(input["renderMode"], "painted");
        assert_eq!(input["grain"], 0.8);
        assert_eq!(input["glow"], 0.7);
        assert_eq!(input["eyePoints"], json!([[0.4, 0.5], [0.6, 0.5]]));
        scene["frames"] = json!(["extra", "expression"]);
        assert_eq!(photo_payload(&scene).unwrap()["eyePoints"], json!([]));
        scene["animation"] = json!("growl");
        assert!(!supports(&scene));
    }

    #[test]
    fn metal_only_handles_scenes_the_native_renderer_can_reproduce() {
        let scene = json!({
            "kind": "field", "fieldStyle": "donut", "renderMode": "ascii",
            "interaction": "ambient", "atmosphere": "none", "animation": "drift"
        });
        assert!(supports(&scene));
        let mut pointer = scene.clone();
        pointer["interaction"] = json!("pointer");
        assert!(supports(&pointer));
        let mut music = scene.clone();
        music["interaction"] = json!("music");
        assert!(supports(&music));
        let mut dither = scene.clone();
        dither["renderMode"] = json!("dither");
        assert!(supports(&dither));
        for style in ["knot", "mobius"] {
            let mut sculpture = dither.clone();
            sculpture["fieldStyle"] = json!(style);
            assert!(supports(&sculpture));
        }
        for (key, alternate) in [
            ("renderMode", "painted"),
            ("kind", "coast"),
            ("atmosphere", "snow"),
        ] {
            let mut other = scene.clone();
            other[key] = json!(alternate);
            assert!(!supports(&other));
        }
    }
}
