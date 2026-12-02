use std::{collections::VecDeque, fs::File, io::Read, path::{Path, PathBuf}, sync::Mutex};
use tauri::{Manager, WebviewWindow};

const MAX_PACK_BYTES: u64 = 12_000_000;

#[derive(Default)]
pub struct OpenedPacks(Mutex<VecDeque<PathBuf>>);

impl OpenedPacks {
    #[cfg(target_os = "macos")]
    pub fn enqueue(&self, urls: &[tauri::Url]) -> bool {
        let Ok(mut pending) = self.0.lock() else { return false; };
        let original = pending.len();
        for path in urls.iter().filter_map(|url| url.to_file_path().ok()) {
            if path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("typescape-pack"))
                && !pending.contains(&path)
            {
                pending.push_back(path);
            }
        }
        pending.len() != original
    }
}

fn read_pack(path: &Path) -> Result<String, String> {
    let unreadable = |_| "Could not read this scene pack.".to_string();
    let metadata = path.metadata().map_err(unreadable)?;
    if !metadata.is_file() {
        return Err("Choose a scene pack file.".into());
    }
    if metadata.len() > MAX_PACK_BYTES {
        return Err("Choose a scene pack smaller than 12 MB.".into());
    }
    let mut contents = String::new();
    File::open(path).map_err(unreadable)?.take(MAX_PACK_BYTES + 1)
        .read_to_string(&mut contents).map_err(unreadable)?;
    if contents.len() as u64 > MAX_PACK_BYTES {
        return Err("Choose a scene pack smaller than 12 MB.".into());
    }
    Ok(contents)
}

#[tauri::command]
pub async fn take_opened_pack(window: WebviewWindow) -> Result<Option<serde_json::Value>, String> {
    super::studio_only(&window)?;
    let opened = window.state::<OpenedPacks>();
    let path = opened.0.lock().map_err(|_| "Could not check for scene packs.")?.pop_front();
    let Some(path) = path else { return Ok(None); };
    let result = tauri::async_runtime::spawn_blocking(move || read_pack(&path)).await;
    // Report a bad file as one queue item so the studio can read the next one.
    Ok(Some(match result {
        Ok(Ok(contents)) => serde_json::json!({"contents": contents}),
        Ok(Err(error)) => serde_json::json!({"error": error}),
        Err(_) => serde_json::json!({"error": "Could not read this scene pack."}),
    }))
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use tauri::Url;

    #[test]
    fn queues_only_local_pack_documents_in_open_order() {
        let inbox = OpenedPacks::default();
        let first = PathBuf::from("/tmp/Night Watch.typescape-pack");
        let second = PathBuf::from("/tmp/Ångström.TYPESCAPE-PACK");
        let first_url = Url::from_file_path(&first).unwrap();
        assert!(inbox.enqueue(&[
            Url::parse("https://example.invalid/remote.typescape-pack").unwrap(),
            first_url.clone(),
            Url::from_file_path("/tmp/old.typescape-pack.json").unwrap(),
            first_url.clone(),
            Url::from_file_path(&second).unwrap(),
        ]));
        assert!(!inbox.enqueue(&[first_url]));
        assert_eq!(*inbox.0.lock().unwrap(), VecDeque::from([first, second]));
    }
}
