import { AsciiRenderer } from './renderer.js';
import { DEFAULT_SCENE, validateScene } from './scene.js';

const native = window.__TAURI__;
const invoke = native?.core?.invoke;
const POINTER_ACTIVE_MS = 34, POINTER_IDLE_MS = 100, POINTER_SETTLE_MS = 500;
const POINTER_RETRY_MS = 250, POINTER_MAX_RETRY_MS = 4000;

async function initializeWallpaper() {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const unlisten = [];
  let surface = document.querySelector('canvas');
  let motionAllowed, player, stopPointer, queued, draft, draftSurface;
  let backingScaleQuery;
  let lastRequest = -1, initialized = false, processing = false;
  let closed = false, pointerAvailable = true;

  function watchPointer() {
    let previous = null;
    let lastChange = performance.now();
    let retryDelay = POINTER_RETRY_MS;
    let timer = setTimeout(poll, 0);
    async function poll() {
      let sample;
      try {
        sample = await invoke('get_wallpaper_pointer');
      } catch (error) {
        if (stopPointer !== stop) return;
        const message = typeof error === 'string' ? error : error?.message;
        if (message === 'Command get_wallpaper_pointer not found') {
          pointerAvailable = false;
          stop();
          return;
        }
        if (previous) player.clearPointer();
        previous = null;
        timer = setTimeout(poll, retryDelay);
        retryDelay = Math.min(retryDelay * 2, POINTER_MAX_RETRY_MS);
        return;
      }
      if (stopPointer !== stop) return;
      retryDelay = POINTER_RETRY_MS;
      const point = Array.isArray(sample) && sample.length === 2 && sample.every(Number.isFinite) ? sample : null;
      const now = performance.now();
      if (point?.[0] !== previous?.[0] || point?.[1] !== previous?.[1]) {
        lastChange = now;
        previous = point;
        if (point) player.setPointer(point[0], point[1]);
        else player.clearPointer();
      } else if (point) player.confirmPointer?.();
      const idle = now - lastChange >= POINTER_SETTLE_MS;
      timer = setTimeout(poll, idle ? POINTER_IDLE_MS : POINTER_ACTIVE_MS);
    }
    function stop() {
      clearTimeout(timer);
      stopPointer = undefined;
      player.clearPointer();
    }
    return stop;
  }

  function syncPlayback() {
    if (!player || closed) return;
    const scene = player.scene;
    const active = motionAllowed !== false && !reducedMotion.matches && !document.hidden
      && (scene.vegetationWind || scene.butterflyPass || scene.animation !== 'still' && scene.speed > 0);
    if (active) player.start();
    else if (player.running) {
      player.stop();
      player.clearAudio?.();
    }
    if (invoke && pointerAvailable && player.canReact('pointer')) {
      if (!stopPointer) stopPointer = watchPointer();
    } else {
      stopPointer?.();
    }
  }

  function watchBackingScale() {
    backingScaleQuery?.removeEventListener('change', redrawForBackingScale);
    backingScaleQuery = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    backingScaleQuery.addEventListener('change', redrawForBackingScale);
  }

  function redrawForBackingScale() {
    if (closed) return;
    // ResizeObserver watches logical dimensions, which can stay the same
    // when a wallpaper moves between displays with different backing scales.
    watchBackingScale();
    player?.render?.(player.time);
    draft?.render?.(draft.time);
  }

  async function createPlayer(canvas, scene) {
    if (scene?.kind === 'playroom') {
      const { createPlayroomWallpaper } = await import('./playroom-wallpaper.js');
      return createPlayroomWallpaper(canvas, scene);
    }
    return new AsciiRenderer(canvas, validateScene(scene), AsciiRenderer.desktopOptions);
  }

  async function present({ id, scene }) {
    let committed = false;
    try {
      // Layout and draw a candidate in the existing window. The previous
      // player and its inputs stay live until this frame is accepted.
      draftSurface = document.createElement('canvas');
      draftSurface.style.visibility = 'hidden';
      document.body.append(draftSurface);
      draft = await createPlayer(draftSurface, scene);
      if (closed) return;
      if (!await draft.ready || (draft instanceof AsciiRenderer && (!draft.ctx || !draft.size))) throw Error('The wallpaper could not draw its first frame.');
      if (closed || id !== lastRequest || !await invoke('claim_web_wallpaper', { id })) return;
      if (closed || id !== lastRequest) return;
      // Native shows a new window as soon as the first frame is ready.
      if (!player) draftSurface.style.visibility = '';
      if (!await invoke('finish_web_wallpaper', { id, ready: true }) || closed) return;
      draftSurface.style.visibility = '';
      stopPointer?.();
      player?.dispose();
      surface.remove();
      player = draft;
      surface = draftSurface;
      committed = true;
      syncPlayback();
    } catch {
      if (!closed) await invoke('finish_web_wallpaper', { id, ready: false }).catch(() => {});
    } finally {
      if (!committed) {
        draft?.dispose();
        draftSurface?.remove();
      }
      draft = draftSurface = undefined;
    }
  }

  async function processRequests() {
    if (processing || !initialized) return;
    processing = true;
    try {
      while (!closed && queued) {
        const request = queued;
        queued = undefined;
        await present(request);
      }
    } finally {
      processing = false;
    }
  }

  function enqueue(request) {
    if (closed || !Number.isSafeInteger(request?.id) || request.id <= lastRequest) return;
    lastRequest = request.id;
    queued = request;
    processRequests();
  }

  window.addEventListener('pagehide', () => {
    closed = true;
    document.removeEventListener('visibilitychange', syncPlayback);
    reducedMotion.removeEventListener('change', syncPlayback);
    backingScaleQuery?.removeEventListener('change', redrawForBackingScale);
    stopPointer?.();
    player?.dispose();
    draft?.dispose();
    draftSurface?.remove();
    queued = undefined;
    for (const stop of unlisten) stop();
  }, { once: true });

  async function subscribe(name, callback) {
    const remove = await native.event.listen(name, callback);
    if (closed) remove();
    else unlisten.push(remove);
  }

  if (native) {
    // Subscribe before reading snapshots so a newer event wins during startup.
    await Promise.all([
      subscribe('wallpaper-scene', ({ payload }) => enqueue(payload)),
      subscribe('wallpaper-motion', ({ payload }) => {
        if (typeof payload !== 'boolean') return;
        motionAllowed = payload;
        syncPlayback();
      }),
      subscribe('wallpaper-audio', ({ payload }) => player?.setAudio?.(payload)),
      subscribe('system-audio', ({ payload }) => player?.setAudio?.(payload)),
      subscribe('system-audio-state', ({ payload }) => {
        if (payload?.status !== 'playing') player?.clearAudio?.();
      }),
    ]);
  }

  const [initial, allowed, committed] = invoke ? await Promise.all([
    invoke('get_pending_web_wallpaper'),
    invoke('get_wallpaper_motion').catch(() => undefined),
    invoke('get_wallpaper_scene'),
  ]) : [null, true, DEFAULT_SCENE];
  if (closed) return;
  motionAllowed ??= allowed;
  document.addEventListener('visibilitychange', syncPlayback);
  reducedMotion.addEventListener('change', syncPlayback);
  watchBackingScale();
  if (committed) {
    try {
      player = await createPlayer(surface, committed);
      if (closed) { player.dispose(); return; }
      syncPlayback();
    } catch {
      // A stale committed packet must not block a valid pending installation.
    }
  }
  initialized = true;
  enqueue(initial);
  processRequests();
}

initializeWallpaper();
