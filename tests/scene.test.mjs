import test from 'node:test';import assert from 'node:assert/strict';import{validateScene,parseAiScenes,localScenes,localPhotoScenes,editLocalScene,editPhotoScene,photoVariantCaption,promptSettings,scenePrompt,DEFAULT_SCENE}from'../dist/scene.js';
test('framing stays with the same photo and starts centered for a replacement', () => {
  const data = 'data:image/png;base64,YQ==';
  const photo = { kind: 'image', image: data };
  const scene = validateScene({ ...photo, framing: [-3, .83, 15] });
  assert.deepEqual(scene.framing, [0, .83, 2.5]);
  assert.equal(validateScene(photo).framing, undefined);
  assert.equal(validateScene({ ...photo, framing: [.5, .5, 1] }).framing, undefined);
  assert.equal(validateScene({ ...photo, framing: [0, 1, 2, 3] }).framing, undefined);
  assert.equal(validateScene({ ...DEFAULT_SCENE, framing: [1, 1, 2] }).framing, undefined);
  assert.ok(localPhotoScenes('dither', { data, name: 'Daylight' }, scene).every(s => s.framing?.join() === '0,0.83,2.5'));
  assert.ok(localPhotoScenes('dither', { data: 'data:image/png;base64,Yg==', name: 'New' }, scene).every(s => !s.framing));
});

test('untrusted imports cannot request remote images or unsupported scene types',()=>{assert.throws(()=>validateScene({kind:'image',image:'https://evil.example/photo.jpg'}));assert.throws(()=>validateScene({kind:'script'}));assert.throws(()=>validateScene(null));});
test('imported rendering budgets are bounded and fields allowlisted',()=>{const s=validateScene({...DEFAULT_SCENE,density:1e9,speed:-20,glow:NaN,script:'danger',image:'remote'});assert.equal(s.density,140);assert.equal(s.speed,0);assert.equal(s.glow,.35);assert.equal(s.script,undefined);assert.equal(s.image,undefined);});
test('AI plans must contain exactly three supported scenes',()=>{assert.throws(()=>parseAiScenes('{"scenes":[]}'));assert.throws(()=>parseAiScenes('not json'));assert.throws(()=>parseAiScenes(JSON.stringify({scenes:[{kind:'image'},DEFAULT_SCENE,DEFAULT_SCENE]})));assert.equal(parseAiScenes('```json\n'+JSON.stringify({scenes:[DEFAULT_SCENE,DEFAULT_SCENE,DEFAULT_SCENE]})+'\n```').length,3);});
test('local mixer supports distinct requested scenes without claiming generative artwork',()=>{assert.equal(localScenes('emerald forest')[0].kind,'forest');assert.equal(localScenes('amber planet')[0].palette,'amber');assert.equal(localScenes('neon city')[0].kind,'city');assert.equal(localScenes('tiny knight coast')[0].subject,'knight');assert.equal(localScenes('mountain')[0].kind,'mountains');});
test('old scenes remain ASCII; painted effects are bounded and image-only',()=>{
 const old={...DEFAULT_SCENE};delete old.renderMode;delete old.grain;
 assert.equal(validateScene(old).renderMode,'ascii');
 assert.equal(validateScene({...DEFAULT_SCENE,renderMode:'painted'}).renderMode,'ascii');
 const s=validateScene({kind:'image',image:'data:image/png;base64,YQ==',renderMode:'painted',grain:9,eyePoints:[[.3,.5],[2,1],['x',.3]],preserveAccent:true});
 assert.equal(s.renderMode,'painted');assert.equal(s.grain,1);assert.deepEqual(s.eyePoints,[[.3,.5]]);
});
test('Creature scenes retain their mode and denser budget through portable JSON',()=>{
 const photo={kind:'image',image:'data:image/png;base64,YQ==',renderMode:'creature',density:220};
 const scene=validateScene(JSON.parse(JSON.stringify(photo)));
 assert.equal(scene.renderMode,'creature');assert.equal(scene.density,220);
 assert.equal(validateScene({...photo,density:Infinity}).density,180);
 assert.equal(validateScene({...photo,density:1e9}).density,320);
 assert.equal(validateScene({...photo,renderMode:'ascii'}).density,220);
 assert.equal(validateScene({...photo,renderMode:'ascii',density:999}).density,240);
 assert.equal(validateScene({...photo,renderMode:'painted',density:999}).density,140);
 assert.equal(validateScene({...DEFAULT_SCENE,renderMode:'creature'}).renderMode,'creature');
 assert.equal(validateScene({...photo,renderMode:'unknown'}).renderMode,'ascii');
});
test('expression frames stay embedded and within a shared portable budget',()=>{
 const image='data:image/png;base64,YQ==';
 const scene=validateScene({kind:'image',image,frames:[image,image],animation:'growl',atmosphere:'snow',charset:'braille'});
 assert.equal(scene.animation,'growl');assert.equal(scene.frames.length,2);
 assert.equal(scene.atmosphere,'snow');assert.equal(scene.charset,'braille');
 assert.equal(validateScene({...scene,frames:[]}).animation,'breathe');
 assert.throws(()=>validateScene({...scene,frames:['https://example.com/a.png']}));
 assert.throws(()=>validateScene({...scene,frames:[image,image,image]}));
 const oversized='data:image/png;base64,'+'A'.repeat(1_400_000);
 assert.throws(()=>validateScene({...scene,image:oversized,frames:[oversized,oversized]}));
 const recipe=validateScene({...scene,kind:'forest',animation:'growl',atmosphere:'script',charset:'html'});
 assert.deepEqual(recipe.frames,[]);assert.equal(recipe.animation,'breathe');
 assert.equal(recipe.atmosphere,'none');assert.equal(recipe.charset,'mixed');
});
test('starting a photo sequence selects Growl and editing existing expressions preserves the chosen motion', () => {
  const data = 'data:image/png;base64,YQ==';
  const frames = ['data:image/png;base64,Yg==', 'data:image/png;base64,Yw=='];
  const photo = { data, name: 'Cat', frames };
  const created = localPhotoScenes('painted', photo)[0];
  assert.deepEqual(created.frames, frames);
  assert.equal(created.animation, 'growl');
  assert.equal(localPhotoScenes('painted, still', photo)[0].animation, 'still');

  const withoutFrames = validateScene({ ...created, frames: [] });
  assert.equal(editPhotoScene('painted', 'painted', photo, withoutFrames).animation, 'growl');
  const still = validateScene({ ...created, animation: 'still' });
  assert.equal(editPhotoScene('painted', 'painted', { ...photo, frames: [...frames].reverse() }, still).animation, 'still');
  const removed = editPhotoScene('painted', 'painted', { ...photo, frames: [] }, created);
  assert.deepEqual(removed.frames, []);
  assert.equal(removed.animation, 'breathe');
});
test('abstract fields serialize bounded recipes and reject executable shader data',()=>{
 const field=validateScene({kind:'field',fieldStyle:'vortex',density:999999,seed:11,shader:'void main(){}'});
 assert.equal(field.fieldStyle,'vortex');assert.equal(field.density,320);assert.equal(field.shader,undefined);
 assert.equal(validateScene({...field,fieldStyle:'script'}).fieldStyle,'ribbon');
 const roundTrip=validateScene(JSON.parse(JSON.stringify(field)));
 assert.deepEqual(roundTrip,field);
 assert.equal(localScenes('folded ivory silk')[0].kind,'field');
 assert.equal(localScenes('a black hole vortex')[0].fieldStyle,'vortex');
 assert.equal(localScenes('topographic contours')[0].fieldStyle,'contour');
 assert.equal(parseAiScenes(JSON.stringify({scenes:[field,field,field]}))[0].kind,'field');
});
test('reactive recipes retain behavior without importing live pointer data',()=>{
 const scene=validateScene({kind:'field',fieldStyle:'ripple',interaction:'pointer',pointer:{x:.1,y:.4},events:[1,2]});
 assert.equal(scene.fieldStyle,'ripple');assert.equal(scene.interaction,'pointer');
 assert.equal(scene.pointer,undefined);assert.equal(scene.events,undefined);
 assert.deepEqual(validateScene(JSON.parse(JSON.stringify(scene))),scene);
 assert.equal(validateScene({...scene,interaction:'microphone'}).interaction,'ambient');
 assert.equal(localScenes('silver ripples in water')[0].fieldStyle,'ripple');
 assert.equal(localScenes('fluid wake and trails')[0].fieldStyle,'wake');
 assert.equal(localScenes('reactive water')[0].interaction,'ambient');
 assert.equal(validateScene({...scene,interaction:'music'}).interaction,'music');
});

test('3D recipes preserve supported forms and portable dither without accepting renderer code',()=>{
 for(const fieldStyle of ['donut','knot','mobius']){
  const scene=validateScene({kind:'field',fieldStyle,renderMode:'dither',density:1e8,mesh:'untrusted',animation:'drift'});
  assert.equal(scene.fieldStyle,fieldStyle);assert.equal(scene.renderMode,'dither');assert.equal(scene.density,320);
  assert.equal(scene.mesh,undefined);assert.deepEqual(validateScene(JSON.parse(JSON.stringify(scene))),scene);
 }
 assert.equal(validateScene({kind:'field',fieldStyle:'ripple',renderMode:'dither'}).renderMode,'ascii');
 assert.equal(validateScene({...DEFAULT_SCENE,renderMode:'dither'}).renderMode,'ascii');
});
test('local scene creation respects disabled reaction sources and keeps requested alternatives', () => {
  for (const [request, expected] of [
    ['with no music', 'ambient'],
    ['without audio', 'ambient'],
    ['music off', 'ambient'],
    ['react to my pointer, no music', 'pointer'],
    ['without music, follow my cursor', 'pointer'],
    ['react to music without following my pointer', 'music'],
    ['music, then turn music off', 'ambient'],
  ]) {
    const scenes = localScenes(`a chrome donut, ${request}`);
    assert.ok(scenes.every(scene => scene.interaction === expected), request);
  }
});

test('editing a source can disable one reaction without enabling it or canceling the other', () => {
  const base = validateScene({ kind: 'field', fieldStyle: 'donut', interaction: 'ambient' });
  for (const [start, request, expected] of [
    ['ambient', 'without music', 'ambient'],
    ['music', 'turn off the music', 'ambient'],
    ['pointer', 'music off', 'pointer'],
    ['music', 'no cursor response', 'music'],
    ['music', 'react to my pointer, no music', 'pointer'],
    ['pointer', 'react to music, pointer off', 'music'],
  ]) {
    const scene = { ...base, interaction: start };
    const previous = scenePrompt(scene);
    assert.deepEqual(editLocalScene(previous + ', ' + request, previous, scene),
      { ...scene, interaction: expected }, `${start}: ${request}`);
  }
});

test('ordinary words ending in ice preserve the selected palette when creating or editing', () => {
  const prompt = 'a nice amber donut for my office, react to music on my device';
  assert.ok(localScenes(prompt).every(scene => scene.palette === 'amber' && scene.interaction === 'music'));
  const [scene] = localScenes('an amber donut');
  const edited = editLocalScene('an amber donut, react to music on my device', 'an amber donut', scene);
  assert.deepEqual(edited, { ...scene, interaction: 'music' });
  assert.equal(editLocalScene('an amber donut, switch to ice', 'an amber donut', scene).palette, 'ice');
});

test('an explicit moving scene starts at normal speed after a frozen draft', () => {
  const frozen = { ...DEFAULT_SCENE, speed: 0 };
  for (const prompt of ['a spinning donut that reacts to my pointer', 'a rotating knot', 'a drifting forest']) {
    assert.ok(localScenes(prompt, frozen).every(scene => scene.speed === DEFAULT_SCENE.speed), prompt);
  }
  assert.equal(localScenes('a spinning donut, speed 0', frozen)[0].speed, 0);
  assert.equal(localScenes('a still donut with pointer', frozen)[0].speed, 0);
  assert.equal(localScenes('a donut', frozen)[0].speed, 0);
  assert.equal(localScenes('a spinning donut', { ...frozen, speed: 1.25 })[0].speed, 1.25);
});

test('one prompt composes form, treatment, explicit reaction, motion and bounded detail',()=>{
 const scenes=localScenes('3D trefoil knot, dither, amber, speed 0.4, detail 280, reacts to music');
 assert.equal(scenes.length,3);
 for(const scene of scenes){
  assert.equal(scene.kind,'field');assert.equal(scene.fieldStyle,'knot');assert.equal(scene.renderMode,'dither');
  assert.equal(scene.palette,'amber');assert.equal(scene.speed,.4);assert.equal(scene.density,280);assert.equal(scene.interaction,'music');
 }
 assert.equal(localScenes('3D Möbius, still, pointer')[0].animation,'still');
 assert.equal(localScenes('spinning donut, slow loop')[0].fieldStyle,'donut');
 assert.equal(localScenes('reactive 3D donut')[0].interaction,'ambient');
 assert.equal(localScenes('donut speed 0')[0].speed,0);
 assert.equal(localScenes('donut', {...DEFAULT_SCENE,speed:0})[0].speed,0);
 assert.equal(promptSettings('0.7× loop').speed,.7);
});
test('photo plus prompt keeps source local and creates distinct treatments without stale expression frames',()=>{
 const data='data:image/png;base64,YQ==';
 const photo={data,name:'My photo'};
 const other={...DEFAULT_SCENE,kind:'image',image:'data:image/png;base64,Yg==',frames:[data,data],eyePoints:[[.4,.5]]};
 const variations=localPhotoScenes('',photo,other);
 assert.deepEqual(variations.map(scene=>scene.renderMode),['ascii','creature','dither']);
 assert.ok(variations.every(scene=>scene.kind==='image'&&scene.image===data&&scene.frames.length===0&&scene.eyePoints.length===0));
 const requested=localPhotoScenes('Dither, mint, still, detail 300, speed 0.3, reacts to music',photo,other);
 for(const scene of requested){
  assert.equal(scene.renderMode,'dither');assert.equal(scene.palette,'mint');assert.equal(scene.animation,'still');
  assert.ok(scene.density>=40&&scene.density<=320);assert.equal(scene.speed,.3);assert.equal(scene.interaction,'ambient');
 }
 assert.equal(requested[0].density,300);assert.equal(new Set(requested.map(scene=>scene.density)).size,3);
 const existing=localPhotoScenes('breathe',photo,{...other,image:data});
 assert.equal(existing[0].frames.length,2);assert.equal(existing[0].eyePoints.length,1);
 assert.throws(()=>localPhotoScenes('',{data:'https://example.com/private.jpg',name:'Remote'}));
});

test('editing a photo applies changed instructions without reinterpreting its current settings', () => {
  const image = 'data:image/png;base64,YQ==';
  const photo = { data: image, name: 'Night portrait' };
  const scene = validateScene({
    kind: 'image', image, title: 'A custom title', seed: 9351, palette: 'original',
    renderMode: 'painted', glow: .87, grain: .62, framing: [.9, .33, 1.6],
    frames: [image, image], eyePoints: [[.4, .5]],
  });
  const initial = scenePrompt(scene);
  assert.deepEqual(editPhotoScene(initial, initial, photo, scene), scene);
  assert.deepEqual(editPhotoScene(initial + ', amber', initial, photo, scene), { ...scene, palette: 'amber' });
  assert.deepEqual(editPhotoScene(initial.replace('painted', 'ASCII'), initial, photo, scene), { ...scene, renderMode: 'ascii' });
  assert.equal(editPhotoScene('speed 1.8', 'speed 1', photo, scene).speed, 1.8);

  const replacement = editPhotoScene(initial, initial, { data: 'data:image/png;base64,Yg==', name: 'Daylight' }, scene);
  assert.equal(replacement.title, 'Daylight · Painted');
  assert.equal(replacement.seed, scene.seed);
  assert.equal(replacement.glow, scene.glow);
  assert.equal(replacement.framing, undefined);
  assert.deepEqual(replacement.frames, []);
  assert.deepEqual(replacement.eyePoints, []);
});

test('editing a local scene applies intentional changes and retains the adjusted wallpaper', () => {
  const scene = validateScene({
    kind: 'field', fieldStyle: 'donut', title: 'My ring', seed: 9531,
    palette: 'ice', renderMode: 'dither', animation: 'drift', speed: .8, density: 276, interaction: 'pointer',
  });
  const original = 'A monochrome 3D donut, responds to pointer, slow loop';
  assert.deepEqual(editLocalScene(original, original, scene), scene);
  assert.deepEqual(editLocalScene('', original, scene), scene);
  assert.deepEqual(editLocalScene(`${original}, amber, reacts to music`, original, scene), {
    ...scene, palette: 'amber', interaction: 'music',
  });
  assert.deepEqual(editLocalScene('A 3D trefoil', original, scene), { ...scene, fieldStyle: 'knot' });
  assert.deepEqual(editLocalScene('speed 1.25', original, scene), { ...scene, speed: 1.25 });
  assert.deepEqual(editLocalScene(`${original}, grain 35%`, original, scene), { ...scene, grain: .35 });
  const coast = editLocalScene(`${original}, make it a coastal scene`, original, scene);
  assert.equal(coast.kind, 'coast');
  assert.equal(coast.interaction, 'ambient');
});

test('fixed photo treatments have distinct visible detail at both budget limits',()=>{
 const photo={data:'data:image/png;base64,YQ==',name:'Reference'};
 for(const mode of ['dither','ascii','creature']) for(const detail of [40,320]){
  const variants=localPhotoScenes(`mono ${mode} still detail ${detail}`,photo);
  assert.equal(variants[0].density,Math.min(detail,mode==='ascii'?240:320));
  assert.equal(new Set(variants.map(scene=>scene.density)).size,3);
  assert.ok(variants.every(scene=>scene.palette==='mono'&&scene.animation==='still'&&scene.renderMode===mode));
 }
 const painted=localPhotoScenes('mono painted',photo);
 assert.equal(new Set(painted.map(scene=>scene.grain)).size,3);
});

test('source recipe text reflects selected controls without borrowing a previous concept',()=>{
 const image='data:image/png;base64,YQ==';
 const wolf=validateScene({kind:'image',image,frames:[image,image],renderMode:'creature',palette:'original',animation:'growl',density:220,speed:1,atmosphere:'snow',glow:.35});
 const prompt=scenePrompt(wolf);
 assert.ok(!/donut|trefoil|knot|3D/.test(prompt));
 const settings=promptSettings(prompt);
 for(const key of ['renderMode','palette','animation','density','speed','atmosphere','glow'])assert.equal(settings[key],wolf[key]);
 const form=validateScene({kind:'field',fieldStyle:'mobius',renderMode:'dither',palette:'amber',animation:'drift',density:280,speed:.4,interaction:'pointer'});
 const regenerated=localScenes(scenePrompt(form))[0];
 for(const key of ['fieldStyle','renderMode','palette','animation','density','speed','interaction'])assert.equal(regenerated[key],form[key]);
 const painted=validateScene({...wolf,renderMode:'painted',grain:.7,animation:'still'});
 const photo=localPhotoScenes(scenePrompt(painted),{data:image,name:'Wolf'},painted)[0];
 assert.equal(photo.grain,.7);assert.equal(photo.animation,'still');
});

test('changing a built-in form updates its generated name and preserves custom artwork names', () => {
  const scenes = localScenes('amber donut');
  const change = scene => editLocalScene('amber donut, change to a trefoil knot', 'amber donut', scene);
  assert.deepEqual(scenes.map(scene => change(scene).title), ['Trefoil', 'Over / under', 'Endless knot']);
  assert.equal(change({ ...scenes[0], title: 'Shane’s record player' }).title, 'Shane’s record player');
  assert.equal(editLocalScene('amber donut, more detail', 'amber donut', scenes[0]).title, 'Donut');
});

test('a source edit updates generated treatment names and leaves a custom portrait title alone', () => {
  const photo = { name: 'Ceramic portrait', data: 'data:image/png;base64,YQ==' };
  const original = 'A dither portrait';
  const [, second] = localPhotoScenes(original, photo);
  assert.equal(second.title, 'Ceramic portrait · Dither 2');
  assert.equal(photoVariantCaption(second), 'Dither 2');
  assert.equal(photoVariantCaption({ ...second, title: 'Quiet morning' }), 'Quiet morning');
  const paint = scene => editPhotoScene('painted, amber, grain 15%', original, photo, scene);
  assert.equal(paint(second).title, 'Ceramic portrait · Painted 2');
  assert.equal(paint({ ...second, title: 'Quiet morning' }).title, 'Quiet morning');
  const long = localPhotoScenes('Dither', { ...photo, name: 'a'.repeat(65) })[2];
  assert.ok(long.title.endsWith(' · Dither 3'));
  assert.equal(long.title.length, 70);
});

test('public photo workbench titles follow the edited print and keep personal names intact', () => {
  const image = 'data:image/png;base64,YQ==';
  const photo = { name: 'Synthetic station', data: image };
  const ice = validateScene({ kind: 'image', image, renderMode: 'creature', charset: 'braille',
    palette: 'ice', title: 'Synthetic station · Ice Braille' });
  const apply = (scene, prompt) => editPhotoScene(prompt, scenePrompt(scene), photo, scene);
  const amber = apply(ice, 'Amber dither, like an old station print. Detail 240.');
  assert.equal(amber.title, 'Synthetic station · Amber print');
  assert.equal(apply(amber, 'Amber dither, detail 225').title, amber.title);
  assert.equal(apply(amber, 'Mono dither').title, 'Synthetic station · Dither');
  assert.equal(apply(ice, 'Mint Braille').title, 'Synthetic station · Braille');
  assert.equal(apply(amber, 'Ice Braille').title, ice.title);
  assert.equal(apply({ ...ice, title: 'First train home' }, 'Amber dither').title, 'First train home');
  assert.equal(apply({ ...ice, title: 'First train · Amber print' }, 'Amber dither').title, 'First train · Amber print');
});
