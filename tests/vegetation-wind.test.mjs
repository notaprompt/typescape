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
