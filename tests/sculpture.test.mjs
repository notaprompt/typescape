import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../dist/renderer.js',import.meta.url),'utf8');
const {SculptureField,sculptureMesh,sculpturePose,SCULPTURE_PERIOD}=vm.runInNewContext(
  source.replace('export class AsciiRenderer','class AsciiRenderer')+';({SculptureField,sculptureMesh,sculpturePose,SCULPTURE_PERIOD})',
);
const scene={seed:17,interaction:'ambient',speed:1,animation:'drift'};
function frame(style='donut',time=0,settings=scene,pointer=null,audio=null){
  return new SculptureField().draw(style,220,78,16/9,time,settings,pointer,audio);
}
function difference(a,b){let total=0;for(let i=0;i<a.length;i++)total+=Math.abs(a[i]-b[i]);return total;}

test('sculptures retain real empty space, finite normals and bounded geometry',()=>{
  const signatures=new Set();
  for(const style of ['donut','knot','mobius']){
    const mesh=sculptureMesh(style),f=frame(style);
    assert.ok(mesh.count<6000);
    for(let i=0;i<mesh.count;i++){
      const at=i*6;
      assert.ok(Math.hypot(...mesh.vertices.slice(at,at+3))<1.7);
      assert.ok(Math.abs(Math.hypot(...mesh.vertices.slice(at+3,at+6))-1)<1e-6);
    }
    const occupied=[...f.depth].filter(Boolean).length;
    assert.ok(occupied>400&&occupied<f.depth.length*.45,`${style} fills ${occupied} cells`);
    assert.ok([...f.light].every(n=>Number.isFinite(n)&&n>=0&&n<=1));
    signatures.add(occupied);
  }
  const donut=frame();
  assert.equal(donut.depth[39*220+110],0,'torus opening remains background');
  assert.equal(signatures.size,3,'the forms have distinct silhouettes');
});

test('nearest surfaces win regardless of triangle order',()=>{
  const mesh=sculptureMesh('knot'),original=mesh.indices.slice(),first=frame('knot',1.2);
  try{
    for(let i=0;i<original.length;i+=3)mesh.indices.set(original.subarray(original.length-i-3,original.length-i),i);
    const reverse=frame('knot',1.2);
    assert.ok(difference(first.depth,reverse.depth)<1e-7);
    assert.ok(difference(first.light,reverse.light)<1e-5);
  }finally{mesh.indices.set(original);}
});

test('each sculpture completes a seamless deterministic 16-second cycle',()=>{
  for(const style of ['donut','knot','mobius']){
    const a=frame(style,2.25),b=frame(style,2.25+SCULPTURE_PERIOD),moving=frame(style,3.25);
    assert.equal(difference(a.depth,b.depth),0);
    assert.equal(difference(a.light,b.light),0);
    assert.ok(difference(a.depth,moving.depth)>10);
  }
  assert.equal(sculpturePose(0).y,sculpturePose(16).y);
});

test('pointer and music affect only their opted-in moving sculpture',()=>{
  const pointer={x:.9,y:.2,energy:1},audio={bass:1,mid:.8,high:.9,level:.7};
  const base=frame('donut',1),off=frame('donut',1,scene,pointer,audio);
  assert.equal(difference(base.light,off.light),0);
  for(const interaction of ['pointer','music']){
    const active=frame('donut',1,{...scene,interaction},pointer,audio);
    assert.ok(difference(base.light,active.light)>10);
    const staticScene={...scene,interaction,animation:'still'};
    assert.equal(difference(frame('donut',1,staticScene).light,frame('donut',1,staticScene,pointer,audio).light),0);
  }
});

test('sculpture buffers are reused and isolated between wallpaper instances',()=>{
  const a=frame('donut'),b=frame('donut'),snapshot=b.depth.slice(),depth=a.depth,projected=a.projected;
  a.draw('donut',220,78,16/9,4,scene);
  assert.equal(a.depth,depth);assert.equal(a.projected,projected);
  assert.notEqual(a.depth,b.depth);assert.equal(difference(b.depth,snapshot),0);
  a.resize(10000,10000);assert.equal(a.depth.length,320*240);
});
