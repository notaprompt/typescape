import assert from 'node:assert/strict';
import test from 'node:test';
import { videoLoopPlan } from '../dist/export-video.js';

const herbarium = { kind: 'image', artMotion: 'herbarium', animation: 'drift', speed: 1,
  renderMode: 'painted', palette: 'original', grain: 0, atmosphere: 'none' };

test('full video loops reuse the original film only when the edit and viewport match', () => {
  for (const [id, duration, dimensions] of [
    ['herbarium', 16, [2560, 1440]], ['hollow-current', 18, [1672, 940]], ['last-service', 20, [1672, 940]], ['argent-reach', 12, [1920, 1080]],
  ]) {
    assert.deepEqual(videoLoopPlan({ ...herbarium, artMotion: id }, dimensions),
      { duration, asset: 'art/' + id + '.mp4' });
  }
  // A one-pixel layout rounding difference is normal on Retina and phones.
  assert.equal(videoLoopPlan(herbarium, [355, 200]).asset, 'art/herbarium.mp4');
  for (const edit of [{ palette: 'amber' }, { framing: [.5, .5, 1.1] }, { renderMode: 'dither' },
    { atmosphere: 'snow' }, { grain: .1 }, { speed: .8 }]) {
    assert.equal(videoLoopPlan({ ...herbarium, ...edit }, [1920, 1080]).asset, null);
  }
  assert.equal(videoLoopPlan(herbarium, [1728, 1117]).asset, null);
});

test('a recorded cycle preserves the scene tempo, including the entire cat route', () => {
  assert.deepEqual(videoLoopPlan({ ...herbarium, artMotion: 'courtyard-cat', speed: .6 }, [800, 450]),
    { duration: 40, asset: null });
  assert.deepEqual(videoLoopPlan({ kind: 'field', fieldStyle: 'donut', speed: 2, animation: 'drift' }, [800, 450]),
    { duration: 8, asset: null });
  for (const scene of [{ ...herbarium, speed: 0 }, { ...herbarium, animation: 'still' },
    { ...herbarium, speed: .01 }, { kind: 'field', fieldStyle: 'wake', speed: 1, animation: 'drift' }]) {
    assert.equal(videoLoopPlan(scene, [800, 450]), null);
  }
});
