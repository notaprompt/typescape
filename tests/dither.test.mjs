import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Run the same pure helpers embedded in portable HTML wallpaper exports.
const source=readFileSync(new URL('../dist/renderer.js',import.meta.url),'utf8');
const { ditherQuantize,ditherPalette,ditherPixels }=vm.runInNewContext(
  source.replace('export class AsciiRenderer','class AsciiRenderer')+';({ditherQuantize,ditherPalette,ditherPixels})',
);

test('ordered dither keeps black and white exact and conserves a flat tone over a tile',()=>{
  for(const count of [2,4,6])for(const tone of [0,.13,.5,.87,1]){
    let total=0;
    for(let y=0;y<4;y++)for(let x=0;x<4;x++){
      const value=ditherQuantize(tone,x,y,count);
      assert.ok(value>=0&&value<count);
      total+=value/(count-1);
      assert.equal(value,ditherQuantize(tone,x+4,y-8,count));
      if(tone===0||tone===1)assert.equal(value,tone*(count-1));
    }
    assert.ok(Math.abs(total/16-tone)<=1/(32*(count-1))+1e-10);
  }
  assert.equal(ditherQuantize(NaN,0,0),0);
  assert.equal(ditherQuantize(-1,0,0),0);
  assert.equal(ditherQuantize(2,0,0),3);
});

test('dither output is stable, uses the requested palette, and reuses the caller buffer',()=>{
  const pixels=new Uint8ClampedArray(16*16*4);
  for(let i=0;i<256;i++)pixels.set([i,i,i,255],i*4);
  const output=new Uint8ClampedArray(pixels.length),again=new Uint8ClampedArray(pixels.length);
  assert.equal(ditherPixels(pixels,16,16,output,'ice',false),output);
  ditherPixels(pixels,16,16,again,'ice',false);
  assert.deepEqual(output,again);
  const allowed=new Set(Array.from(ditherPalette('ice'),c=>Array.from(c).join(',')));
  for(let i=0;i<output.length;i+=4){
    assert.ok(allowed.has(Array.from(output.slice(i,i+3)).join(',')));
    assert.equal(output[i+3],255);
  }
  assert.equal(new Set(Array.from({length:256},(_,i)=>Array.from(output.slice(i*4,i*4+3)).join(','))).size,4);
});

test('hot accents occupy one reserved color and transparency is preserved',()=>{
  const source=new Uint8ClampedArray([220,30,20,255,255,90,30,128,125,140,145,0]);
  const output=new Uint8ClampedArray(source.length);
  ditherPixels(source,3,1,output,'mono',true);
  assert.deepEqual(Array.from(output),[255,77,48,255,255,77,48,128,5,7,9,0]);
  ditherPixels(source,3,1,output,'mono',false);
  assert.notDeepEqual(Array.from(output.slice(0,3)),[255,77,48]);
  assert.equal(output[7],128);
});

test('original palette learns the image hues while keeping dark-to-light order',()=>{
  const pixels=new Uint8ClampedArray([10,20,30,255,40,90,120,255,90,160,220,255,210,230,250,255]);
  const palette=ditherPalette('original',pixels);
  assert.equal(palette.length,4);
  assert.ok(palette.every(color=>color[2]>color[0]));
  const tones=Array.from(palette,c=>c[0]*.299+c[1]*.587+c[2]*.114);
  assert.ok(tones.every((value,i)=>i===0||value>=tones[i-1]));
  assert.doesNotThrow(()=>ditherPixels(pixels,4,1,new Uint8ClampedArray(16),'original'));
});

test('original print preserves the local color of adjacent equally bright subjects',()=>{
  const tiles=[[208,139,82],[70,211,73],[72,133,232]];
  const width=tiles.length*4, pixels=new Uint8ClampedArray(width*4*4);
  for(let y=0;y<4;y++)for(let x=0;x<width;x++){
    pixels.set([...tiles[Math.floor(x/4)],173],(y*width+x)*4);
  }
  ditherPixels(pixels,width,4,pixels,'original',false);
  for(const [tile,color] of tiles.entries()) {
    const sums=[0,0,0];
    for(let y=0;y<4;y++)for(let x=0;x<4;x++){
      const i=(y*width+tile*4+x)*4;
      for(let c=0;c<3;c++){
        assert.equal(pixels[i+c]%51,0);
        sums[c]+=pixels[i+c];
      }
      assert.equal(pixels[i+3],173);
    }
    sums.forEach((sum,c)=>assert.ok(Math.abs(sum/16-color[c])<=51/32));
  }
});

test('dither rejects oversized work and mismatched buffers before writing',()=>{
  const output=new Uint8ClampedArray(16).fill(77);
  assert.throws(()=>ditherPixels(new Uint8ClampedArray(16),1025,1024,output),{name:'RangeError'});
  assert.throws(()=>ditherPixels(new Uint8ClampedArray(15),2,2,output),{name:'RangeError'});
  assert.throws(()=>ditherPixels(new Uint8ClampedArray(16),2,2,output,[[255,255,255],[0,0,0]]),{name:'RangeError'});
  assert.ok(output.every(value=>value===77));
});

test('opaque film conversion matches each fixed palette across all Bayer positions and accent choices',()=>{
  const {ditherOpaqueFilm,FILM_DITHER_INKS}=vm.runInNewContext(
    source.replace('export class AsciiRenderer','class AsciiRenderer')+';({ditherOpaqueFilm,FILM_DITHER_INKS})',
  );
  const width=256,height=64,pixels=new Uint8ClampedArray(width*height*4);
  let seed=851;
  for(let i=0;i<pixels.length;i+=4){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    pixels.set([seed>>>24,(seed>>>16)&255,(seed>>>8)&255,255],i);
  }
  for(const [name,inks] of FILM_DITHER_INKS)for(const accents of [false,true]){
    const expected=pixels.slice(),actual=pixels.slice();
    ditherPixels(expected,width,height,expected,name,accents);
    ditherOpaqueFilm(actual,width,height,inks,accents);
    assert.deepEqual(actual,expected,`${name}, accents ${accents}`);
  }
});
