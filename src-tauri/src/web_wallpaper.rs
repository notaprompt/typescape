use crate::WallpaperSnapshot;
use serde_json::Value;
use std::sync::{
    atomic::{AtomicU32, Ordering},
    mpsc::{self, Receiver, Sender},
    Arc, Mutex,
};
use tauri::WebviewWindow;

#[derive(Default)]
pub(crate) struct WebWallpaper {
    next: AtomicU32,
    pending: Mutex<Option<Pending>>,
}

struct Pending {
    packet: WallpaperSnapshot,
    claimed: bool,
    outcome: Sender<bool>,
}

pub(crate) struct Ticket<'a> {
    id: u32,
    owner: &'a WebWallpaper,
}

impl Drop for Ticket<'_> {
    fn drop(&mut self) {
        if let Ok(mut pending) = self.owner.pending.lock() {
            if pending
                .as_ref()
                .is_some_and(|request| request.packet.id == self.id)
            {
                pending.take();
            }
        }
    }
}

impl WebWallpaper {
    #[cfg(any(target_os = "macos", test))]
    pub(crate) fn begin(&self, scene: Arc<Value>) -> Result<(Ticket<'_>, Receiver<bool>), String> {
        let (outcome, reply) = mpsc::channel();
        let mut pending = self
            .pending
            .lock()
            .map_err(|_| "Could not prepare the wallpaper.")?;
        if pending.is_some() {
            return Err("A wallpaper is already being prepared.".into());
        }
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        *pending = Some(Pending {
            packet: WallpaperSnapshot { id, scene, automatic_id: None },
            claimed: false,
            outcome,
        });
        Ok((Ticket { id, owner: self }, reply))
    }

    pub(crate) fn snapshot(&self) -> Result<Option<WallpaperSnapshot>, String> {
        let pending = self
            .pending
            .lock()
            .map_err(|_| "Could not read the pending wallpaper.")?;
        Ok(pending.as_ref().map(|request| request.packet.clone()))
    }

    fn claim(&self, id: u32) -> Result<bool, String> {
        let mut pending = self
            .pending
            .lock()
            .map_err(|_| "Could not confirm the wallpaper.")?;
        let Some(request) = pending
            .as_mut()
            .filter(|request| request.packet.id == id && !request.claimed)
        else {
            return Ok(false);
        };
        request.claimed = true;
        Ok(true)
    }

    fn finish(&self, id: u32, ready: bool) -> Result<bool, String> {
        let mut pending = self
            .pending
            .lock()
            .map_err(|_| "Could not confirm the wallpaper.")?;
        if !pending
            .as_ref()
            .is_some_and(|request| request.packet.id == id && (request.claimed || !ready))
        {
            return Ok(false);
        }
        Ok(pending
            .take()
            .is_some_and(|request| request.outcome.send(ready).is_ok()))
    }
}

fn wallpaper_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "wallpaper" {
        Ok(())
    } else {
        Err("Only the wallpaper player can confirm a rendered scene.".into())
    }
}

#[tauri::command]
pub(crate) fn get_pending_web_wallpaper(
    window: WebviewWindow,
    state: tauri::State<'_, WebWallpaper>,
) -> Result<Option<WallpaperSnapshot>, String> {
    wallpaper_only(&window)?;
    state.snapshot()
}

#[tauri::command]
pub(crate) fn claim_web_wallpaper(
    window: WebviewWindow,
    state: tauri::State<'_, WebWallpaper>,
    id: u32,
) -> Result<bool, String> {
    wallpaper_only(&window)?;
    state.claim(id)
}

#[tauri::command]
pub(crate) fn finish_web_wallpaper(
    window: WebviewWindow,
    state: tauri::State<'_, WebWallpaper>,
    id: u32,
    ready: bool,
) -> Result<bool, String> {
    wallpaper_only(&window)?;
    state.finish(id, ready)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_the_matching_claimed_frame_can_complete_an_install() {
        let state = WebWallpaper::default();
        let scene = Arc::new(json!({"kind": "image"}));
        let (ticket, wait) = state.begin(Arc::clone(&scene)).unwrap();
        let packet = state.snapshot().unwrap().unwrap();
        assert!(Arc::ptr_eq(&packet.scene, &scene));
        assert_eq!(serde_json::to_value(packet).unwrap(), json!({"id":ticket.id,"scene":{"kind":"image"}}));
        assert!(!state.finish(ticket.id, true).unwrap());
        assert!(!state.claim(ticket.id + 1).unwrap());
        assert!(state.claim(ticket.id).unwrap());
        assert!(!state.claim(ticket.id).unwrap());
        assert!(state.finish(ticket.id, true).unwrap());
        assert!(wait.try_recv().unwrap());
        assert!(state.snapshot().unwrap().is_none());
    }

    #[test]
    fn rejected_or_expired_requests_do_not_consume_a_subsequent_install() {
        let state = WebWallpaper::default();
        let (failed, wait) = state.begin(Arc::new(json!({"kind": "image"}))).unwrap();
        assert!(state.finish(failed.id, false).unwrap());
        assert!(!wait.try_recv().unwrap());
        let (expired, wait) = state.begin(Arc::new(json!({"kind": "city"}))).unwrap();
        let old_id = expired.id;
        drop(wait);
        assert!(state.claim(old_id).unwrap());
        assert!(!state.finish(old_id, true).unwrap());
        drop(expired);
        let (next, wait) = state.begin(Arc::new(json!({"kind": "space"}))).unwrap();
        assert!(!state.claim(old_id).unwrap());
        assert!(!state.finish(old_id, false).unwrap());
        assert_eq!(state.snapshot().unwrap().unwrap().id, next.id);
        assert!(state.claim(next.id).unwrap());
        assert!(state.finish(next.id, true).unwrap());
        assert!(wait.try_recv().unwrap());
    }
}
