import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AsciiRenderer } from '../dist/renderer.js';
import { validateScene } from '../dist/scene.js';
import { createScenePack, readScenePack } from '../dist/scene-pack.js';
import { gifPlan } from '../dist/export-gif.js';

const seed = [500, 125, .65, 1.75];
const torii = validateScene({kind:'image', image:'data:image/webp;base64,AAAA', artMotion:'torii-flurry',
  speed:1, animation:'breathe', atmosphere:'snow'});

test('Torii exports its complete weather cycle and preserves the legacy snow setting', () => {
  assert.equal(readScenePack(createScenePack([torii])).scenes[0].artMotion, 'torii-flurry');
  assert.equal(gifPlan(torii, [800,450]).sceneSeconds, 16);
  assert.equal(gifPlan({...torii, speed:.5}, [800,450]).sceneSeconds, 32);
  assert.equal(gifPlan({...torii, animation:'still'}, [800,450]).frames, 1);
  assert.equal(validateScene({...torii, artMotion:undefined}).artMotion, undefined);
});

test('Torii holds its composition while near snow falls faster and boughs release only in the gust', () => {
  const snow = AsciiRenderer.toriiSnow;
  const near = snow(1, 42, seed), far = snow(1, 2, seed);
  assert.ok(near.radius > far.radius * 1.8);
  assert.ok(snow(2,42,seed).y-near.y > 2*(snow(2,2,seed).y-far.y));
  assert.equal(snow(2,52,seed), null);
  assert.equal(snow(15,52,seed), null);
  const released=snow(4.8,52,seed), falling=snow(6.3,52,seed);
  assert.ok(released.x>falling.x && released.y<falling.y);
  assert.ok(released.x>.43 && released.x<.45 && released.y>.265 && released.y<.28);
  for (const i of [2,22,42,52,60]) assert.deepEqual(snow(0,i,seed),snow(16,i,seed));
});

test('a submerged fish crosses the clear water and its wake outlives the dive', () => {
  const fish=AsciiRenderer.toriiFish;
  assert.equal(fish(1),null);
  assert.equal(fish(15),null);
  const early=fish(4), surface=fish(7.5), dive=fish(12);
  assert.ok(early.x<surface.x && surface.x<dive.x && early.y>surface.y);
  assert.ok(surface.body>.8 && dive.body===0 && dive.wake>0);
  for(let t=3;t<13;t+=.25){
    const p=fish(t);
    assert.ok(p.x>.28&&p.x<.56&&p.y>.70&&p.y<.78);
    assert.deepEqual(fish(t+16),p);
  }
  const far=AsciiRenderer.toriiSnow(2,4,seed),near=AsciiRenderer.toriiSnow(2,44,seed);
  assert.ok(near.radius>far.radius*3.6);
});
