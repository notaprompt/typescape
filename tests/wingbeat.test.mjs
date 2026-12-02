import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AsciiRenderer } from '../dist/renderer.js';
import { editPhotoScene, validateScene } from '../dist/scene.js';
import { createScenePack, readScenePack } from '../dist/scene-pack.js';

test('wingbeat pauses, folds asymmetrically and returns to the same starting pose', () => {
  const rest = AsciiRenderer.wingbeatPose(0);
  assert.deepEqual(rest, [[0, 0], [0, 0]]);
  assert.deepEqual(AsciiRenderer.wingbeatPose(7.2), rest);
  const [left, right] = AsciiRenderer.wingbeatPose(1.1);
  assert.ok(left[0] > .9 && left[0] > right[0]);
  assert.ok(left[1] > .9);
  assert.deepEqual(AsciiRenderer.wingbeatPose(4.9), rest);
  for (let phase = 0; phase < 7.2; phase += .017) {
    for (const [fold, lift] of AsciiRenderer.wingbeatPose(phase)) {
      assert.ok(fold >= 0 && fold <= 1 && lift >= -.32 && lift <= 1);
    }
  }
});

test('a cropped wingbeat samples the nearest artwork row and column at exposed corners', () => {
  const draws = [];
  const renderer = Object.assign(Object.create(AsciiRenderer.prototype), {
    width: 100, height: 80, canvas: { width: 100, height: 80 },
    ctx: {
      save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, transform() {},
      drawImage(plate, ...rects) { draws.push(rects); },
    },
  });
  renderer.drawWingbeatSpan({ width: 100, height: 80 }, -50, 50, .5, .2, 0, 0);
  const sourceRect = (x, y) => {
    const sx = x / .5, sy = y - sx * .2;
    const draw = draws.findLast(([, , , , left, top, width, height]) =>
      sx >= left && sx < left + width && sy >= top && sy < top + height);
    return draw?.slice(0, 4);
  };
  assert.deepEqual(sourceRect(49, -39), [99, 0, 1, 1]);
  assert.deepEqual(sourceRect(-49, 39), [0, 79, 1, 1]);
  assert.deepEqual(sourceRect(0, 0), [0, 0, 100, 80]);
});

test('the optional wingbeat is carried by the original image and survives a scene pack', () => {
  const image = 'data:image/webp;base64,AAAA';
  const animated = validateScene({kind:'image',image,wingRig:'luna',animation:'wingbeat'});
  const restored = readScenePack(createScenePack([animated])).scenes[0];
  assert.equal(restored.wingRig,'luna');
  assert.equal(restored.animation,'wingbeat');
  const still = editPhotoScene('Still','', {data:image}, restored);
  assert.equal(still.animation,'still');
  assert.equal(editPhotoScene('Wingbeat','Still',{data:image},still).animation,'wingbeat');
  const replaced = editPhotoScene('Wingbeat','Still',{data:'data:image/webp;base64,BBBB',name:'Other'},still);
  assert.equal(replaced.wingRig,undefined);
  assert.equal(replaced.animation,'breathe');
  assert.equal(validateScene({kind:'field',wingRig:'luna',animation:'wingbeat'}).animation,'breathe');
});
