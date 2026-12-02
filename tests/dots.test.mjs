import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AsciiRenderer } from '../dist/renderer.js';
import { editPhotoScene, promptSettings, scenePrompt, validateScene } from '../dist/scene.js';
import { createScenePack, readScenePack } from '../dist/scene-pack.js';

test('a halftone prompt selects the Dots treatment and survives edits and scene packs', () => {
  assert.deepEqual(promptSettings('Halftone dots'), {renderMode:'creature',charset:'dots'});
  const image='data:image/webp;base64,AAAA';
  const scene=validateScene({kind:'image',image,renderMode:'creature',charset:'dots'});
  assert.equal(readScenePack(createScenePack([scene])).scenes[0].charset,'dots');
  assert.equal(editPhotoScene('Still','',{data:image},scene).charset,'dots');
  assert.match(scenePrompt(scene),/halftone/i);
});

test('halftone dots grow with luminance on a square grid and leave black empty', () => {
  const positions=[];
  const canvas={};
  const renderer=Object.assign(Object.create(AsciiRenderer.prototype), {
    width:30,height:10,cols:3,scene:{glow:0},
    sampleImage:()=>({ pixels:new Uint8ClampedArray([0,0,0,255,125,125,125,255,255,255,255,255]), w:3, h:1 }),
    newPlate:()=>({ plate:canvas,ctx:{beginPath(){},fill(){},arc(...args){positions.push(args);} } }),
    glyphColor:()=> '#fff',
  });
  assert.equal(renderer.dotsPlateFor({}),canvas);
  assert.equal(positions.length,2);
  assert.deepEqual(positions.map(([x,y])=>[x,y]),[[15,5],[25,5]]);
  assert.ok(positions[0][2]>1 && positions[0][2]<positions[1][2]);
  assert.ok(positions[1][2]<5);
});
