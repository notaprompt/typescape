use tauri::{AppHandle, WebviewWindow};

#[cfg(any(target_os = "macos", test))]
use sha2::{Digest, Sha256};
#[cfg(any(target_os = "macos", test))]
use std::{fs, io::{self, Read, Write}, path::{Path, PathBuf}};

#[cfg(any(target_os = "macos", test))]
const MAX_PIXELS: u64 = 24_000_000;
#[cfg(any(target_os = "macos", test))]
const MAX_EDGE: u32 = 7680;
#[cfg(any(target_os = "macos", test))]
pub(super) const MAX_PNG_BYTES: usize = 96 * 1024 * 1024;

#[cfg(target_os = "macos")]
#[derive(Default)]
pub(super) struct StillRenders {
    rendering: tauri::async_runtime::Mutex<()>,
    prepared: std::sync::Mutex<PreparedStills>,
}

#[cfg(any(target_os = "macos", test))]
struct StillImage {
    size: [u32; 2],
    png: Vec<u8>,
}

#[cfg(any(target_os = "macos", test))]
#[derive(Default)]
struct PreparedStills {
    next_id: u32,
    image: Option<(u32, StillImage)>,
}

#[cfg(any(target_os = "macos", test))]
impl PreparedStills {
    fn stage(&mut self, image: StillImage) -> u32 {
        self.next_id = self.next_id.wrapping_add(1);
        self.image = Some((self.next_id, image));
        self.next_id
    }

    fn take(&mut self, id: u32) -> Option<StillImage> {
        if self.image.as_ref().is_some_and(|(pending_id, _)| *pending_id == id) {
            return self.image.take().map(|(_, image)| image);
        }
        None
    }
}

#[cfg(target_os = "macos")]
impl StillRenders {
    fn prepared(&self) -> Result<std::sync::MutexGuard<'_, PreparedStills>, String> {
        self.prepared.lock().map_err(|_| "Could not access the prepared still wallpaper.".into())
    }
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn capture_size(width: u32, height: u32) -> Option<[u32; 2]> {
    if width == 0 || height == 0 { return None; }
    let area = u64::from(width) * u64::from(height);
    if area <= MAX_PIXELS && width.max(height) <= MAX_EDGE {
        return Some([width, height]);
    }
    let scale = (MAX_PIXELS as f64 / area as f64).sqrt().min(f64::from(MAX_EDGE) / f64::from(width.max(height)));
    Some([width, height].map(|side| (f64::from(side) * scale).floor().max(1.0) as u32))
}

#[cfg(any(target_os = "macos", test))]
fn png_size(bytes: &[u8]) -> Result<[u32; 2], String> {
    const PNG_IHDR: &[u8] = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR";
    if bytes.len() < 33 || bytes.len() > MAX_PNG_BYTES || !bytes.starts_with(PNG_IHDR) {
        return Err("Could not read the still wallpaper PNG.".into());
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
    if capture_size(width, height) != Some([width, height]) {
        return Err("The still wallpaper exceeds the display image limit.".into());
    }
    Ok([width, height])
}

#[cfg(any(target_os = "macos", test))]
fn matching_snapshot_scale([width, height]: [u32; 2], point_width: f64, capture: [u32; 2]) -> Result<f64, String> {
    if capture_size(width, height) != Some(capture) || !point_width.is_finite() || point_width < 1.0 {
        return Err("The wallpaper display changed. Try matching the menu bar again.".into());
    }
    // A capped image still covers the full screen in points when macOS displays it.
    Ok(f64::from(capture[0]) / point_width)
}

// A Space can still refer to an older immutable file. Bound new automatic
// images at admission and allow existing matches at the limit without eviction.
#[cfg(target_os = "macos")]
const AUTOMATIC_BUDGET: u64 = 256 * 1024 * 1024;

#[cfg(any(target_os = "macos", test))]
fn stored_prefix_length(path: &Path, bytes: &[u8]) -> io::Result<Option<usize>> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let conflict = || io::Error::new(io::ErrorKind::AlreadyExists, "An existing wallpaper has different content.");
    if !metadata.is_file() || metadata.len() > bytes.len() as u64 { return Err(conflict()); }
    let length = metadata.len() as usize;
    let mut file = fs::File::open(path)?;
    let mut chunk = [0; 8192];
    for expected in bytes[..length].chunks(chunk.len()) {
        let buffer = &mut chunk[..expected.len()];
        file.read_exact(buffer)?;
        if buffer != expected { return Err(conflict()); }
    }
    Ok(Some(length))
}

#[cfg(any(target_os = "macos", test))]
fn store_png(folder: &Path, bytes: &[u8], automatic_limit: Option<u64>) -> io::Result<(PathBuf, bool)> {
    let name = format!("Typescape-{:x}.png", Sha256::digest(bytes));
    let automatic_dir = folder.join("Automatic");
    let (dest, alternate) = if automatic_limit.is_some() { (automatic_dir.as_path(), folder) } else { (folder, automatic_dir.as_path()) };
    fs::create_dir_all(dest)?;
    // All installers hold the same folder lock. Reclaim the previous writer's
    // unpublished file even if this request can reuse an existing picture.
    let staging = dest.join(".typescape-still.partial");
    match fs::remove_file(&staging) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    let path = dest.join(&name);
    let stored = stored_prefix_length(&path, bytes)?;
    if stored == Some(bytes.len()) { return Ok((path, false)); }
    let alternate_path = alternate.join(&name);
    if stored.is_none() && stored_prefix_length(&alternate_path, bytes).ok().flatten() == Some(bytes.len()) {
        return Ok((alternate_path, false));
    }
    if let Some(limit) = automatic_limit {
        let mut required = (bytes.len() - stored.unwrap_or(0)) as u64;
        for entry in fs::read_dir(dest)? {
            let meta = fs::symlink_metadata(entry?.path())?;
            if meta.is_file() { required = required.saturating_add(meta.len()); }
        }
        if required > limit {
            return Err(io::Error::new(io::ErrorKind::Other, "Automatic menu-bar matching reached its storage limit. Use Match menu bar to save this scene manually."));
        }
    }
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&staging)?;
    let published = file.write_all(bytes).and_then(|_| file.sync_all()).and_then(|_| fs::rename(&staging, &path));
    if published.is_err() { let _ = fs::remove_file(&staging); }
    published.map(|()| (path, stored.is_none()))
}

#[cfg(target_os = "macos")]
fn lock_wallpaper_folder(folder: &Path) -> io::Result<fs::File> {
    use std::os::fd::AsRawFd;
    extern "C" { fn flock(fd: std::ffi::c_int, operation: std::ffi::c_int) -> std::ffi::c_int; }
    fs::create_dir_all(folder)?;
    let directory = fs::File::open(folder)?;
    loop {
        // Separate running builds use the same app data. Hold the directory
        // lock through quota admission, installation, and failed-file cleanup.
        // SAFETY: Darwin LOCK_EX is 2 and the file remains open throughout.
        if unsafe { flock(directory.as_raw_fd(), 2) } == 0 { return Ok(directory); }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted { return Err(error); }
    }
}

#[cfg(target_os = "macos")]
extern "C" {
    fn typescape_wallpaper_geometry(width: *mut u32, height: *mut u32, point_width: *mut f64, point_height: *mut f64) -> bool;
    fn typescape_wallpaper_display_id() -> u32;
    fn typescape_set_still_wallpaper(path: *const std::ffi::c_char) -> bool;
    fn typescape_observe_wallpaper_spaces(changed: extern "C" fn());
    fn typescape_follow_still_wallpaper(path: *const std::ffi::c_char, display: u32);
}

#[cfg(target_os = "macos")]
pub(super) struct SpaceStill {
    path: std::ffi::CString,
    size: [u32; 2],
    display: u32,
    ticket: u32,
    queued: bool,
}

#[cfg(target_os = "macos")]
impl super::WallpaperSelection {
    fn queue_space_still(&mut self) -> Option<u32> {
        let still = self.space_still.as_mut()?;
        if still.queued { return None; }
        still.queued = true;
        Some(still.ticket)
    }

    fn take_space_check(&mut self, ticket: u32) -> Option<&SpaceStill> {
        let still = self.space_still.as_mut().filter(|s| s.queued && s.ticket == ticket)?;
        still.queued = false;
        Some(still)
    }
}

#[cfg(target_os = "macos")]
pub(super) fn observe_space_changes() {
    // SAFETY: called once from application setup. The callback lives for the process.
    unsafe { typescape_observe_wallpaper_spaces(active_space_changed) };
}

#[cfg(target_os = "macos")]
extern "C" fn active_space_changed() {
    use tauri::Manager;
    let Some(app) = super::WALLPAPER_APP.get() else { return };
    let Some(studio) = app.get_webview_window("main") else { return };
    let state = app.state::<super::WallpaperState>();
    let Some(ticket) = state.0.lock().ok().and_then(|mut s| s.queue_space_still()) else { return };
    tauri::async_runtime::spawn(async move {
        // Let AppKit settle on the newly active desktop. A burst only queues one
        // check for this match and no task runs while the workspace is idle.
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        let operations = app.state::<super::WallpaperOperations>();
        let _operation = operations.0.lock().await;
        let result = with_appkit(&studio, move || {
            let state = app.state::<super::WallpaperState>();
            let Ok(mut selection) = state.0.lock() else { return };
            let Some(still) = selection.take_space_check(ticket) else { return };
            if primary_capture_size().ok() == Some(still.size) {
                // SAFETY: main-thread call, pinned path and display, with Stop,
                // selection changes and preference changes excluded until it returns.
                unsafe { typescape_follow_still_wallpaper(still.path.as_ptr(), still.display) };
            }
        }).await;
        if result.is_err() {
            let state = app.state::<super::WallpaperState>();
            if let Ok(mut selection) = state.0.lock() { selection.take_space_check(ticket); };
        }
    });
}

#[cfg(target_os = "macos")]
fn primary_geometry() -> Result<([u32; 2], [f64; 2]), String> {
    let (mut width, mut height) = (0, 0);
    let (mut point_width, mut point_height) = (0.0, 0.0);
    // SAFETY: called on the AppKit main thread with four writable output values.
    if !unsafe { typescape_wallpaper_geometry(&mut width, &mut height, &mut point_width, &mut point_height) } {
        return Err("Could not read the primary display size.".into());
    }
    Ok(([width, height], [point_width, point_height]))
}

#[cfg(target_os = "macos")]
fn primary_backing_size() -> Result<[u32; 2], String> {
    primary_geometry().map(|(pixels, _)| pixels)
}

#[cfg(target_os = "macos")]
fn primary_capture_size() -> Result<[u32; 2], String> {
    let [width, height] = primary_backing_size()?;
    capture_size(width, height).ok_or_else(|| "Could not read the primary display size.".into())
}

#[cfg(target_os = "macos")]
async fn with_appkit<T: Send + 'static>(window: &WebviewWindow, run: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    let (send, reply) = tokio::sync::oneshot::channel();
    window.run_on_main_thread(move || { let _ = send.send(run()); }).map_err(|error| error.to_string())?;
    reply.await.map_err(|_| "macOS did not finish setting the wallpaper.".to_string())
}

#[tauri::command]
pub(crate) async fn get_wallpaper_preview_size(window: WebviewWindow) -> Result<[u32; 2], String> {
    super::studio_only(&window)?;
    #[cfg(target_os = "macos")]
    { with_appkit(&window, primary_backing_size).await? }
    #[cfg(not(target_os = "macos"))]
    { Err("Reading the primary display for wallpaper preview is available on macOS.".into()) }
}

#[tauri::command]
pub(crate) async fn get_still_wallpaper_size(window: WebviewWindow, include_point_size: Option<bool>) -> Result<serde_json::Value, String> {
    super::studio_only(&window)?;
    #[cfg(target_os = "macos")]
    {
        with_appkit(&window, move || {
            let ([width, height], points) = primary_geometry()?;
            let pixels = capture_size(width, height).ok_or("Could not read the primary display size.")?;
            Ok(if include_point_size == Some(true) { serde_json::json!({ "pixels": pixels, "points": points }) }
                else { serde_json::json!(pixels) })
        }).await?
    }
    #[cfg(not(target_os = "macos"))]
    { Err("Setting the system wallpaper is available on macOS.".into()) }
}

#[tauri::command]
pub(crate) async fn prepare_still_scene(
    window: WebviewWindow, scene: serde_json::Value, size: [u32; 2], phase: f64, growl_offset: f64, match_live: Option<bool>,
) -> Result<Option<u32>, String> {
    super::studio_only(&window)?;
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        let [width, height] = size;
        let valid_phase = |value: f64| value.is_finite() && value.abs() <= f64::from(f32::MAX);
        if capture_size(width, height) != Some(size) || !valid_phase(phase) || !valid_phase(growl_offset) {
            return Err("The still export dimensions or animation phase are invalid.".into());
        }
        let backing_scale = if match_live == Some(true) && scene["kind"] == "image" {
            with_appkit(&window, move || {
                let (backing, points) = primary_geometry()?;
                matching_snapshot_scale(backing, points[0], size)
            }).await??
        } else { 1.0 };
        let renders = window.state::<StillRenders>();
        let _render = renders.rendering.lock().await;
        renders.prepared()?.image = None;
        let png = tauri::async_runtime::spawn_blocking(move || {
            super::metal_player::render_still_scene(&scene, size, phase, growl_offset, backing_scale)
                .filter(|png| png_size(png).ok() == Some(size) && png.ends_with(b"\0\0\0\0IEND\xaeB`\x82"))
        }).await.map_err(|error| error.to_string())?;
        let Some(png) = png else { return Ok(None) };
        let id = renders.prepared()?.stage(StillImage { size, png });
        let app = window.app_handle().clone();
        // The studio normally consumes or discards immediately. Also release
        // the buffer if the studio reloads before it receives the ID.
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            let renders = app.state::<StillRenders>();
            if let Ok(mut prepared) = renders.prepared() {
                prepared.take(id);
            };
        });
        Ok(Some(id))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (scene, size, phase, growl_offset, match_live);
        Ok(None)
    }
}

#[tauri::command]
pub(crate) async fn finish_still_scene(
    app: AppHandle, window: WebviewWindow, id: u32, apply: bool, expected_live_id: Option<u32>, automatic_id: Option<u32>,
) -> Result<(), String> {
    super::studio_only(&window)?;
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        let renders = window.state::<StillRenders>();
        let image = renders.prepared()?.take(id);
        if !apply { return Ok(()); }
        let image = image.ok_or("The prepared still wallpaper expired. Try setting it again.")?;
        install_still_wallpaper(&app, &window, image, expected_live_id, automatic_id).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, id, apply, expected_live_id, automatic_id);
        Err("Setting the system wallpaper is available on macOS.".into())
    }
}

#[tauri::command]
pub(crate) async fn set_still_wallpaper(app: AppHandle, window: WebviewWindow, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    super::studio_only(&window)?;
    install_raw_still(&app, &window, request, None, None).await
}

fn matching_header(headers: &tauri::http::HeaderMap) -> Result<u32, String> {
    headers.get("x-typescape-live-id")
        .and_then(|header| header.to_str().ok())
        .and_then(|id| id.parse().ok())
        .ok_or_else(|| "The live wallpaper selection is missing or invalid.".into())
}

#[tauri::command]
pub(crate) async fn set_matching_wallpaper(app: AppHandle, window: WebviewWindow, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    super::studio_only(&window)?;
    let id = matching_header(request.headers())?;
    let automatic_id = request.headers().get("x-typescape-automatic-id").map(|value| {
        value.to_str().ok().and_then(|id| id.parse::<u32>().ok()).ok_or("Invalid automatic menu-bar match.")
    }).transpose()?;
    install_raw_still(&app, &window, request, Some(id), automatic_id).await
}

async fn install_raw_still(
    app: &AppHandle, window: &WebviewWindow, request: tauri::ipc::Request<'_>, expected_live_id: Option<u32>, automatic_id: Option<u32>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
            return Err("Expected a PNG from the studio.".into());
        };
        let size = png_size(bytes)?;
        install_still_wallpaper(app, window, StillImage { size, png: bytes.clone() }, expected_live_id, automatic_id).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, window, request, expected_live_id, automatic_id);
        Err("Setting the system wallpaper is available on macOS.".into())
    }
}

#[cfg(target_os = "macos")]
async fn install_still_wallpaper(
    app: &AppHandle, window: &WebviewWindow, StillImage { size, png }: StillImage, expected_live_id: Option<u32>, automatic_id: Option<u32>,
) -> Result<(), String> {
    use std::os::unix::ffi::OsStrExt;
    use tauri::Manager;
    let operations = app.state::<super::WallpaperOperations>();
    let _operation = operations.0.lock().await;
    // Replacement, Stop and player-exit callbacks use this same operations lock.
    // Validate before writing any file or changing the macOS desktop image.
    let replace_live = app.state::<super::WallpaperState>().0.lock()
        .map_err(|_| "Could not read the live wallpaper.")?.replaces_live(expected_live_id, automatic_id)?;
    let folder = app.path().app_data_dir().map_err(|error| error.to_string())?.join("Wallpapers");
    let (_directory_lock, path, created) = tauri::async_runtime::spawn_blocking(move || {
        let directory = lock_wallpaper_folder(&folder)?;
        let (path, created) = store_png(&folder, &png, automatic_id.map(|_| AUTOMATIC_BUDGET))?;
        Ok::<_, io::Error>((directory, path, created))
    })
        .await.map_err(|error| error.to_string())?
        .map_err(|error| format!("Could not save the still wallpaper: {error}"))?;
    let native_path = std::ffi::CString::new(path.as_os_str().as_bytes())
        .map_err(|_| "The still wallpaper path is invalid.")?;
    let current_app = app.clone();
    let result = with_appkit(window, move || {
        // Preference changes bypass the long render/write queue. Recheck the
        // ticket after disk I/O, immediately before committing on AppKit.
        let state = current_app.state::<super::WallpaperState>();
        let mut selection = state.0.lock().map_err(|_| "Could not read the live wallpaper.")?;
        selection.replaces_live(expected_live_id, automatic_id)?;
        if primary_capture_size()? != size {
            return Err("The display size changed. Try setting the still wallpaper again.".into());
        }
        // SAFETY: both calls are synchronous on the AppKit main thread.
        let display = unsafe { typescape_wallpaper_display_id() };
        if !unsafe { typescape_set_still_wallpaper(native_path.as_ptr()) } {
            return Err("macOS could not set this still wallpaper.".into());
        }
        if let Some(ticket) = automatic_id {
            selection.space_still = Some(SpaceStill { path: native_path, size, display, ticket, queued: false });
        }
        Ok::<(), String>(())
    }).await.and_then(|result| result);
    if let Err(error) = result {
        if created { let _ = fs::remove_file(path); }
        return Err(error);
    }
    if replace_live {
        super::clear_live_wallpaper(app)
            .map_err(|_| "The still image was set. Typescape could not stop the live wallpaper.".to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_bar_snapshot_uses_the_captured_pixels_per_display_point() {
        assert_eq!(matching_snapshot_scale([1728, 1118], 1728.0, [1728, 1118]), Ok(1.0));
        assert_eq!(matching_snapshot_scale([3456, 2234], 1728.0, [3456, 2234]), Ok(2.0));
        let capture = capture_size(7680, 4320).unwrap();
        let scale = matching_snapshot_scale([7680, 4320], 3840.0, capture).unwrap();
        assert!(scale < 2.0);
        assert_eq!(scale * 3840.0, f64::from(capture[0]));
        assert!(matching_snapshot_scale([3456, 2234], 1728.0, [1728, 1118]).is_err());
        assert!(matching_snapshot_scale([3456, 2234], f64::NAN, [3456, 2234]).is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn space_notifications_only_consume_the_current_accepted_automatic_match() {
        let mut selection = crate::WallpaperSelection::default();
        let live = || Some(crate::LiveWallpaper { scene: serde_json::json!({"kind":"field"}).into(), web: false });
        let accept = |selection: &mut crate::WallpaperSelection| {
            let receipt = selection.matching_scene(true).unwrap();
            let ticket = receipt.automatic_id.unwrap();
            selection.space_still = Some(SpaceStill {
                path: std::ffi::CString::new("/tmp/fixture.png").unwrap(),
                size: [3456, 2234], display: 7, ticket, queued: false,
            });
            ticket
        };
        selection.set_automatic_matching(true);
        selection.commit(live());
        assert_eq!(selection.queue_space_still(), None);
        let first = accept(&mut selection);
        assert_eq!(selection.queue_space_still(), Some(first));
        assert_eq!(selection.queue_space_still(), None);
        selection.commit(live());
        let second = accept(&mut selection);
        assert_eq!(selection.queue_space_still(), Some(second));
        assert!(selection.take_space_check(first).is_none());
        assert_eq!(selection.take_space_check(second).unwrap().display, 7);
        assert!(selection.take_space_check(second).is_none());
        assert_eq!(selection.queue_space_still(), Some(second));
        selection.set_automatic_matching(false);
        selection.set_automatic_matching(true);
        assert!(selection.take_space_check(second).is_none());
        assert_eq!(selection.queue_space_still(), None);
        let third = accept(&mut selection);
        assert_eq!(selection.queue_space_still(), Some(third));
        selection.commit(None);
        assert!(selection.take_space_check(third).is_none());
        assert_eq!(selection.queue_space_still(), None);
    }

    #[test]
    fn matching_a_current_scene_keeps_playback_and_rejects_stale_renders() {
        let mut selection = crate::WallpaperSelection::default();
        assert!(selection.matching_scene(false).is_err());
        assert!(selection.replaces_live(None, None).unwrap());
        for web in [false, true] {
            let scene = std::sync::Arc::new(serde_json::json!({"kind":"field", "title":"Same scene"}));
            selection.commit(Some(crate::LiveWallpaper { scene: std::sync::Arc::clone(&scene), web }));
            let first = selection.matching_scene(false).unwrap();
            let id = first.id;
            assert!(std::sync::Arc::ptr_eq(&first.scene, &scene));
            assert_eq!(serde_json::to_value(first).unwrap(), serde_json::json!({"id":id,"scene":scene}));
            assert!(!selection.replaces_live(Some(id), None).unwrap());
            assert!(selection.replaces_live(None, None).unwrap());
            selection.commit(Some(crate::LiveWallpaper { scene, web }));
            assert!(selection.replaces_live(Some(id), None).is_err());
            let replacement = selection.matching_scene(false).unwrap().id;
            selection.commit(None);
            assert!(selection.replaces_live(Some(replacement), None).is_err());
        }
    }

    #[test]
    fn automatic_tickets_expire_on_disable_stop_replacement_or_another_match() {
        let mut selection = crate::WallpaperSelection::default();
        let live = || Some(crate::LiveWallpaper { scene: serde_json::json!({"kind": "field"}).into(), web: false });
        selection.commit(live());
        assert!(selection.matching_scene(true).is_err());
        selection.set_automatic_matching(true);
        let ticket = |selection: &mut crate::WallpaperSelection| {
            let receipt = selection.matching_scene(true).unwrap();
            (Some(receipt.id), receipt.automatic_id)
        };
        let (id, first) = ticket(&mut selection);
        assert_eq!(selection.replaces_live(id, first), Ok(false));
        assert!(selection.replaces_live(None, first).is_err());
        selection.set_automatic_matching(false);
        assert!(selection.replaces_live(id, first).is_err());
        selection.set_automatic_matching(true);
        assert!(selection.replaces_live(id, first).is_err());
        let (_, second) = ticket(&mut selection);
        selection.commit(live());
        assert!(selection.replaces_live(id, second).is_err());
        let (id, superseded) = ticket(&mut selection);
        let (_, current) = ticket(&mut selection);
        assert!(selection.replaces_live(id, superseded).is_err());
        assert_eq!(selection.replaces_live(id, current), Ok(false));
        selection.matching_scene(false).unwrap();
        assert!(selection.replaces_live(id, current).is_err());
        let (id, pending) = ticket(&mut selection);
        selection.commit(None);
        assert!(selection.replaces_live(id, pending).is_err());
        assert!(selection.matching_scene(true).is_err());
    }

    #[test]
    fn automatic_storage_is_bounded_deduplicated_and_preserves_previous_spaces() {
        let root = std::env::temp_dir().join(format!("typescape-auto-limit-{}", std::process::id()));
        let (first, created) = store_png(&root, b"first", Some(10)).unwrap();
        assert!(created);
        let (second, created) = store_png(&root, b"other", Some(10)).unwrap();
        assert!(created);
        assert_eq!(store_png(&root, b"first", Some(10)).unwrap(), (first.clone(), false));
        assert!(store_png(&root, b"overflow", Some(10)).unwrap_err().to_string().contains("storage limit"));
        assert_eq!(fs::read(&first).unwrap(), b"first");
        assert_eq!(fs::read(&second).unwrap(), b"other");
        assert_eq!(store_png(&root, b"other", None).unwrap(), (second, false));
        let (manual, created) = store_png(&root, b"manual image beyond budget", None).unwrap();
        assert!(created);
        assert_eq!(store_png(&root, b"manual image beyond budget", Some(10)).unwrap(), (manual, false));
        assert_eq!(fs::read_dir(root.join("Automatic")).unwrap().count(), 2);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn independent_writers_cannot_overbook_the_automatic_budget() {
        use std::sync::{Arc, Barrier};
        let root = std::env::temp_dir().join(format!("typescape-auto-writers-{}", std::process::id()));
        let together = Arc::new(Barrier::new(2));
        let writes: Vec<_> = [b"scene one", b"scene two"].into_iter().map(|png| {
            let (folder, ready) = (root.clone(), together.clone());
            std::thread::spawn(move || {
                ready.wait();
                let _lock = lock_wallpaper_folder(&folder).unwrap();
                store_png(&folder, png, Some(9)).is_ok()
            })
        }).collect();
        assert_eq!(writes.into_iter().map(|task| task.join().unwrap()).filter(|saved| *saved).count(), 1);
        assert_eq!(fs::read_dir(root.join("Automatic")).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn raw_matching_stills_require_a_valid_live_id_header() {
        let mut headers = tauri::http::HeaderMap::new();
        assert!(matching_header(&headers).is_err());
        headers.insert("x-typescape-live-id", "incorrect".parse().unwrap());
        assert!(matching_header(&headers).is_err());
        headers.insert("x-typescape-live-id", "42".parse().unwrap());
        assert_eq!(matching_header(&headers).unwrap(), 42);
    }

    #[test]
    fn prepared_stills_are_single_use_and_stale_ids_leave_the_new_image_alone() {
        let image = |width: u32| StillImage { size: [width, 2234], png: vec![width as u8] };
        let mut state = PreparedStills::default();
        let first = state.stage(image(3456));
        let next = state.stage(image(6016));
        assert_ne!(first, next);
        // A late discard or expiry for the old render must not clear the new one.
        assert!(state.take(first).is_none());
        let chosen = state.take(next).unwrap();
        assert_eq!(chosen.size, [6016, 2234]);
        assert_eq!(chosen.png, vec![6016_u32 as u8]);
        assert!(state.take(next).is_none());
    }

    #[test]
    fn reads_png_dimensions_and_rejects_oversize_or_non_png_input() {
        let mut header = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        header.extend_from_slice(&3456u32.to_be_bytes());
        header.extend_from_slice(&2234u32.to_be_bytes());
        header.resize(33, 0);
        assert_eq!(png_size(&header).unwrap(), [3456, 2234]);
        header[16..20].copy_from_slice(&6016u32.to_be_bytes());
        header[20..24].copy_from_slice(&3384u32.to_be_bytes());
        assert_eq!(png_size(&header).unwrap(), [6016, 3384]);
        header[16..20].copy_from_slice(&7680u32.to_be_bytes());
        header[20..24].copy_from_slice(&4320u32.to_be_bytes());
        assert!(png_size(&header).is_err());
        header[16..20].copy_from_slice(&8000u32.to_be_bytes());
        header[20..24].copy_from_slice(&100u32.to_be_bytes());
        assert!(png_size(&header).is_err());
        assert!(png_size(b"image/jpeg").is_err());
    }

    #[test]
    fn retries_an_interrupted_wallpaper_write_within_its_original_budget() {
        let root = std::env::temp_dir().join(format!("typescape-interrupted-{}", std::process::id()));
        let bytes = b"complete still frame";
        let dest = root.join("Automatic");
        fs::create_dir_all(&dest).unwrap();
        let path = dest.join(format!("Typescape-{:x}.png", Sha256::digest(bytes)));
        // Older versions wrote into the final path before the file was complete.
        fs::write(&path, &bytes[..6]).unwrap();
        let staging = dest.join(".typescape-still.partial");
        fs::write(&staging, b"interrupted newer write").unwrap();
        let (repaired, created) = store_png(&root, bytes, Some(bytes.len() as u64)).unwrap();
        assert_eq!(repaired, path);
        assert!(!created, "a pre-existing path must survive a later install error");
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert!(!staging.exists());
        assert_eq!(store_png(&root, bytes, Some(0)).unwrap(), (path.clone(), false));

        fs::write(&path, b"different").unwrap();
        assert!(store_png(&root, bytes, None).is_ok(), "a conflict in Automatic does not block manual storage");
        assert!(store_png(&root, bytes, Some(100)).is_err());
        assert_eq!(fs::read(path).unwrap(), b"different");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reuses_identical_stills_and_rejects_conflicting_files() {
        let folder = std::env::temp_dir().join(format!("typescape-still-test-{}", std::process::id()));
        let (file, first) = store_png(&folder, b"example", None).unwrap();
        assert!(first);
        assert_eq!(store_png(&folder, b"example", None).unwrap(), (file.clone(), false));
        fs::write(&file, b"changed").unwrap();
        assert!(store_png(&folder, b"example", None).is_err());
        assert_eq!(fs::read(file).unwrap(), b"changed");
        fs::remove_dir_all(folder).unwrap();
    }
}
