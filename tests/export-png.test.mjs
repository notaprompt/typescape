import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const handler = app.slice(app.indexOf('async function exportPng()'), app.indexOf('function isStillScene('));

async function capture({ artwork, desktop, scene = { kind: 'image' }, screen = [3456, 2234], canvasSize = [480, 320], filmLayer = false }) {
  const preview = { width: canvasSize[0], height: canvasSize[1], toBlob: done => done('live pixels') };
  const offscreen = { style: {}, remove() {}, toBlob: done => done('rendered pixels') };
  const queries = [], result = {};
  const controls = { exportPng: {}, mainCanvas: preview, desktopToggle: { getAttribute: () => String(!!desktop) } };
  const run = runInNewContext(handler + '\nexportPng;', {
    byId: id => controls[id], state: { scene }, filename: () => 'test',
    renderer: { size: 'ready', time: 3, phaseOffset: 0, growlOffset: 0, presentingFilm: filmLayer },
    previewArtworkSize: () => artwork,
    element: () => offscreen,
    document: { body: { append() {} } },
    invoke: async command => { queries.push(command); return screen; },
    AsciiRenderer: class {
      ready = Promise.resolve(true);
      renderAt(t) { result.phase = t; }
      dispose() { result.disposed = true; }
    },
    download(blob) { result.output = blob; },
    reportError(error) { result.error = error.message; },
  });
  await run();
  return { ...result, style: offscreen.style.cssText, queries };
}

test('PNG retains the dimensions of a high-resolution portrait from a small preview', async () => {
  const png = await capture({ artwork: [1280, 3000] });
  assert.match(png.style, /width:1280px;height:3000px/);
  assert.equal(png.phase, 3);
  assert.equal(png.disposed, true);
  assert.deepEqual(png.queries, []);
});

test('Mac Desktop Preview renders at the wallpaper resolution and rejects invalid display sizes', async () => {
  const png = await capture({ artwork: [3000, 1500], desktop: true });
  assert.match(png.style, /width:3456px;height:2234px/);
  assert.deepEqual(png.queries, ['get_still_wallpaper_size']);
  const bad = await capture({ desktop: true, screen: [10000, 10000] });
  assert.match(bad.error, /display size/);
  assert.equal(bad.output, undefined);
});

test('reactive PNG uses the displayed pixels even in Desktop Preview', async () => {
  for (const interaction of ['pointer', 'music']) {
    const png = await capture({ scene: { kind: 'field', interaction }, desktop: true });
    assert.equal(png.output, 'live pixels');
    assert.equal(png.style, undefined);
    assert.deepEqual(png.queries, []);
  }
});

test('a film-layer PNG captures the selected phase even when preview and output dimensions match', async () => {
  const png = await capture({ artwork: [1920,1080], canvasSize: [1920,1080], filmLayer: true });
  assert.equal(png.output, 'rendered pixels');
  assert.equal(png.phase, 3);
});
