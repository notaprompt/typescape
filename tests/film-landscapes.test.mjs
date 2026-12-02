import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AsciiRenderer } from '../dist/renderer.js';
import { gifPlan } from '../dist/export-gif.js';
import { createScenePack, readScenePack } from '../dist/scene-pack.js';
import { validateScene, editPhotoScene } from '../dist/scene.js';

const photo='data:image/webp;base64,AAAA';
for(const [id,period] of [['hollow-current',18],['last-service',20],['argent-reach',12],['herbarium',16]]){
  test(id+' survives editing, pack round-trip and exact GIF timing',()=>{
    const original=validateScene({kind:'image',image:photo,artMotion:id,animation:'drift',palette:'original',renderMode:'painted',speed:1});
    const edited=validateScene({...original,framing:[.77,.41,1.3],speed:1.5,grain:.2,palette:'ice',renderMode:'dither'});
    const [copy]=readScenePack(JSON.parse(JSON.stringify(createScenePack([edited],id)))).scenes;
    assert.deepEqual(copy,edited);
    assert.equal(AsciiRenderer.landscapeAsset(copy),'art/'+id+'.mp4');
    assert.equal(AsciiRenderer.authoredPeriod(copy),period);
    assert.equal(gifPlan(copy,[1280,720]).sceneSeconds,period/1.5);
    assert.equal(editPhotoScene('same source','same source',{data:photo},edited).artMotion,id);
    assert.equal(editPhotoScene('different picture','same source',{data:'data:image/webp;base64,BBBB'},edited).artMotion,undefined);
    assert.equal(gifPlan({...copy,speed:0},[1280,720]).frames,1);
  });
}
test('film sources only resolve built-in artwork IDs',()=>{
  assert.equal(AsciiRenderer.landscapeAsset({kind:'image',artMotion:'https://example.invalid/clip.mp4'}),null);
  assert.equal(AsciiRenderer.landscapeAsset({kind:'field',artMotion:'hollow-current'}),null);
});

test('desktop original films use the system video layer and preserve their last frame on pause',()=>{
  const player=Object.create(AsciiRenderer.prototype);
  const video={style:{},readyState:4,setAttribute(){},remove(){this.attached=false;}};
  const clip={video,playing:true};
  const canvas={width:3456,height:2234,after(element){element.attached=true;}};
  const framing=[.77,.24,1.16];
  const scene={kind:'image',artMotion:'hollow-current',renderMode:'painted',palette:'original',grain:0,atmosphere:'none',framing};
  let freezes=0,posters=0;
  Object.assign(player,{canvas,scene,width:1728,height:1117,dpr:2,maxPixels:8294400,running:true,
    desktopFilm:true,imagePlates:[{}],ctx:{setTransform(){},drawImage(){posters++;}},imageCrop(){freezes++;}});
  assert.equal(player.presentDesktopFilm(clip),true);
  assert.equal(video.attached,true);
  assert.deepEqual([canvas.width,canvas.height],[1,1]);
  assert.equal(video.style.objectPosition,'77% 24%');
  assert.equal(video.style.transformOrigin,video.style.objectPosition);
  assert.equal(video.style.transform,'scale(1.16)');
  player.removeDesktopFilm(clip);
  assert.deepEqual([canvas.width,canvas.height],[3456,2234]);
  assert.equal(freezes,1);
  assert.equal(posters,1);
  assert.equal(video.attached,false);
  for(const edit of [{palette:'ice'},{renderMode:'ascii'},{grain:.3},{atmosphere:'snow'}]){
    player.scene={...scene,...edit};
    assert.equal(player.presentDesktopFilm(clip),false);
  }
  player.scene=scene;
  player.landscapeSeeking=true;
  assert.equal(player.presentDesktopFilm(clip),false);
  player.landscapeSeeking=false;
  player.desktopFilm=false;
  assert.equal(player.presentDesktopFilm(clip),false);
});

test('live prints retain duplicate film frames while exports and animated overlays repaint',()=>{
  const player=Object.create(AsciiRenderer.prototype);
  const scene={animation:'drift',speed:1,renderMode:'dither',palette:'mono',atmosphere:'none'};
  const video={currentTime:.42,duration:12,videoWidth:1920,readyState:4,playbackRate:1};
  let paints=0,filters=0;
  Object.assign(player,{scene,landscape:{video,playing:true},size:'preview',running:true,
    imagePlateFor(){filters++;return {};},drawAtmosphere(){},
    ctx:{fillRect(){},save(){},restore(){},drawImage(){paints++;}}});
  player.drawLandscapeFrame(.42,true);
  player.drawLandscapeFrame(.43,true);
  assert.deepEqual([filters,paints],[1,1]);
  player.landscapeSeeking=true;
  player.drawLandscapeFrame(.42,true);
  assert.deepEqual([filters,paints],[1,2]);
  player.landscapeSeeking=false;
  scene.atmosphere='snow';
  player.drawLandscapeFrame(.43,true);
  assert.deepEqual([filters,paints],[1,3]);
  scene.atmosphere='none';video.currentTime=.46;
  player.drawLandscapeFrame(.46,true);
  assert.deepEqual([filters,paints],[2,4]);
  scene.renderMode='creature';video.currentTime=.50;
  player.drawLandscapeFrame(.50,true);
  player.drawLandscapeFrame(.51,true);
  assert.deepEqual([filters,paints],[3,5]);
});

test('a moving Braille print keeps unchanged ink and clears the local area when a glyph disappears',()=>{
  const player=Object.create(AsciiRenderer.prototype),cols=32,rows=20,width=cols*2;
  const samples=new Uint8ClampedArray(width*rows*4*4).fill(160);
  let glyphs=0,clears=0;
  const plate={width:125,height:95};
  const ctx={fillText(){glyphs++;},clearRect(){clears++;},save(){},restore(){},
    resetTransform(){},setTransform(){},beginPath(){},rect(){},clip(){}};
  Object.assign(player,{cols,rows,width:250,height:190,dpr:2,landscapeFilterActive:true,landscapePlate:plate,
    sampleImage(){return {pixels:samples.slice(),w:width};},newPlate(){return {plate,ctx};},glyphColor(){return '#aaa';}});
  const draw=()=>player.braillePlateFor({});
  assert.equal(draw(),plate);
  assert.equal(glyphs,cols*rows);
  glyphs=0;draw();assert.equal(glyphs,0);
  for(let y=16;y<20;y++)samples.fill(0,(y*width+20)*4,(y*width+22)*4);
  draw();
  assert.ok(clears>0 && glyphs>0 && glyphs<cols*rows/2);
  glyphs=0;draw();assert.equal(glyphs,0);
  player.brailleFilmSample=null;
  draw();assert.equal(glyphs,cols*rows-1);
});

test('Studio presents original film inside the preview and keeps the canvas dimensions for exports',()=>{
  const player=Object.create(AsciiRenderer.prototype);
  const video={style:{},readyState:4,setAttribute(){},remove(){this.attached=false;}};
  const clip={video,playing:true};
  const canvas={width:1264,height:711,after(element){element.attached=true;}};
  const scene={renderMode:'painted',palette:'original',grain:0,atmosphere:'none',speed:1,
    animation:'drift',framing:[.77,.24,1.16]};
  let freezes=0;
  Object.assign(player,{canvas,scene,width:842.66,height:473.98,running:true,previewFilm:true,
    imagePlates:[],ctx:{},imageCrop(){freezes++;}});
  assert.equal(player.presentDesktopFilm(clip),true);
  assert.equal(video.style.position,'absolute');
  assert.equal(video.style.pointerEvents,'none');
  assert.equal(video.style.objectPosition,'77% 24%');
  assert.deepEqual([canvas.width,canvas.height],[1264,711]);
  player.removeDesktopFilm(clip);
  assert.equal(freezes,1);
  assert.equal(video.attached,false);
  assert.deepEqual([canvas.width,canvas.height],[1264,711]);
});
