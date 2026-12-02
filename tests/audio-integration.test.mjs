import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { AsciiRenderer as DesktopRenderer } from '../dist/renderer.js';

const source = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
function section(start, end) {
  const first = source.indexOf(start), last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first, `Audio integration section exists: ${start}`);
  return source.slice(first, last);
}
// Exercise the actual app helpers without starting the studio, browser capture,
// or a native process. Only the DOM, timer and IPC boundaries are substituted.
const helpers = section('let musicRequest = 0;', 'const RECIPE_INSTRUCTION')
  + section('function isStillScene(', 'async function exportHtml()')
  + section('function bindNativeControls()', 'function audioFeatures(')
  + section('function audioFeatures(', 'function ensureAudio()')
  + section('function showNativeStopFailure(', 'function bindAudioControls()');

async function harness({
  stillError, scene = { kind: 'coast', interaction: 'ambient' }, preparedId, growlOffset = 0,
  wallpaperPlaying = false, liveSnapshot, savedFollow = false, applyError, relay, stopError, startSystem,
  display = [160, 100], liveRenderSize,
} = {}) {
  const nodes = new Map(), events = new Map(), documentEvents = new Map(), timers = new Map(), calls = [], errors = [], notices = [];
  const frames = [], layouts = [], copies = [];
  let storedFollow = savedFollow === null ? null : String(savedFollow), liveRevision = 0, automaticRevision = 0, appliedScene;
  let localStops = 0;
  let timerId = 0;
  const byId = id => {
    if (!nodes.has(id)) nodes.set(id, {
      hidden: false, disabled: false, textContent: '', value: 0, classList: { toggle() {} },
      addEventListener(name, callback) { this[name] = callback; },
      close() { this.open = false; },
      focus() { context.document.activeElement = this; },
    });
    return nodes.get(id);
  };
  const context = vm.createContext({
    state: { scene, paused: true },
    audioInput: { stop() { localStops++; context.onLocalStop(); } }, renderer: { time: 3, phaseOffset: 0.25, growlOffset, clearAudio() {}, setAudio() {} }, byId,
    ensureAudio: async () => context.audioInput,
    AbortController, wallpaperInstall: undefined,
    localStorage: { getItem() { return storedFollow; }, setItem(key, value) { storedFollow = value; } },
    document: { body: { append() {} }, addEventListener: (name, listener) => documentEvents.set(name, listener) },
    element: () => ({ width: 160, height: 100, style: {}, remove() {},
      getContext() { return { drawImage(canvas, x, y, w, h) { copies.push([canvas.width, canvas.height, x, y, w, h]); } }; },
      toBlob: accept => accept({ arrayBuffer: async () => new ArrayBuffer(24) }) }),
    AsciiRenderer: class {
      static desktopOptions = DesktopRenderer.desktopOptions;
      ready = Promise.resolve(true);
      constructor(canvas, recipe, options) {
        this.scene = recipe;
        this.size = 'ready';
        if (liveRenderSize) [canvas.width, canvas.height] = liveRenderSize;
        layouts.push({ css: canvas.style.cssText, options });
      }
      static landscapeAsset(recipe) { return ['hollow-current', 'argent-reach'].includes(recipe.artMotion) ? 'art/film.mp4' : null; }
      async renderAt(time) { frames.push({scene: this.scene, time, phaseOffset:this.phaseOffset, growlOffset:this.growlOffset}); }
      dispose() {}
    },
    navigator: { mediaDevices: { getUserMedia() {}, getDisplayMedia() {} } },
    native: { event: { listen(name, handler) { events.set(name, handler); return Promise.resolve(() => events.delete(name)); } } },
    invoke: async (command, args, options) => {
      if (command === 'get_live_wallpaper_status') return wallpaperPlaying;
      if (command === 'wallpaper_display') return { builtin: args?.builtin ?? false, available: true };
      calls.push({ command, args, options });
      if (command === 'set_automatic_matching') { ++automaticRevision; return; }
      if (command === 'apply_wallpaper') {
        if (applyError) throw applyError;
        appliedScene = args.scene;
        ++liveRevision;
      }
      if (command === 'begin_matching_wallpaper') return args?.automatic
        ? {id: liveRevision, automaticId: automaticRevision, scene: appliedScene} : liveSnapshot;
      if (command === 'get_still_wallpaper_size') return args?.includePointSize ? display : display.pixels || display;
      if (command === 'prepare_still_scene') return typeof preparedId === 'function' ? preparedId(args.scene) : preparedId;
      if (command === 'set_wallpaper_audio') return relay?.(args.features);
      if (command === 'start_system_audio') return startSystem?.();
      if (command === 'stop_wallpaper' && stopError) throw stopError;
      if (command === 'finish_still_scene' && args.apply && stillError) throw stillError;
      if (['set_still_wallpaper', 'set_matching_wallpaper'].includes(command) && stillError) throw stillError;
    },
    reportError: error => errors.push(error?.message || String(error)),
    notify: message => notices.push(message),
    setTimeout: callback => { const id = ++timerId; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id),
  });
  vm.runInContext(helpers + `
    globalThis.onLocalStop = () => {
      deliverAudio(QUIET_AUDIO);
      if (!nativeAudioActive && !nativeAudioPending) showAudioState({status:'idle',source:null,name:''});
    };
    globalThis.audioTest = {
      chooseAudio, deliverAudio, stopMusic, prepareNativeAudio, bindNativeControls,
      setStillWallpaper() { return setStillWallpaper(byId('setStillWallpaper'), byId('exportDialog')); },
      start() { nativeAudioActive = true; showAudioState({status:'playing',source:'system',name:'System audio'}); },
      startLocal(source) { nativeAudioActive = false; showAudioState({status:'playing',source}); },
      snapshot() { return {active:nativeAudioActive,pending:nativeAudioPending,stopping:nativeAudioStopping,failed:nativeStopFailed,status:audioState.status}; }
    };`, context);
  const api = context.audioTest;
  await api.prepareNativeAudio(); api.start();
  return {
    api, byId, calls, errors, notices, frames, layouts, copies,
    select: recipe => { context.state.scene = recipe; },
    storedFollow: () => storedFollow,
    emit: payload => events.get('system-audio-state')({ payload }),
    playback: payload => events.get('live-wallpaper-status')({ payload }),
    playbackError: payload => events.get('playback-error')({ payload }),
    setStudioHidden(hidden) {
      context.document.hidden = hidden;
      documentEvents.get('visibilitychange')?.();
    },
    stopFromMenu: () => events.get('playback-stop-requested')(),
    localStops: () => localStops,
    focused: () => context.document.activeElement,
    timeout() { const pending = [...timers.values()]; timers.clear(); pending.forEach(callback => callback()); },
  };
}

test('a paused track delivers silence after the sample already in flight', async () => {
  let complete;
  const h = await harness({ scene: { kind: 'field', interaction: 'music' }, relay: value => {
    if (value.level === .7) return new Promise(resolve => { complete = resolve; });
  } });
  h.api.startLocal('file');
  const levels = () => h.calls.map(call => call.args.features.level);
  h.api.deliverAudio({ level: .7 });
  await new Promise(resolve => setImmediate(resolve));
  for (let i = 0; i < 80; i++) h.api.deliverAudio({ level: .3 });
  h.api.deliverAudio({});
  assert.deepEqual(levels(), [.7]);
  complete();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(levels(), [.7, 0]);
  assert.equal(h.byId('audioLevel').value, 0);
});

test('stopping a local track serializes the final silence before source handoff', async () => {
  let reject;
  const h = await harness({ scene: { kind: 'field', interaction: 'music' }, relay: value => {
    if (value.level === .8) return new Promise((_, fail) => { reject = fail; });
  } });
  h.api.startLocal('file');
  h.api.deliverAudio({ level: .8 });
  await new Promise(resolve => setImmediate(resolve));
  const stopped = h.api.stopMusic();
  const levels = () => h.calls.map(call => call.args.features.level);
  assert.deepEqual(levels(), [.8]);
  reject(Error('Transient relay failure'));
  assert.equal(await stopped, true);
  assert.deepEqual(levels(), [.8, 0]);
});

test('Stop live wallpaper follows native playback and returns keyboard focus when it disappears', async () => {
  const h = await harness();
  h.byId('stopNative').hidden = true;
  h.api.bindNativeControls();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.byId('stopNative').hidden, true);
  h.playback(true);
  assert.equal(h.byId('stopNative').hidden, false);
  h.byId('stopNative').focus();
  h.playback(false);
  assert.equal(h.byId('stopNative').hidden, true);
  assert.equal(h.focused(), h.byId('applyNative'));
});

test('native playback events take precedence over a stale startup status', async () => {
  let answer;
  const wallpaperPlaying = new Promise(resolve => { answer = resolve; });
  const h = await harness({ wallpaperPlaying });
  h.api.bindNativeControls();
  await new Promise(resolve => setImmediate(resolve));
  h.playback(false);
  answer(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.byId('stopNative').hidden, true);
});

test('a hidden studio shows an unexpected playback error when reopened', async () => {
  const h = await harness();
  h.api.bindNativeControls();
  h.setStudioHidden(true);
  h.playbackError('Live wallpaper stopped unexpectedly. Set it again to restart.');
  assert.deepEqual(h.errors, []);
  h.setStudioHidden(false);
  assert.deepEqual(h.errors, ['Live wallpaper stopped unexpectedly. Set it again to restart.']);
  h.setStudioHidden(true);
  h.setStudioHidden(false);
  assert.equal(h.errors.length, 1);
});

test('menu Stop releases either studio audio source without sending a duplicate native stop', async () => {
  for (const source of ['file', 'microphone']) {
    const h = await harness();
    h.api.bindNativeControls();
    h.api.startLocal(source);
    h.stopFromMenu();
    assert.equal(h.localStops(), 1);
    assert.equal(h.api.snapshot().status, 'idle');
    assert.equal(h.calls.length, 0);
  }

  const h = await harness();
  h.api.bindNativeControls();
  h.stopFromMenu();
  const stop = h.emit({ status: 'stopping' });
  assert.equal(h.api.snapshot().stopping, true);
  assert.equal(h.calls.length, 0);
  h.emit({ status: 'stop-error', message: 'System audio could not stop.' });
  await stop;
  assertStopVisibleAndSourcesBlocked(h);
  assert.equal(h.api.snapshot().failed, true);
  h.stopFromMenu();
  const retry = h.emit({ status: 'stopping' });
  h.emit({ status: 'idle' });
  await retry;
  assert.equal(h.api.snapshot().status, 'idle');
  assert.equal(h.api.snapshot().failed, false);
  assert.equal(h.calls.length, 0);
});

test('an early native stop failure remains retryable even before the menu event is delivered', async () => {
  const h = await harness();
  h.api.bindNativeControls();
  h.emit({ status: 'stop-error', message: 'System audio could not stop.' });
  assertStopVisibleAndSourcesBlocked(h);
  assert.equal(h.api.snapshot().failed, true);
  h.stopFromMenu();
  assert.equal(h.api.snapshot().failed, true);
  assert.equal(h.api.snapshot().stopping, false);
  assert.equal(h.localStops(), 1);
  h.emit({ status: 'idle' });
  assert.equal(h.api.snapshot().status, 'idle');
});

test('Stop live wallpaper also releases System audio and keeps an unsuccessful stop visible', async () => {
  const h = await harness();
  h.api.bindNativeControls();
  const stopped = h.byId('stopNative').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.calls.map(call => call.command), ['stop_wallpaper', 'stop_system_audio']);
  h.emit({ status: 'error', message: 'Capture is still stopping.' });
  await stopped;
  assertStopVisibleAndSourcesBlocked(h);
  assert.ok(h.errors.includes('Capture is still stopping.'));
  assert.deepEqual(h.notices, []);
});

test('a failed wallpaper stop leaves the running Music input alone', async () => {
  const h = await harness({ wallpaperPlaying: true, stopError: Error('Could not close the wallpaper.') });
  h.api.bindNativeControls();
  await new Promise(resolve => setImmediate(resolve));
  await h.byId('stopNative').click();
  assert.deepEqual(h.calls.map(call => call.command), ['stop_wallpaper']);
  assert.equal(h.localStops(), 0);
  assert.equal(h.api.snapshot().status, 'playing');
  assert.equal(h.byId('stopNative').hidden, false);
  assert.deepEqual(h.errors, ['Could not close the wallpaper.']);
});

test('the primary action sets Still and zero-speed scenes in macOS without opening Export', async () => {
  for (const [animation, speed] of [['still', 0.6], ['drift', 0]]) {
    const scene = { kind: 'field', fieldStyle: 'donut', animation, speed };
    const h = await harness({ scene, preparedId: 19 });
    h.api.bindNativeControls();
    assert.equal(h.byId('applyNative').textContent, 'Set macOS still wallpaper');
    const setting = h.byId('applyNative').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(h.calls.map(call => call.command), [
      'get_still_wallpaper_size', 'prepare_still_scene', 'finish_still_scene', 'stop_system_audio',
    ]);
    assert.equal(h.calls[1].args.phase, 0);
    assert.equal(h.byId('exportDialog').open, undefined);
    h.emit({ status: 'idle' });
    await setting;
    assert.equal(h.byId('applyNative').disabled, false);
    assert.equal(h.byId('applyNative').textContent, 'Set macOS still wallpaper');
  }
});

test('the primary action installs a live scene even when its studio preview is paused', async () => {
  const scene = { kind: 'field', fieldStyle: 'donut', animation: 'drift', speed: 0.6 };
  const h = await harness({ scene });
  h.api.bindNativeControls();
  assert.equal(h.byId('applyNative').textContent, 'Set live wallpaper');
  await h.byId('applyNative').click();
  assert.deepEqual(h.calls.map(call => call.command), ['apply_wallpaper']);
  assert.equal(h.calls[0].args.scene, scene);
  assert.equal(h.api.snapshot().active, true);
});

test('a pending direct still blocks a duplicate attempt from Export', async () => {
  let complete;
  const scene = { kind: 'field', fieldStyle: 'donut', animation: 'still', speed: 0.6 };
  const preparedId = new Promise(resolve => { complete = resolve; });
  const h = await harness({ scene, preparedId });
  h.api.bindNativeControls();
  const setting = h.byId('applyNative').click();
  assert.equal(h.byId('setStillWallpaper').disabled, true);
  h.byId('exportDialog').open = true;
  await h.byId('setStillWallpaper').click();
  h.byId('exportDialog').close();
  complete(37);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.calls.map(call => call.command), [
    'get_still_wallpaper_size', 'prepare_still_scene', 'finish_still_scene', 'stop_system_audio',
  ]);
  assert.deepEqual({ ...h.calls[2].args }, { id: 37, apply: true });
  h.emit({ status: 'idle' });
  await setting;
  assert.equal(h.byId('setStillWallpaper').disabled, false);
});

test('setting a macOS still stops System audio after the system accepts the wallpaper', async () => {
  const h = await harness();
  h.byId('exportDialog').open = true;
  const setting = h.api.setStillWallpaper();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.calls.map(call => call.command), [
    'get_still_wallpaper_size', 'set_still_wallpaper', 'stop_system_audio',
  ]);
  assert.equal(h.byId('exportDialog').open, false);
  assert.equal(h.api.snapshot().stopping, true);
  h.emit({ status: 'idle' });
  await setting;
  assert.equal(h.api.snapshot().active, false);
});

test('rejecting a macOS still keeps the current System audio and Export dialog', async () => {
  const h = await harness({ stillError: 'macOS rejected the test wallpaper.' });
  h.byId('exportDialog').open = true;
  await h.api.setStillWallpaper();
  assert.deepEqual(h.calls.map(call => call.command), ['get_still_wallpaper_size', 'set_still_wallpaper']);
  assert.deepEqual(h.errors, ['macOS rejected the test wallpaper.']);
  assert.equal(h.byId('exportDialog').open, true);
  assert.equal(h.api.snapshot().active, true);
});

test('a native still commits an ID at the current display size and phase, then stops Music', async () => {
  const scene = { kind: 'field', fieldStyle: 'donut', speed: 0.5, animation: 'drift' };
  const h = await harness({ scene, preparedId: 19 });
  h.byId('exportDialog').open = true;
  const setting = h.api.setStillWallpaper();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.calls.map(call => call.command), [
    'get_still_wallpaper_size', 'prepare_still_scene', 'finish_still_scene', 'stop_system_audio',
  ]);
  assert.equal(h.calls[1].args.scene, scene);
  assert.equal(h.calls[1].args.phase, 1.75);
  assert.deepEqual(Array.from(h.calls[1].args.size), [160, 100]);
  assert.deepEqual({ ...h.calls[2].args }, { id: 19, apply: true });
  h.emit({ status: 'idle' });
  await setting;
  assert.equal(h.api.snapshot().active, false);
});

test('closing Export during a native field render does not set a wallpaper or stop Music', async () => {
  let complete;
  const scene = { kind: 'field', fieldStyle: 'wake', speed: 0, animation: 'drift' };
  const preparedId = new Promise(resolve => { complete = resolve; });
  const h = await harness({ scene, preparedId, stillError: 'test handoff' });
  h.byId('exportDialog').open = true;
  const setting = h.api.setStillWallpaper();
  await new Promise(resolve => setImmediate(resolve));
  h.byId('exportDialog').close();
  complete(23);
  await setting;
  assert.deepEqual(h.calls.map(call => call.command), ['get_still_wallpaper_size','prepare_still_scene','finish_still_scene']);
  assert.deepEqual({ ...h.calls[2].args }, { id: 23, apply: false });
  assert.equal(h.calls[1].args.phase, 0);
  assert.equal(h.api.snapshot().active, true);
});

test('an unavailable native field render falls back to the studio capture', async () => {
  const scene = { kind: 'field', fieldStyle: 'ribbon', speed: 1, animation: 'still' };
  const h = await harness({ scene, preparedId: null, stillError: 'test handoff' });
  h.byId('exportDialog').open = true;
  await h.api.setStillWallpaper();
  assert.deepEqual(h.calls.map(call => call.command), [
    'get_still_wallpaper_size', 'prepare_still_scene', 'set_still_wallpaper',
  ]);
  assert.equal(h.calls[2].args.byteLength, 24);
});

test('a photo still carries the crop and chosen Growl phase into the native render', async () => {
  const scene = {
    kind: 'image', animation: 'growl', renderMode: 'painted', speed: 0.5,
    framing: [0.8, 0.3, 1.4], frames: ['snarl', 'growl'],
  };
  const h = await harness({ scene, growlOffset: 0.75, preparedId: 7, stillError: 'test handoff' });
  h.byId('exportDialog').open = true;
  await h.api.setStillWallpaper();
  assert.deepEqual(h.calls.map(call => call.command), [
    'get_still_wallpaper_size', 'prepare_still_scene', 'finish_still_scene', 'finish_still_scene',
  ]);
  assert.equal(h.calls[1].args.scene, scene);
  assert.equal(h.calls[1].args.phase, 1.75);
  assert.equal(h.calls[1].args.growlOffset, 0.75);
  assert.equal(h.calls[1].args.matchLive, undefined);
  assert.deepEqual({ ...h.calls[2].args }, { id: 7, apply: true });
  assert.deepEqual({ ...h.calls[3].args }, { id: 7, apply: false });
  assert.equal(h.api.snapshot().active, true);
});

test('manual match appears only during live playback, and the Mac follow option discloses persistence before opting in', async () => {
  const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  assert.match(html, /<button id="matchMenuBar"[^>]*aria-describedby="matchMenuBarNote"[^>]*hidden>/);
  assert.match(html, /<p id="matchMenuBarNote"[^>]*hidden>.*stays after playback stops\./);
  const h = await harness();
  h.api.bindNativeControls();
  await new Promise(resolve => setImmediate(resolve));
  const button = h.byId('matchMenuBar'), note = h.byId('matchMenuBarNote');
  assert.ok(button.hidden && !note.hidden);
  assert.equal(h.byId('followMenuBar').checked, false);
  assert.equal(h.byId('followMenuBarSetting').hidden, false);
  h.playback(true);
  assert.ok(!button.hidden && !note.hidden);
  button.focus();
  h.playback(false);
  assert.ok(button.hidden && !note.hidden);
  assert.equal(h.focused(), h.byId('setStillWallpaper'));
});

test('matching a native live scene uses its revision and neutral pose, even with another draft open', async () => {
  const scene = {kind:'field', fieldStyle:'donut', speed:0.5, animation:'drift'};
  const h = await harness({ liveSnapshot:{id:8, scene}, wallpaperPlaying:true, preparedId:31, growlOffset:0.8 });
  h.api.bindNativeControls();
  h.byId('exportDialog').open = true;
  await h.byId('matchMenuBar').click();
  assert.deepEqual(h.calls.map(call => call.command), [
    'begin_matching_wallpaper', 'get_still_wallpaper_size', 'prepare_still_scene', 'finish_still_scene',
  ]);
  assert.equal(h.calls[2].args.scene, scene);
  assert.deepEqual([h.calls[2].args.phase,h.calls[2].args.growlOffset], [0,0]);
  assert.equal(h.calls[2].args.matchLive, true);
  assert.deepEqual({...h.calls[3].args}, {id:31, apply:true, expectedLiveId:8});
  assert.equal(h.byId('exportDialog').open, false);
  assert.equal(h.api.snapshot().active, true);
  assert.equal(h.localStops(), 0);
});

test('matching a live film decodes frame zero and sends only its PNG plus guarded revision', async () => {
  const scene = {kind:'image', artMotion:'hollow-current', speed:1, animation:'flow'};
  const h = await harness({ liveSnapshot:{id:29, scene}, wallpaperPlaying:true, preparedId:31, growlOffset:0.8 });
  h.api.bindNativeControls();
  h.byId('exportDialog').open = true;
  await h.byId('matchMenuBar').click();
  assert.deepEqual(h.calls.map(call => call.command), [
    'begin_matching_wallpaper', 'get_still_wallpaper_size', 'set_matching_wallpaper',
  ]);
  assert.deepEqual(h.frames, [{scene,time:0,phaseOffset:0,growlOffset:0}]);
  assert.ok(ArrayBuffer.isView(h.calls[2].args));
  assert.equal(h.calls[2].args.byteLength, 24);
  assert.equal(h.calls[2].options.headers['x-typescape-live-id'], '29');
  assert.equal(h.api.snapshot().active, true);
});

test('a WebKit match uses the destination screen’s points and rasterizes at the live desktop scale', async () => {
  const scene = {kind:'image', renderMode:'painted', grain:.8, animation:'breathe', speed:1};
  for (const [pixels, points, liveRenderSize, enlarged] of [
    [[3456, 2234], [1728, 1117], [3456, 2234], false],
    [[3840, 2160], [3840, 2160], [3840, 2160], false],
    [[6016, 3384], [3008, 1692], [3840, 2160], true],
  ]) {
    const h = await harness({ liveSnapshot:{id:43, scene}, wallpaperPlaying:true, display:{pixels, points}, liveRenderSize });
    h.api.bindNativeControls();
    h.byId('exportDialog').open = true;
    await h.byId('matchMenuBar').click();
    assert.deepEqual(h.errors, []);
    assert.equal(h.calls.at(-1).command, 'set_matching_wallpaper');
    const [{css, options}] = h.layouts;
    assert.ok(css.endsWith(`width:${points[0]}px;height:${points[1]}px`));
    assert.deepEqual({...options}, {...DesktopRenderer.desktopOptions, pixelRatio:pixels[0]/points[0]});
    assert.deepEqual(h.copies, enlarged ? [[...liveRenderSize, 0, 0, ...pixels]] : []);
  }
});

test('a failed match or a missing live revision cannot install an ordinary still', async () => {
  for (const liveSnapshot of [null, {id:12, scene:{kind:'coast'}}]) {
    const h = await harness({liveSnapshot, wallpaperPlaying:true, stillError:'The live wallpaper changed.'});
    h.api.bindNativeControls();
    h.byId('exportDialog').open = true;
    await h.byId('matchMenuBar').click();
    assert.deepEqual(h.calls.map(call => call.command), liveSnapshot
      ? ['begin_matching_wallpaper', 'get_still_wallpaper_size', 'set_matching_wallpaper']
      : ['begin_matching_wallpaper']);
    assert.equal(h.errors.length, 1);
    assert.equal(h.api.snapshot().active, true);
    assert.equal(h.byId('exportDialog').open, true);
    assert.equal(h.byId('matchMenuBar').disabled, false);
  }
});

test('opting in follows two committed wallpapers using the native frame and film PNG paths', async () => {
  const field = {kind:'field', animation:'drift', speed:1};
  const film = {kind:'image', artMotion:'argent-reach', animation:'drift', speed:1};
  const h = await harness({scene:field, preparedId:21});
  h.api.bindNativeControls();
  await h.byId('applyNative').click();
  assert.deepEqual(h.calls.map(call => call.command), ['apply_wallpaper']);
  const checkbox = h.byId('followMenuBar');
  checkbox.checked = true;
  await checkbox.change();
  assert.equal(h.storedFollow(), 'true');
  assert.equal(h.calls.at(-1).command, 'set_automatic_matching');
  await h.byId('applyNative').click();
  h.select(film);
  await h.byId('applyNative').click();
  const command = name => h.calls.filter(call => call.command === name);
  assert.deepEqual(command('begin_matching_wallpaper').map(call => call.args.automatic), [true,true]);
  assert.deepEqual({...command('finish_still_scene')[0].args}, {id:21,apply:true,expectedLiveId:2,automaticId:1});
  assert.deepEqual({...command('set_matching_wallpaper')[0].options.headers}, {'x-typescape-live-id':'3','x-typescape-automatic-id':'1'});
  assert.equal(h.frames[0].scene, film);
  assert.equal(h.api.snapshot().active, true);
});

test('the native menu bar preference is registered and available to Studio alone', () => {
  const native = new URL('../src-tauri/', import.meta.url);
  const manifest = readFileSync(new URL('build.rs', native), 'utf8');
  assert.match(manifest, /"set_automatic_matching"/);
  for (const id of ['studio', 'wallpaper']) {
    const capability = JSON.parse(readFileSync(new URL('capabilities/' + id + '.json', native), 'utf8'));
    assert.equal(capability.permissions.includes('allow-set-automatic-matching'), id === 'studio');
  }
});

test('changing the wallpaper target uses the built-in display choice and playback locks it', async () => {
  const h = await harness();
  h.api.bindNativeControls();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.byId('wallpaperDisplayField').hidden, false);
  const select = h.byId('wallpaperDisplay');
  assert.equal(select.value, 'main');
  select.value = 'builtin';
  await select.change();
  assert.equal(select.value, 'builtin');
  assert.equal(select.disabled, false);
  h.playback(true);
  assert.equal(select.disabled, true);
  h.playback(false);
  assert.equal(select.disabled, false);
  assert.deepEqual(h.errors, []);
});

test('restoring the follow preference does not set a wallpaper, and a failed live apply leaves the desktop alone', async () => {
  const h = await harness({savedFollow:true,applyError:Error('Live playback unavailable.')});
  h.api.bindNativeControls();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.byId('followMenuBar').checked, true);
  assert.deepEqual(h.calls.map(call => call.command), ['set_automatic_matching']);
  await h.byId('applyNative').click();
  assert.deepEqual(h.calls.map(call => call.command), ['set_automatic_matching','apply_wallpaper']);
});

test('a delayed automatic render is discarded after Stop, opt-out, or a newer live apply', async () => {
  const field = {kind:'field', animation:'drift', speed:1};
  for (const action of ['stop','disable','replace']) {
    let release;
    const h = await harness({scene:field, savedFollow:true, preparedId: recipe =>
      recipe === field ? new Promise(resolve => { release = resolve; }) : 22});
    h.api.bindNativeControls();
    const first = h.byId('applyNative').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof release, 'function');
    assert.equal(h.byId('applyNative').disabled, false);
    let second;
    if (action === 'replace') {
      h.select({...field, fieldStyle:'ribbon'});
      second = h.byId('applyNative').click();
    } else if (action === 'disable') {
      const checkbox = h.byId('followMenuBar');
      checkbox.checked = false;
      await checkbox.change();
      assert.equal(h.storedFollow(), 'false');
    } else h.playback(false);
    release(11);
    await Promise.all([first, second]);
    const finishes = h.calls.filter(call => call.command === 'finish_still_scene').map(call => ({...call.args}));
    assert.deepEqual(finishes, action === 'replace'
      ? [{id:11,apply:false},{id:22,apply:true,expectedLiveId:2,automaticId:1}]
      : [{id:11,apply:false}]);
    assert.deepEqual(h.errors, []);
  }
});

test('a rejected automatic still keeps the live player and audio running', async () => {
  const h = await harness({savedFollow:true, stillError:Error('Automatic wallpaper storage is full.')});
  h.api.bindNativeControls();
  await h.byId('applyNative').click();
  assert.deepEqual(h.errors, ['Live wallpaper is running. Menu bar matching failed. Automatic wallpaper storage is full.']);
  assert.ok(!h.notices.includes('Live wallpaper set.'));
  assert.equal(h.api.snapshot().active, true);
  assert.ok(!h.calls.some(call => ['stop_wallpaper','stop_system_audio','set_still_wallpaper'].includes(call.command)));
});

function assertStopVisibleAndSourcesBlocked(h) {
  assert.equal(h.byId('musicControl').hidden, false, 'capture status stays visible even after React is Off');
  assert.equal(h.byId('audioStatus').hidden, false);
  for (const id of ['systemAudio', 'microphoneAudio', 'openAudio']) assert.equal(h.byId(id).disabled, true, `${id} must wait for capture to stop`);
}

test('native Stop command acknowledgement does not claim capture has stopped; idle confirmation does', async () => {
  const h = await harness();
  let settled = false;
  const stopped = h.api.stopMusic().then(value => { settled = true; return value; });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(h.calls.filter(call => call.command === 'stop_system_audio').length, 1);
  assert.equal(settled, false, 'IPC acknowledgement is not an idle event');
  assert.equal(h.api.snapshot().active, true); assert.equal(h.api.snapshot().stopping, true);
  assertStopVisibleAndSourcesBlocked(h);
  h.emit({ status: 'idle' });
  assert.equal(await stopped, true);
  assert.equal(h.api.snapshot().active, false); assert.equal(h.api.snapshot().status, 'idle');
  assert.equal(h.byId('musicControl').hidden, true); assert.equal(h.byId('openAudio').disabled, false);
});

test('a cancelled System audio start acknowledgement cannot stop the next capture', async () => {
  let finishFirstStart;
  let startCount = 0;
  const h = await harness({ scene: { kind: 'field', interaction: 'music' }, startSystem() {
    if (++startCount === 1) return new Promise(resolve => { finishFirstStart = resolve; });
  } });
  h.emit({ status: 'idle' });
  const first = h.api.chooseAudio('system');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(startCount, 1);
  const stopped = h.api.stopMusic();
  h.emit({ status: 'idle' });
  assert.equal(await stopped, true);
  await h.api.chooseAudio('system');
  h.emit({ status: 'playing' });
  assert.equal(h.api.snapshot().status, 'playing');

  finishFirstStart();
  await first;
  const systemCommands = h.calls.map(({ command }) => command).filter(command => command.endsWith('_system_audio'));
  assert.deepEqual(systemCommands, ['start_system_audio', 'stop_system_audio', 'start_system_audio']);
});

test('native Stop timeout keeps the capture controls visible until a delayed idle confirms release', async () => {
  const h = await harness(), stopped = h.api.stopMusic();
  h.timeout(); assert.equal(await stopped, false);
  assert.equal(h.api.snapshot().active, true); assert.equal(h.api.snapshot().failed, true);
  assertStopVisibleAndSourcesBlocked(h);
  assert.ok(h.errors.some(message => /not confirmed stopping/.test(message)));
  h.emit({ status: 'playing' });
  assert.equal(h.api.snapshot().failed, true, 'a late playing event cannot release the stop failure');
  h.emit({ status: 'idle' });
  assert.equal(h.api.snapshot().active, false); assert.equal(h.api.snapshot().failed, false);
  assert.equal(h.byId('musicControl').hidden, true); assert.equal(h.byId('openAudio').disabled, false);
});

test('native Stop error retains a retryable state and a confirmed retry releases it', async () => {
  const h = await harness(), stopped = h.api.stopMusic();
  h.emit({ status: 'error', message: 'Capture is still stopping.' });
  assert.equal(await stopped, false); assertStopVisibleAndSourcesBlocked(h);
  assert.equal(h.api.snapshot().failed, true);
  const retry = h.api.stopMusic();
  assert.equal(h.calls.filter(call => call.command === 'stop_system_audio').length, 2);
  h.emit({ status: 'idle' }); assert.equal(await retry, true);
  assert.equal(h.api.snapshot().active, false); assert.equal(h.api.snapshot().failed, false);
  assert.equal(h.byId('musicControl').hidden, true);
});

test('a frozen Music scene cannot start an audio source before motion is enabled', async () => {
  for (const setting of [{ animation: 'still', speed: .8 }, { animation: 'drift', speed: 0 }]) {
    const h = await harness({ scene: { kind: 'field', interaction: 'music', ...setting } });
    h.emit({ status: 'idle' });
    assert.equal(h.byId('openAudio').disabled, true);
    assert.equal(h.byId('microphoneAudio').disabled, true);
    assert.equal(h.byId('systemAudio').disabled, true);
    await h.api.chooseAudio('system');
    assert.equal(h.calls.some(call => call.command === 'start_system_audio'), false);
  }
});

test('a fresh Mac matches the system background by default and keeps an explicit opt-out', async () => {
  for (const [stored, expected] of [[null, true], [false, false]]) {
    const h = await harness({scene:{kind:'field', animation:'drift', speed:1}, savedFollow:stored, preparedId:7});
    h.api.bindNativeControls();
    await h.byId('applyNative').click();
    assert.equal(h.byId('followMenuBar').checked, expected);
    assert.equal(h.calls.some(c => c.command === 'finish_still_scene' && c.args.apply), expected);
  }
});
