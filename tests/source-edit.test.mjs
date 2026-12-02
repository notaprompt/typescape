import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { DEFAULT_SCENE, editLocalScene, validateScene } from '../dist/scene.js';

const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const helpers = app.slice(app.indexOf('function sceneSourceEditPrompt('), app.indexOf('function updateEngineControls('));
const generator = app.slice(app.indexOf('async function generate('), app.indexOf('function openLibrary('));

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
