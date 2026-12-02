import assert from 'node:assert/strict';
import test from 'node:test';
import { createLibraryBackup, createScenePack, MAX_SCENE_PACK_BYTES, readLibraryBackup, readScenePack } from '../dist/scene-pack.js';
import { validateScene } from '../dist/scene.js';

const photo = 'data:image/webp;base64,UklGRgAAA=';
const expression = 'data:image/png;base64,iVBORw0KGgoAAA=';
const raven = validateScene({ kind: 'image', image: photo, frames: [expression], title: 'Cinder Raven', eyePoints: [[0.5, 0.4]], framing: [0.75, 0.2, 1.4] });
const dither = validateScene({ ...raven, renderMode: 'dither', palette: 'amber', title: 'Cinder Raven · Dither' });

test('scene packs preserve edit settings and carry each shared photo once', () => {
  const pack = createScenePack([raven, dither], 'After Hours');
  assert.deepEqual(pack.assets, [photo, expression]);
  assert.deepEqual(pack.scenes.map(({ image, frames }) => [image, frames]), [[0, [1]], [0, [1]]]);
  assert.deepEqual(readScenePack(JSON.parse(JSON.stringify(pack))), { title: 'After Hours', scenes: [raven, dither] });
});

test('scene packs reject bad versions, remote images, and broken references', () => {
  const pack = createScenePack([raven], 'After Hours');
  assert.throws(() => readScenePack({ ...pack, version: 2 }), /version/);
  assert.throws(() => readScenePack({ ...pack, assets: [photo, 'https://example.com/image.webp'] }), /embedded/);
  assert.throws(() => readScenePack({ ...pack, scenes: [{ ...pack.scenes[0], image: 3 }] }), /reference/);
  assert.throws(() => readScenePack({ ...pack, scenes: [] }), /scenes/);
});

test('Library backup preserves order, Unicode titles, and shared artwork', async () => {
  const renamed = { ...raven, title: 'Café crépuscule 🌙' };
  const backup = createLibraryBackup([renamed, dither]);
  const raw = await backup.text();
  assert.equal(raw.split(photo).length, 2);
  assert.equal(raw.split(expression).length, 2);
  assert.deepEqual((await readLibraryBackup(backup)).scenes, [renamed, dither]);
});

test('Library backups keep bounded personal drafts outside shareable scene packs', async () => {
  const prompt = 'Shane beneath the cedars\n夜の森';
  const longPrompt = '森'.repeat(1700);
  const backup = createLibraryBackup([raven, dither], [prompt, longPrompt]);
  const restored = await readLibraryBackup(backup);
  assert.deepEqual(restored.scenes, [raven, dither]);
  assert.deepEqual(restored.prompts, [prompt, longPrompt.slice(0, 1500)]);
  const pack = createScenePack([{ ...raven, prompt }], 'Shareable scene');
  assert.equal(Object.hasOwn(pack.scenes[0], 'prompt'), false);
});

test('Library backups distinguish a deliberately blank prompt from a legacy missing prompt', async () => {
  const missing = await readLibraryBackup(createLibraryBackup([raven, dither]));
  assert.equal(missing.prompts, undefined);
  const backup = createLibraryBackup([raven, dither], [null, '']);
  const restored = await readLibraryBackup(backup);
  assert.deepEqual(restored.scenes, [raven, dither]);
  assert.deepEqual(restored.prompts, [null, '']);
  assert.match(await backup.text(), /"prompts":\["",""\],"emptyPrompts":\[0\]/);
});

test('Library backup reads beyond the ordinary pack limit and rejects incomplete files', async () => {
  const scenes = ['A', 'B', 'C', 'D'].map(letter => validateScene({
    kind: 'image', title: letter, image: 'data:image/png;base64,' + letter.repeat(3_200_000),
  }));
  const backup = createLibraryBackup(scenes);
  assert.ok(backup.size > MAX_SCENE_PACK_BYTES);
  assert.deepEqual((await readLibraryBackup(backup)).scenes, scenes);
  await assert.rejects(readLibraryBackup(backup.slice(0, backup.size - 1)), /incomplete|length/);
  await assert.rejects(readLibraryBackup(new Blob(['bad header'])), /backup/);
  assert.equal(await readLibraryBackup(backup, () => false), null);
});
