import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Exercise the standalone export's real math without constructing a browser canvas.
const source = readFileSync(new URL('../dist/renderer.js', import.meta.url), 'utf8');
function runtime(globals = {}) {
  return vm.runInNewContext(
    source.replace('export class AsciiRenderer', 'class AsciiRenderer')
      + ';({sobelEdges,edgeCharacter,keepPreviousGlyph,AsciiRenderer,RippleField,FieldEngine,greenery,VegetationWind,windFlow,butterflyPose,growlPose:AsciiRenderer.prototype.growlPose})',
    globals,
  );
}
const { sobelEdges, edgeCharacter, keepPreviousGlyph, growlPose, AsciiRenderer, RippleField } = runtime();

test('wind follows source greens and stays available when the camera is still at zero speed', () => {
  const {greenery} = runtime();
  assert.ok(greenery(47,128,36) > .95);
  for (const rgb of [[236,212,184], [122,171,219], [249,245,237], [25,25,25]]) {
    assert.equal(greenery(...rgb), 0);
  }
  const renderer = Object.create(AsciiRenderer.prototype);
  renderer.running = true;
  renderer.scene = {kind: 'image', speed: 0, animation: 'still', vegetationWind: 'ambient'};
  assert.equal(AsciiRenderer.authoredPeriod(renderer.scene), 8);
  assert.equal(renderer.canReact('pointer'), false);
  renderer.scene.vegetationWind = 'pointer';
  assert.equal(renderer.canReact('pointer'), true);
  assert.equal(renderer.canReact('music'), false);
  renderer.occluded = true;
  assert.equal(renderer.canReact('pointer'), false);
  renderer.scene.vegetationWind = 'off';
  assert.equal(AsciiRenderer.authoredPeriod(renderer.scene), undefined);
});

test('vegetation outside the bottom of a photo is detected and a photo with no foliage allocates no warp', () => {
  const mask = new Uint8ClampedArray(20*20*4);
  const {VegetationWind} = runtime({document: {createElement: () => ({
    getContext: () => ({getImageData: () => ({data: mask})})
  })}});
  const renderer = {width: 20, height: 20, imageCrop() {}, scene: {renderMode: 'creature'}};
  const ctx = {save(){}, resetTransform(){}, fillRect(){}, restore(){}};
  const plate = {width: 20, height: 20, getContext: () => ctx};
  assert.equal(new VegetationWind(renderer, {}, plate).mask, undefined);
  for (let y=2; y<8; y++) for (let x=3; x<13; x++) mask.set([29,139,18,255],(y*20+x)*4);
  const wind = new VegetationWind(renderer, {}, plate);
  assert.ok(wind.bounds[3] <= .6);
  assert.ok(wind.mask.bytes.some(byte => byte > 0));
  assert.deepEqual(Array.from(wind.mask.bytes.slice(15*20*4)), Array(5*20*4).fill(0));
});

test('a photo butterfly is intermittent, enters and exits offscreen and closes its authored cycle', () => {
  const {butterflyPose,windFlow} = runtime();
  const skyline = new Float32Array(32).fill(.72);
  assert.equal(butterflyPose(0,skyline),null);
  assert.ok(butterflyPose(1.1,skyline).x<0);
  assert.ok(butterflyPose(8.9,skyline).x>1);
  assert.equal(butterflyPose(13,skyline),null);
  assert.deepEqual(butterflyPose(4,skyline),butterflyPose(28,skyline));
  assert.notEqual(butterflyPose(4,skyline).fold,butterflyPose(4.09,skyline).fold);
  assert.equal(AsciiRenderer.authoredPeriod({kind:'image',butterflyPass:true}),24);
  assert.deepEqual(windFlow(.5,.5,1,null,1),windFlow(.5,.5,9,null,1));
});

test('the photo glyph grid retains the requested detail on desktop and follows Metal on tall crops', () => {
  for (const [width, height, columns, rows] of [
    [3456, 2234, 250, 102], [900, 1350, 250, 237],
    [32, 1800, 14, 512], [1, 3200, 1, 512],
  ]) {
    const renderer = {canvas: {getBoundingClientRect: () => ({width, height})},
      pixelRatio: 1, scene: {kind: 'image', renderMode: 'creature', charset: 'braille', density: 250}};
    const layout = AsciiRenderer.prototype.layout.call(renderer);
    assert.deepEqual([layout.cols, layout.rows], [columns, rows]);
  }
});

function pngHeader(width, height) {
  const header = Buffer.alloc(33);
  header.set(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

const photoURL = (bytes, type = 'png') => `data:image/${type};base64,${bytes.toString('base64')}`;

test('oversized scene artwork never reaches either decoder, including portable playback', async () => {
  let browserDecodes = 0;
  const { AsciiRenderer: Renderer } = runtime({
    Blob, atob,
    createImageBitmap() { browserDecodes++; return {}; },
    Image: class { set src(_source) { browserDecodes++; this.onload(); } },
  });
  for (const bytes of [pngHeader(6000, 5000), pngHeader(8193, 100)]) {
    const source = photoURL(bytes);
    const lease = Renderer.retainPhoto(source);
    try {
      assert.equal(await lease.ready, null);
      assert.match(lease.error.message, /25 megapixels/);
    } finally {
      lease.release();
    }
    const portable = Object.assign(Object.create(Renderer.prototype), {
      imageSources: [source], loadToken: 0, render() {},
    });
    portable.loadPhotos();
    assert.equal(await portable.ready, false);
  }
  assert.equal(browserDecodes, 0);
});

test('original photo checks accept typical 48 MP cameras and enforce the original input budget', async () => {
  const jpeg = (width, height) => {
    // Progressive SOF after an APP segment and an FF fill byte.
    const header = Buffer.from('ffd8ffe10004abcdffffc2000b080000000001011100', 'hex');
    header.writeUInt16BE(height, 14);
    header.writeUInt16BE(width, 16);
    return header;
  };
  const original = jpeg(8000, 6000);
  const { AsciiRenderer: Renderer } = runtime({ Blob, atob });
  await Renderer.checkPhotoFile(new Blob([original]), 'image/jpeg');
  assert.equal(Renderer.checkGeneratedPhoto(photoURL(original, 'jpeg')), 'image/jpeg');
  await assert.rejects(Renderer.checkPhotoFile(new Blob([jpeg(9000, 8000)]), 'image/jpeg'), /64 megapixels/);
  await assert.rejects(Renderer.checkPhotoFile(new Blob([jpeg(16385, 100)]), 'image/jpeg'), /16384 pixels/);
  await assert.rejects(Renderer.checkPhotoFile(new Blob([original]), 'image/png'), /invalid/);
});

test('WebP artwork headers cover lossless, extended, and lossy files with padded chunks', () => {
  const webp = (...chunks) => {
    const body = Buffer.concat([Buffer.from('WEBP'), ...chunks.map(([tag, data]) => {
      const chunk = Buffer.alloc(8 + data.length + (data.length & 1));
      chunk.write(tag);
      chunk.writeUInt32LE(data.length, 4);
      data.copy(chunk, 8);
      return chunk;
    })]);
    const header = Buffer.from('RIFF0000');
    header.writeUInt32LE(body.length, 4);
    return photoURL(Buffer.concat([header, body]), 'webp');
  };
  const canvas = (width, height) => {
    const header = Buffer.alloc(10);
    header.writeUIntLE(width - 1, 4, 3);
    header.writeUIntLE(height - 1, 7, 3);
    return header;
  };
  const lossless = Buffer.from('2f00000000', 'hex');
  lossless.writeUInt32LE((1024 - 1) | ((768 - 1) << 14), 1);
  const lossy = Buffer.from('0000009d012a00040003', 'hex');
  const { AsciiRenderer: Renderer } = runtime({ atob });
  for (const source of [
    webp(['VP8L', lossless]),
    webp(['VP8 ', lossy]),
    webp(['VP8X', canvas(1024, 768)], ['ICCP', Buffer.from('a')], ['VP8L', lossless]),
  ]) assert.equal(Renderer.checkGeneratedPhoto(source), 'image/webp');
  assert.throws(() => Renderer.checkGeneratedPhoto(webp(['VP8X', canvas(16385, 768)])), /16384 pixels/);
  assert.throws(() => Renderer.checkGeneratedPhoto(webp(['VP8X', canvas(1024, 769)], ['VP8L', lossless])), /invalid/);
});

test('photo framing covers the viewport and reaches both image edges', () => {
  const image = { width: 400, height: 200 };
  const viewport = { width: 200, height: 200 };
  const draw = (framing, source = image) => {
    let placement;
    const bounds = AsciiRenderer.prototype.imageCrop.call({ ...viewport, scene: { framing } }, {
      drawImage(_source, ...args) { placement = args; },
    }, source, 100, 100);
    return { placement, bounds: { ...bounds } };
  };
  assert.deepEqual(draw(undefined).placement, [-50, 0, 200, 100]);
  assert.deepEqual(draw([1, 0.5, 1]).placement, [-100, 0, 200, 100]);
  assert.deepEqual(draw([0.5, 1, 2], { width: 200, height: 400 }).placement, [-50, -300, 200, 400]);
  assert.deepEqual(draw([1, 1, 2]).bounds, { x: -3, y: -1, width: 4, height: 2 });
});

test('painted wallpaper cache keeps the visible source pixels at Retina size', () => {
  const transforms=[];
  const ctx={setTransform(...args){transforms.push(args);},drawImage(){}};
  const {AsciiRenderer:Renderer}=runtime({
    document:{createElement(){return {getContext:()=>ctx};}},
  });
  const renderer=Object.assign(Object.create(Renderer.prototype),{
    width:1728,height:1117,dpr:2,photoPlatesOnly:true,
    scene:{palette:'original',framing:[1,.5,1]},
  });
  const dimensions=plate=>[plate.width,plate.height];
  const photo={width:1672,height:941};
  assert.deepEqual(dimensions(renderer.paintedPlate(photo)),[1456,941]);
  assert.deepEqual(transforms.at(-1),[1456/1728,0,0,941/1117,0,0]);
  renderer.scene.framing=[1,.5,2];
  assert.deepEqual(dimensions(renderer.paintedPlate(photo)),[728,471]);
  renderer.scene.framing=[1,.5,1];
  assert.deepEqual(dimensions(renderer.paintedPlate({width:5000,height:3500})),[3456,2234]);
  renderer.fullSizePaintedPlates=true;
  assert.deepEqual(dimensions(renderer.paintedPlate(photo)),[3456,2234]);
  renderer.fullSizePaintedPlates=false;
  renderer.photoPlatesOnly=false;
  assert.deepEqual(dimensions(renderer.paintedPlate(photo)),[3456,2234]);
});

test('scheduled playback keeps a quiet photo frame without stalling its clock or skipping an explicit draw', () => {
  const draws=[];
  const player=Object.assign(Object.create(AsciiRenderer.prototype),{
    scene:{kind:'image',artMotion:'courtyard-cat',speed:1,animation:'breathe',grain:0,atmosphere:'none',renderMode:'painted'},
    imagePlates:[{}],ctx:{},cols:100,photoPlatesOnly:true,time:0,phaseOffset:0,last:null,lastTick:null,
    syncFrameLoop(){return true;},
    resize(){return true;},
    drawImageAnimation(phase){draws.push(phase);},
  });
  player.render(0);
  for(let ms=0;ms<=900;ms+=100)player.drawFrame(ms);
  assert.equal(draws.length,1,'keeps the already painted empty courtyard');
  assert.ok(Math.abs(player.photoFrameTime-.9)<1e-9,'keeps the current phase for a display refit');
  player.render(.9);
  assert.equal(draws.length,2,'explicit render remains deterministic');
  for(let ms=1000;ms<=18100;ms+=100)player.drawFrame(ms);
  assert.ok(draws.length>40);
  assert.ok(draws.at(-1)>=18,'renders the first frame with the cat gone');
  const count=draws.length;
  for(let ms=18200;ms<=18500;ms+=100)player.drawFrame(ms);
  assert.equal(draws.length,count,'leaves the stable courtyard painted after the crossing');
  player.scene.atmosphere='snow';
  player.drawFrame(18600);
  player.drawFrame(18700);
  assert.equal(draws.length,count+2,'animated atmosphere still repaints');
});

test('contour characters follow an edge, not its perpendicular gradient', () => {
  for (const [axis, expected] of [['x', '|'], ['y', '-']]) {
    const pixels = new Float32Array(25);
    for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
      pixels[y * 5 + x] = (axis === 'x' ? x : y) >= 2 ? 1 : 0;
    }
    const edges = sobelEdges(pixels, 5, 5);
    assert.ok(edges.magnitude[12] > .5);
    assert.equal(edgeCharacter(edges.direction[12]), expected);
  }
  assert.equal(sobelEdges(new Float32Array(25).fill(.5), 5, 5).magnitude[12], 0);
});

test('small matching changes keep the previous glyph; clear improvements replace it', () => {
  assert.equal(keepPreviousGlyph(.5, .48), true);
  assert.equal(keepPreviousGlyph(.5, .3), false);
  assert.equal(keepPreviousGlyph(0, 0), true);
});

test('growl visits all expressions and returns to rest; zero speed freezes it', () => {
  const context = { scene: { animation: 'growl', speed: 1 }, images: [1, 2, 3], growlOffset: 0 };
  assert.equal(growlPose.call(context, 0).intensity, 0);
  assert.equal(growlPose.call(context, 1.7).intensity, .5);
  assert.equal(growlPose.call(context, 2.5).intensity, 1);
  assert.equal(growlPose.call(context, 8).intensity, 0);
  context.scene.speed = 0;
  assert.equal(growlPose.call(context, 2.5).intensity, 0);
});

function clockHarness(options = {}) {
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    createElement: () => ({ getContext: () => ({}), getBoundingClientRect: () => ({ width: 0, height: 0 }) }),
  });
  const callbacks = new Map();
  let nextId = 0, timestamp = 0;
  const { AsciiRenderer: Renderer } = runtime({
    document,
    performance: { now: () => timestamp },
    requestAnimationFrame(callback) { callbacks.set(++nextId, callback); return nextId; },
    cancelAnimationFrame(id) { callbacks.delete(id); },
  });
  const frames = [];
  const renderer = new Renderer(document.createElement('canvas'), { animation: 'breathe', speed: 1 }, options);
  renderer.render = function (time) { this.time = time; frames.push(time); };
  return {
    renderer, frames,
    pending: () => callbacks.size,
    setHidden(hidden) {
      document.hidden = hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    tick(now) {
      timestamp = now;
      const [id, callback] = callbacks.entries().next().value;
      callbacks.delete(id);
      callback(now);
    },
  };
}

test('simulated 60Hz and 120Hz callbacks yield 60 renders per second without clock drift', () => {
  for (const refreshRate of [60, 120]) {
    const clock = clockHarness();
    clock.renderer.start();
    for (let i = 0; i < refreshRate * 10; i++) clock.tick(i * 1000 / refreshRate);
    assert.ok(Math.abs(clock.frames.length - 600) <= 1, `${refreshRate}Hz rendered ${clock.frames.length} frames`);
    assert.ok(Math.abs(clock.renderer.time - (10 - 1 / refreshRate)) < 1e-8);
  }
});

test('still and zero-speed playback leave no frame callbacks and resume from the held time', () => {
  for (const scene of [{ animation: 'still', speed: 1 }, { animation: 'breathe', speed: 0 }]) {
    const clock = clockHarness();
    clock.renderer.start();
    clock.tick(0);
    clock.tick(100);
    clock.renderer.setScene(scene);
    assert.equal(clock.pending(), 0);
    assert.equal(clock.renderer.running, true);
    assert.equal(clock.renderer.time, .1);
    clock.renderer.setScene({ animation: 'breathe', speed: 1 });
    assert.equal(clock.pending(), 1);
    clock.tick(5000);
    assert.equal(clock.renderer.time, .1);
    clock.tick(5020);
    assert.ok(Math.abs(clock.renderer.time - .12) < 1e-10);
  }
});

test('hidden tabs, sleep gaps and stop/resume do not jump the logical clock', () => {
  const clock = clockHarness();
  clock.renderer.start();
  clock.tick(0);
  clock.tick(100);
  assert.equal(clock.renderer.time, .1);
  clock.setHidden(true);
  assert.equal(clock.pending(), 0);
  clock.setHidden(false);
  assert.equal(clock.pending(), 1);
  clock.tick(5000);
  assert.equal(clock.renderer.time, .1);
  clock.tick(5010);
  assert.ok(Math.abs(clock.renderer.time - .11) < 1e-10);
  clock.tick(10000);
  assert.ok(Math.abs(clock.renderer.time - .11) < 1e-10);
  clock.renderer.stop();
  clock.renderer.start();
  clock.tick(30000);
  assert.ok(Math.abs(clock.renderer.time - .11) < 1e-10);
});

test('a suspended editor has no frame callback until it can draw again', () => {
  const clock = clockHarness();
  clock.renderer.start();
  clock.tick(100);
  clock.tick(150);
  clock.renderer.setSuspended(true);
  assert.equal(clock.pending(), 0);
  clock.renderer.setSuspended(false);
  assert.equal(clock.pending(), 1);
  clock.tick(2500);
  assert.equal(clock.renderer.time, .05);
  clock.renderer.stop();
  assert.equal(clock.pending(), 0);
});

test('a covered preview holds the canvas and logical clock without overriding manual Pause', () => {
  const clock = clockHarness();
  clock.renderer.start();
  clock.tick(100);
  clock.tick(150);
  const width = clock.renderer.canvas.width;
  clock.renderer.setOccluded(true);
  assert.equal(clock.pending(), 0);
  assert.equal(clock.renderer.canvas.width, width);
  assert.equal(clock.renderer.running, true);
  clock.renderer.setOccluded(false);
  clock.tick(2500);
  assert.equal(clock.renderer.time, .05);
  clock.renderer.setOccluded(true);
  clock.renderer.stop();
  clock.renderer.setOccluded(false);
  assert.equal(clock.pending(), 0);
});

test('an occluded preview defers direct paints from resizing or artwork completion until reveal', () => {
  const paints = [];
  const preview = Object.assign(Object.create(AsciiRenderer.prototype), {
    time: 0, resize() { paints.push(this.time); return false; },
    clearPointer() {}, clearAudio() {}, syncFrameLoop() {},
  });
  preview.setOccluded(true);
  preview.render(1);
  preview.render(2);
  assert.deepEqual(paints, []);
  preview.setOccluded(false);
  assert.deepEqual(paints, [2]);
  preview.setOccluded(true);
  preview.setOccluded(false);
  assert.deepEqual(paints, [2]);
});

test('native Studio visibility updates the active renderer, static variations and library previews', async () => {
  const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
  const binding = app.slice(app.indexOf('function bindStudioVisibility('), app.indexOf('function bindLibraryPlayroom('));
  const previews = Array.from({ length: 6 }, () => ({ covered: [], setOccluded(value) { this.covered.push(value); } }));
  let emit, reply, disconnected = false;
  const window = new EventTarget();
  const initial = new Promise(resolve => { reply = resolve; });
  vm.runInNewContext(binding + '\nbindStudioVisibility()', {
    window, studioOccluded: false, renderer: previews[0], variantRenderers: previews.slice(1, 3),
    libraryMotion: { player: previews[3] }, libraryThumbnails: previews[4], playroom: previews[5],
    native: { event: { async listen(_name, callback) { emit = callback; return () => { disconnected = true; }; } } },
    invoke: () => initial,
  });
  emit({ payload: false });
  reply(true);
  await new Promise(resolve => setImmediate(resolve));
  for (const preview of previews) assert.deepEqual(preview.covered, [true]);
  emit({ payload: true });
  window.dispatchEvent(new Event('pagehide'));
  emit({ payload: false });
  assert.equal(disconnected, true);
  for (const preview of previews) assert.deepEqual(preview.covered, [true, false]);
});

test('playback edits retain glyph plates and change speed without a phase jump', () => {
  const scene = {
    kind: 'image', image: 'local-image', frames: [], renderMode: 'creature',
    charset: 'mixed', palette: 'ice', density: 220, preserveAccent: true,
    speed: 1, glow: .3, grain: .25, seed: 17, subject: 'none', animation: 'breathe', atmosphere: 'none',
  };
  const plates = [{}], stars = [[1, 2, 3, 4]], history = [{}];
  const renderer = Object.assign(Object.create(AsciiRenderer.prototype), {
    scene, time: 20, phaseOffset: 0, imageSources: ['local-image'],
    imagePlates: plates, stars, creatureHistory: history,
    creatureReady: true, creatureFrame: 2, size: 'unchanged',
    render() {},
  });
  renderer.setScene({ ...scene, speed: .5, grain: .7, atmosphere: 'embers', animation: 'growl' });
  assert.equal(renderer.motionTime(20), 20);
  assert.equal(renderer.motionTime(22), 21);
  assert.equal(renderer.imagePlates, plates);
  assert.equal(renderer.creatureHistory, history);
  assert.equal(renderer.stars, stars);
  assert.equal(renderer.size, 'unchanged');
  renderer.setScene({ ...renderer.scene, palette: 'amber' });
  assert.equal(renderer.imagePlates.length, 0);
  assert.equal(renderer.creatureHistory, null);
  renderer.imagePlates = plates;
  renderer.setScene({ ...renderer.scene, framing: [.92, .4, 1.2] });
  assert.equal(renderer.imagePlates.length, 0);
  assert.deepEqual(renderer.imageSources, ['local-image']);
});

test('still and zero speed remain deterministic static states', () => {
  const renderer = Object.assign(Object.create(AsciiRenderer.prototype), {
    scene: { animation: 'still', speed: 1 }, phaseOffset: 11,
  });
  assert.equal(renderer.motionTime(2), 0);
  assert.equal(renderer.motionTime(100), 0);
  renderer.scene = { animation: 'breathe', speed: 0 };
  assert.equal(renderer.motionTime(2), 0);
  assert.equal(renderer.motionTime(100), 0);
});

test('an incomplete expression set stays at rest instead of transitioning to missing cels', () => {
  const context = { scene: { animation: 'growl', speed: 1 }, images: [1, null, 3], growlOffset: 0 };
  assert.equal(growlPose.call(context, 2.5).intensity, 0);
});

test('replacement artwork preserves the visible canvas until the current load settles', async () => {
  const requested = [], draws = [];
  const { AsciiRenderer: Renderer } = runtime({
    atob,
    Image: class { constructor() { requested.push(this); } },
  });
  const renderer = Object.assign(Object.create(Renderer.prototype), {
    time: 0, phaseOffset: 0, loadToken: 0, imageSources: [], images: [], imagePlates: [],
    imageLoading: false, dead: false,
    // Reaching resize can clear a canvas; pending images must never reach it.
    resize() { draws.push(this.image?.src || null); return false; },
  });
  const scene = image => ({ kind: 'image', image, seed: 17, speed: 1, animation: 'breathe', frames: [] });
  const [first, superseded, current, broken] = [321, 322, 323, 324].map(width => photoURL(pngHeader(width, 200)));
  renderer.setScene(scene(first));
  requested[0].onload();
  assert.equal(await renderer.ready, true);
  assert.deepEqual(draws, [first]);

  renderer.setScene(scene(superseded));
  const oldReady = renderer.ready;
  renderer.render(1);
  renderer.setScene(scene(current));
  requested[1].onload();
  assert.equal(await oldReady, false);
  assert.equal(renderer.imageLoading, true);
  assert.deepEqual(draws, [first], 'pending/stale loads never clear the displayed frame');
  requested[2].onload();
  assert.equal(await renderer.ready, true);
  assert.equal(renderer.imageLoading, false);
  assert.deepEqual(draws, [first, current]);

  renderer.setScene(scene(broken));
  requested[3].onerror();
  assert.equal(await renderer.ready, false, 'failed artwork is not represented as loaded');
  assert.equal(renderer.imageLoading, false);
  assert.equal(renderer.image, null);
  assert.deepEqual(draws, [first, current, null]);
});

test('Ripple puts bass and treble on the lit glyphs and leaves the dark water and mono ink alone', () => {
  const { FieldEngine } = runtime();
  const engine = Object.create(FieldEngine.prototype);
  const data = new Uint8ClampedArray(8);
  engine.prepareFallback = () => ({
    cols: 2, rows: 1, cw: 1, ch: 1, width: 2, masks: new Float32Array(18).fill(1),
    image: {data}, pixels: new Uint32Array(data.buffer), background: 0xff060504,
    coords: new Float32Array(8), column: new Float32Array(0),
  });
  engine.fallbackCtx = {putImageData() {}};
  const wave = {sample(x, y, sample) { sample.set(x < .5 ? [.4, .04, .04, 0] : [0, 0, 0, 0]); }};
  const quiet = {bass: 0, mid: 0, high: 0, level: 0};
  const bass = {...quiet, bass: .95, level: .85};
  const treble = {...quiet, high: .6, level: .5};
  function draw(audio, palette = 'original', interaction = 'music') {
    const scene = {fieldStyle: 'ripple', palette, interaction, seed: 37, glow: .5};
    engine.drawFallback(0, scene, 2, 1, 2, 1, 2, 3, ...engine.colors(palette), wave, null, audio);
    return Array.from(data);
  }
  for (const palette of ['original', 'ice']) {
    const low = draw(bass, palette), high = draw(treble, palette);
    assert.ok(low[0] > low[2] + 70, 'bass puts copper on the front of a ring');
    assert.ok(high[2] > high[0] + 70, 'treble puts cyan on the ring');
    assert.deepEqual(low.slice(4), [4, 5, 6, 255]);
    assert.deepEqual(high.slice(4), low.slice(4));
    assert.deepEqual(draw(quiet, palette), draw(quiet, palette, 'pointer'));
  }
  // Measured medians of same-loudness keyboard and percussion passages.
  const keys = draw({bass:.775, mid:.623, high:.278, level:.789}, 'ice');
  const drums = draw({bass:.573, mid:.754, high:.651, level:.800}, 'ice');
  assert.ok(keys[0] > keys[2] + 50 && drums[2] > drums[0] + 50);
  const mids = draw({bass:.25, mid:.68, high:.25, level:.7}, 'ice');
  assert.ok(mids[0] > mids[1] + 40 && mids[2] > mids[1] + 70);
  const monochrome = draw(bass, 'mono');
  assert.ok(Math.abs(monochrome[0] - monochrome[2]) < 12);
});

test('wave snapshots and fixed-step playback agree; seeking backward restores seeded state', () => {
  const direct = new RippleField(37, 'ripple'), playback = new RippleField(37, 'ripple');
  assert.ok(direct.heights.some(value => Math.abs(value) > .1), 'initial artwork is nonempty');
  direct.advance(2);
  playback.advance(0);
  for (let frame = 1; frame <= 120; frame++) playback.advance(frame / 60);
  assert.deepEqual(direct.packed, playback.packed);
  playback.advance(1);
  const rewind = new RippleField(37, 'ripple');rewind.advance(1);
  assert.deepEqual(playback.packed, rewind.packed);
  playback.advance(1000);
  assert.ok(playback.lastStepCount <= 8, 'catch-up remains bounded after a long gap');
});

test('wave impulses are bounded, affect only their own surface, and dissipate', () => {
  const active = new RippleField(17), untouched = new RippleField(17);
  active.advance(0);untouched.advance(0);
  const baseline = untouched.packed.slice();
  for (let i = 0; i < 100; i++) active.enqueue(.5, .5, 100);
  assert.equal(active.queue.length, 24);
  assert.equal(active.enqueue(NaN, .5, 1), false);
  active.advance(1 / 60);
  assert.notDeepEqual(active.packed, baseline);
  assert.deepEqual(untouched.packed, baseline);
  assert.ok(active.heights.every(value => Number.isFinite(value) && Math.abs(value) <= 2.5));
  assert.ok(active.velocities.every(value => Number.isFinite(value) && Math.abs(value) <= .800001));
  active.nextDrop = Infinity;
  const energy = field => field.heights.reduce((sum, height, i) => sum + height * height + field.velocities[i] ** 2, 0);
  for (let i = 0; i < 90; i++) active.step();
  const peak = energy(active);
  for (let i = 0; i < 900; i++) active.step();
  assert.ok(energy(active) < peak * .12, 'the disturbed surface relaxes');
});

function reactiveHarness(interaction = 'pointer') {
  let now = 1000;
  const { AsciiRenderer: Renderer } = runtime({ performance: { now: () => now } });
  const renderer = Object.assign(Object.create(Renderer.prototype), {
    scene: { kind: 'field', fieldStyle: 'ripple', interaction, speed: 1, animation: 'breathe', seed: 17 },
    running: true, dead: false, width: 1600, height: 900,
    pointer: { x: .5, y: .5, tx: .5, ty: .5, energy: 0, target: 0, active: false, down: false, lastEvent: 0, lastPhase: null },
    audio: { bass: 0, mid: 0, high: 0, level: 0, target: { bass: 0, mid: 0, high: 0, level: 0 }, lastBeat: 0, beats: 0 },
  });
  return { renderer, next: (ms = 200) => { now += ms; } };
}

test('a drag-enabled canvas tracks a finger while a scrolling preview keeps tap-only gestures', () => {
  for (const dragTouch of [false, true]) {
    const { renderer } = reactiveHarness();
    const listeners = new Map();
    renderer.inputListeners = [];
    renderer.canvas = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }),
      addEventListener: (type, fn) => listeners.set(type, fn),
    };
    renderer.bindPointerInput(dragTouch);
    listeners.get('pointerdown')({ pointerType: 'touch', clientX: 20, clientY: 80 });
    listeners.get('pointermove')({ pointerType: 'touch', clientX: 140, clientY: 30, buttons: 1 });
    assert.equal(renderer.pointer.active, dragTouch);
    if (dragTouch) assert.deepEqual([renderer.pointer.tx, renderer.pointer.ty], [.7, .3]);
    listeners.get('pointercancel')();
    assert.equal(renderer.pointer.active, false);
  }
});

test('pointer reactions require explicit mode and playback; motion and taps disturb the surface', () => {
  const { renderer, next } = reactiveHarness('ambient');
  assert.equal(renderer.setPointer(.4, .4, true), false);
  assert.equal(renderer.wave, undefined);
  renderer.scene.interaction = 'pointer';
  assert.equal(renderer.setPointer(.4, .4, true), true);
  assert.equal(renderer.wave.queue.length, 1);
  next();renderer.setPointer(.65, .45, false);
  assert.equal(renderer.wave.queue.length, 2);
  renderer.clearPointer();
  assert.equal(renderer.pointer.active, false);
  for (const state of ['paused', 'still', 'zero']) {
    renderer.running = state !== 'paused';renderer.scene.animation = state === 'still' ? 'still' : 'breathe';renderer.scene.speed = state === 'zero' ? 0 : 1;
    const count = renderer.wave.queue.length;
    assert.equal(renderer.impulse(), false);
    assert.equal(renderer.setPointer(.2, .2, true), false);
    assert.equal(renderer.wave.queue.length, count);
  }
});

test('music accepts bounded numeric features only in Music mode, with independent state', () => {
  const { renderer } = reactiveHarness('music'), other = reactiveHarness('music').renderer;
  assert.equal(renderer.setAudio({ bass: 1, mid: .5, high: .8, level: .7, beat: 1 }), true);
  assert.ok(renderer.wave.queue.length > 0);
  assert.equal(other.wave, undefined);
  renderer.updateInputs(0);renderer.updateInputs(1 / 30);
  assert.ok(renderer.audio.bass > 0 && renderer.audio.bass < 1);
  assert.ok(renderer.audio.high > 0);
  renderer.clearAudio();
  assert.equal(renderer.audio.level, 0);
  renderer.running = false;
  assert.equal(renderer.setAudio({ bass: 1, beat: 1 }), false);
  renderer.running = true;renderer.scene.interaction = 'ambient';
  assert.equal(renderer.setAudio({ bass: 1, beat: 1 }), false);
});

test('music releases stale levels and the beat buildup if its feed goes quiet', () => {
  const { renderer, next } = reactiveHarness('music');
  renderer.setAudio({ bass: .8, mid: .4, level: .8, beat: 1 });
  renderer.updateInputs(0);
  next(249);
  renderer.updateInputs(.249);
  assert.ok(renderer.audio.level > 0 && renderer.wave.musicPhrase.energy > 0);
  next(1);
  renderer.updateInputs(.250);
  assert.equal(renderer.audio.level, 0);
  assert.equal(renderer.audio.target.bass, 0);
  assert.equal(renderer.wave.musicPhrase.energy, 0);
  next(75);
  renderer.setAudio({ bass: .5, level: .5 });
  renderer.updateInputs(.325);
  assert.ok(renderer.audio.level > 0, 'fresh audio restores reaction');
});

test('distinct strong beats build one wider wave while sustained and separated hits settle', () => {
  const run = (hitAt, { field = 'wake', frames = 88, sampleMs = 50 } = {}) => {
    const { renderer, next } = reactiveHarness('music');
    renderer.scene.fieldStyle = field;
    const accents = [];
    for (let frame = 1; frame <= frames; frame++) {
      next(sampleMs);
      renderer.setAudio({ bass: .4, mid: .3, beat: hitAt(frame) });
      const drops = renderer.wave?.queue.splice(0) ?? [];
      const wide = drops.filter(drop => drop.radius >= .07);
      if (wide.length) accents.push([frame, Array.from(wide, drop => drop.strength)]);
    }
    return accents;
  };
  const hits = frame => frame % 11 === 0 ? .98 : 0;
  assert.deepEqual(run(hits), [[44, [1.32, -1.03]]]);
  assert.deepEqual(run(hits, { field: 'ripple' }), [[44, [1.32, -1.03]]]);
  assert.deepEqual(run(frame => frame % 11 === 0 ? .34 : 0), [[66, [1.32, -1.03]]]);
  assert.deepEqual(run(frame => frame % 11 === 0 ? .19 : 0), []);
  assert.deepEqual(run(() => .98), []);
  assert.deepEqual(run(frame => frame % 40 === 0 ? .98 : 0, { frames: 320 }), []);
});

test('a high-frequency attack makes paired wavelets, a held note settles and the next attack changes sides', () => {
  const { renderer, next } = reactiveHarness('music');
  const sample = high => {
    next(33);
    renderer.setAudio({ high, level: .38 });
    return Array.from(renderer.wave?.queue.splice(0) || []);
  };
  const first = sample(.65);
  assert.equal(first.length, 2);
  assert.ok(first[0].strength > 0 && first[1].strength < 0);
  for (let i = 0; i < 45; i++) assert.equal(sample(.65).length, 0);
  for (let i = 0; i < 18; i++) sample(.03);
  const second = sample(.65);
  assert.equal(second.length, 2);
  assert.ok((first[0].x - .5) * (second[0].x - .5) < 0);
});

test('one decaying kick envelope deposits only one bass ring', () => {
  const { renderer, next } = reactiveHarness('music');
  let count = 0;
  for (let n = 0; n < 18; n++) {
    next(33);
    renderer.setAudio({ beat: Math.exp(-n * .033 / .14), level: .4 });
    count += renderer.wave?.queue.splice(0).length || 0;
  }
  assert.equal(count, 1);
});

test('the same drum lands differently after bright and bass-heavy passages at equal level', () => {
  function nextKick(bands) {
    const { renderer, next } = reactiveHarness('music');
    for (let n = 0; n < 150; n++) {
      next(33);
      renderer.setAudio({ ...bands, beat: n === 0 ? .9 : 0, level: .5 });
      renderer.wave.queue.length = 0;
    }
    next(33);
    renderer.setAudio({ bass: .4, beat: .9, level: .5 });
    return renderer.wave.queue.find(drop => drop.radius > .03);
  }
  // Start the two histories with the same bass attack so both have the same drum sequence.
  const bright = nextKick({ bass: .22, high: .9 });
  const dark = nextKick({ bass: .9, high: .02 });
  assert.equal(bright.strength, dark.strength);
  assert.equal(bright.y, dark.y);
  assert.ok(Math.abs(bright.x - .5) > Math.abs(dark.x - .5) * 1.4);
});

test('clearing music discards an incomplete buildup', () => {
  const { renderer, next } = reactiveHarness('music');
  const send = beat => {
    next(50);
    renderer.setAudio({ bass: .4, beat });
    return renderer.wave?.queue.splice(0).filter(drop => drop.radius >= .07).length ?? 0;
  };
  for (let i = 1; i <= 33; i++) assert.equal(send(i % 11 === 0 ? .98 : 0), 0);
  renderer.clearAudio();
  for (let i = 1; i < 44; i++) assert.equal(send(i % 11 === 0 ? .98 : 0), 0);
  assert.equal(send(.98), 2);
});

test('wallpaper uses Retina backing pixels within a 4K budget and the editor keeps its own scale', () => {
  const { canvasScale } = vm.runInNewContext(source.replace('export class AsciiRenderer', 'class AsciiRenderer') + ';({canvasScale})');
  const width = 1728, height = 1117;
  const wallpaper = readFileSync(new URL('../dist/wallpaper.js', import.meta.url), 'utf8');
  assert.match(wallpaper, /validateScene\(scene\), AsciiRenderer\.desktopOptions/);
  const { maxPixels: budget, nativeResolution } = AsciiRenderer.desktopOptions;
  assert.equal(nativeResolution, true);
  assert.equal(canvasScale(width, height, 2, budget, true), 2);
  assert.equal(canvasScale(3840, 2160, 1, budget, true), 1);
  const displayScale = canvasScale(3008, 1692, 2, budget, true);
  assert.ok(Math.floor(3008 * displayScale) * Math.floor(1692 * displayScale) <= 3840 * 2160);
  assert.equal(canvasScale(600, 400, 2), 1.5);
});

test('a wallpaper Dither photo retains the small quantized plate for every cel', () => {
  const createCanvas = () => {
    const canvas = {};
    const ctx = {
      fillRect() {}, setTransform() {}, drawImage() {}, putImageData() {},
      getImageData: (_x, _y, w, h) => ({data: new Uint8ClampedArray(w * h * 4)}),
    };
    canvas.getContext = () => ctx;
    return canvas;
  };
  const { AsciiRenderer: Renderer } = runtime({document: {createElement: createCanvas}});
  const renderer = Object.assign(Object.create(Renderer.prototype), {
    width: 1728, height: 1117, dpr: 2, photoPlatesOnly: true,
    scene: {density: 200, palette: 'mono'},
    creatureSample: createCanvas(), creatureSampleCtx: createCanvas().getContext(),
  });
  const photo = { width: 3456, height: 2234 };
  const rest = renderer.ditherPlateFor(photo);
  const growl = renderer.ditherPlateFor(photo);
  assert.notEqual(rest, growl);
  assert.equal(rest.width, 400);
  assert.equal(rest.height, 259);
  assert.equal(growl.width, rest.width);
  assert.equal(growl.height, rest.height);
});

test('desktop frame limit keeps scene time at full speed', () => {
  const clock = clockHarness();
  clock.renderer.frameInterval = 1000 / 30;
  clock.renderer.start();
  for (let i = 0; i < 1200; i++) clock.tick(i * 1000 / 120);
  assert.ok(Math.abs(clock.frames.length - 300) <= 1);
  assert.ok(Math.abs(clock.renderer.time - (10 - 1 / 120)) < 1e-8);
});

test('quiet Studio Ripple paints at 30 fps and the first pointer, key impulse or music input restores 60', () => {
  for (const input of ['pointer', 'impulse', 'music']) {
    const { renderer, frames, tick, pending } = clockHarness({ adaptiveRipplePreview: true });
    const interaction = input === 'music' ? 'music' : 'pointer';
    renderer.setScene({ kind: 'field', fieldStyle: 'ripple', interaction, speed: .8, animation: 'breathe' });
    renderer.start();
    for (let i = 0; i <= 60; i++) {
      if (input === 'music') renderer.setAudio({ level: 0, bass: 0, mid: 0, high: 0, beat: 0 });
      tick(i * 1000 / 60);
    }
    const quietFrames = frames.length;
    assert.ok(quietFrames >= 30 && quietFrames <= 32, input + ' quiet frame count ' + quietFrames);
    const send = () => input === 'pointer' ? renderer.setPointer(.3, .6)
      : input === 'impulse' ? renderer.impulse() : renderer.setAudio({ beat: .8 });
    assert.equal(send(), true);
    tick(61 * 1000 / 60);
    assert.equal(frames.length, quietFrames + 1, input + ' paints on the next refresh');
    for (let i = 62; i <= 77; i++) tick(i * 1000 / 60);
    assert.equal(frames.length, quietFrames + 17);
    for (let i = 78; i <= 120; i++) tick(i * 1000 / 60);
    const settledFrames = frames.length;
    for (let i = 121; i <= 180; i++) {
      if (input === 'pointer') renderer.setPointer(.3, .6);
      if (input === 'music') renderer.setAudio({ level: 0, beat: 0 });
      tick(i * 1000 / 60);
    }
    assert.equal(frames.length - settledFrames, 30);
    assert.ok(Math.abs(renderer.time - 3) < 1e-8);
    renderer.stop();
    assert.equal(send(), false);
    assert.equal(pending(), 0);
  }
});

test('the preview cadence stays scoped to Ripple and preserves each other surface’s frame rate', () => {
  for (const [fieldStyle, options, count] of [
    ['ripple', {}, 60], ['wake', { adaptiveRipplePreview: true }, 60],
    ['ripple', { framesPerSecond: 15 }, 15], ['ripple', { framesPerSecond: 30 }, 30],
  ]) {
    const { renderer, frames, tick } = clockHarness(options);
    renderer.setScene({ kind: 'field', fieldStyle, interaction: 'ambient', speed: 1, animation: 'breathe' });
    frames.length = 0;
    renderer.start();
    for (let i = 0; i < 60; i++) tick(i * 1000 / 60);
    assert.equal(frames.length, count);
  }
});

test('the first Ripple impulse can paint on the next 120 Hz refresh after a quiet frame', () => {
  const { renderer, tick, frames } = clockHarness({ adaptiveRipplePreview: true });
  renderer.setScene({ kind: 'field', fieldStyle: 'ripple', interaction: 'pointer', animation: 'breathe', speed: 1 });
  renderer.start();
  tick(0);
  const count = frames.length;
  renderer.impulse();
  tick(1000 / 120);
  assert.equal(frames.length, count + 1);
});

test('millisecond-rounded WebKit refresh timestamps keep a moving Studio Ripple at 60 fps', () => {
  const { renderer, tick, frames } = clockHarness({ adaptiveRipplePreview: true });
  renderer.setScene({ kind: 'field', fieldStyle: 'ripple', interaction: 'pointer', animation: 'breathe', speed: 1 });
  renderer.start();
  frames.length = 0;
  for (let i = 0; i < 180; i++) {
    renderer.setPointer(.3 + i / 1000, .55);
    tick(Math.floor(i * 1000 / 60));
  }
  assert.equal(frames.length, 180);
});

test('a still wallpaper can render at an exact pixel size on a Retina display', () => {
  const { AsciiRenderer: Renderer } = runtime({ window: { devicePixelRatio: 2 } });
  const canvas = { getBoundingClientRect: () => ({ width: 3456, height: 2234 }) };
  const renderer = Object.assign(Object.create(Renderer.prototype), {
    canvas, base: {}, source: {}, ctx: { setTransform() {} }, scene: { kind: 'field', density: 180 },
    pixelRatio: 1, maxPixels: 3456 * 2234,
  });
  assert.equal(renderer.resize(), true);
  assert.equal(canvas.width, 3456);
  assert.equal(canvas.height, 2234);
});

test('hidden editor releases canvas buffers and draws the same scene when shown', () => {
  const bitmap = () => ({ width: 600, height: 400 });
  const { renderer, frames } = clockHarness();
  Object.assign(renderer, {
    canvas: bitmap(), base: bitmap(), source: bitmap(), creatureSample: bitmap(),
    creaturePlate: bitmap(), imagePlates: [bitmap()], time: 4,
  });
  renderer.setSuspended(true);
  assert.equal(renderer.canvas.width, 1);
  assert.equal(renderer.source.height, 1);
  assert.equal(renderer.imagePlates.length, 0);
  assert.equal(renderer.scene.speed, 1);
  assert.equal(renderer.time, 4);
  assert.equal(frames.length, 0);
  renderer.setSuspended(false);
  assert.deepEqual(frames, [4]);
});

test('studio previews share a decoded photo and release it when the last preview hides', async () => {
  const decodes = [];
  const { AsciiRenderer: Renderer } = runtime({
    Blob, atob,
    createImageBitmap() {
      const bitmap = { width: 3200, height: 1562, closed: false, close() { this.closed = true; } };
      decodes.push(bitmap);
      return Promise.resolve(bitmap);
    },
    Image: class { constructor() { throw Error('Expected a managed photo bitmap.'); } },
  });
  const canvas = () => ({ width: 640, height: 480 });
  const preview = () => Object.assign(Object.create(Renderer.prototype), {
    time: 4, phaseOffset: 0, loadToken: 0, imageSources: [], images: [], imagePlates: [],
    canvas: canvas(), base: canvas(), source: canvas(), creatureSample: canvas(),
    managedPhotoBitmaps: true, render() {},
  });
  const image = photoURL(pngHeader(3200, 1562));
  const prepared = Renderer.retainPhoto(image);
  assert.equal(await prepared.ready, decodes[0]);
  const first = preview(), second = preview();
  const scene = { kind: 'image', image, speed: 1, animation: 'breathe' };
  first.setScene(scene);
  second.setScene(scene);
  await Promise.all([first.ready, second.ready]);
  prepared.release();
  assert.equal(decodes.length, 1);
  assert.equal(first.image, second.image);
  first.setSuspended(true);
  assert.equal(first.image, null);
  assert.equal(decodes[0].closed, false);
  second.setSuspended(true);
  assert.equal(decodes[0].closed, true);
  assert.equal(first.scene.image, image);
  first.setSuspended(false);
  assert.equal(await first.ready, true);
  assert.equal(decodes.length, 2);
  assert.equal(first.time, 4);
});

test('a hidden studio preview decodes only the latest photo when shown', async () => {
  const decoded = [];
  const { AsciiRenderer: Renderer } = runtime({
    Blob, atob,
    async createImageBitmap(blob) {
      const width = new DataView(await blob.arrayBuffer()).getUint32(16);
      decoded.push(width);
      return { width, close() {} };
    },
  });
  const preview = Object.assign(Object.create(Renderer.prototype), {
    managedPhotoBitmaps: true, suspended: true, time: 4, loadToken: 0,
    imageSources: [], render() {},
  });
  for (const width of [3200, 3456]) {
    preview.setScene({ kind: 'image', image: photoURL(pngHeader(width, 2234)) });
    assert.equal(await preview.ready, true);
  }
  assert.deepEqual(decoded, []);
  preview.setSuspended(false);
  assert.equal(await preview.ready, true);
  assert.deepEqual(decoded, [3456]);
  assert.equal(preview.image.width, 3456);
  assert.equal(preview.time, 4);
});

test('the Studio holds expression bitmaps only during moving Growl and keeps the rest bitmap across motion edits', async () => {
  const decoded = [];
  const { AsciiRenderer: Renderer } = runtime({
    Blob, atob,
    async createImageBitmap(blob) {
      const width = new DataView(await blob.arrayBuffer()).getUint32(16);
      const bitmap = { width, closed: false, close() { this.closed = true; } };
      decoded.push(bitmap);
      return bitmap;
    },
  });
  const renderer = Object.assign(Object.create(Renderer.prototype), {
    managedPhotoBitmaps: true, time: 0, loadToken: 0, imageSources: [], imagePlates: [], render() {},
  });
  const [image, ...frames] = [1600, 1601, 1602].map(width => photoURL(pngHeader(width, 900)));
  const recipe = { kind: 'image', renderMode: 'painted', image, frames, speed: 1 };
  async function set(animation, speed = 1) {
    renderer.setScene({ ...recipe, animation, speed });
    assert.equal(await renderer.ready, true);
    assert.deepEqual(renderer.scene.frames, frames);
    return renderer.images;
  }
  const [rest] = await set('still');
  assert.equal(decoded.length, 1);
  for (const animation of ['drift', 'breathe']) {
    assert.equal((await set(animation))[0], rest);
    assert.equal(decoded.length, 1);
  }
  let expressions = (await set('growl')).slice(1);
  assert.equal(decoded.length, 3);
  assert.equal(renderer.growlPose(2.5).intensity, 1);
  const [restPlate, snarl, roar] = renderer.imagePlates = Array.from({ length: 3 }, () => ({ width: 1920, height: 1080 }));
  assert.equal((await set('growl', 0)).length, 1);
  assert.deepEqual(renderer.imagePlates, [restPlate]);
  assert.equal(restPlate.width, 1920);
  assert.equal(snarl.width * snarl.height + roar.width * roar.height, 2);
  assert.ok(expressions.every(bitmap => bitmap.closed));
  assert.equal(renderer.image, rest);
  assert.equal(rest.closed, false);
  expressions = (await set('growl')).slice(1);
  assert.equal(decoded.length, 5);
  assert.ok(expressions.every(bitmap => !bitmap.closed));
  assert.equal((await set('still')).length, 1);
  assert.ok(expressions.every(bitmap => bitmap.closed));
  assert.equal(renderer.image, rest);
});

test('switching to an unrelated Studio photo closes the previous bitmap before the next decode starts', async () => {
  const events = [];
  const { AsciiRenderer: Renderer } = runtime({
    Blob, atob,
    createImageBitmap() {
      events.push('decode');
      return Promise.resolve({ close() { events.push('close'); } });
    },
  });
  const renderer = Object.assign(Object.create(Renderer.prototype), {
    managedPhotoBitmaps: true, time: 0, loadToken: 0, imageSources: [], imagePlates: [], render() {},
  });
  for (const width of [1600, 1800]) {
    renderer.setScene({ kind: 'image', image: photoURL(pngHeader(width, 900)) });
    await renderer.ready;
  }
  assert.deepEqual(events, ['decode', 'close', 'decode']);
});

test('a hidden Growl preview abandons its remaining photo refit and resumes on reopen', async () => {
  const decodes = [], plates = [];
  const { AsciiRenderer: Renderer } = runtime({
    Blob, atob,
    createImageBitmap() {
      const bitmap = { close() {} };
      const index = decodes.length;
      const gated = Promise.withResolvers();
      decodes.push(() => gated.resolve(bitmap));
      return index === 0 ? gated.promise : Promise.resolve(bitmap);
    },
  });
  const canvas = () => ({ width: 640, height: 480 });
  const preview = Object.assign(Object.create(Renderer.prototype), {
    managedPhotoBitmaps: true, photoPlatesOnly: true, time: 4, loadToken: 0, imageSources: [],
    canvas: canvas(), creatureSample: canvas(), layout: () => ({ key: 'studio' }),
    imagePlateFor(image) { plates.push(image); return canvas(); },
    resizeSurface() {}, render() {},
  });
  const [image, ...frames] = [3200, 3330, 3456].map(width => photoURL(pngHeader(width, 2234)));
  preview.setScene({ kind: 'image', image, frames, animation: 'growl' });
  const oldRefit = preview.ready;
  assert.equal(decodes.length, 1);
  preview.setSuspended(true);
  preview.setSuspended(false);
  assert.equal(preview.ready, oldRefit);
  preview.setSuspended(true);
  decodes[0]();
  await oldRefit;
  assert.equal(decodes.length, 1);
  assert.equal(plates.length, 0);
  preview.setSuspended(false);
  assert.equal(await preview.ready, true);
  assert.equal(decodes.length, 4);
  assert.equal(preview.imagePlates.length, 3);
  assert.equal(preview.time, 4);
});

test('a photo decoded after its preview switches sources is closed instead of repainting', async () => {
  const pending = [];
  const { AsciiRenderer: Renderer } = runtime({ Blob, atob, createImageBitmap: () => new Promise(resolve => pending.push(resolve)) });
  const preview = Object.assign(Object.create(Renderer.prototype), {
    time: 0, loadToken: 0, imageSources: [], imagePlates: [], managedPhotoBitmaps: true, render() {},
  });
  preview.setScene({ kind: 'image', image: photoURL(pngHeader(320, 200)) });
  const replaced = preview.ready;
  preview.setScene({ kind: 'image', image: photoURL(pngHeader(321, 200)) });
  const oldBitmap = { closed: false, close() { this.closed = true; } };
  pending[0](oldBitmap);
  assert.equal(await replaced, false);
  assert.equal(oldBitmap.closed, true);
  const current = { close() {} };
  pending[1](current);
  assert.equal(await preview.ready, true);
  assert.equal(preview.image, current);
});

test('wallpaper keeps expression plates and reopens source bitmaps only when refitting', async () => {
  const pending = [];
  const framesQueued = new Map();
  const painted = [];
  let nextFrame = 0;
  const { AsciiRenderer: Renderer } = runtime({
    Blob, atob, window: { devicePixelRatio: 2 },
    document: { hidden: false },
    createImageBitmap: () => new Promise(resolve => pending.push(resolve)),
    requestAnimationFrame(callback) { framesQueued.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame(id) { framesQueued.delete(id); },
  });
  const rect = { width: 400, height: 300 };
  const preview = Object.assign(Object.create(Renderer.prototype), {
    time: 0, loadToken: 0, imageSources: [], imagePlates: [], images: [],
    managedPhotoBitmaps: true, photoPlatesOnly: true,
    canvas: { width: 1, getBoundingClientRect: () => rect },
    ctx: { setTransform() {} },
    base: {}, source: {}, creatureSample: {},
    drawBase() {},
    paintedPlate(image) {
      assert.equal(image.closed, false);
      painted.push(this.width);
      return { width: this.width * this.dpr };
    },
    render() {
      if (!this.imageLoading && this.resize()) this.prepareImagePlates();
    },
  });
  const finish = count => Array.from({ length: count }, () => {
    const image = { closed: false, close() { this.closed = true; } };
    pending.shift()(image);
    return image;
  });
  const finishSerial = async count => {
    const decoded = [];
    for (let index = 0; index < count; index++) {
      assert.equal(pending.length, 1, 'wallpaper decodes one expression at a time');
      decoded.push(...finish(1));
      await new Promise(setImmediate);
    }
    return decoded;
  };
  const [image, ...frames] = [400, 401, 402].map(width => photoURL(pngHeader(width, 300)));
  preview.setScene({ kind: 'image', renderMode: 'painted', image, frames, animation: 'growl' });
  const originals = await finishSerial(3);
  assert.equal(await preview.ready, true);
  assert.ok(originals.every(image => image.closed));
  assert.equal(preview.imagePlates.length, 3);
  assert.equal(preview.growlPose(2.5).intensity, 1);
  assert.equal(preview.canvas.width, 600);
  preview.render();
  assert.equal(pending.length, 0);

  rect.width = 450;
  preview.render();
  const partial = finish(1);
  await new Promise(setImmediate);
  pending.shift()(null);
  assert.equal(await preview.ready, false);
  assert.ok(partial.every(image => image.closed));
  assert.equal(preview.canvas.width, 600);
  preview.render();
  assert.equal(pending.length, 0, 'a failed refit does not retry on every frame');

  rect.width = 500;
  preview.start();
  assert.equal(framesQueued.size, 1);
  preview.render();
  const resizing = preview.ready;
  assert.equal(framesQueued.size, 0, 'animation waits while the resize decodes');
  assert.equal(preview.canvas.width, 600, 'the displayed frame survives while the refit decodes');
  rect.width = 520;
  const paintedBeforeResize = painted.length;
  const intermediate = await finishSerial(1);
  assert.ok(intermediate.every(image => image.closed));
  assert.equal(painted.length, paintedBeforeResize, 'outdated geometry never rasterizes the completed decode');
  assert.equal(preview.canvas.width, 600, 'an intermediate geometry is never displayed');

  const refit = await finishSerial(3);
  assert.equal(await resizing, true);
  assert.ok(refit.every(image => image.closed));
  assert.equal(preview.canvas.width, 780);
  assert.ok(preview.imagePlates.every(plate => plate.width === 780));
  assert.equal(framesQueued.size, 1, 'animation resumes after the final-sized frame');

  const recipe = { kind: 'image', renderMode: 'painted', image, frames };
  const displayedRest = preview.imagePlates[0];
  preview.setScene({ ...recipe, animation: 'drift' });
  assert.equal(await preview.ready, true);
  assert.equal(pending.length, 0, 'leaving Growl keeps the existing rest plate without decoding');
  assert.equal(preview.imagePlates.length, 1);
  assert.equal(preview.imagePlates[0], displayedRest);
  assert.deepEqual(preview.scene.frames, frames);

  preview.setScene({ ...recipe, animation: 'growl' });
  await finishSerial(3);
  assert.equal(await preview.ready, true);
  assert.equal(preview.imagePlates.length, 3);
});

test('photo and field previews release procedural rasters and restore them on returning to a landscape', () => {
  const { AsciiRenderer: Renderer } = runtime({ window: { devicePixelRatio: 1 } });
  const surface = () => ({ width: 300, height: 150 });
  const built = [];
  const player = Object.assign(Object.create(Renderer.prototype), {
    canvas: { getBoundingClientRect: () => ({width: 800, height: 450}) },
    base: surface(), source: surface(), sizeDrawingBuffer() {},
    drawBase() { built.push(this.scene.kind); },
  });
  for (const kind of ['city', 'image', 'image', 'forest', 'field', 'mountains']) {
    player.scene = { kind, density: 140 };
    player.baseDirty = true;
    assert.equal(player.resize(), true);
    const procedural = ['city', 'forest', 'mountains'].includes(kind);
    for (const buffer of [player.base, player.source]) {
      assert.equal(buffer.width, procedural ? 420 : 1, kind);
      assert.equal(buffer.height, procedural ? 150 : 1, kind);
    }
  }
  assert.deepEqual(built, ['city', 'forest', 'mountains']);
});
