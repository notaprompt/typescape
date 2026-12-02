import assert from 'node:assert/strict';
import test from 'node:test';
import { AsciiRenderer } from '../dist/renderer.js';

test('a turning Tide Atlas plate preserves unexposed page corners at the viewport edge', () => {
  const width=840,height=472,bounds={x:0,y:0,width:1,height:1};
  const overlay={width:Math.ceil(2*height*.245)};
  // Follow individual destination samples through canvas translation, rotation and
  // clipping. The underlying page is already painted before this overlay pass.
  function paintedAt(x,y) {
    const plate={},stack=[];let px=x-width/2,py=y-height/2,clip=true,radius=0,painted=false;
    const inRect=(x,y,w,h)=>clip&&px>=x&&px<x+w&&py>=y&&py<y+h;
    const ctx={
      save(){stack.push([px,py,clip]);},restore(){[px,py,clip]=stack.pop();},
      translate(x,y){px-=x;py-=y;},rotate(t){const c=Math.cos(t),s=Math.sin(t);[px,py]=[px*c+py*s,-px*s+py*c];},
      beginPath(){},arc(x,y,r){radius=r;},clip(){clip=clip&&px*px+py*py<radius*radius;},
      fillRect(x,y,w,h){if(inRect(x,y,w,h))painted=true;},
      drawImage(image,x,y,w,h){if(image===plate&&inRect(x,y,w,h))painted=true;},
    };
    const layer={clearRect(){},save(){},translate(){},scale(){},rotate(){},drawImage(){},restore(){},fillRect(){}};
    const renderer={ctx,width,height,dpr:1,imageBounds:bounds,p:['#070b19'],scene:{renderMode:'painted'},atlasOverlay:{canvas:overlay,layer,mask:{}}};
    AsciiRenderer.prototype.drawTideAtlas.call(renderer,plate,2.48);
    return painted;
  }
  assert.equal(paintedAt(682,2),false);
  assert.equal(paintedAt(360,464),false);
  assert.equal(paintedAt(590,225),true);
});
