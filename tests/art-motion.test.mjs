import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AsciiRenderer } from '../dist/renderer.js';
import { localPhotoScenes, editPhotoScene, validateScene } from '../dist/scene.js';
import { createScenePack, readScenePack } from '../dist/scene-pack.js';

test('the courtyard tabby points into the print and disappears fully behind its first pier', () => {
  const pose=AsciiRenderer.courtyardCatPose;
  for(const t of [0,1,18,23,24]) assert.equal(pose(t),null);
  const enter=pose(1.03),near=pose(3.45),landing=pose(9.4),arch=pose(17.2);
  const top=AsciiRenderer.courtyardCatDrawing(enter).map(([type,,x,y,a,b,c,d])=>
    type===2?Math.min(y,b,d):type<2?y-Math.hypot(b,d):Math.min(y,b)-Math.max(c,d));
  assert.ok(enter.root[1]+Math.min(...top)*enter.scale>563,'the entire cat enters from outside');
  for(let t=2;t<16.65;t+=.12){
    const p=pose(t),next=pose(t+.04);
    assert.ok(p.cs>.75,'direction stays predominantly away from the viewer');
    assert.ok(Math.abs(p.sn*p.sn+p.cs*p.cs-1)<1e-9);
    if(next.y===p.y&&next.x===p.x)continue;
    const dx=(next.x-p.x)*1000,depth=(p.y-next.y)*563/.55;
    const alignment=(p.sn*dx+p.cs*depth)/Math.hypot(dx,depth);
    assert.ok(alignment>.99,'head and pelvis point along the actual route');
  }
  assert.ok(near.scale>landing.scale && landing.scale>arch.scale*2);
  assert.ok(Math.abs(pose(27.45).x-near.x)<1e-12);
  const stopped=pose(9.8);
  assert.equal(landing.x,stopped.x);assert.deepEqual(landing.feet,stopped.feet);
  assert.notEqual(landing.tail,stopped.tail);
  assert.ok(arch.root[0]>716 && arch.root[1]<274);
});

test('every planted paw stays on its own surveyed ground position as the body advances',()=>{
  const counts=[0,0,0,0];
  let mixed=0;
  for(let t=2;t<7;t+=.025){
    const a=AsciiRenderer.courtyardCatPose(t),b=AsciiRenderer.courtyardCatPose(t+.025);
    const planted=a.feet.map((paw,j)=>{
      const next=b.feet[j];
      const fixed=Math.hypot(paw.world[0]-next.world[0],paw.world[1]-next.world[1])<1e-9;
      if(fixed){counts[j]++;assert.ok(Math.abs(paw.point[2])<1e-9);}
      return fixed;
    });
    if(planted.includes(true)&&planted.includes(false))mixed++;
  }
  for(const count of counts)assert.ok(count>100&&count<146);
  assert.ok(mixed>165);
});

test('the nautilus turns continuously through its loop seam', () => {
  const angle = AsciiRenderer.tideAtlasAngle;
  assert.equal(angle(0), angle(10));
  assert.ok(angle(2.5) > .2);
  assert.ok(angle(7.5) < -.2);
  assert.ok(Math.abs(angle(-.001) - angle(10 - .001)) < 1e-10);
});

test('only approved art motion survives a scene pack and is cleared for replacement artwork', () => {
  const image = 'data:image/webp;base64,AAAA';
  const scene = validateScene({ kind: 'image', image, artMotion: 'courtyard-cat' });
  const restored = readScenePack(createScenePack([scene])).scenes[0];
  assert.equal(restored.artMotion, 'courtyard-cat');
  assert.equal(editPhotoScene('Still', '', { data: image }, restored).artMotion, 'courtyard-cat');
  const replacement = { data: 'data:image/webp;base64,BBBB', name: 'Replacement' };
  assert.equal(editPhotoScene('', '', replacement, restored).artMotion, undefined);
  assert.ok(localPhotoScenes('', replacement, restored).every(scene => !scene.artMotion));
  assert.equal(validateScene({ kind: 'image', image, artMotion: 'anything else' }).artMotion, undefined);
  assert.equal(validateScene({ kind: 'forest', artMotion: 'atlas-spiral' }).artMotion, undefined);
});

test('a lantern flame flickers and each reef light pulse visits its own arm', () => {
  const flame = AsciiRenderer.lanternFlame;
  assert.ok(flame(0).light !== flame(1).light);
  assert.deepEqual(flame(0), flame(12));
  for (let t=0; t<12; t+=.1) assert.ok(flame(t).light >= 0 && flame(t).light <= 1);
  const pulse = AsciiRenderer.reefPulse;
  assert.deepEqual(pulse(1.7, 0), pulse(11.7, 0));
  assert.notEqual(pulse(1.7, 0), pulse(1.7, 1));
  assert.ok(pulse(1, 0) > 0 && pulse(3, 0) < 1);
  for (const artMotion of ['lantern-light', 'reef-pulse']) {
    const image = 'data:image/webp;base64,AAAA';
    const scene = validateScene({kind:'image',image,artMotion});
    assert.equal(readScenePack(createScenePack([scene])).scenes[0].artMotion, artMotion);
  }
});

test('the skiff arrives from the water, a foot bears weight on each stair, and the traveler exits behind the door', () => {
  const pose=AsciiRenderer.skyStairPose;
  assert.deepEqual(pose(0),pose(32));
  assert.ok(pose(0).hidden && pose(31).hidden);
  assert.ok(pose(5).boat.x>pose(2).boat.x && pose(5).boat.y>495);
  assert.ok(pose(16).boat.fold>.99 && pose(16).boat.y<pose(10).boat.y);
  assert.ok(pose(23).boat.x < -70);
  assert.ok(pose(6).x<pose(16).x && pose(16).x<pose(26).x);
  assert.ok(pose(26).scale<pose(6).scale && pose(26).y<pose(6).y);
  for(let stair=1;stair<32;stair++) {
    const t=5.4+(stair+.32)*.61, a=pose(t), b=pose(t+.03);
    assert.ok(a.feet.some((f,i)=>f.x===b.feet[i].x && f.y===b.feet[i].y));
    assert.ok(a.feet.some(f=>f.swing>.4));
    const toeOff=pose(5.4+(stair+.96)*.61);
    assert.ok(toeOff.feet.some(f=>f.swing===0 && f.tilt>.52));
    const before=pose(5.4+(stair-.00001)*.61), after=pose(5.4+(stair+.00001)*.61);
    for(let i=0;i<2;i++) assert.ok(Math.hypot(before.feet[i].x-after.feet[i].x,before.feet[i].y-after.feet[i].y)<.001);
  }
});

test('cinematic motion survives scene packs and the card highlight rests between passes', () => {
  const glint=AsciiRenderer.cardGlint;
  assert.equal(glint(0),null);
  assert.ok(glint(2.6)>glint(2.1));
  assert.equal(glint(7),null);
  assert.equal(glint(2.6),glint(13.6));
  for(const artMotion of ['sky-stair','card-glint']){
    const scene=validateScene({kind:'image',image:'data:image/webp;base64,AAAA',artMotion});
    assert.equal(readScenePack(createScenePack([scene])).scenes[0].artMotion,artMotion);
  }
});

test('the vinyl highlight makes a single pass per loop and round-trips as scene data', () => {
  const sweep=AsciiRenderer.vinylReflection;
  assert.equal(sweep(0),null);
  assert.equal(sweep(6),null);
  assert.ok(sweep(2)<sweep(3.5));
  assert.ok(Math.abs(sweep(3.5)-sweep(16.5))<1e-10);
  for(const artMotion of ['vinyl-reflection','vinyl-collar']){
    const scene=validateScene({kind:'image',image:'data:image/webp;base64,AAAA',artMotion});
    assert.equal(readScenePack(createScenePack([scene])).scenes[0].artMotion,artMotion);
  }
});


test('Neon city vehicles follow perspective and reset outside the visible roadway', () => {
  const traffic=AsciiRenderer.cityTraffic;
  assert.deepEqual(traffic(4,0),traffic(28,0));
  const far=traffic(0,0),mid=traffic(12,0),near=traffic(17,0);
  assert.ok(far.scale<mid.scale && mid.scale<near.scale);
  assert.ok(far.y+53*far.scale<411 && near.y-39*near.scale>625);
  assert.equal(traffic(17.01,0),null);
  assert.ok(traffic(1,1).y>traffic(1.5,1).y);
});

test('Hollow Beacon bounces its swinging light only onto receiver surfaces with visible ink', () => {
  const receive=AsciiRenderer.lanternReceiver;
  assert.equal(receive(.32,.76,100),0);
  assert.equal(receive(.61,.86,110),0);
  assert.equal(receive(.65,.86,0),0);
  assert.ok(receive(.605,.66,92)>.3 && receive(.655,.88,92)>.3);
  const first=AsciiRenderer.lanternFlame(0),later=AsciiRenderer.lanternFlame(1.3);
  assert.ok(Math.abs(first.sourceX-later.sourceX)>.004);
  assert.deepEqual(first,AsciiRenderer.lanternFlame(12));
});

test('Delay Line turns three times in twenty seconds with a continuous sweep and repeating echo history', () => {
  const pose = AsciiRenderer.delayLinePose;
  assert.equal(AsciiRenderer.authoredPeriod({kind:'image',artMotion:'delay-line'}),20);
  assert.deepEqual(pose(0),pose(20));
  for (let i=0;i<500;i++) {
    const a=pose(i/25),b=pose((i+1)/25);
    const step=Math.atan2(Math.sin(b.sweep-a.sweep),Math.cos(b.sweep-a.sweep));
    assert.ok(Math.abs(step-3*2*Math.PI/500)<1e-10);
    assert.ok(a.lamp>=0 && a.lamp<=1 && Math.abs(b.lamp-a.lamp)<.10);
    assert.ok(a.echoes.every(e=>e.range>0 && e.range<1 && e.level>=0 && e.level<=1));
  }
});

test('each receiver echo stays at its sampled position and fades after the beam passes it', () => {
  const pose=AsciiRenderer.delayLinePose;
  const seen=pose(0).echoes;
  assert.equal(new Set(seen.map(e=>e.track)).size,3);
  for (const e of seen) {
    const hit=pose(e.hit),early=pose(e.hit+.2),late=pose(e.hit+3);
    assert.ok(Math.abs(Math.sin(hit.sweep-e.bearing))<1e-9);
    const trace=p=>p.echoes.find(trace=>trace.hit===e.hit && trace.track===e.track);
    assert.ok(trace(early).level>trace(late).level && trace(late).level>.025);
    assert.equal(trace(early).bearing,trace(late).bearing);
  }
  const primary=seen.filter(e=>e.track===0);
  assert.equal(new Set(primary.map(e=>e.range)).size,3);
  const times=primary.map(e=>e.hit).sort((a,b)=>a-b);
  for(let i=0;i<3;i++)assert.ok((times[(i+1)%3]-times[i]+20)%20>5.5,'one sweep samples one position');
  assert.ok(Math.max(...primary.map(e=>e.level))>.6,'the static poster has a recent bright return');
  const levels=Array.from({length:500},(_,i)=>pose(i/25).lamp);
  assert.ok(Math.max(...levels)>.65 && Math.min(...levels)<.005);
});
