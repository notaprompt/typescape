use tauri::{ipc::{Request, Response}, WebviewWindow};

#[cfg(target_os = "macos")]
const MAX_ORIGINAL_BYTES: usize = 12 * 1024 * 1024;
#[cfg(target_os = "macos")]
const MAX_PORTABLE_BYTES: usize = 1_800_000;

#[cfg(target_os = "macos")]
extern "C" {
    fn typescape_resize_camera_photo(bytes: *const u8, length: usize, output: *mut u8, capacity: usize, keep_portable: bool) -> usize;
}

#[cfg(target_os = "macos")]
#[derive(Default)]
pub(crate) struct PhotoImports(tauri::async_runtime::Mutex<()>);

#[cfg(target_os = "macos")]
enum ResizeError {
    Dimensions,
    Decode,
    Worker,
}

#[cfg(target_os = "macos")]
async fn resize_native(window: &WebviewWindow, original: Vec<u8>, keep_portable: bool) -> Result<Vec<u8>, ResizeError> {
    use tauri::Manager;
    let imports = window.state::<PhotoImports>();
    let _import = imports.0.lock().await;
    tauri::async_runtime::spawn_blocking(move || {
        let mut output = vec![0; MAX_PORTABLE_BYTES];
        // Both buffers remain valid throughout the synchronous ImageIO call.
        let length = unsafe {
            typescape_resize_camera_photo(original.as_ptr(), original.len(), output.as_mut_ptr(), output.len(), keep_portable)
        };
        if length == usize::MAX { return Err(ResizeError::Dimensions); }
        if length == usize::MAX - 1 { return Ok(original); }
        if length == 0 || length > output.len() { return Err(ResizeError::Decode); }
        output.truncate(length);
        Ok(output)
    }).await.map_err(|_| ResizeError::Worker)?
}

pub(crate) async fn prepare_provider_photo(
    window: &WebviewWindow,
    media_type: &str,
    encoded: &str,
) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "macos")]
    {
        use base64::{engine::general_purpose::{STANDARD, STANDARD_NO_PAD}, Engine as _};
        let original = STANDARD.decode(encoded).or_else(|_| STANDARD_NO_PAD.decode(encoded))
            .map_err(|_| "The generated image contains invalid base64 data.")?;
        let matches_type = match media_type {
            "image/png" => original.starts_with(b"\x89PNG\r\n\x1a\n"),
            "image/jpeg" => original.starts_with(b"\xff\xd8\xff"),
            "image/webp" => original.starts_with(b"RIFF") && original.get(8..12) == Some(b"WEBP"),
            _ => false,
        };
        if !matches_type { return Err("The generated image has an invalid image header.".into()); }
        match resize_native(window, original, true).await {
            Ok(photo) => {
                let format = match photo[0] {
                    0x89 => "png",
                    0xff => "jpeg",
                    _ => "webp",
                };
                let source = format!("data:image/{format};base64,{}", STANDARD.encode(photo));
                return Ok(serde_json::json!({ "source": source, "prepared": true }));
            }
            Err(ResizeError::Dimensions) => return Err("Choose artwork up to 64 megapixels and 16,384 pixels on each edge.".into()),
            Err(ResizeError::Worker) => return Err("Could not prepare the generated image.".into()),
            // Keep the browser decoder available for formats such as animated WebP
            // that ImageIO's single-frame importer declines.
            Err(ResizeError::Decode) => {}
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = window;
    Ok(serde_json::json!({ "source": format!("data:{media_type};base64,{encoded}"), "prepared": false }))
}

#[tauri::command]
pub(crate) async fn resize_camera_photo(window: WebviewWindow, request: Request<'_>) -> Result<Response, String> {
    super::studio_only(&window)?;
    #[cfg(target_os = "macos")]
    {
        use tauri::ipc::InvokeBody;
        let InvokeBody::Raw(original) = request.body() else {
            return Err("Expected a photo from the studio.".into());
        };
        if original.len() > MAX_ORIGINAL_BYTES {
            return Err("Choose a photo smaller than 12 MB.".into());
        }
        let photo = resize_native(&window, original.clone(), false).await.map_err(|error| match error {
            ResizeError::Dimensions => "Choose a photo up to 64 megapixels and 16,384 pixels on either edge.",
            ResizeError::Decode => "Could not resize this photo. Try a JPG or PNG copy.",
            ResizeError::Worker => "Could not prepare the photo.",
        })?;
        Ok(Response::new(photo))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = request;
        Ok(Response::new(Vec::<u8>::new()))
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::typescape_resize_camera_photo;

    #[test]
    fn unused_alpha_can_use_jpeg_but_one_translucent_pixel_keeps_png() {
        // These 129×129 RGBA images differ only in the last pixel’s alpha (255 vs 254).
        let opaque = include_bytes!("../../tests/fixtures/paper-opaque.png");
        let translucent = include_bytes!("../../tests/fixtures/paper-cutout.png");
        for (source, capacity, magic) in [
            (&opaque[..], 100_000, &b"\x89PNG"[..]),
            (&opaque[..], 10_500, &b"\xff\xd8\xff"[..]),
            (&translucent[..], 10_500, &b"\x89PNG"[..]),
        ] {
            let mut output = vec![0u8; capacity];
            let written = unsafe {
                typescape_resize_camera_photo(source.as_ptr(), source.len(), output.as_mut_ptr(), capacity, false)
            };
            assert!((1..=capacity).contains(&written));
            assert!(output[..written].starts_with(magic));
        }
    }
}
