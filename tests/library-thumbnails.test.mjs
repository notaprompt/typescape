import test from 'node:test';
import assert from 'node:assert/strict';
import { observeThumbnails } from '../dist/library-thumbnails.js';

test('loads only visible thumbnails and ignores work completed after tab changes', async () => {
  let changes;
  let disconnected = false;
  const createObserver = callback => {
    changes = callback;
    return { observe() {}, disconnect() { disconnected = true; } };
  };
  const first = { width: 300, height: 150 };
  const second = { width: 300, height: 150 };
  const painted = [];
  let disposed = 0;
  let finishLoading;
  const thumbnails = observeThumbnails({}, (canvas, scene) => {
    painted.push(scene);
    return { dispose() { disposed++; } };
  }, createObserver);
  thumbnails.watch(first, async () => 'first');
  thumbnails.watch(second, () => new Promise(resolve => { finishLoading = resolve; }));
  assert.deepEqual(painted, []);
  changes([{ target: first, isIntersecting: true }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(painted, ['first']);
  changes([{ target: first, isIntersecting: false }, { target: second, isIntersecting: true }]);
  assert.equal(disposed, 1);
  assert.equal(first.width, 1);
  await new Promise(resolve => setImmediate(resolve));
  thumbnails.clear();
  finishLoading('second');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(disconnected, true);
  assert.deepEqual(painted, ['first']);
});

test('only two thumbnails decode at once and old jobs keep their slots until they settle', async () => {
  let intersect;
  const thumbnails = observeThumbnails({}, (_canvas, title) => {
    started.push(title);
    return { ready: new Promise(resolve => complete.set(title, resolve)), dispose() {} };
  }, callback => {
    intersect = callback;
    return { observe() {}, disconnect() {} };
  });
  const started = [];
  const complete = new Map();
  const canvases = ['One', 'Two', 'Three', 'Four'].map(name => ({ name }));
  const flush = () => new Promise(resolve => setImmediate(resolve));
  for (const canvas of canvases) thumbnails.watch(canvas, () => canvas.name);
  intersect(canvases.map(target => ({ target, isIntersecting: true })));
  await flush();
  assert.deepEqual(started, ['One', 'Two']);

  intersect([{ target: canvases[2], isIntersecting: false }]);
  complete.get('One')();
  await flush();
  assert.deepEqual(started, ['One', 'Two', 'Four']);

  thumbnails.clear();
  const next = {};
  thumbnails.watch(next, () => 'New tab');
  intersect([{ target: next, isIntersecting: true }]);
  await flush();
  assert.deepEqual(started, ['One', 'Two', 'Four']);
  complete.get('Two')();
  await flush();
  assert.deepEqual(started, ['One', 'Two', 'Four', 'New tab']);
  complete.get('Four')();
  complete.get('New tab')();
  thumbnails.clear();
  await flush();
});

test('plays only the latest requested visible card and stops on leave or suspension', async () => {
  let intersect;
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const events = [];
  const cards = [{ name: 'First' }, { name: 'Second' }];
  const waiting = new Map();
  const thumbnails = observeThumbnails({}, (canvas) => ({
    ready: new Promise(resolve => waiting.set(canvas, resolve)),
    start() { events.push(['start', canvas.name]); },
    stop() { events.push(['stop', canvas.name]); },
    dispose() {},
  }), callback => {
    intersect = callback;
    return { observe() {}, disconnect() {} };
  });
  for (const canvas of cards) thumbnails.watch(canvas, () => canvas.name);
  const [first, second] = cards;
  intersect(cards.map(target => ({ target, isIntersecting: true })));
  thumbnails.play(first);
  thumbnails.play(second);
  await flush();
  waiting.get(first)(true);
  waiting.get(second)(true);
  await flush();
  assert.deepEqual(events, [['start', 'Second']]);
  thumbnails.play(first);
  thumbnails.pause(second);
  intersect([{ target: first, isIntersecting: false }]);
  assert.deepEqual(events, [['start', 'Second'], ['stop', 'Second'], ['start', 'First'], ['stop', 'First']]);
  thumbnails.play(second);
  thumbnails.suspend(true);
  assert.deepEqual(events.slice(-2), [['start', 'Second'], ['stop', 'Second']]);
});

test('a covered Library holds loaded cards and defers thumbnails until reveal', async () => {
  const first = {}, second = {};
  const events = [];
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const thumbnails = observeThumbnails({}, (canvas, title) => {
    events.push(['loaded', title]);
    return {
      start() { events.push(['start', title]); },
      dispose() { events.push(['dispose', title]); },
      setOccluded(covered) { events.push(['covered', title, covered]); },
    };
  }, null);

  thumbnails.watch(first, async () => 'First');
  await flush();
  thumbnails.play(first);
  thumbnails.setOccluded(true);
  thumbnails.watch(second, async () => 'Second');
  await flush();
  assert.deepEqual(events, [['loaded', 'First'], ['start', 'First'], ['covered', 'First', true]]);

  thumbnails.setOccluded(false);
  await flush();
  assert.deepEqual(events.slice(-2), [['covered', 'First', false], ['loaded', 'Second']]);
});

test('visible presets rotate without input, while focus, pause and saved previews retain control', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let observe;
  const events = [];
  const thumbs = observeThumbnails({}, (_surface, name) => ({
    start() { events.push('play ' + name); },
    stop() { events.push('stop ' + name); },
    dispose() {},
  }), callback => {
    observe = callback;
    return { observe() {}, disconnect() {} };
  });
  t.after(() => thumbs.clear());
  const [train, game, saved] = [{}, {}, {}];
  thumbs.watch(train, () => 'train', true);
  thumbs.watch(game, () => 'game', true);
  thumbs.watch(saved, () => 'saved');
  observe([train, game, saved].map(target => ({ target, isIntersecting: true, intersectionRatio: 1 })));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['play train']);
  t.mock.timers.tick(3500);
  assert.equal(events.at(-1), 'play game');
  thumbs.play(saved);
  t.mock.timers.tick(10000);
  assert.equal(events.at(-1), 'play saved');
  thumbs.pause(saved);
  assert.equal(events.at(-1), 'play train');
  thumbs.setMotionEnabled(false);
  t.mock.timers.tick(10000);
  assert.equal(events.at(-1), 'stop train');
  observe([{ target: train, isIntersecting: true, intersectionRatio: .2 }]);
  thumbs.setMotionEnabled(true);
  assert.equal(events.at(-1), 'play game');
});
