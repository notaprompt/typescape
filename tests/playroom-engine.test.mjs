import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../dist/playroom-engine.js', import.meta.url), 'utf8');

function room() {
  let now = 1000, next = 0;
  const frames = new Map(), layers = [], status = [];
  const host = {
    performance: { now: () => now },
    requestAnimationFrame(fn) { frames.set(++next, fn); return next; },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  const document = { defaultView: host, createElement: () => canvas() };
  function canvas() {
    const log = [], ctx = new Proxy({}, { get(obj, key) {
      return obj[key] ?? ((...args) => log.push(key === 'fillRect' ? [key, ...args, obj.fillStyle] : [key, ...args]));
    } });
    class Canvas extends EventTarget {
      ownerDocument = document; style = {}; tabIndex = -1;
      getContext() { return ctx; }
      getBoundingClientRect() { return { left: 10, top: 20, width: 1024, height: 576 }; }
      focus() {}
      setPointerCapture() {}
    }
    const el = new Canvas(); el.log = log; layers.push(el); return el;
  }
  const element = canvas();
  runInNewContext(source, { window: host });
  const engine = new host.PlayroomEngine(element, value => status.push(value));
  function fire(type, props) {
    const event = new Event(type, { cancelable: true });
    Object.assign(event, props);
    element.dispatchEvent(event);
  }
  function pointer(x, y, type = 'pointermove', opts = {}) {
    fire(type, { clientX: 10 + x * 2, clientY: 20 + y * 2, pointerId: 1, pointerType: 'mouse', isPrimary: true, ...opts });
  }
  const key = (code, down) => fire(down ? 'keydown' : 'keyup', { code });
  function advance(ms) {
    const end = now + ms;
    while (now < end) {
      now = Math.min(end, now + 1000 / 60);
      const pending = [...frames.values()]; frames.clear();
      for (const fn of pending) fn(now);
    }
  }
  return { engine, element, frames, layers, status, pointer, key, advance };
}

test('a fast pointer sweep hits a ball even when neither sample is on it; speed decays to rest', () => {
  const r = room();
  assert.equal(r.frames.size, 0);
  r.pointer(230, 144);
  r.advance(16);
  r.pointer(276, 144);
  assert.ok(r.engine.ball.vx > 400);
  const fast = r.engine.ball.vx;
  r.advance(170);
  assert.ok(r.engine.ball.x > 276 && r.engine.ball.vx < fast);
  r.advance(6500);
  assert.equal(r.engine.left, 1);
  assert.equal(r.status.at(-1), 'Goals 1 – 0');
  assert.equal(r.frames.size, 0);
  assert.equal(r.engine.ball.x, 256);

  r.engine.reset();
  r.pointer(247, 144);
  r.advance(95);
  r.pointer(252, 144);
  assert.ok(r.engine.ball.vx > 40 && r.engine.ball.vx < fast / 3);
  r.advance(7000);
  assert.equal(r.engine.ball.vx, 0);
  assert.equal(r.engine.left, 0);
});

test('keyboard can kick and score; pausing holds exact physics and dispose removes input', () => {
  const r = room();
  r.key('Space', true); r.key('Space', false);
  r.advance(80);
  const x = r.engine.ball.x;
  r.engine.setPaused(true);
  r.pointer(x+30, 144);
  r.advance(5000);
  assert.equal(r.engine.ball.x, x);
  assert.equal(r.frames.size, 0);
  r.engine.setPaused(false);
  r.advance(4400);
  assert.equal(r.engine.left, 1);
  r.engine.dispose();
  r.pointer(220,144);
  r.key('ArrowRight',true);
  assert.equal(r.frames.size, 0);
  assert.equal(r.layers[1].width, 1);
  assert.equal(r.layers[2].height, 1);
});

test('ink uses one bounded clipped layer, preserves marks across modes and breaks disconnected touches', () => {
  const r = room();
  r.engine.configure({ mode: 'ink', ink: '#913f47', pace: 1.7 });
  const marks = r.layers[2], strokes = () => marks.log.filter(([op]) => op === 'stroke').length;
  r.pointer(1, 10, 'pointerdown', { pointerType: 'touch' });
  r.pointer(12, 17, 'pointermove', { pointerType: 'touch' });
  r.pointer(12, 17, 'pointerup', { pointerType: 'touch' });
  r.pointer(144, 44, 'pointerdown', { pointerType: 'touch' });
  assert.equal(strokes(), 1);
  assert.ok(marks.log.some(([op,x,y,w,h]) => op==='rect' && x===14 && y===14 && w===484 && h===260));
  assert.equal(r.engine.pen.strokeStyle, '#913f47');
  r.engine.configure({ pace: 0.5 });
  r.pointer(145, 45, 'pointermove', { pointerType: 'touch', pressure: 0.5 });
  const fine = r.engine.pen.lineWidth;
  r.engine.configure({ pace: 2 });
  r.pointer(146, 46, 'pointermove', { pointerType: 'touch', pressure: 0.5 });
  assert.equal(r.engine.pen.lineWidth, fine * 4);
  r.engine.configure({ mode: 'rally' }); r.engine.configure({ mode: 'ink' });
  assert.equal(marks.log.filter(([op]) => op==='clearRect').length, 0);
  r.key('Space',true);r.key('ArrowRight',true);r.advance(210);
  r.key('Space',false);r.key('ArrowRight',false);
  assert.ok(strokes() > 1);
  r.advance(120);
  assert.equal(r.frames.size, 0);
  r.engine.reset();
  assert.equal(marks.log.filter(([op]) => op==='clearRect').length, 1);
  assert.equal(r.layers.length, 3);
});

test('rally auto-serves, mouse and keys move the paddle, the rival plays and idle input sleeps', () => {
  const r = room();
  r.engine.configure({ mode:'rally', pace:2 });
  assert.equal(r.frames.size, 0);
  r.pointer(45, 53);
  r.advance(190);
  assert.equal(r.engine.player,53);
  assert.ok(r.engine.ball.vx < 0);
  r.key('ArrowDown',true);r.advance(270);r.key('ArrowDown',false);
  assert.ok(r.engine.player > 85);
  r.engine.ball = { x:36, y:r.engine.player+10, vx:-210, vy:-3 };
  r.advance(70);
  assert.ok(r.engine.ball.vx > 0 && r.engine.ball.vy > 0);
  const rival = r.engine.rival;
  r.advance(160);
  assert.notEqual(r.engine.rival,rival);
  r.advance(12000);
  assert.ok(r.engine.left + r.engine.right > 0);
  assert.equal(r.frames.size,0);
  const atRest = r.engine.ball.x;
  r.advance(3000);
  assert.equal(r.engine.ball.x,atRest);
});

test('passive normalized samples wake on motion, break ink on exit, and remain silent when stationary', () => {
  const r = room(), e = r.engine;
  e.setPointer(0.45,0.5); r.advance(15); e.setPointer(0.55,0.5);
  assert.ok(e.ball.vx > 400);
  e.configure({ mode:'ink' });
  e.setPointer(0,0); e.setPointer(0.37,0.5);
  const count = () => r.layers[2].log.filter(([op])=>op === 'stroke').length;
  assert.equal(count(),1);
  r.advance(60); e.setPointer(0.37,0.5);
  assert.equal(r.frames.size,0);
  e.setPointer(-0.1,0.5); r.advance(60); e.clearPointer();
  assert.equal(r.frames.size,0);
  e.setPointer(0.7,0.2); assert.equal(count(),1);
  e.setPaused(true); e.setPointer(0.9,0.2);
  assert.equal(count(),1);
});

test('selecting a custom ink recolors the football and the Rally paddle and ball', () => {
  const r = room();
  const visibleRects = () => r.element.log.filter(([op,,,,,color]) => op==='fillRect' && color==='#9a4331');
  r.engine.configure({ ink:'#9a4331' });
  assert.ok(visibleRects().some(([,x,y,w,h]) => x===253 && y===140 && w===6 && h===9));
  r.element.log.length=0;
  r.engine.configure({ mode:'rally' });
  assert.ok(visibleRects().some(([,x,,w,h]) => x===28 && w===5 && h===37));
  assert.ok(visibleRects().some(([,x,,w,h]) => x===254 && w===5 && h===5));
});

test('the pointer tip must enter the visible ball from outside, moving toward its surface', () => {
  for (const [ax,ay,bx,by] of [
    [238,151,274,151],  // passes below the ball
    [250,144,243,144],  // withdraws from the near side
    [256,144,270,144],  // starts inside and exits
    [239,148.5,274,148.5],  // tangent to the ideal silhouette
  ]) {
    const r = room();
    r.pointer(ax,ay); r.advance(16); r.pointer(bx,by);
    assert.equal(r.engine.ball.vx,0,`Unexpected kick from ${ax},${ay} to ${bx},${by}`);
    assert.equal(r.engine.ball.vy,0);
  }
});

test('subpixel jitter, incoming ball contact and receding balls do not manufacture impulses', () => {
  const r = room();
  r.pointer(251.6,144); r.advance(16); r.pointer(251.95,144); r.advance(16); r.pointer(251.4,144);
  assert.equal(r.engine.ball.vx,0);
  r.engine.ball.vx=-80;
  r.pointer(250,144); r.advance(100);
  const rolling=r.engine.ball.vx;
  r.pointer(250,144);
  assert.ok(r.engine.ball.vx<0&&Math.abs(r.engine.ball.vx)<=Math.abs(rolling)+0.01);
  r.engine.reset();r.engine.ball.vx=250;
  r.pointer(250,144); r.advance(18); r.pointer(254,144);
  assert.equal(r.engine.lastKick,-Infinity);
});

test('glancing and corner strikes leave along the contact normal and a stale cursor cannot fire', () => {
  const r=room();
  r.pointer(233,146.4); r.advance(16); r.pointer(273,146.4);
  assert.ok(r.engine.ball.vx>0 && r.engine.ball.vy<0);
  r.engine.reset();
  Object.assign(r.engine.ball,{x:34,y:35});
  r.pointer(14,16);r.advance(20);r.pointer(38,39);
  assert.ok(r.engine.ball.vx>0&&r.engine.ball.vy>0);
  r.engine.reset();
  r.pointer(222,144);r.advance(1800);r.pointer(290,144);
  assert.equal(r.engine.ball.vx,0);
});

test('a coalesced curved gesture follows its reported points around the ball', () => {
  const r=room();
  r.pointer(242,144);r.advance(18);
  const samples=[[245,135,1005],[256,134,1010],[268,136,1015]];
  r.pointer(271,144,'pointermove',{ getCoalescedEvents:()=>samples.map(([x,y,timeStamp])=>({
    clientX:10+x*2,clientY:20+y*2,timeStamp,
  })) });
  assert.equal(r.engine.lastKick,-Infinity);
  r.engine.reset();
  r.engine.setPointer(238/512,150/288);r.advance(35);r.engine.setPointer(278/512,150/288);
  assert.equal(r.engine.lastKick,-Infinity);
  r.engine.clearPointer();
  r.engine.setPointer(231/512,144/288);r.advance(34);r.engine.setPointer(275/512,144/288);
  assert.ok(r.engine.ball.vx>400);
  assert.equal(r.engine.showTip,false);
});

test('a ball rolling into a parked pointer keeps going, and keyboard kicks require visible contact', () => {
  const r=room();
  r.engine.ball.x=278;r.engine.ball.vx=-120;
  r.pointer(256,144);r.advance(240);r.pointer(256,144);r.advance(40);
  assert.equal(r.engine.lastKick,-Infinity);
  assert.ok(r.engine.ball.x<256&&r.engine.ball.vx<0);
  r.engine.reset();r.pointer(242,144);r.key('Space',true);
  assert.equal(r.engine.lastKick,-Infinity);
});

test('a sampled parked desktop tip can kick on its first sweep without drawing or hitting while still', () => {
  const r = room(), e = r.engine;
  e.setPointer(231 / 512, .5);
  r.advance(100);
  for (let i = 0; i < 10; i++) {
    e.confirmPointer();
    assert.equal(e.lastKick, -Infinity);
    assert.equal(r.frames.size, 0);
    r.advance(100);
  }
  e.setPointer(277 / 512, .5);
  assert.ok(e.ball.vx > 300);

  e.reset();
  e.setPointer(231 / 512, .5);
  e.confirmPointer();
  r.advance(1000);
  e.setPointer(277 / 512, .5);
  assert.equal(e.lastKick, -Infinity, 'an unobserved gap cannot create a kick');
});
