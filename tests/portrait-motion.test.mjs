import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { AsciiRenderer } from '../dist/renderer.js';

const renderer = readFileSync(new URL('../dist/renderer.js', import.meta.url), 'utf8');
const swift = readFileSync(new URL('../src-tauri/examples/metal-donut/photo.swift', import.meta.url), 'utf8');
const { tracks, joints, source } = runInNewContext(renderer.slice(renderer.indexOf('const PORTRAIT_TRACKS'), renderer.indexOf('const WOLF_ROWS')) +
  ';({tracks:PORTRAIT_TRACKS,joints:portraitJoints,source:portraitSource})', {
    positiveMod: (a, m) => (a%m+m)%m,
    smoothstep: v => { const u=Math.max(0,Math.min(1,v)); return u*u*(3-2*u); },
  });
const photo = stem => 'data:image/webp;base64,'+readFileSync(new URL('../dist/art/'+stem+'.webp', import.meta.url)).toString('base64');

test('browser and native use identical landmark timing and exact resting endpoints', () => {
  const native=swift.match(/static let tracks: \[\[\[\[Double\]\]\]\] = ([\s\S]+?)\n    static func joints/)[1];
  assert.deepEqual(JSON.parse(native), JSON.parse(JSON.stringify(tracks)));
  for(const [rig,period] of [[1,11],[2,11],[3,8]]){
    assert.equal(joints(rig,0).length,0);
    assert.equal(joints(rig,period).length,0);
    assert.ok(joints(rig,3).length>1);
    assert.deepEqual([...source(0,0,joints(rig,3))],[0,0]);
    assert.deepEqual([...source(1,1,joints(rig,3))],[1,1]);
  }
});

test('the moving painted surface keeps its orientation over each animal and event', () => {
  for(const [rig,period] of [[1,11],[2,11],[3,8]])for(let t=0;t<period;t+=.21){
    const active=joints(rig,t),d=.001;
    for(let y=.02;y<1;y+=.035)for(let x=.02;x<1;x+=.035){
      const p=source(x,y,active),a=source(x+d,y,active),b=source(x,y+d,active);
      const determinant=((a[0]-p[0])*(b[1]-p[1])-(a[1]-p[1])*(b[0]-p[0]))/(d*d);
      assert.ok(determinant>.08,`folded or collapsed portrait ${rig}, t=${t}, x=${x}, y=${y}`);
    }
  }
});

test('saved and thumbnail portraits keep their cycle and custom expression photos keep their own motion', () => {
  const scene = {kind:'image', animation:'breathe',frames:[]};
  for(const [name,duration] of [['wolf-rest',8],['oni',11],['fox',11]])for(const suffix of ['', '-thumb']) {
    assert.equal(AsciiRenderer.authoredPeriod({...scene,image:photo(name+suffix)}),duration);
  }
  const image=photo('wolf-rest'),frames=[photo('wolf-snarl'),photo('wolf-roar')];
  assert.equal(AsciiRenderer.authoredPeriod({...scene,image,frames}),8);
  assert.equal(AsciiRenderer.authoredPeriod({...scene,image,frames:[photo('fox'),photo('oni')]}),undefined);
  assert.equal(AsciiRenderer.authoredPeriod({...scene,image,animation:'still'}),undefined);
});
