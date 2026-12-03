import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { parseAiPhotoPlan, parseAiPhotoTreatments, parseAiScenes, photoVariantCaption, validateScene } from '../dist/scene.js';

const photo = { data: 'data:image/jpeg;base64,YQ==', name: 'Heron' };
const treatments = ['painted', 'ascii', 'dither'].map(renderMode => ({
  title: 'Evening at the pier', renderMode, palette: 'mint', animation: 'drift', speed: .35,
  glow: .15, grain: .05, density: 125, charset: 'dots', atmosphere: 'none',
}));
const response = JSON.stringify({ treatments });
const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const requestFunctions = app.slice(app.indexOf('async function requestAiScenes('), app.indexOf('function bindPromptAssistant('));

test('creator labels distinguish planning variations from generating still images and editing a source', () => {
  const controls = new Map();
  const byId = id => {
    if (!controls.has(id)) controls.set(id, { setAttribute() {} });
    return controls.get(id);
  };
  const state = { mode: 'imagine', engine: {}, busy: false };
  const context = {
    byId, state, imageModelDetails: new Map(), photoImportRevision: undefined,
    creatorSnapshot: {}, invoke() {}, expressionCount: () => 0, expressionNames: [],
    MAX_ARTWORK_OPTIONS: 3, refreshPromptSuggestions() {},
  };
  const update = runInNewContext(app.slice(app.indexOf('function providerService('), app.indexOf('function setBusy(')) + '\nupdateEngineControls', context);
  for (const [provider, label, plans] of [
    ['local', 'Create 3 variations', true], ['ollama', 'Plan 3 variations', true], ['openrouter', 'Plan 3 variations', true],
    ['openai-image', 'Generate still image', false], ['openrouter-image', 'Generate still image', false],
  ]) {
    state.engine.provider = provider;
    update();
    assert.equal(byId('generateLabel').textContent, label, provider);
    assert.equal(byId('recipePromptDisclosure').hidden, !plans);
    assert.equal(byId('artworkPromptDisclosure').hidden, plans);
    if (!plans) assert.match(byId('artworkPromptDisclosure').textContent, /Charges may apply/);
  }
  state.engine.provider = 'ollama';
  context.creatorSnapshot = { sceneEditPrompt: 'Amber' };
  update();
  assert.equal(byId('generateLabel').textContent, 'Apply');
  assert.equal(byId('recipePromptDisclosure').hidden, true);
  state.mode = 'photo';
  state.photo = { data: photo.data };
  context.creatorSnapshot = {};
  update();
  assert.equal(byId('generateLabel').textContent, 'Use photo');
  assert.equal(byId('recipePromptDisclosure').hidden, true);
  state.engine.vision = true;
  update();
  assert.equal(byId('generateLabel').textContent, 'Plan photo looks with Ollama');
  assert.equal(byId('generateReference').textContent, 'Use photo locally');
  context.creatorSnapshot = { photoEditPrompt:'keep this source' };
  update();
  assert.equal(byId('generateLabel').textContent, 'Apply');
  assert.equal(byId('generateReference').textContent, 'Plan photo looks with Ollama');
  state.mode = 'imagine';
  context.creatorSnapshot = { artworkRetry: { options: [{}], selected: 0 } };
  update();
  assert.equal(byId('generateLabel').textContent, 'Choose an image model');
  assert.equal(byId('recipePromptDisclosure').hidden, true);
});

test('new text-model recipes lead with the actual render form even when their titles describe another subject', () => {
  const raw = [
    { kind: 'field', fieldStyle: 'contour', title: 'Late Train' },
    { kind: 'field', fieldStyle: 'vortex', title: 'Reflecting Windows' },
    { kind: 'field', fieldStyle: 'mobius', title: 'Wet Street' },
  ];
  const titles = values => parseAiScenes(JSON.stringify({ scenes: values })).map(scene => scene.title);
  assert.deepEqual(titles(raw), ['Contour · Late Train', 'Vortex · Reflecting Windows', 'Möbius · Wet Street']);
  assert.deepEqual(titles([
    { kind: 'forest', title: 'Forest · Starlight' },
    { kind: 'field', fieldStyle: 'knot' },
    { kind: 'field', fieldStyle: 'unsupported', title: 'A'.repeat(80) },
  ]), ['Forest · Starlight', 'Trefoil', ('Ribbon · ' + 'A'.repeat(80)).slice(0, 70)]);
  assert.equal(validateScene(raw[0]).title, 'Late Train');
});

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

test('an unsupported text request keeps fabricated alternatives out of the Studio', () => {
  const schema = JSON.parse(readFileSync(new URL('../src-tauri/src/ollama-formats.json', import.meta.url))).scenes;
  assert.ok(schema.required.includes('fit'));
  assert.equal(schema.properties.scenes.minItems, 0);
  assert.throws(() => parseAiScenes(JSON.stringify({fit:'needs_original_art',scenes:[]})), /independently moving objects/);
  assert.throws(() => parseAiScenes(JSON.stringify({fit:'supported',scenes:[]})), /exactly three/);
});

test('unsupported subject or pointer motion keeps the requested photo prints and a locked camera', () => {
  const looks = treatments.map(t => ({...t, printProcess:'dither', palette:'amber', animation:'breathe', speed:.35}));
  const prompt = 'Flap its wings and follow my mouse.';
  const plan = JSON.stringify({subjectMotionQuote:'flap its wings', photoMotionQuote:'slow drift', treatments:looks});
  const {scenes, motionNotice} = parseAiPhotoPlan(plan, photo, undefined, prompt);
  assert.deepEqual(scenes.map(s => [s.renderMode,s.palette,s.animation,s.speed,s.interaction]),
    Array(3).fill(['dither','amber','still',0,'ambient']));
  assert.match(motionNotice, /Expression photos.*Library → Ripple/);
  assert.equal(parseAiPhotoPlan(plan, photo, undefined, 'Amber dither with slow drift').motionNotice, '');
  const mixed = JSON.stringify({subjectMotionQuote:'Flap its wings', photoMotionQuote:'slow drift', treatments:looks});
  const partial = parseAiPhotoPlan(mixed, photo, undefined, 'Flap its wings and add slow drift');
  assert.match(partial.motionNotice, /Expression photos/);
  assert.doesNotMatch(partial.motionNotice, /Ripple/);
  assert.equal(partial.scenes[0].animation, 'drift');
  assert.match(partial.scenes[0].title, /^Heron · Dither/);

});

test('reference-photo directions distinguish motion commands from what is in the picture', () => {
  const recipe = JSON.stringify({treatments:treatments.map(t => ({...t,animation:'breathe',speed:.35}))});
  const plan = (prompt, source) => parseAiPhotoPlan(recipe, photo, source, prompt);
  for (const ordinary of ['Make an amber dither print of this small mouse.', 'The heron is in front of a music shop.', 'No pointer response. Add slow drift.', 'Keep the bird still and let the entire photo drift.']) {
    assert.equal(plan(ordinary).motionNotice, '', ordinary);
  }
  assert.match(plan('React to the beat.').motionNotice, /Pointer or Music/);
  assert.match(plan('Make the bird flap its wings.').motionNotice, /Expression photos/);
  assert.equal(plan('Animate only the heron opening its beak.').scenes[0].animation, 'still');
  const authored = {kind:'image',image:photo.data,frames:[photo.data,photo.data],animation:'growl',speed:1};
  const existing = plan('Make the bird flap its wings.', authored);
  assert.equal(existing.scenes[0].animation, 'growl');
  assert.doesNotMatch(existing.motionNotice, /two more/);
});

test('a locked reference or an explicit request for no particles overrides an invented treatment', () => {
  const recipe = JSON.stringify({treatments:treatments.map(t => ({...t,animation:'drift',speed:.35,atmosphere:'glitter'}))});
  const plan = prompt => parseAiPhotoPlan(recipe, photo, undefined, prompt).scenes[0];
  for (const prompt of ['Keep the camera locked.', 'The background must stay perfectly still.']) {
    const s=plan(prompt);
    assert.equal(s.animation, 'still');
    assert.equal(s.speed, 0);
    assert.equal(s.atmosphere, 'none');
  }
  const moving = plan('Use slow whole-image drift. No particles.');
  assert.equal(moving.animation, 'drift');
  assert.equal(moving.atmosphere, 'none');
});

test('an explicitly shared print and palette survive a model varying the wrong controls', () => {
  const recipe=JSON.stringify({treatments:['braille','ascii','dither'].map(printProcess=>({printProcess,palette:'mint'}))});
  const looks=prompt=>parseAiPhotoPlan(recipe, photo, undefined, prompt).scenes.map(s=>[s.renderMode,s.palette]);
  assert.deepEqual(looks('Keep the camera locked. Keep it as an amber dither print.'), Array(3).fill(['dither','amber']));
  assert.deepEqual(looks('First give me an amber dither print, then an ice Braille and painted original.'), [['dither','amber'],['creature','ice'],['painted','original']]);
});

test('planning new looks on the same motion source keeps its film, rig or expression sequence', () => {
  const stillRecipes = JSON.stringify({treatments: treatments.map(item => ({...item, animation:'still', speed:0, artMotion:'herbarium'}))});
  const base = {kind:'image', image:photo.data, speed:1.3, framing:[0.4,0.7,1.6]};
  for (const motion of [
    {artMotion:'last-service', animation:'drift'},
    {wingRig:'luna', animation:'wingbeat'},
    {frames:[photo.data, photo.data], animation:'growl'},
    {artMotion:'last-service', animation:'still', speed:0},
  ]) {
    const source = {...base, ...motion};
    for (const scene of parseAiPhotoTreatments(stillRecipes, photo, source)) {
      assert.equal(scene.animation, source.animation);
      assert.equal(scene.speed, source.speed);
      assert.equal(scene.artMotion, source.artMotion);
      assert.equal(scene.wingRig, source.wingRig);
      assert.deepEqual(scene.frames, source.frames ?? []);
      assert.deepEqual(scene.framing, source.framing);
    }
  }
  const otherPhoto = {data:'data:image/png;base64,Yg=='};
  for (const scene of parseAiPhotoTreatments(stillRecipes, otherPhoto, {...base, artMotion:'last-service'})) {
    assert.equal(scene.image, otherPhoto.data);
    assert.equal(scene.artMotion, undefined);
    assert.equal(scene.framing, undefined);
    assert.equal(scene.speed, 0);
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
    AbortController, generationController: null, RECIPE_INSTRUCTION: 'Recipe: ',
    parseAiPhotoPlan, parseAiScenes,
    invoke: async (type, args) => {
      calls.push({type, args: {...args}});
      return args.purpose === 'photo_treatments' ? response
        : JSON.stringify({ scenes: Array.from({length: 3}, () => ({kind: 'coast'})) });
    },
  });
  const engine = {provider: 'ollama', model: 'test:7b'};
  assert.equal((await request('quiet water', engine, photo)).scenes[0].image, photo.data);
  assert.equal((await request('a coast', engine)).scenes[0].kind, 'coast');
  assert.deepEqual(calls, [
    {type: 'provider_generate', args: {provider:'ollama',model:'test:7b',prompt:'quiet water',apiKey:null,purpose:'photo_treatments',imageDataUrl:photo.data}},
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

test('each local vision print process selects one real renderer treatment', () => {
  const formats = JSON.parse(readFileSync(new URL('../src-tauri/src/ollama-formats.json', import.meta.url)));
  const schema = formats.treatments.properties.treatments.items;
  const expected = {
    ascii: ['ascii', 'mixed'], painted: ['painted', 'mixed'], dither: ['dither', 'mixed'],
    braille: ['creature', 'braille'], dots: ['creature', 'dots'], creature: ['creature', 'mixed'],
  };
  assert.deepEqual([...schema.properties.printProcess.enum].sort(), Object.keys(expected).sort());
  assert.ok(schema.required.includes('printProcess'));
  assert.ok(!('charset' in schema.properties) && !('renderMode' in schema.properties));
  for (const [process, settings] of Object.entries(expected)) {
    const input = Array.from({length: 3}, () => ({printProcess: process, title: 'Signal Heron', palette: 'ice'}));
    const scenes = parseAiPhotoTreatments(JSON.stringify({treatments: input}), photo);
    assert.deepEqual(scenes.map(s => [s.renderMode, s.charset]), [settings, settings, settings]);
    assert.ok(scenes.every(s => s.image === photo.data));
  }
  assert.throws(() => parseAiPhotoTreatments(JSON.stringify({treatments: Array(3).fill({printProcess: 'inkjet'})}), photo), /unsupported photo treatment/);
});

test('manual entry cannot buy from a known reference-only OpenRouter model without an image', async () => {
  const request = runInNewContext(app.slice(app.indexOf('async function requestAiArtwork('), app.indexOf('async function applySourceEdit(')) + '\nrequestAiArtwork', {
    invoke: () => { throw Error('Provider should not be contacted'); },
    imageModelDetails: new Map([['reference/edit', {requiresReference:true}]]),
  });
  await assert.rejects(request('an ocean', {provider:'openrouter-image',model:'reference/edit'}, 1, 1), /needs a reference/i);
});

test('photo planning and local printing have distinct primary, secondary and keyboard actions', () => {
  const handlers = new Map(), calls = [];
  const controls = new Map(['generate','generateReference','createDialog','settingsDialog','prompt'].map(id => [id, {
    open:id==='createDialog',
    addEventListener(type, callback) { handlers.set(id+type,callback); },
    click() { handlers.get(id+'click')(); }
  }]));
  const context = { byId:id=>controls.get(id), state:{mode:'photo',photo,engine:{provider:'ollama',vision:true}},
    invoke(){}, expressionCount:()=>0, creatorSnapshot:{},
    generate:({reference=false}={})=>calls.push(reference?'ollama':'local'), referenceArtworkReady:()=>false,
    document:{addEventListener:(name,fn)=>handlers.set(name,fn)} };
  const helper = app.slice(app.indexOf('function primaryPhotoPlanner('),app.indexOf('function updateEngineControls('));
  const buttons = app.slice(app.indexOf("byId('generate').addEventListener('click'"),app.indexOf("byId('newScene').addEventListener"));
  const keyboard = app.slice(app.lastIndexOf("document.addEventListener('keydown'"),app.indexOf('\n}',app.lastIndexOf("document.addEventListener('keydown'")));
  runInNewContext(helper+'\n'+buttons+'\n'+keyboard,context);
  controls.get('generate').click();
  controls.get('generateReference').click();
  const enter={key:'Enter',target:controls.get('prompt'), preventDefault(){}};
  handlers.get('keydown')(enter);
  handlers.get('keydown')({...enter,shiftKey:true});
  handlers.get('keydown')({...enter,isComposing:true});
  assert.deepEqual(calls,['ollama','local','ollama']);
  context.creatorSnapshot={photoEditPrompt:'keep this edit'};
  controls.get('generate').click();
  handlers.get('keydown')(enter);
  assert.deepEqual(calls,['ollama','local','ollama','local']);
});
