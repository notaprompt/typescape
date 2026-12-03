import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { DEFAULT_SCENE, validateScene } from '../dist/scene.js';

const script = readFileSync(new URL('../dist/wallpaper.js', import.meta.url), 'utf8').replace(/^import .*;$/gm, '')
  .replace("import('./playroom-wallpaper.js')", 'loadPlayroom()');
const pointerScene = { kind: 'field', fieldStyle: 'wake', interaction: 'pointer', speed: 1, animation: 'drift' };
const flush = () => new Promise(resolve => setImmediate(resolve));

function eventTarget(properties = {}) {
  const listeners = new Map();
  return {
    ...properties,
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: name => listeners.delete(name),
    fire: name => listeners.get(name)?.(),
    listens: name => listeners.has(name),
  };
}

function openWallpaper({
  snapshot = Promise.resolve(false),
  getPointer = async () => [.2, .8],
  canDraw = () => true,
  claim = () => true,
  finish = () => true,
  currentScene = pointerScene,
  loadPlayroom,
} = {}) {
  const events = new Map(), timers = new Map(), canvases = new Set(), reports = [], resolutions = new Map();
  const createCanvas = () => {
    const node = { style: {}, remove: () => canvases.delete(node) };
    return node;
  };
  const firstCanvas = createCanvas();
  canvases.add(firstCanvas);
  let player, timer = 0, time = 0;
  class AsciiRenderer {
    constructor(canvas, scene) {
      this.scene = scene;
      this.running = false;
      this.points = 0;
      this.clears = 0;
      this.time = 3.5;
      this.draws = [];
      this.ctx = {};
      this.size = 'canvas-size';
      this.ready = Promise.resolve(canDraw(scene));
      canvas.renderer = this;
      player = this;
    }
    start() { this.running = true; }
    stop() { this.running = false; }
    render(phase) { this.draws.push(phase); }
    setScene(scene) { this.scene = scene; }
    canReact(mode) { return this.running && (this.scene.interaction === mode || this.scene.vegetationWind === mode && mode === 'pointer'); }
    setPointer(x, y) { this.points++; this.point = [x, y]; }
    clearPointer() { this.clears++; }
    clearAudio() {}
    dispose() { this.stop(); }
  }
  const document = eventTarget({
    hidden: false, querySelector: () => firstCanvas, createElement: createCanvas,
    body: { append: node => canvases.add(node) },
  });
  const reducedMotion = eventTarget({ matches: false });
  const window = eventTarget({
    devicePixelRatio: 1,
    __TAURI__: {
      core: { invoke: async (name, payload) => {
        if (name === 'get_wallpaper_scene') return currentScene;
        if (name === 'get_pending_web_wallpaper') return null;
        if (name === 'get_wallpaper_motion') return snapshot;
        if (name === 'get_wallpaper_pointer') return getPointer();
        if (name === 'claim_web_wallpaper') return claim(payload.id);
        if (name === 'finish_web_wallpaper') { reports.push(payload); return finish(payload); }
        throw Error(name);
      } },
      event: {
        listen: async (name, callback) => {
          events.set(name, callback);
          return () => events.delete(name);
        },
      },
    },
  });
  runInNewContext(script, {
    AsciiRenderer, DEFAULT_SCENE, validateScene, window, document, loadPlayroom,
    matchMedia: query => {
      if (query.includes('prefers-reduced-motion')) return reducedMotion;
      const list = eventTarget();
      resolutions.set(query, list);
      return list;
    },
    performance: { now: () => time },
    setTimeout: (callback, delay) => { timers.set(++timer, { callback, delay }); return timer; },
    clearTimeout: id => timers.delete(id),
  });
  return {
    get player() { return player; },
    get nextDelay() { return timers.values().next().value?.delay; },
    tick() {
      const [id, { callback, delay }] = timers.entries().next().value;
      timers.delete(id);
      time += delay;
      return callback();
    },
    emit: (event, payload) => events.get(event)?.({ payload }),
    window, events, timers, reducedMotion, canvases, reports, resolutions,
  };
}

test('a paused wallpaper re-renders at a new backing scale without advancing its phase', async () => {
  const state = openWallpaper();
  await flush();
  const atOne = state.resolutions.get('(resolution: 1dppx)');
  assert.ok(atOne?.listens('change'));
  state.window.devicePixelRatio = 2;
  atOne.fire('change');
  assert.deepEqual(state.player.draws, [3.5]);
  assert.equal(atOne.listens('change'), false);
  assert.equal(state.player.running, false);
  assert.equal(state.timers.size, 0);

  const atTwo = state.resolutions.get('(resolution: 2dppx)');
  assert.ok(atTwo?.listens('change'));
  state.window.devicePixelRatio = 1;
  atTwo.fire('change');
  assert.deepEqual(state.player.draws, [3.5, 3.5]);
  const final = state.resolutions.get('(resolution: 1dppx)');
  state.window.fire('pagehide');
  assert.equal(final.listens('change'), false);
  final.fire('change');
  assert.deepEqual(state.player.draws, [3.5, 3.5]);
});

test('a grass breeze plays on a locked photo and only cursor gusts sample the desktop pointer', async () => {
  for (const vegetationWind of ['ambient','pointer']) {
    const state = openWallpaper({snapshot:Promise.resolve(true),currentScene:{
      kind:'image', image:'data:image/jpeg;base64,AAAA', animation:'still', speed:0, vegetationWind,
    }});
    await flush();
    assert.equal(state.player.running,true);
    assert.equal(state.timers.size, vegetationWind === 'pointer' ? 1 : 0);
    if (vegetationWind === 'pointer') {
      await state.tick();
      assert.deepEqual(state.player.point,[.2,.8]);
    }
    state.reducedMotion.matches = true;
    state.reducedMotion.fire('change');
    assert.equal(state.timers.size,0);
    assert.equal(state.player.running,false);
  }
});

test('blocked wallpaper holds its frame without continuously polling or reading pointer input', async () => {
  let finishPointer;
  const state = openWallpaper({ getPointer: () => new Promise(resolve => { finishPointer = resolve; }) });
  await flush();
  assert.equal(state.player.running, false);
  assert.equal(state.timers.size, 0);

  state.emit('wallpaper-motion', true);
  assert.equal(state.player.running, true);
  assert.equal(state.timers.size, 1);
  const pending = state.tick();
  state.emit('wallpaper-motion', false);
  assert.equal(state.player.running, false);
  assert.equal(state.timers.size, 0);
  state.emit('wallpaper-motion', true);
  finishPointer([.2, .8]);
  await pending;
  assert.equal(state.player.points, 0);

  state.reducedMotion.matches = true;
  state.reducedMotion.fire('change');
  assert.equal(state.player.running, false);
  assert.equal(state.timers.size, 0);
  state.reducedMotion.matches = false;
  state.reducedMotion.fire('change');
  state.emit('wallpaper-scene', { id: 1, scene: { ...pointerScene, animation: 'still' } });
  await flush();
  assert.equal(state.player.running, false);
  assert.equal(state.timers.size, 0);
  state.emit('wallpaper-scene', { id: 2, scene: { ...pointerScene, interaction: 'ambient' } });
  await flush();
  assert.equal(state.player.running, true);
  assert.equal(state.timers.size, 0);
  state.window.fire('pagehide');
  assert.equal(state.player.running, false);
  assert.equal(state.events.size, 0);
});

test('stationary Pointer samples settle and movement restores the active rate', async () => {
  let point = [.2, .8];
  const state = openWallpaper({ snapshot: Promise.resolve(true), getPointer: async () => point });
  await flush();
  let confirmations = 0;
  state.player.confirmPointer = () => { confirmations++; };
  await state.tick();
  const activeDelay = state.nextDelay;
  for (let i = 0; i < 20; i++) await state.tick();
  assert.ok(confirmations > 0, 'the same sampled position remains a current contact reference');
  assert.equal(state.player.points, 1);
  assert.ok(state.nextDelay >= activeDelay * 2);

  point = [.7, .3];
  await state.tick();
  assert.deepEqual(state.player.point, point);
  assert.equal(state.player.points, 2);
  assert.equal(state.nextDelay, activeDelay);

  point = null;
  for (let i = 0; i < 20; i++) await state.tick();
  assert.equal(state.player.clears, 1);
  assert.ok(state.nextDelay >= activeDelay * 2);
  point = [.7, .3];
  await state.tick();
  assert.equal(state.player.points, 3);
  assert.equal(state.nextDelay, activeDelay);
});

test('Pointer recovers from interrupted desktop samples and resumes normal polling', async () => {
  const point = [.2, .8];
  let unavailable = false;
  const state = openWallpaper({ snapshot: Promise.resolve(true), getPointer: async () => {
    if (unavailable) throw Error('macOS did not return a cursor position.');
    return point;
  } });
  await flush();
  await state.tick();
  const activeDelay = state.nextDelay;
  assert.equal(state.player.points, 1);

  unavailable = true;
  await state.tick();
  const firstRetry = state.nextDelay;
  assert.ok(firstRetry > activeDelay);
  assert.equal(state.player.clears, 1);
  await state.tick();
  assert.ok(state.nextDelay > firstRetry);
  for (let failure = 0; failure < 6; failure++) await state.tick();
  const maxDelay = state.nextDelay;
  await state.tick();
  assert.equal(state.nextDelay, maxDelay);
  assert.equal(state.player.clears, 1);
  assert.equal(state.player.running, true);

  unavailable = false;
  await state.tick();
  assert.equal(state.player.points, 2);
  assert.deepEqual(state.player.point, point);
  assert.equal(state.nextDelay, activeDelay);
  unavailable = true;
  await state.tick();
  assert.equal(state.nextDelay, firstRetry);
  state.emit('wallpaper-motion', false);
  assert.equal(state.timers.size, 0);
});

test('a native shell without cursor sampling keeps playing and stops requesting the command', async () => {
  const state = openWallpaper({ snapshot: Promise.resolve(true), getPointer: async () => {
    throw 'Command get_wallpaper_pointer not found';
  } });
  await flush();
  await state.tick();
  assert.equal(state.player.running, true);
  assert.equal(state.timers.size, 0);
  state.emit('wallpaper-motion', false);
  state.emit('wallpaper-motion', true);
  assert.equal(state.player.running, true);
  assert.equal(state.timers.size, 0);
});

test('a failed or expired scene leaves the previous canvas and inputs in place', async () => {
  const state = openWallpaper({
    snapshot: Promise.resolve(true),
    canDraw: scene => scene.title !== 'Bad photo',
    claim: id => id !== 2,
  });
  await flush();
  const [previous] = state.canvases;
  const bad = { kind: 'image', image: 'data:image/png;base64,YQ==', title: 'Bad photo' };
  state.emit('wallpaper-scene', { id: 1, scene: bad });
  await flush();
  assert.equal(state.reports.length, 1);
  assert.equal(state.reports[0].id, 1);
  assert.equal(state.reports[0].ready, false);
  assert.deepEqual([...state.canvases], [previous]);
  assert.equal(previous.renderer.running, true);
  assert.equal(state.timers.size, 1);

  state.emit('wallpaper-scene', { id: 2, scene: { kind: 'city' } });
  await flush();
  assert.equal(state.reports.length, 1);
  assert.deepEqual([...state.canvases], [previous]);

  state.emit('wallpaper-scene', { id: 3, scene: { kind: 'space' } });
  await flush();
  assert.equal(state.reports[1].ready, true);
  assert.equal(state.canvases.size, 1);
  assert.equal(state.canvases.has(previous), false);
  assert.equal(previous.renderer.running, false);
  assert.equal(state.timers.size, 0);
});

test('a newer playback event takes precedence over the startup snapshot', async () => {
  let finishSnapshot;
  const state = openWallpaper({ snapshot: new Promise(resolve => { finishSnapshot = resolve; }) });
  await flush();
  state.emit('wallpaper-motion', false);
  finishSnapshot(true);
  await flush();
  assert.equal(state.player.running, false);
  assert.equal(state.timers.size, 0);
});

test('the old wallpaper is the only visible frame until native accepts its replacement', async () => {
  let acknowledge;
  const state = openWallpaper({
    snapshot: Promise.resolve(true),
    finish: () => new Promise(resolve => { acknowledge = resolve; }),
  });
  await flush();
  const [previous] = state.canvases;
  state.emit('wallpaper-scene', { id: 1, scene: { kind: 'space' } });
  await flush();
  const rejected = [...state.canvases][1];
  assert.equal(rejected.style.visibility, 'hidden');
  assert.equal(previous.renderer.running, true);
  acknowledge(false);
  await flush();
  assert.deepEqual([...state.canvases], [previous]);
  assert.equal(previous.renderer.running, true);

  state.emit('wallpaper-scene', { id: 2, scene: { kind: 'city' } });
  await flush();
  const approved = [...state.canvases][1];
  assert.equal(approved.style.visibility, 'hidden');
  acknowledge(true);
  await flush();
  assert.deepEqual([...state.canvases], [approved]);
  assert.equal(approved.style.visibility, '');
  assert.equal(previous.renderer.running, false);
});

test('the hidden native window stages its first paint before reporting readiness', async () => {
  let acknowledge;
  const state = openWallpaper({
    currentScene: null,
    finish: () => new Promise(resolve => { acknowledge = resolve; }),
  });
  await flush();
  state.emit('wallpaper-scene', { id: 1, scene: { kind: 'space' } });
  await flush();
  const [, draft] = state.canvases;
  assert.equal(draft.style.visibility, '');
  acknowledge(true);
  await flush();
  assert.deepEqual([...state.canvases], [draft]);
});

test('a rejected Playroom packet preserves the live wallpaper and its pointer polling', async () => {
  let loads = 0;
  const state = openWallpaper({ snapshot: true, loadPlayroom: async () => {
    loads++;
    return { createPlayroomWallpaper: () => { throw Error('Unsupported Playroom file version.'); } };
  } });
  await flush();
  const [original] = state.canvases;
  assert.equal(loads, 0);
  state.emit('wallpaper-scene', { id: 1, scene: { kind: 'playroom', study: { version: 42 } } });
  await flush();
  assert.equal(loads, 1);
  assert.deepEqual([...state.canvases], [original]);
  assert.equal(state.reports.at(-1).ready, false);
  await state.tick();
  assert.deepEqual(original.renderer.point, [.2, .8]);
});
