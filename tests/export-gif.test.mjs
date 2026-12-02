import assert from 'node:assert/strict';
import test from 'node:test';
import { gifPlan } from '../dist/export-gif.js';

test('GIF planning keeps aspect and includes a complete Courtyard crossing cycle', () => {
  const scene = { kind: 'image', artMotion: 'courtyard-cat', animation: 'breathe', speed: 0.6 };
  const plan = gifPlan(scene, [3456, 2234]);
  assert.equal(plan.width, 720);
  assert.ok(Math.abs(plan.width / plan.height - 3456 / 2234) < 0.005);
  assert.equal(plan.duration, 24);
  assert.equal(plan.sceneSeconds, 40);
  assert.equal(plan.frames, 288);
  assert.ok(plan.sceneSeconds * (plan.frames - 1) / plan.frames * scene.speed > 23.8);
});

test('landscape GIFs cover a full river, satellite or alpine cycle at the stored speed', () => {
  for(const [kind,period] of [['forest',14],['space',14.4],['mountains',14]]){
    const scene={kind,animation:'drift',subject:'none',speed:.6};
    const plan=gifPlan(scene,[1280,720]);
    assert.equal(plan.sceneSeconds,period/scene.speed);
    assert.ok(Math.abs(plan.duration*scene.speed-period)<1e-9);
    assert.equal(gifPlan({...scene,animation:'still'},[1280,720]).frames,1);
  }
});

test('GIF planning keeps the requested playback speed when a keyed cycle fits', () => {
  const plan = gifPlan({ kind: 'image', wingRig: 'luna', animation: 'wingbeat', speed: 1.5 }, [1600, 2400]);
  assert.deepEqual(plan, { width: 480, height: 720, duration: 4.8, sceneSeconds: 4.8, frames: 58 });
});

test('GIF planning records a single frame for Still and validates the canvas dimensions', () => {
  const scene = { kind: 'image', animation: 'still', speed: 1 };
  assert.deepEqual(gifPlan(scene, [1200, 800]), { width: 720, height: 480, duration: 0.1, sceneSeconds: 0, frames: 1 });
  assert.equal(gifPlan({ ...scene, animation: 'drift', speed: 0 }, [800, 1200]).frames, 1);
  assert.throws(() => gifPlan(scene, [0, 480]), /preview/i);
});

test('GIF maker trims a requested clip at scene speed and validates export settings', () => {
  const scene = { kind: 'image', artMotion: 'courtyard-cat', animation: 'drift', speed: .6 };
  assert.deepEqual(gifPlan(scene, [1920, 1080], 360, 4), {
    width: 360, height: 203, duration: 4, sceneSeconds: 4, frames: 48,
  });
  for (const length of [0, Infinity, 25]) assert.throws(() => gifPlan(scene, [1920, 1080], 540, length));
  for (const edge of [0, NaN, 1000]) assert.throws(() => gifPlan(scene, [1920, 1080], edge, 4));
  assert.equal(gifPlan({ ...scene, speed: 0 }, [100, 200], 360, 8).frames, 1);
});

test('an expression GIF samples the photographed rest, snarl and growl colors actually shown by its clip', async () => {
  const { gifPaletteTimes } = await import('../dist/export-gif.js');
  const { AsciiRenderer } = await import('../dist/renderer.js');
  const scene = { kind: 'image', animation: 'growl', speed: 1 };
  const player = { scene, imagePlates: [true, true, true], growlOffset: 0 };
  const poseAt = time => AsciiRenderer.prototype.growlPose.call(player, time * scene.speed);
  const full = gifPlan(scene, [300, 400], 360);
  const poses = gifPaletteTimes(full, poseAt).map(poseAt);
  for (const index of [0, 1, 2]) {
    assert.ok(poses.some(({ from, to, mix }) =>
      from === to && from === index || from === index && mix === 0 || to === index && mix === 1
    ), 'palette needs colors from each fully visible expression, including pose ' + index);
  }
  const short = gifPlan(scene, [300, 400], 360, 1);
  assert.ok(gifPaletteTimes(short, poseAt).every(t => t >= 0 && t < 1));
  assert.deepEqual(gifPaletteTimes(gifPlan({ ...scene, animation: 'still' }, [300, 400]), poseAt), [0]);
});
