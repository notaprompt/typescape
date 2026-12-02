import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as scenes from '../dist/scene.js';
import { treatmentSettings } from '../dist/studio-draft.js';

const photo = { name: 'Print', data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB' };
const base = { animation: 'still', speed: 0, palette: 'mono', seed: 53, title: 'Still print' };
const frozenPhoto = scenes.validateScene({ ...base, kind: 'image', image: photo.data, renderMode: 'dither', density: 240 });
const frozenField = scenes.validateScene({ ...base, kind: 'field', fieldStyle: 'ripple', interaction: 'pointer' });

test('the Studio transport resumes still pictures, saved zero-speed photos and authored motion without changing their treatment', () => {
  const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
  const controls = app.slice(app.indexOf('function updatePauseControl('), app.indexOf('async function toggleFullscreen('));
  const still = app.slice(app.indexOf('function isStillScene('), app.indexOf('function updateWallpaperActionLabel('));
  const wing = { ...frozenPhoto, wingRig: 'luna' };
  for (const [source, original, animation, speed] of [
    [frozenPhoto, frozenPhoto, 'breathe', .6],
    [{ ...frozenPhoto, animation: 'drift' }, frozenPhoto, 'drift', .6],
    [{ ...frozenPhoto, speed: .35 }, { animation: 'drift', speed: 1 }, 'drift', .35],
    [wing, { animation: 'wingbeat', speed: .8 }, 'wingbeat', .8],
    [wing, wing, 'wingbeat', .6],
    [frozenField, frozenField, 'drift', .6],
  ]) {
    const state = { scene: source, selected: 0, treatmentDefaults: [original], paused: false };
    const nodes = new Map();
    function byId(id) {
      if (!nodes.has(id)) {
        const attributes = new Map();
        nodes.set(id, { getAttribute: key => attributes.get(key), setAttribute: (key,value) => attributes.set(key,value) });
      }
      return nodes.get(id);
    }
    let running = false;
    const toggle = runInNewContext(`${still}\n${controls}\nupdatePauseControl(); togglePause;`, {
      state, byId, DEFAULT_SCENE: scenes.DEFAULT_SCENE,
      renderer: { start() { running = true; }, stop() { running = false; } },
      updateScene: value => { state.scene = scenes.validateScene(value); }, renderVariants() {}, scheduleStudioDraft() {}, refreshAudioButtons() {},
    });
    assert.equal(byId('pause').getAttribute('aria-label'), 'Play animation');
    toggle();
    assert.equal(running, true);
    assert.deepEqual(state.scene, { ...source, animation, speed });
    assert.equal(byId('pause').getAttribute('aria-label'), 'Pause animation');
    toggle();
    assert.equal(running, false);
    assert.deepEqual(state.scene, { ...source, animation, speed }, 'pausing keeps the resumed settings');
  }
});

for (const [label, scene, edit, mode] of [
  ['photo', frozenPhoto, (next, previous, original) => scenes.editPhotoScene(next, previous, photo, original), 'breathe'],
  ['field', frozenField, scenes.editLocalScene, 'drift'],
]) {
  test(`an explicit source motion starts an imported zero-speed ${label}`, () => {
    const source = scenes.scenePrompt(scene);
    const next = edit(`${source}, ${mode}`, source, scene);
    assert.deepEqual(next, { ...scene, animation: mode, speed: scenes.DEFAULT_SCENE.speed });
    assert.equal(edit(`${source}, ${mode}, speed 0`, source, scene).speed, 0);
    assert.equal(edit(source.replace(/\bstill\b/, mode), source, scene).speed, 0, 'explicit speed 0 in a fully revised prompt');
    assert.equal(edit(`${source}, amber`, source, scene).speed, 0);
    assert.equal(edit(`${source}, freeze`, source, scene).animation, 'still');
    assert.equal(edit(`${source}, ${mode}`, source, { ...scene, speed: 1.3 }).speed, 1.3);
  });
}

test('creating photo variations from a frozen source honors motion, explicit zero and still', () => {
  const variants = prompt => scenes.localPhotoScenes(prompt, photo, frozenPhoto);
  assert.ok(variants('breathe').every(scene => scene.speed === scenes.DEFAULT_SCENE.speed));
  assert.ok(variants('breathe, speed 0').every(scene => scene.speed === 0));
  assert.ok(variants('still').every(scene => scene.speed === 0 && scene.animation === 'still'));
});

test('Adjust motion uses the same transition while palette changes keep a still photo frozen', () => {
  const source = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
  const actual = source.slice(source.indexOf('function adjustTreatment('), source.indexOf('function selectVariant('));
  const state = { scene: frozenPhoto };
  const adjust = runInNewContext(actual+'\nadjustTreatment', { ...scenes, state, updateScene: scene => { state.scene = scene; } });
  adjust({ palette: 'ice' });
  assert.equal(state.scene.speed, 0);
  adjust({ animation: 'breathe' });
  assert.equal(state.scene.speed, scenes.DEFAULT_SCENE.speed);
  adjust({ animation: 'still' });
  assert.equal(state.scene.animation, 'still');
  assert.equal(state.scene.speed, scenes.DEFAULT_SCENE.speed);
});

test('Adjust Reset restores the selected treatment and keeps the current source and other variation', () => {
  const source = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf("byId('resetControls').addEventListener"), source.indexOf("byId('pause').addEventListener"));
  const original = scenes.validateScene({ ...frozenPhoto, title: 'My lantern', palette: 'mint', renderMode: 'painted',
    framing: [1, 0, 1], density: 136, grain: 0, glow: 0, speed: 1 });
  const state = { selected: 1, scene: { ...original, palette: 'ice', renderMode: 'dither', framing: [.5,.5,2] },
    treatmentDefaults: [treatmentSettings(frozenPhoto), treatmentSettings(original)], prompts: ['First', 'My light'] };
  let reset;
  runInNewContext(handler, { state, byId: () => ({ addEventListener: (_, callback) => { reset = callback; } }),
    updateScene: next => { state.scene = scenes.validateScene(next); }, renderVariants() {} });
  reset();
  assert.deepEqual(state.scene, original);
  assert.deepEqual(state.prompts, ['First', 'My light']);
  assert.deepEqual(state.treatmentDefaults[0], treatmentSettings(frozenPhoto));
});
