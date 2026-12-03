import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { DEFAULT_SCENE, editLocalScene, editPhotoScene, validateScene } from '../dist/scene.js';

const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const helpers = app.slice(app.indexOf('function sceneSourceEditPrompt('), app.indexOf('function updateEngineControls('));
const generator = app.slice(app.indexOf('async function generate('), app.indexOf('function openLibrary('));

test('editing a photo prompt in sentences honors the new treatment and keeps Adjust settings', () => {
  const photo = { data: 'data:image/png;base64,YQ==', name: 'Afternoon' };
  const first = 'Dither in blue, slow breathing';
  const scene = validateScene({ kind: 'image', image: photo.data, title: 'Afternoon', renderMode: 'dither',
    palette: 'ice', speed: .35, animation: 'breathe', framing: [.73, .29, 1.75], density: 100 });
  const next = first + '. Make it amber and painted.';
  const painted = editPhotoScene(next, first, photo, scene);
  assert.deepEqual(painted, { ...scene, palette: 'amber', renderMode: 'painted' });

  const adjusted = { ...painted, palette: 'mint', speed: .8 };
  const revised = editPhotoScene(next.replace('painted', 'ASCII'), next, photo, adjusted);
  assert.deepEqual(revised, { ...adjusted, renderMode: 'ascii' });
  assert.equal(editPhotoScene('speed 1.25', 'speed 1', photo, scene).speed, 1.25);
});

test('adding two expression photos starts a frozen still at a usable speed', () => {
  const photo = { data: 'data:image/png;base64,YQ==', frames: ['data:image/png;base64,Yg==', 'data:image/png;base64,Yw=='] };
  const still = validateScene({ kind: 'image', image: photo.data, palette: 'original', renderMode: 'painted',
    framing: [.73, .29, 1.75], animation: 'still', speed: 0, title: 'Locked portrait' });
  const edit = (prompt, source = still) => editPhotoScene(prompt, 'Keep the portrait', photo, source);
  const moving = edit('Keep the portrait');
  assert.deepEqual(moving, { ...still, frames: photo.frames, animation: 'growl', speed: DEFAULT_SCENE.speed });
  assert.equal(edit('Keep the portrait. Speed 0.').speed, 0);
  assert.deepEqual(edit('Keep the portrait. Keep it still.'), { ...still, frames: photo.frames });
  assert.equal(edit('Keep the portrait', { ...still, speed: 1.1 }).speed, 1.1);
  assert.equal(edit('Keep the portrait', { ...moving, speed: 0 }).speed, 0, 'an existing pair keeps its speed');
});

test('Edit Source applies the prompt to the existing scene with any creation provider selected', async () => {
  const before = 'A monochrome donut, reacts to pointer';
  const prompt = `${before}, amber`;
  const scene = validateScene({ ...DEFAULT_SCENE, kind: 'field', fieldStyle: 'donut', palette: 'mono',
    renderMode: 'dither', density: 276, speed: .75, interaction: 'pointer' });

  for (const provider of ['local', 'ollama', 'openrouter', 'openrouter-image', 'openai-image']) {
    const requests = [], edits = [], errors = [];
    const state = { mode: 'imagine', scene, revision: 0, busy: false, engine: { provider } };
    const dialog = { open: true };
    const generate = runInNewContext(`${helpers}\n${generator}\ngenerate;`, {
      state, generationRequest: 0, photoImportRevision: undefined, creatorSnapshot: { sceneEditPrompt: before },
      byId: id => id === 'createDialog' ? dialog : { value: prompt },
      boundedPrompt: text => text,
      isArtworkProvider: value => value.endsWith('-image'),
      setBusy: value => { state.busy = value; },
      editLocalScene,
      applySourceEdit: (updated, nextPrompt, priorPrompt) => { edits.push({ updated, nextPrompt, priorPrompt }); },
      requestAiScenes: () => { requests.push('text'); throw Error('Unexpected text request'); },
      requestAiArtwork: () => { requests.push('image'); throw Error('Unexpected image request'); },
      reportError: error => errors.push(error.message),
    });

    await generate();
    assert.deepEqual(requests, [], provider);
    assert.deepEqual(errors, [], provider);
    assert.deepEqual(edits, [{ updated: { ...scene, palette: 'amber' }, nextPrompt: prompt, priorPrompt: before }], provider);
    assert.equal(state.busy, false, provider);
  }
});

test('photo editing suggests local treatments even when artwork generation is configured', () => {
  const context = {
    state: { mode: 'photo', engine: { provider: 'openai-image' } },
    isArtworkProvider: () => true, referenceArtworkReady: () => true,
    creatorSnapshot: { photoEditPrompt: 'A portrait in the woods' },
  };
  const mode = () => runInNewContext(`${helpers}\npromptSuggestionMode()`, context);
  assert.equal(mode(), 'photo');
  context.creatorSnapshot = {};
  assert.equal(mode(), 'artwork');
  context.state.mode = 'imagine';
  context.creatorSnapshot = { sceneEditPrompt: 'Donut' };
  assert.equal(mode(), 'scene');
});
