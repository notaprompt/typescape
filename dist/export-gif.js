import { AsciiRenderer } from './renderer.js';
import { GIFEncoder, nearestColorIndex, quantize } from './vendor/gifenc.js';

const MAX_EDGE = 720;
const FPS = 12;
const DEFAULT_SECONDS = 8;
const MAX_SECONDS = 24;
const MAX_BYTES = 12 * 1024 * 1024;
const TRANSPARENT = 255;
class GifSizeError extends Error {}

export function gifPlan(scene, [width, height], maxEdge = MAX_EDGE, seconds) {
  if (!Number.isInteger(maxEdge) || maxEdge < 1 || maxEdge > MAX_EDGE) throw Error('Choose a GIF size up to 720 px.');
  if (seconds !== undefined && (!Number.isFinite(seconds) || seconds < 1 || seconds > MAX_SECONDS)) {
    throw Error('Choose a GIF length between 1 and 24 seconds.');
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw Error('Wait for the preview to finish loading.');
  }
  const scale = maxEdge / Math.max(width, height);
  const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
  const independentMotion = scene.vegetationWind || scene.butterflyPass;
  if (!independentMotion && (scene.animation === 'still' || scene.speed === 0)) {
    return { ...size, duration: 0.1, sceneSeconds: 0, frames: 1 };
  }
  const authored = AsciiRenderer.authoredPeriod(scene);
  const sceneSeconds = seconds ?? (authored ? authored / (independentMotion ? 1 : scene.speed) : DEFAULT_SECONDS);
  const duration = Math.min(MAX_SECONDS, sceneSeconds);
  return { ...size, duration, sceneSeconds, frames: Math.max(2, Math.round(duration * FPS)) };
}

export function gifPaletteTimes(plan, poseAt) {
  if (plan.frames === 1) return [0];
  const times = [0, 0.25, 0.5, 0.75].map(phase => phase * plan.sceneSeconds);
  if (!poseAt) return times;

  // The strongest expression can fall entirely between the four palette samples.
  // Inspect the renderer’s pose at each exported frame without drawing extra frames.
  const weight = ({ from, to, mix }, index) => (from === index ? 1 - mix : 0) + (to === index ? mix : 0);
  const sampled = times.map(poseAt);
  const best = [0, 1, 2].map(index => Math.max(...sampled.map(pose => weight(pose, index))));
  const additional = [];
  for (let frame = 0; frame < plan.frames; frame++) {
    const time = frame * plan.sceneSeconds / plan.frames;
    const pose = poseAt(time);
    for (let index = 0; index < best.length; index++) {
      const visible = weight(pose, index);
      if (visible > best[index]) {
        best[index] = visible;
        additional[index] = time;
      }
    }
  }
  return [...new Set([...times, ...additional.filter(Number.isFinite)])];
}

async function sharedPalette(capture, plan, signal, yieldToPage, poseAt) {
  const pixels = plan.width * plan.height;
  const samples = Math.min(pixels, 8192);
  const times = gifPaletteTimes(plan, poseAt);
  const buffer = new Uint8Array(samples * times.length * 4);
  for (const [slot, time] of times.entries()) {
    signal.throwIfAborted();
    const rgba = await capture(time);
    for (let i = 0; i < samples; i++) {
      const source = 4 * Math.floor((i + (slot + 0.5) / times.length) * pixels / samples);
      const target = 4 * (slot * samples + i);
      buffer[target] = rgba[source];
      buffer[target + 1] = rgba[source + 1];
      buffer[target + 2] = rgba[source + 2];
      buffer[target + 3] = 255;
    }
    await yieldToPage();
  }
  signal.throwIfAborted();
  return quantize(buffer, TRANSPARENT);
}

function gifWriter({ width, height, duration, frames }, palette) {
  const gif = GIFEncoder({ initialCapacity: 128 * 1024 });
  const table = [...palette];
  while (table.length <= TRANSPARENT) table.push([0, 0, 0]);
  const cache = new Uint16Array(65536);
  const previous = new Uint8Array(width * height);
  let pending = new Uint8Array(previous.length), next = new Uint8Array(previous.length);
  let pendingIndex = -1;
  let first = true;
  const centiseconds = frame => Math.round(frame * duration * 100 / frames);

  function flush(until) {
    gif.writeFrame(pending, width, height, {
      palette: first ? table : undefined,
      transparent: !first,
      transparentIndex: TRANSPARENT,
      dispose: 1,
      repeat: frames > 1 ? 0 : -1,
      delay: 10 * (centiseconds(until) - centiseconds(pendingIndex)),
    });
    first = false;
    if (gif.bytesView().byteLength >= MAX_BYTES) throw new GifSizeError('This wallpaper exceeds the 12 MiB GIF limit.');
  }

  return {
    add(rgba, frame) {
      const initial = pendingIndex < 0;
      let changed = initial;
      for (let pixel = 0, offset = 0; pixel < previous.length; pixel++, offset += 4) {
        const r = rgba[offset] >> 3, g = rgba[offset + 1] >> 2, b = rgba[offset + 2] >> 3;
        const key = (r << 11) | (g << 5) | b;
        // Cache the color-table lookup across frames to keep the palette stable.
        cache[key] ||= 1 + nearestColorIndex(palette, [r * 255 / 31, g * 255 / 63, b * 255 / 31]);
        const index = cache[key] - 1;
        const update = initial || previous[pixel] !== index;
        next[pixel] = update ? index : TRANSPARENT;
        previous[pixel] = index;
        changed ||= update;
      }
      // GIF frames retain their previous composition. Encode only changed
      // indices and extend the delay of an identical frame before writing it.
      if (!changed) return;
      if (!initial) flush(frame);
      [pending, next] = [next, pending];
      pendingIndex = frame;
    },
    finish() {
      flush(frames);
      gif.finish();
      return new Blob([gif.bytesView()], { type: 'image/gif' });
    },
  };
}

export async function exportGif(scene, { size = [16, 9], maxEdge, seconds, onProgress, signal, landscapeSource } = {}) {
  signal?.throwIfAborted();
  if (document.hidden) throw Error('Keep this tab visible while exporting GIF.');
  const stop = new AbortController();
  const tasks = new MessageChannel();
  const yieldToPage = () => new Promise(resolve => {
    tasks.port1.onmessage = resolve;
    tasks.port2.postMessage(null);
  });
  const cancel = () => stop.abort(new DOMException('GIF export cancelled.', 'AbortError'));
  const visibility = () => { if (document.hidden) stop.abort(Error('GIF export stopped when the tab was hidden.')); };
  const interrupted = new Promise((_, reject) => {
    stop.signal.addEventListener('abort', () => reject(stop.signal.reason), { once: true });
  });
  signal?.addEventListener('abort', cancel, { once: true });
  document.addEventListener('visibilitychange', visibility);
  const film=AsciiRenderer.landscapeAsset(scene);
  const watchdog = setTimeout(() => stop.abort(Error('GIF export timed out.')), film ? 95_000 : 30_000);
  try {
    // Existing automatic exports can shrink to fit. A size chosen in the maker is exact.
    const edges = maxEdge === undefined ? [MAX_EDGE, 540, 360] : [maxEdge];
    for (const edge of edges) {
      stop.signal.throwIfAborted();
      try {
        const plan = gifPlan(scene, size, edge, seconds);
        const blob = await renderGif(scene, plan, stop.signal, interrupted, yieldToPage, onProgress, landscapeSource);
        onProgress?.(1);
        return { blob, extension: 'gif' };
      } catch (error) {
        if (!(error instanceof GifSizeError)) throw error;
        if (maxEdge !== undefined || edge === 360) throw Error('The GIF exceeds 12 MiB. Choose a smaller size or shorter length.');
        onProgress?.(0);
      }
    }
  } finally {
    clearTimeout(watchdog);
    tasks.port1.close();
    tasks.port2.close();
    signal?.removeEventListener('abort', cancel);
    document.removeEventListener('visibilitychange', visibility);
  }
}

async function renderGif(scene, plan, signal, interrupted, yieldToPage, onProgress, landscapeSource) {
  let player;
  const canvas = document.createElement('canvas');
  try {
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = `position:fixed;left:-10000px;top:0;width:${plan.width}px;height:${plan.height}px;pointer-events:none`;
    document.body.append(canvas);
    player = new AsciiRenderer(canvas, scene, {
      landscapeSource, pixelRatio: 1, readback: true, managedPhotoBitmaps: true, photoPlatesOnly: scene.kind === 'image',
    });
    if (await Promise.race([player.ready, interrupted]) === false || !player.ctx) {
      throw Error('Could not load this wallpaper for GIF export.');
    }
    const capture = async time => {
      await Promise.race([player.renderAt(time),interrupted]);
      if (canvas.width !== plan.width || canvas.height !== plan.height) throw Error('Could not render at the GIF size.');
      return player.ctx.getImageData(0, 0, plan.width, plan.height).data;
    };
    const poseAt = scene.animation === 'growl' && scene.frames?.length === 2
      ? time => player.growlPose(player.motionTime(time)) : undefined;
    const writer = gifWriter(plan, await sharedPalette(capture, plan, signal, yieldToPage, poseAt));
    let lastFrameWasQuiet = false;
    for (let frame = 0; frame < plan.frames; frame++) {
      signal.throwIfAborted();
      const time = frame * plan.sceneSeconds / plan.frames;
      const quiet = scene.kind === 'image' && player.isQuietArtworkFrame(player.motionTime(time));
      if (quiet && lastFrameWasQuiet) continue;
      lastFrameWasQuiet = quiet;
      writer.add(await capture(time), frame);
      onProgress?.((frame + 1) / plan.frames);
      await yieldToPage();
    }
    signal.throwIfAborted();
    return writer.finish();
  } finally {
    player?.dispose();
    canvas.remove();
  }
}
