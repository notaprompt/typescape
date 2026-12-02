import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { parseAiPhotoTreatments, parseAiScenes, photoVariantCaption } from '../dist/scene.js';

const photo = { data: 'data:image/jpeg;base64,YQ==', name: 'Heron' };
const treatments = ['painted', 'ascii', 'dither'].map(renderMode => ({
  title: 'Evening at the pier', renderMode, palette: 'mint', animation: 'drift', speed: .35,
  glow: .15, grain: .05, density: 125, charset: 'dots', atmosphere: 'none',
}));
const response = JSON.stringify({ treatments });
const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const requestFunctions = app.slice(app.indexOf('async function requestAiScenes('), app.indexOf('function bindPromptAssistant('));

test('repeated vision-model titles identify the print on each treatment and its button', () => {
  const values = ['dither', 'ascii', 'creature'].map(renderMode => ({
    ...treatments[0], title: 'Lighthouse', renderMode, charset: 'braille',
  }));
  const scenes = parseAiPhotoTreatments(JSON.stringify({treatments: values}), photo);
  assert.deepEqual(scenes.map(s => s.title), ['Lighthouse · Dither', 'Lighthouse · ASCII', 'Lighthouse · Braille']);
  assert.deepEqual(scenes.map(photoVariantCaption), ['Dither', 'ASCII', 'Braille']);
  assert.ok(scenes.every(s => s.image === photo.data));
});

test('repeated names and print processes leave room for a unique model title', () => {
  const values = ['Lighthouse', 'lighthouse', 'Lighthouse · Dither'].map(title => ({
    ...treatments[0], title, renderMode: 'dither',
  }));
  const scenes = parseAiPhotoTreatments(JSON.stringify({treatments: values}), photo);
  assert.deepEqual(scenes.map(s => s.title), ['Lighthouse · Dither 2', 'lighthouse · Dither 3', 'Lighthouse · Dither']);
  assert.deepEqual(scenes.map(photoVariantCaption), ['Dither 2', 'Dither 3', 'Dither']);
});

test('Ollama photo treatments only control the editable print settings of the attached image', () => {
  const values = treatments.map(t => ({
    ...t, kind: 'field', image: 'data:image/png;base64,Yg==', interaction: 'music',
    frames: [photo.data, photo.data], artMotion: 'herbarium', subject: 'knight', framing: [0, 1, 2],
  }));
  const scenes = parseAiPhotoTreatments(JSON.stringify({treatments: values}), photo);
  assert.deepEqual(scenes.map(s => s.renderMode), ['painted','ascii','dither']);
  for (const scene of scenes) {
    assert.equal(scene.image, photo.data);
    assert.equal(scene.kind, 'image');
    assert.equal(scene.speed, .35);
    assert.equal(scene.palette, 'mint');
    assert.equal(scene.interaction, 'ambient');
    assert.equal(scene.subject, 'none');
    assert.deepEqual(scene.frames, []);
    assert.equal(scene.artMotion, undefined);
    assert.equal(scene.framing, undefined);
  }
});

test('invalid model treatments and missing reference pixels fail without replacing the editor', () => {
  for (const raw of ['broken', 'null', '{}', '{"treatments":[]}', '[null,null,null]']) {
    assert.throws(() => parseAiPhotoTreatments(raw, photo));
  }
  assert.throws(() => parseAiPhotoTreatments(response, { data: 'https://example.com/bird.jpg' }), /choose a photo/i);
  assert.throws(() => parseAiPhotoTreatments(JSON.stringify({ treatments: treatments.map(t => ({...t, renderMode: 'generated'})) }), photo), /unsupported/i);
  assert.throws(() => parseAiScenes(JSON.stringify({ scenes: treatments.map(() => ({ kind: 'image', image: photo.data })) })), /not image assets/i);
});

test('photo looks send the exact reference only through the explicit Ollama recipe path', async () => {
  const calls = [];
  const request = runInNewContext(requestFunctions + '\nrequestAiScenes', {
    AbortController, generationController: null, RECIPE_INSTRUCTION: 'Recipe: ', PHOTO_RECIPE_INSTRUCTION: 'Photo: ',
    parseAiPhotoTreatments, parseAiScenes,
    invoke: async (type, args) => {
      calls.push({type, args: {...args}});
      return args.purpose === 'photo_treatments' ? response
        : JSON.stringify({ scenes: Array.from({length: 3}, () => ({kind: 'coast'})) });
    },
  });
  const engine = {provider: 'ollama', model: 'test:7b'};
  assert.equal((await request('quiet water', engine, photo))[0].image, photo.data);
  assert.equal((await request('a coast', engine))[0].kind, 'coast');
  assert.deepEqual(calls, [
    {type: 'provider_generate', args: {provider:'ollama',model:'test:7b',prompt:'Photo: quiet water',apiKey:null,purpose:'photo_treatments',imageDataUrl:photo.data}},
    {type: 'provider_generate', args: {provider:'ollama',model:'test:7b',prompt:'Recipe: a coast',apiKey:null}},
  ]);
});

test('local vision schema constrains fractional controls even on models that ignore numeric bounds', () => {
  const formats = JSON.parse(readFileSync(new URL('../src-tauri/src/ollama-formats.json', import.meta.url), 'utf8'));
  const list = formats.treatments.properties.treatments;
  assert.equal(list.minItems, 3);
  assert.equal(list.maxItems, 3);
  const fields = list.items.properties;
  for (const key of ['glow','grain','speed']) {
    const max = key === 'speed' ? 2 : 1;
    assert.ok(fields[key].enum.includes(0));
    assert.ok(fields[key].enum.some(n => n > 0 && n < 1));
    assert.ok(fields[key].enum.every(n => n >= 0 && n <= max));
  }
  assert.deepEqual(Object.keys(fields).sort(), [...list.items.required].sort());
});

test('manual entry cannot buy from a known reference-only OpenRouter model without an image', async () => {
  const request = runInNewContext(app.slice(app.indexOf('async function requestAiArtwork('), app.indexOf('async function applySourceEdit(')) + '\nrequestAiArtwork', {
    invoke: () => { throw Error('Provider should not be contacted'); },
    imageModelDetails: new Map([['reference/edit', {requiresReference:true}]]),
  });
  await assert.rejects(request('an ocean', {provider:'openrouter-image',model:'reference/edit'}, 1, 1), /needs a reference/i);
});
