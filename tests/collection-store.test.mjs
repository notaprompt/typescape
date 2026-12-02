import assert from 'node:assert/strict';
import test from 'node:test';
import { excludeSavedCopies, savedVersionConflict } from '../dist/collection-store.js';
import { createLibraryBackup, readLibraryBackup } from '../dist/scene-pack.js';
import { validateScene } from '../dist/scene.js';

const artwork = 'data:image/png;base64,AAAA';
const frame = 'data:image/png;base64,BBBB';
const original = validateScene({
  kind: 'image', image: artwork, title: 'Annex', framing: [.8, .25, 1.5],
  frames: [frame], renderMode: 'painted',
});

test('a backup of an older photo consumes a Library slot only for a genuinely new edition', async () => {
  const legacy = { ...original };
  delete legacy.interaction;
  delete legacy.atmosphere;
  const editions = [original,
    { ...original, renderMode: 'dither', palette: 'amber' },
    { ...original, framing: [.2, .25, 1.5] },
    { ...original, frames: [artwork] },
    { ...original, image: frame },
  ];
  const prompts = ['Old print', 'Amber ink', 'Left crop', null, 'Different photo'];
  const backup = await readLibraryBackup(createLibraryBackup(editions, prompts));
  const candidates = backup.scenes.map((scene, i) => ({ id: String(i), scene, prompt: backup.prompts[i] }));
  assert.deepEqual(excludeSavedCopies(candidates, legacy), candidates.slice(1));
  assert.deepEqual(excludeSavedCopies([candidates[0]], legacy), []);
  assert.deepEqual(legacy.frames, [frame]);
  assert.equal(legacy.image, artwork);
  assert.equal(Object.hasOwn(legacy, 'interaction'), false);
});

test('a malformed older record does not suppress a valid photo with the same source', () => {
  const pending = [{ id: 'restored', scene: original }];
  assert.deepEqual(excludeSavedCopies(pending, { ...original, frames: ['invalid'] }), pending);
  assert.deepEqual(excludeSavedCopies(pending, undefined), pending);
});

test('updating or removing requires the saved scene and source prompt the user saw', () => {
  const expected = { id: 'annex', scene: original, prompt: 'Blue hour' };
  const legacy = { ...original };
  delete legacy.interaction;
  assert.equal(savedVersionConflict({ ...expected, scene: legacy }, expected), undefined);
  assert.equal(savedVersionConflict(undefined, expected), 'missing');
  for (const change of [{ title: 'New title' }, { image: frame }, { frames: [artwork] }, { framing: [.1, .4, 2] }]) {
    assert.equal(savedVersionConflict({ ...expected, scene: { ...original, ...change } }, expected), 'changed');
  }
  assert.equal(savedVersionConflict({ ...expected, prompt: 'New prompt' }, expected), 'changed');
  assert.equal(savedVersionConflict({ ...expected, prompt: null }, { ...expected, prompt: '' }), 'changed');
});
