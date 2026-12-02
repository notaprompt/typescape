import test from 'node:test';
import assert from 'node:assert/strict';
import { editLocalScene, editPhotoScene, localPhotoScenes, localScenes, parseAiScenes, parseAiPhotoTreatments, sameScene, validateScene } from '../dist/scene.js';
import { createLibraryBackup, createScenePack, readLibraryBackup, readScenePack } from '../dist/scene-pack.js';
import { excludeSavedCopies } from '../dist/collection-store.js';

const original = 'data:image/png;base64,YQ==';
const credit = { name: 'Print room', url: 'https://example.org/' };
const photo = { data: original, name: 'Windows' };
const input = { kind: 'image', title: 'Night windows', image: original, renderMode:'painted', creatorCredit: credit };

test('the byline survives independent JSON, pack, Library backup, and edit round trips without touching artwork', async () => {
  const scene = validateScene({ ...input, creatorCredit: { name: ' Print room ', url: 'https://Example.org' } });
  const copy = readScenePack(JSON.parse(JSON.stringify(createScenePack([scene], scene.title)))).scenes[0];
  const backup = (await readLibraryBackup(createLibraryBackup([copy]))).scenes[0];
  for (const output of [scene, copy, backup, editPhotoScene('amber dither', '', photo, backup)]) {
    assert.deepEqual(output.creatorCredit, credit);
    assert.equal(output.image, original);
  }
  assert.ok(sameScene(scene, copy));
  assert.deepEqual(excludeSavedCopies([{scene: copy}], scene), []);
  for (const creatorCredit of [undefined, { name: 'Another artist' }, { ...credit, url: 'https://example.org/editions' }]) {
    const pending = [{ scene: validateScene({ ...input, creatorCredit }) }];
    assert.deepEqual(excludeSavedCopies(pending, scene), pending);
  }
});

test('offline credit is optional and a supplied web link must be an absolute HTTP(S) URL without credentials', () => {
  assert.deepEqual(validateScene({ ...input, creatorCredit: { name: 'Ångström' } }).creatorCredit, { name: 'Ångström' });
  assert.equal(Object.hasOwn(validateScene({ kind: 'field' }), 'creatorCredit'), false);
  for (const creatorCredit of [null, [], {}, { name: 42 }, { name: ' ' }, { name: 'a'.repeat(81) },
    { name: 'A\nB' }, ...['javascript:alert(1)', 'data:text/plain,hi', 'file:///tmp/artist', '//example.org',
      'https://user@example.org', 'https://example.org/\nabc', 'https://example.org/' + 'a'.repeat(2048), 4].map(url => ({ name: 'A', url }))]) {
    assert.throws(() => validateScene({ ...input, creatorCredit }), /creator/i);
  }
});

test('new source artwork starts with its own authorship and editing the same artwork retains its original creator', () => {
  const field = validateScene({ kind: 'field', title: 'Copper letters', creatorCredit: credit });
  assert.deepEqual(editLocalScene('amber ripple', '', field).creatorCredit, credit);
  const newPhoto = { ...photo, data: 'data:image/png;base64,Yg==' };
  assert.equal(editPhotoScene('amber', '', newPhoto, input).creatorCredit, undefined);
  assert.ok(localPhotoScenes('amber', newPhoto, input).every(scene => !scene.creatorCredit));
  assert.ok(localScenes('coast', field).every(scene => !scene.creatorCredit));
  const proposals = [field, field, field];
  assert.ok(parseAiScenes(JSON.stringify(proposals)).every(scene => !scene.creatorCredit));
  const treatments = [0,1,2].map(() => ({ title:'Station', renderMode:'painted', creatorCredit:{name:'Invented'} }));
  assert.ok(parseAiPhotoTreatments(JSON.stringify(treatments), photo).every(scene => !scene.creatorCredit));
  for (const scene of [...localPhotoScenes('amber', photo, input), ...parseAiPhotoTreatments(JSON.stringify(treatments), { ...photo, creatorCredit: credit })]) {
    assert.deepEqual(scene.creatorCredit, credit);
  }
});
