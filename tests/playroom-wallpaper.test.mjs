import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../dist/' + name, import.meta.url), 'utf8');
const adapter = read('playroom-wallpaper.js').replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const protocol = read('playroom-review.js');

function fixture(width, height) {
  const draws = [], engines = [];
  const context = {
    getImageData: () => ({ data: [35, 40, 35, 255] }), fillRect() {},
    drawImage: (...args) => draws.push(args),
  };
  const makeCanvas = () => ({ style: {}, getContext: () => context, getBoundingClientRect: () => ({ width, height }) });
  const world = {
    document: { createElement: makeCanvas }, ResizeObserver: class { observe() {} disconnect() {} },
    PlayroomEngine: class {
      constructor(canvas) { this.ctx = context; canvas.width = 512; canvas.height = 288; engines.push(this); }
      configure(study) { this.study = study; }
      setPaused(on) { this.paused = on; }
      setPointer(x, y) { this.point = [x, y]; }
      clearPointer() { this.point = null; }
      dispose() { this.disposed = true; }
    },
  };
  runInNewContext(protocol + '\n' + adapter, world);
  const study = world.PlayroomReview.makeStudy({ title: 'Paper', mode: 'ink', pace: 1, ink: '#243a2b' });
  return { world, study, engines, draws, canvas: makeCanvas() };
}

test('the live field, pointer coordinates and matching still use one centered 16:9 fit', async () => {
  for (const [w,h,fit] of [[1000,270,[260,0,480,270]], [512,600,[0,156,512,288]]]) {
    const { world, study, canvas, engines, draws } = fixture(w, h);
    const active = world.createPlayroomWallpaper(canvas, { study, animation: 'drift', speed: 1 });
    assert.equal(active.running, false);
    assert.equal(canvas.style.objectFit, 'contain');
    assert.equal(canvas.style.backgroundColor, 'rgb(35, 40, 35)');
    active.start();
    const [x,y,fw,fh] = fit;
    active.setPointer((x+fw*.25)/w, (y+fh*.75)/h);
    assert.deepEqual(engines[0].point, [.25,.75]);
    active.setPointer(0,0);
    assert.ok(engines[0].point.some(n => n<0), 'letterbox sample must fall outside the engine field');
    active.stop();
    assert.equal(active.canReact('pointer'), false);
    const output = await world.playroomStillCanvas(study, w, h);
    assert.deepEqual([output.width,output.height], [w,h]);
    assert.deepEqual(draws[0].slice(1), fit);
    assert.equal(output.getContext().imageSmoothingEnabled, false);
    assert.equal(engines[1].disposed, true);
    active.dispose();
    assert.equal(engines[0].disposed, true);
  }
});
