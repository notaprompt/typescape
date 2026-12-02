import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { CENTERED_FRAMING, sameScene, storedSourcePrompt, validateScene } from '../dist/scene.js';
import '../dist/playroom-review.js';

const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
const code = app.slice(app.indexOf('async function addLibraryScene('), app.indexOf('async function saveScene('));
const live = validateScene({kind:'image', image:'data:image/webp;base64,YQ==', artMotion:'herbarium',
  title:'Herbarium', palette:'amber', renderMode:'dither', framing:[.73,.2,1.8], speed:.75});
const other = validateScene({kind:'field', fieldStyle:'donut', title:'Unfinished donut'});

function fixture(snapshot, existing = []) {
  const notices = [], errors = [], calls = [], writes = [];
  const state = { scene:other, selected:1, variants:[other,other], prompts:['one','private draft prompt'],
    savedVersions:[undefined,{id:'previous'}], collection:[...existing] };
  const collectionStore = { async add(item) { writes.push(item); return [item]; } };
  const execute = runInNewContext(code + '\nsaveLiveWallpaper;', { state, invoke:async cmd => {calls.push(cmd);return snapshot;},
    validateScene, sameScene, storedSourcePrompt, CENTERED_FRAMING,
    collectionPending:false, collectionStore, MAX_SAVED_SCENES:40,
    crypto:{randomUUID:()=>'new'}, updateSaveControl(){}, updateCollectionCount(){}, renderCollection(){},
    byId:()=>({open:true,value:''}), libraryTab:'saved', refreshSavedScenes:async()=>{},
    notify:message=>notices.push(message),reportError:error=>errors.push(String(error)),
  });
  return { execute, state, calls, writes, notices, errors };
}

test('saving the live snapshot preserves its source and leaves the editor and recovery selection alone', async () => {
  const h=fixture(live);
  await h.execute();
  assert.deepEqual(h.calls,['get_wallpaper_scene']);
  assert.equal(h.errors.length,0);
  assert.deepEqual(h.writes[0].scene,live);
  assert.equal(h.writes[0].prompt,'');
  assert.equal(h.state.scene,other);
  assert.deepEqual(h.state.prompts,['one','private draft prompt']);
  assert.deepEqual(h.state.savedVersions,[undefined,{id:'previous'}]);
  assert.equal(h.state.selected,1);
  assert.equal(h.state.collection[0].id,'new');
});

test('a compatible saved recipe keeps its existing name and prompt', async () => {
  const saved={id:'existing',scene:{...live,title:'My green print'},prompt:'original prompt'};
  const h=fixture(live,[saved]);
  await h.execute();
  assert.equal(h.writes.length,0);
  assert.deepEqual(h.state.collection,[saved]);
  assert.match(h.notices.at(-1),/already/i);
});

test('overlapping clicks store one live recipe, retaining the matching local source prompt', async () => {
  const h=fixture(other);
  h.state.variants=[live,other];
  await Promise.all([h.execute(),h.execute()]);
  assert.equal(h.calls.length,1);
  assert.equal(h.writes.length,1);
  assert.equal(h.writes[0].prompt,'private draft prompt');
});

test('Playroom offers the exact versioned study as a file and waits for Export', async () => {
  const packet={...globalThis.PlayroomReview.makeStudy({title:'My rally',mode:'rally',ink:'#aa8833',pace:1.5}),engineRevision:'playroom-1'};
  const liveStudy={kind:'playroom',study:packet,title:'My rally',animation:'drift',speed:1.5,interaction:'pointer'};
  for (const answer of ['cancel','export']) {
    const files=[],dialogs=[],controls=new Map();
    const byId=id=>{
      if(!controls.has(id))controls.set(id,{open:true,addEventListener(_event,callback){this.close=callback;}});
      return controls.get(id);
    };
    const fixture=runInNewContext(code.replace("await import('./playroom-review.js');",'')+'\nofferLiveStudy;',{
      PlayroomReview:globalThis.PlayroomReview, byId, sameScene, Blob, libraryTab:'saved',
      openDialog:id=>dialogs.push(id),download:(blob,name)=>files.push({blob,name}),
    });
    await fixture(liveStudy);
    assert.deepEqual(dialogs,['liveStudyDialog']);assert.equal(files.length,0);
    byId('liveStudyDialog').returnValue=answer;byId('liveStudyDialog').close();
    if(answer==='export'){
      assert.equal(files[0].name,'My-rally.study.json');
      assert.deepEqual(JSON.parse(await files[0].blob.text()),packet);
    }else assert.equal(files.length,0);
    await assert.rejects(()=>fixture({...liveStudy,speed:.75}),/cannot export/);
  }
});

test('unavailable and unsupported live data cannot be silently converted into a different wallpaper', async () => {
  for(const packet of [null,{...live,newEffect:'incompatible'},{...live,artMotion:'future-film'},
      {kind:'unrecognized',title:'New type'}]){
    const h=fixture(packet);await h.execute();
    assert.equal(h.writes.length,0);
    assert.equal(h.errors.length+h.notices.length,1);
    assert.equal(h.state.scene,other);
  }
});

test('the live action is initially hidden on web and native status changes do not fetch scene data', () => {
  assert.match(html,/<button[^>]+id="saveLiveWallpaper"[^>]+hidden[^>]*>/);
  const bind=app.slice(app.indexOf('function bindNativeControls()'),app.indexOf('function audioFeatures('));
  assert.ok(bind.indexOf('if (!native) return')<bind.indexOf("'saveLiveWallpaper'"));
  assert.match(bind,/saveLive[^\n]*hidden = !active/);
  assert.doesNotMatch(bind,/get_wallpaper_scene/);
});
