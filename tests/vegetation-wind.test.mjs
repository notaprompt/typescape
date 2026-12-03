import assert from 'node:assert/strict';
import test from 'node:test';
import { editPhotoScene, localPhotoScenes, parseAiPhotoPlan, validateScene } from '../dist/scene.js';
import { createScenePack, readScenePack } from '../dist/scene-pack.js';
import { createStudioDraft, readStudioDraft, treatmentSettings } from '../dist/studio-draft.js';
import { gifPlan } from '../dist/export-gif.js';
import { videoLoopPlan } from '../dist/export-video.js';

const image = 'data:image/jpeg;base64,AAAA';
const photo = { name: 'In the breeze', data: image };
const still = validateScene({kind:'image', image, animation:'still', speed:0});
const prompt = 'An Ice ASCII print. Keep the cat and sky still. Let the grass sway in the wind.';
const treatments = Array.from({length:3}, (_,i) => ({title:'Print '+i, printProcess:'dither', palette:'amber', animation:'breathe', speed:.35, atmosphere:'glitter'}));
const recipe = (subjectMotionQuote = '', vegetationWindQuote = '') => JSON.stringify({treatments, subjectMotionQuote, vegetationWindQuote});

test('an uploaded grass print can stay camera-locked and move its source greenery', () => {
 const plan = parseAiPhotoPlan(recipe('grass sway in the wind','grass sway in the wind'), photo, undefined, prompt);
 assert.equal(plan.motionNotice, '');
 for (const scene of plan.scenes) {
  assert.deepEqual([scene.image,scene.vegetationWind,scene.animation,scene.atmosphere,scene.renderMode,scene.palette], [image,'ambient','still','none','ascii','ice']);
 }
 const gust = 'Make just the grass bend toward my cursor.';
 const responsive = parseAiPhotoPlan(recipe('grass bend toward my cursor',gust), photo, undefined, gust);
 assert.equal(responsive.scenes[0].vegetationWind, 'pointer');
 assert.equal(responsive.motionNotice, '');
 const mixed = parseAiPhotoPlan(recipe('flap its wings'), photo, undefined,'Let the grass sway in the wind and make the bird flap its wings.');
 assert.equal(mixed.scenes[0].vegetationWind, 'ambient'); assert.match(mixed.motionNotice, /Expression photos/);
 for(const unrelated of ['Draw a cat in the grass.', 'No wind in the grass.', 'Do not let the grass sway.', 'Make the cat run in the grass.', 'Make the cat sway in the grass.', 'Make an ice print of a grasshopper.']){
  assert.equal(parseAiPhotoPlan(recipe('', 'grass sway'),photo,undefined,unrelated).scenes[0].vegetationWind,undefined,unrelated);
 }
});

test('wind can be edited, reset and reopened through Studio drafts and shared packs', () => {
 const scene = localPhotoScenes(prompt, photo)[0];
 assert.equal(scene.vegetationWind,'ambient');
 const cursor = validateScene({...scene,vegetationWind:'pointer'});
 const pack = createScenePack([cursor],'Wind');
 assert.deepEqual(readScenePack(pack).scenes[0], cursor);
 const defaults = [treatmentSettings(scene)];
 const draft = createStudioDraft({variants:[cursor],selected:0,paused:false,treatmentDefaults:defaults});
 assert.equal(readStudioDraft(draft).variants[0].vegetationWind,'pointer');
 assert.equal(readStudioDraft(draft).treatmentDefaults[0].vegetationWind,'ambient');
 assert.equal(validateScene({...cursor,...treatmentSettings(still)}).vegetationWind,undefined);
 assert.equal(editPhotoScene(prompt+' No wind in the grass.',prompt,photo,cursor).vegetationWind,undefined);
 assert.equal(validateScene({...cursor,vegetationWind:'surprise'}).vegetationWind,undefined);
 assert.equal(validateScene({...cursor,kind:'field'}).vegetationWind,undefined);
});

test('a locked wind print exports the full eight-second cycle at zero camera speed', () => {
 const grass = validateScene({...still,vegetationWind:'pointer'});
 assert.equal(gifPlan(grass,[640,640]).frames,96);
 assert.deepEqual(videoLoopPlan(grass,[640,640]),{duration:8,asset:null});
 assert.equal(gifPlan(still,[640,640]).frames,1);
});

const portraitPrompt = 'Make three black-and-white versions: fine dither, ASCII characters, and a soft painted print. Remove all original color. Hold the cat and sky still. Let the grass sway in the wind. A small butterfly passes once in a while.';
test('the requested monochrome series survives repeated model guesses and the local planner', () => {
 const wrong = JSON.stringify({treatments:treatments.map((t,index)=>({...t,printProcess:'dither',title:'Dither '+(index+1),density:40,glow:[.05,.15,.3][index],preserveAccent:true,grain:.05}))});
 const ai = parseAiPhotoPlan(wrong,photo,undefined,portraitPrompt);
 assert.equal(ai.motionNotice,'');
 for (const variants of [ai.scenes,localPhotoScenes(portraitPrompt,photo)]) {
  assert.deepEqual(variants.map(s=>s.renderMode),['dither','ascii','painted']);
  assert.ok(variants[0].density>=220);
  assert.ok(variants.every(s=>s.blackAndWhite && s.palette==='original' && !s.preserveAccent && s.vegetationWind==='ambient' && s.butterflyPass && s.image===image));
  assert.deepEqual(variants.map(s=>s.title.split(' · ').pop()),['Dither','ASCII','Painted']);
 }
 assert.deepEqual(ai.scenes.map(s=>s.glow),[.05,.15,.3]);
 const noProcess = JSON.stringify({treatments:treatments.map(t=>({...t,printProcess:'unknown'}))});
 assert.throws(()=>parseAiPhotoPlan(noProcess,photo,undefined,portraitPrompt), /unsupported photo treatment/);
 const stippled = localPhotoScenes('Use stippling, Braille, then ASCII. Keep the original accent.',photo);
 assert.deepEqual(stippled.map(s=>[s.renderMode,s.charset]),[['creature','dots'],['creature','braille'],['ascii','mixed']]);
 assert.ok(stippled.every(s=>s.preserveAccent));
});
test('an occasional butterfly can be explicitly removed without changing the source or other motion', () => {
 const original = localPhotoScenes(portraitPrompt,photo)[0];
 const saved = readScenePack(createScenePack([original],'Flight')).scenes[0];
 assert.equal(saved.butterflyPass,true);
 assert.equal(editPhotoScene(portraitPrompt+' No butterfly.',portraitPrompt,photo,saved).butterflyPass,undefined);
 assert.equal(localPhotoScenes('A photo of a butterfly at dawn.',photo)[0].butterflyPass,undefined);
 assert.equal(validateScene({...saved,kind:'field'}).butterflyPass,undefined);
 for (const vegetationWind of [undefined,'ambient','pointer']) {
  const flying = validateScene({...still,butterflyPass:true,vegetationWind});
  assert.equal(gifPlan(flying,[640,640]).sceneSeconds,24);
  assert.deepEqual(videoLoopPlan(flying,[640,640]),{duration:24,asset:null});
 }
});

test('source colors and accent preference survive the monochrome filter independently of print format', () => {
 const colors = 'Keep the colors of my photo. Three detailed versions: fine dither, ASCII characters and a soft painted print. No boosted warm accents. Hold the cat and sky still. Let the grass sway in the wind. A small butterfly passes once in a while.';
 const raw = JSON.stringify({treatments:treatments.map(t=>({...t,printProcess:'dither',palette:'amber',density:40}))});
 for (const variants of [parseAiPhotoPlan(raw,photo,undefined,colors).scenes,localPhotoScenes(colors,photo)]) {
  assert.deepEqual(variants.map(s=>s.renderMode),['dither','ascii','painted']);
  assert.ok(variants.every(s=>s.palette==='original' && !s.blackAndWhite && s.preserveAccent===false));
  assert.ok(variants[0].density>=220 && variants[1].density>=220);
  for(const scene of variants){
   const filtered=validateScene({...scene,blackAndWhite:true});
   const restored=readScenePack(createScenePack([filtered],'Neutral')).scenes[0];
   assert.deepEqual(validateScene({...restored,blackAndWhite:false}),scene);
  }
 }
 const stipple=localPhotoScenes('Stippling with the original colors. Keep the original accent.',photo)[0];
 assert.equal(stipple.charset,'dots');
 const recovered=readScenePack(createScenePack([validateScene({...stipple,blackAndWhite:true})],'Dots')).scenes[0];
 assert.equal(recovered.palette,'original');assert.equal(recovered.preserveAccent,true);
 assert.equal(parseAiPhotoPlan(raw,photo,undefined,'ASCII detail 45.').scenes[0].density,45);
 for (const phrase of ['ASCII characters','fine ASCII characters','coarse ASCII characters']) {
  const min=phrase.startsWith('coarse')?40:phrase.startsWith('fine')?220:120;
  const max=phrase.startsWith('coarse')?80:240;
  for(const variants of [localPhotoScenes(phrase,photo),parseAiPhotoPlan(raw,photo,undefined,phrase).scenes]) {
   assert.ok(variants.every(s=>s.renderMode==='ascii' && s.density>=min && s.density<=max),phrase);
  }
 }
});
