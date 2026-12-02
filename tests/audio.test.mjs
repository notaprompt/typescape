import test from 'node:test';
import assert from 'node:assert/strict';
import { AudioInput, createFeatureState, analyzeSamples } from '../dist/audio-input.js';

const silence = () => new Uint8Array(1024).fill(128);
const wave = () => Uint8Array.from({ length: 1024 }, (_, i) => 128 + Math.round(Math.sin(i / 7) * 65));
const spectrum = () => { const f = new Uint8Array(512); f.fill(225, 1, 5); return f; };

test('audio envelopes respond to bass attacks, settle on sustained tones and decay after silence', () => {
  const state = createFeatureState(), frequency = spectrum(), waveform = wave();
  const attack = analyzeSamples(frequency, waveform, 48000, state);
  assert.ok(attack.bass > 0); assert.ok(attack.level > 0); assert.ok(attack.beat > .5);
  let sustained;
  for (let i = 0; i < 90; i++) sustained = analyzeSamples(frequency, waveform, 48000, state);
  assert.ok(sustained.bass > .7); assert.ok(sustained.beat < .001, 'a steady tone must not invent repeated beats');
  let settled;
  for (let i = 0; i < 90; i++) settled = analyzeSamples(new Uint8Array(512), silence(), 48000, state);
  assert.ok(Object.values(settled).every(value => value >= 0 && value < .001));
  assert.ok(analyzeSamples(frequency, waveform, 48000, state).beat > .5);
});

test('feature analysis is finite and bounded for empty or malformed inputs', () => {
  const result = analyzeSamples([NaN, Infinity, -999, 999999], [NaN], NaN, createFeatureState(), Infinity);
  assert.ok(Object.values(result).every(value => Number.isFinite(value) && value >= 0 && value <= 1));
  assert.deepEqual(analyzeSamples([], [], 0), { bass: 0, mid: 0, high: 0, level: 0, beat: 0 });
});

function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function fakeTrack(kind) {
  return { kind, stopped: 0, listeners: {}, stop() { this.stopped++; }, addEventListener(name, callback) { this.listeners[name] = callback; } };
}
function fakeStream(tracks) { return { getTracks: () => tracks, getAudioTracks: () => tracks.filter(t => t.kind === 'audio') }; }
function environment(mediaDevices, { resume } = {}) {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalContext = globalThis.AudioContext;
  const contexts = [];
  class Context {
    constructor() { this.state = 'running'; this.sampleRate = 48000; this.destination = {}; this.closed = 0; this.connections = []; contexts.push(this); }
    createAnalyser() { return { fftSize: 1024, frequencyBinCount: 512, connect: target => this.connections.push(target), disconnect() {}, getByteFrequencyData: data => data.fill(0), getByteTimeDomainData: data => data.fill(128) }; }
    createMediaStreamSource() { return { connect: target => this.connections.push(target), disconnect() {} }; }
    createMediaElementSource() { return { connect: target => this.connections.push(target), disconnect() {} }; }
    resume() {
      if (resume) return resume(this);
      this.state = 'running'; return Promise.resolve();
    }
    suspend() { this.state = 'suspended'; return Promise.resolve(); }
    close() { this.closed++; this.state = 'closed'; return Promise.resolve(); }
  }
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices } });
  globalThis.AudioContext = Context;
  return { contexts, restore() { if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator); else delete globalThis.navigator; if (originalContext) globalThis.AudioContext = originalContext; else delete globalThis.AudioContext; } };
}

test('constructing optional audio input never starts capture or an audio context', () => {
  let requested = 0; const env = environment({ getUserMedia: () => { requested++; } });
  try { const input = new AudioInput(); assert.equal(env.contexts.length, 0); assert.equal(requested, 0); input.dispose(); }
  finally { env.restore(); }
});

test('cancelled pending capture stops every track when permission eventually resolves', async () => {
  const permission = deferred(); const env = environment({ getDisplayMedia: () => permission.promise });
  const input = new AudioInput(), tracks = [fakeTrack('audio'), fakeTrack('video')];
  try {
    const pending = input.startSystemAudio(); input.stop(); permission.resolve(fakeStream(tracks));
    assert.equal(await pending, false); assert.ok(tracks.every(track => track.stopped === 1));
    assert.equal(env.contexts[0].closed, 1); assert.equal(input.state.status, 'idle');
  } finally { input.dispose(); env.restore(); }
});

test('sharing without audio releases the entire capture and reports the missing audio', async () => {
  const video = fakeTrack('video'); const env = environment({ getDisplayMedia: async () => fakeStream([video]) });
  const input = new AudioInput();
  try {
    await assert.rejects(input.startSystemAudio(), /audio sharing enabled/);
    assert.equal(video.stopped, 1); assert.equal(env.contexts[0].closed, 1); assert.equal(input.state.status, 'idle');
  } finally { input.dispose(); env.restore(); }
});

test('microphone analysis never connects to speakers and pause releases capture', async () => {
  const track = fakeTrack('audio'); const env = environment({ getUserMedia: async () => fakeStream([track]) });
  const frames = [], input = new AudioInput({ onFeatures: value => frames.push(value) });
  try {
    assert.equal(await input.startMicrophone(), true);
    const context = env.contexts[0]; assert.equal(context.connections.includes(context.destination), false);
    assert.equal(input.state.status, 'playing'); input.pause();
    assert.equal(track.stopped, 1); assert.equal(context.closed, 1); assert.equal(input.timer, null);
    assert.deepEqual(frames.at(-1), { bass: 0, mid: 0, high: 0, level: 0, beat: 0 });
  } finally { input.dispose(); env.restore(); }
});

test('ending a display capture track closes its audio track too', async () => {
  const tracks = [fakeTrack('audio'), fakeTrack('video')]; const env = environment({ getDisplayMedia: async () => fakeStream(tracks) });
  const input = new AudioInput();
  try {
    await input.startSystemAudio(); tracks[1].listeners.ended();
    assert.ok(tracks.every(track => track.stopped === 1)); assert.equal(input.state.status, 'idle');
    assert.equal(env.contexts[0].closed, 1);
  } finally { input.dispose(); env.restore(); }
});

function fileEnvironment(options = {}) {
  const env = environment({}, options), originalAudio = globalThis.Audio;
  const originalCreate = URL.createObjectURL, originalRevoke = URL.revokeObjectURL;
  let revoked = 0, element;
  class FakeAudio {
    constructor() { element = this; this.paused = true; }
    play() { this.paused = false; return options.play?.() ?? Promise.resolve(); }
    pause() { this.paused = true; }
    removeAttribute(name) { if (name === 'src') this.src = ''; }
    load() {}
  }
  globalThis.Audio = FakeAudio; URL.createObjectURL = () => 'blob:local-test'; URL.revokeObjectURL = () => revoked++;
  return {
    contexts: env.contexts,
    get element() { return element; },
    get revoked() { return revoked; },
    restore() {
      env.restore();
      if (originalAudio) globalThis.Audio = originalAudio; else delete globalThis.Audio;
      URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke;
    },
  };
}

const localTrack = { name: 'test.wav', type: 'audio/wav', size: 10 };

test('file playback can pause and resume, then releases its URL, element and context', async () => {
  const env = fileEnvironment();
  const input = new AudioInput();
  try {
    assert.equal(await input.loadFile(localTrack), true);
    const element = env.element;
    const context = env.contexts[0]; assert.ok(context.connections.includes(context.destination));
    input.pause(); assert.equal(input.state.status, 'paused'); assert.equal(element.paused, true); assert.equal(env.revoked, 0);
    assert.equal(await input.play(), true); assert.equal(input.state.status, 'playing');
    input.stop(); assert.equal(context.closed, 1); assert.equal(env.revoked, 1); assert.equal(element.src, ''); assert.equal(element.paused, true);
  } finally {
    input.dispose(); env.restore();
  }
});

test('a stalled file start surfaces Play and can retry the same file', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const neverResumed = deferred();
  let mayPlay = false;
  const env = fileEnvironment({
    resume(context) {
      if (!mayPlay) return neverResumed.promise;
      context.state = 'running'; return Promise.resolve();
    },
  });
  const notice = [];
  const input = new AudioInput({ onError: error => notice.push(error.message) });
  try {
    const pending = input.loadFile(localTrack);
    t.mock.timers.tick(3000);
    await new Promise(setImmediate);
    assert.equal(input.state.status, 'paused');
    assert.equal(await pending, false);
    assert.equal(input.state.name, localTrack.name);
    assert.equal(env.element.paused, true);
    assert.equal(env.revoked, 0);
    assert.match(notice.at(-1), /Press Play/);
    mayPlay = true;
    assert.equal(await input.play(), true);
    assert.equal(input.state.status, 'playing');
  } finally {
    input.dispose(); env.restore();
  }
});

test('a rejected play can recover while resume is pending and Stop cancels the retry', async () => {
  const resume = deferred(), play = deferred();
  const denied = Object.assign(new Error('Gesture needed'), { name: 'NotAllowedError' });
  let first = true;
  const env = fileEnvironment({
    resume: () => resume.promise,
    play: () => {
      if (first) { first = false; return Promise.reject(denied); }
      return play.promise;
    },
  });
  const input = new AudioInput();
  try {
    const pending = input.loadFile(localTrack);
    await new Promise(setImmediate);
    assert.equal(input.state.status, 'paused');
    assert.equal(await pending, false);
    const retry = input.play();
    input.stop();
    const cancelled = await Promise.race([retry, new Promise(resolve => setImmediate(() => resolve('pending')))]);
    assert.equal(cancelled, false);
    resume.resolve(); play.resolve();
    await new Promise(setImmediate);
    assert.equal(input.state.status, 'idle');
    assert.equal(env.revoked, 1);
    assert.equal(input.timer, null);
  } finally {
    input.dispose(); env.restore();
  }
});
