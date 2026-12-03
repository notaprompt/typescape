import { AsciiRenderer } from './renderer.js';

const MAX_EDGE = 1920;
const MAX_PIXELS = 1920 * 1080;
const FPS = 24;
const CLIP_SECONDS = 8;
const MAX_CYCLE_SECONDS = 60;
const MAX_BYTES = 32 * 1024 * 1024;
const FILM_ASPECT = { 'hollow-current': 1672 / 940, 'last-service': 1672 / 940, 'argent-reach': 16 / 9, herbarium: 16 / 9 };
const MIME_TYPES = [
  'video/mp4;codecs=avc1',
  'video/mp4',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
];

function outputSize([width, height]) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw Error('Wait for the preview to finish loading.');
  }
  const ratio = Math.min(width, height) / Math.max(width, height);
  const edge = Math.min(MAX_EDGE, Math.sqrt(MAX_PIXELS / ratio));
  // Round down to even dimensions for H.264 and stay within the encoder budget.
  const even = value => Math.max(2, 2 * Math.floor(value / 2));
  const pair = [even(edge), even(edge * ratio)];
  return width >= height ? pair : pair.reverse();
}

function supportedMimeTypes() {
  if (typeof MediaRecorder === 'undefined' ||
      typeof HTMLCanvasElement === 'undefined' ||
      typeof HTMLCanvasElement.prototype.captureStream !== 'function' ||
      typeof MediaRecorder.isTypeSupported !== 'function') return [];
  return MIME_TYPES.filter((mimeType) => MediaRecorder.isTypeSupported(mimeType));
}

/** Feature detection only; no stream, recording or permission is started. */
export function canExportVideo() {
  return supportedMimeTypes().length > 0;
}

export function videoLoopPlan(scene, [width, height]) {
  const independentMotion = scene.vegetationWind || scene.butterflyPass;
  if (!independentMotion && (scene.animation === 'still' || !(scene.speed > 0))) return null;
  const duration = AsciiRenderer.authoredPeriod(scene) / (independentMotion ? 1 : scene.speed);
  if (!(duration > 0 && duration <= MAX_CYCLE_SECONDS)) return null;
  const asset = AsciiRenderer.landscapeAsset(scene);
  // The full-frame movie is already encoded. Use it only for the same
  // composition and timing that the renderer would draw into this viewport.
  const original = asset && !scene.blackAndWhite && scene.speed === 1 && scene.renderMode === 'painted'
    && scene.palette === 'original' && scene.grain === 0 && scene.atmosphere === 'none'
    && (scene.framing?.[2] ?? 1) === 1 && width > 1 && height > 1
    && Math.abs(height - width / FILM_ASPECT[scene.artMotion]) <= 1;
  return { duration, asset: original ? asset : null };
}

/**
 * Export a silent clip or the scene's complete authored cycle. onProgress receives 0–1.
 * Keep the page visible while recording; AbortSignal cancels without a download.
 * The caller owns downloading the returned Blob and choosing its file name.
 */
export async function exportVideo(scene, { size = [16, 9], onProgress, signal, landscapeSource, fullCycle = false } = {}) {
  if (signal?.aborted) throw new DOMException('Video export cancelled.', 'AbortError');
  const cycle = fullCycle ? videoLoopPlan(scene, size) : null;
  if (fullCycle && !cycle) throw Error('This scene has no available video cycle at the current speed.');
  if (cycle?.asset && !landscapeSource) {
    const response = await fetch(cycle.asset, { signal });
    if (!response.ok) throw Error('Could not load the original film.');
    const film = await response.blob();
    if (film.size > MAX_BYTES || await film.slice(4, 8).text() !== 'ftyp') throw Error('The original film could not be read.');
    signal?.throwIfAborted();
    return { blob: film.type === 'video/mp4' ? film : film.slice(0, film.size, 'video/mp4'), extension: 'mp4', mimeType: 'video/mp4' };
  }
  const duration = cycle?.duration ?? CLIP_SECONDS;
  const mimeTypes = supportedMimeTypes();
  if (!mimeTypes.length) throw Error('Video export is unavailable in this browser. Export Animated HTML instead.');
  if (document.hidden) throw Error('Keep this tab visible while exporting video.');
  const [width, height] = outputSize(size);
  const targetBitrate = Math.max(4_000_000, Math.round(4_000_000 * width * height / (1280 * 720)));
  const videoBitsPerSecond = Math.min(targetBitrate, Math.floor(MAX_BYTES * 8 * .85 / duration));

  return new Promise((resolve, reject) => {
    let player;
    let canvas;
    let stream;
    let recorder;
    let selectedMimeType;
    let animationFrame;
    let watchdog;
    let finishTimeout;
    let settled = false;
    let recordingComplete = false;
    let byteCount = 0;
    const chunks = [];

    const reportProgress = (progress) => {
      // A display callback must not strand a live recording if its UI goes away.
      try { onProgress?.(progress); } catch { /* Export still owns its cleanup. */ }
    };

    function cleanup() {
      cancelAnimationFrame(animationFrame);
      clearTimeout(watchdog);
      clearTimeout(finishTimeout);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      signal?.removeEventListener('abort', onAbort);
      if (recorder) {
        recorder.ondataavailable = null;
        recorder.onerror = null;
        recorder.onstop = null;
        if (recorder.state !== 'inactive') {
          try { recorder.stop(); } catch { /* Already stopped by the browser. */ }
        }
      }
      stream?.getTracks().forEach((track) => track.stop());
      player?.dispose();
      canvas?.remove();
    }

    function fail(error) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error instanceof Error ? error : Error('Could not export this video.'));
    }

    function onAbort() {
      fail(new DOMException('Video export cancelled.', 'AbortError'));
    }

    function onVisibilityChange() {
      if (document.hidden) fail(Error('Video export stopped because the tab was hidden. Keep it visible and try again.'));
    }

    function finish() {
      if (settled) return;
      if (!recordingComplete || byteCount === 0) {
        fail(Error('The browser stopped recording before the video was complete.'));
        return;
      }
      const mimeType = recorder.mimeType || selectedMimeType;
      const extension = mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';
      const blob = new Blob(chunks, { type: mimeType });
      settled = true;
      cleanup();
      reportProgress(1);
      resolve({ blob, extension, mimeType });
    }

    signal?.addEventListener('abort', onAbort, { once: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    // Includes image preparation and encoder finalization, not only playback.
    watchdog = setTimeout(() => fail(Error('Video export timed out. Try a lower character density.')), duration * 1000 + 22_000);

    async function begin() {
      canvas = document.createElement('canvas');
      canvas.setAttribute('aria-hidden', 'true');
      // Display:none would give the shared renderer a zero-size layout.
      canvas.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:${height}px;pointer-events:none`;
      document.body.append(canvas);
      player = new AsciiRenderer(canvas, scene, {
        landscapeSource, pixelRatio: 1, managedPhotoBitmaps: true, photoPlatesOnly: scene.kind === 'image',
      });
      const ready = await player.ready;
      if (settled) return;
      if (ready === false) throw Error('Could not load this wallpaper for video export.');

      if(AsciiRenderer.landscapeAsset(scene) && scene.animation!=='still' && scene.speed>0){
        await player.renderAt(0);
        player.start();
      }else player.render(0);
      if (canvas.width !== width || canvas.height !== height) throw Error('Could not render at the video size.');
      const manualCapture = typeof globalThis.CanvasCaptureMediaStreamTrack?.prototype?.requestFrame === 'function';
      stream = canvas.captureStream(manualCapture ? 0 : FPS);
      const videoTrack = stream.getVideoTracks()[0];

      // A codec can pass feature detection but fail on the current hardware.
      for (const mimeType of mimeTypes) {
        try {
          const candidate = new MediaRecorder(stream, { mimeType, videoBitsPerSecond });
          candidate.start(250);
          recorder = candidate;
          selectedMimeType = mimeType;
          break;
        } catch { /* Try the next advertised codec. */ }
      }
      if (!recorder) throw Error('This browser could not start a video encoder. Export Animated HTML instead.');

      recorder.ondataavailable = (event) => {
        if (settled || !event.data.size) return;
        byteCount += event.data.size;
        if (byteCount > MAX_BYTES) {
          fail(Error('Video export exceeded 32 MB. Try a lower character density.'));
          return;
        }
        chunks.push(event.data);
      };
      recorder.onerror = (event) => fail(event.error || Error('The video encoder failed.'));
      recorder.onstop = finish;
      const started = performance.now();
      let lastFrame = -1;
      reportProgress(0);

      function tick(now) {
        if (settled) return;
        try {
          const elapsed = (now - started) / 1000;
          if (elapsed >= duration) {
            recordingComplete = true;
            // ondataavailable for the final packet precedes onstop.
            finishTimeout = setTimeout(() => fail(Error('The video encoder did not finish. Try again.')), 5_000);
            recorder.stop();
            return;
          }
          const frame = Math.floor(elapsed * FPS);
          if (frame !== lastFrame) {
            // Ask for the next canvas draw instead of sampling on a second clock.
            if (manualCapture) videoTrack.requestFrame();
            player.render(frame / FPS);
            lastFrame = frame;
            reportProgress(Math.min(0.99, elapsed / duration));
          }
          animationFrame = requestAnimationFrame(tick);
        } catch (error) {
          fail(error);
        }
      }
      animationFrame = requestAnimationFrame(tick);
    }

    begin().catch(fail);
  });
}
