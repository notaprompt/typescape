/* Typescape's dependency-free, local scene player. No network or AI at playback.
 * Sobel contour detection adapted from ju3adotdev/asciify, engine.js (MIT).
 * Glyph hysteresis adapted from artalis-io/glif, src/temporal.c (MIT).
 * Copyright notices and licenses: licenses/THIRD_PARTY.txt.
 */
const PALETTES = {
  miami: ['#070b19', '#33264e', '#8c53ba', '#fb88bd', '#74e5e4'],
  mint: ['#061311', '#163d36', '#307761', '#78c795', '#c8f4b5'],
  amber: ['#160e0b', '#55352a', '#a2643d', '#e9a35c', '#ffe1a5'],
  ice: ['#070f1c', '#16384c', '#346d93', '#84b4d5', '#d3efff'],
  mono: ['#080b0e', '#283238', '#566269', '#a0b5ba', '#e9f4f1'],
  original: ['#070b19', '#33264e', '#8c53ba', '#fb88bd', '#74e5e4']
};
const GRAYSCALE_PHOTO = ['#0b0b0b','#303030','#606060','#b1b1b1','#f2f2f2'];
const clamp = (n,a,b) => Math.max(a,Math.min(b,n));
const centeredFraming = [0.5,0.5,1];
function photoFraming(value) {
  return Array.isArray(value)&&value.length===3&&[...value].every(Number.isFinite)
    ? [clamp(value[0],0,1),clamp(value[1],0,1),clamp(value[2],1,2.5)]
    : centeredFraming;
}
function random(seed) { let s=seed|0; return () => {s=(s+0x6d2b79f5)|0;let t=Math.imul(s^s>>>15,1|s);t^=t+Math.imul(t^t>>>7,61|t);return ((t^t>>>14)>>>0)/4294967296;}; }
function polygon(ctx,points,color) {ctx.fillStyle=color;ctx.beginPath();points.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.closePath();ctx.fill();}
function line(ctx,points,color,width=2) {ctx.strokeStyle=color;ctx.lineWidth=width;ctx.beginPath();points.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.stroke();}
const warmAccent = (r,g,b) => r > 105 && r > g * 1.32 && r > b * 1.48 && r - Math.min(g,b) > 55;
const rgb = hex => [1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));

// CREATURE's reference is a plate made from varied, shape-following characters.
// Sample the actual local font once, then match a small luminance tile to its ink.
// This is deliberately separate from the classic brightness-ramp ASCII filter.
let creatureAtlas;
function getCreatureAtlas() {
  if(creatureAtlas)return creatureAtlas;
  const groups=[".,'`:_-",';:!i|/\\-~^',"/\\|()[]{}<>+*=vxy",'iljtfcrsuvxyz237', 'acdehknopqsu4569', 'ABDEFGHKLMNPQRSTUVWXZ028@%#'];
  const glyph=document.createElement('canvas');glyph.width=12;glyph.height=20;
  const gc=glyph.getContext('2d',{willReadFrequently:true});
  const sample=document.createElement('canvas');sample.width=4;sample.height=6;
  const sc=sample.getContext('2d',{willReadFrequently:true});
  gc.font='18px "SFMono-Regular",Consolas,"Liberation Mono",monospace';gc.textAlign='center';gc.textBaseline='middle';gc.fillStyle='#fff';
  const all=new Map();
  for(const character of [...new Set(groups.join(''))]){
    gc.clearRect(0,0,12,20);gc.fillText(character,6,10);sc.clearRect(0,0,4,6);sc.drawImage(glyph,0,0,4,6);
    const data=sc.getImageData(0,0,4,6).data,mask=new Float32Array(24);let mean=0,norm=0;
    for(let i=0;i<24;i++)mean+=(mask[i]=data[i*4+3]/255);
    mean/=24;for(let i=0;i<24;i++){mask[i]-=mean;norm+=mask[i]*mask[i];}
    norm=Math.sqrt(norm)||1;for(let i=0;i<24;i++)mask[i]/=norm;
    all.set(character,{character,mask,coverage:mean});
  }
  creatureAtlas=groups.map(group=>[...group].map(character=>all.get(character)));
  return creatureAtlas;
}
function cellHash(x,y,seed) {
  let n=Math.imul(x+1,374761393)^Math.imul(y+1,668265263)^(seed|0);
  n=Math.imul(n^(n>>>13),1274126177);return ((n^(n>>>16))>>>0)/4294967296;
}

// Adapted from asciify's Sobel operator. Work in normalized luminance without
// frame-dependent max normalization, so an edge does not flicker as light moves.
function sobelEdges(luma,width,height) {
  const magnitude=new Float32Array(width*height),direction=new Float32Array(width*height);
  for(let y=1;y<height-1;y++)for(let x=1;x<width-1;x++){
    const i=y*width+x,a=luma[i-width-1],b=luma[i-width],c=luma[i-width+1];
    const d=luma[i-1],f=luma[i+1],g=luma[i+width-1],h=luma[i+width],j=luma[i+width+1];
    const gx=-a+c-2*d+2*f-g+j,gy=-a-2*b-c+g+2*h+j;
    magnitude[i]=Math.hypot(gx,gy)/4;direction[i]=Math.atan2(gy,gx);
  }
  return {magnitude,direction};
}
function edgeCharacter(gradientAngle) {
  // A contour follows the tangent, not the gradient normal. Canvas y points down.
  const angle=((gradientAngle+Math.PI/2)%Math.PI+Math.PI)%Math.PI;
  if(angle<Math.PI/8||angle>=Math.PI*7/8)return '-';
  if(angle<Math.PI*3/8)return '\\';
  if(angle<Math.PI*5/8)return '|';
  return '/';
}
function keepPreviousGlyph(previousError,nextError,hysteresis=.08) {
  return nextError>=previousError*(1-clamp(hysteresis,0,1));
}
const smoothstep=x=>{x=clamp(x,0,1);return x*x*(3-2*x);};
const positiveMod=(n,d)=>((n%d)+d)%d;
const FRAME_INTERVAL=1000/60;
const QUIET_RIPPLE_INTERVAL=1000/30;
const RIPPLE_INPUT_HOLD_MS=450;
const AUDIO_SAMPLE_MAX_AGE_MS=250;
// Cubic curves keyed to the lit ridges in Lantern Reef, in source coordinates.
const REEF_ARMS=[
  [[.482,.388],[.460,.530],[.321,.405],[.260,.474]],
  [[.494,.412],[.451,.654],[.316,.551],[.322,.714]],
  [[.516,.423],[.524,.602],[.406,.680],[.469,.775]],
  [[.549,.432],[.588,.591],[.666,.553],[.667,.678]],
  [[.556,.445],[.629,.527],[.707,.340],[.623,.369]],
];
// Centers, upstream hinges and radii of the free arm tips on the painted plate.
// The five curls respond in sequence while the eyes and surrounding rocks stay fixed.
const REEF_CURLS=[
  [.273,.524,.348,.457,.118,.35,-.22],
  [.363,.687,.369,.574,.112,1.15,.31],
  [.495,.746,.473,.636,.128,1.95,-.32],
  [.631,.680,.661,.578,.112,2.60,.29],
  [.639,.392,.622,.464,.100,3.30,-.27],
];
// Heights of the visible tread surfaces on the 540-point Edge of the Sky plate.
// Surveyed along the central walking line in the 960 × 540 print.
const SKY_TREADS=[507,493,476,459,442,426,411,395,382,368,356,344,333,322,312,302,292,283,274,266,258,250,242,234,228,221,215,209,203,198,193,189,185];
const LANTERN_OUTLINE=[
  [.590,.742],[.601,.742],[.604,.759],[.620,.765],[.637,.800],[.640,.819],
  [.637,.923],[.623,.950],[.610,.963],[.580,.965],[.563,.946],
  [.551,.924],[.551,.799],[.567,.783],[.581,.763],[.590,.758],
];
// Existing folds in the source artwork. Coordinates are relative to the artwork crop.
const VINYL_FOLDS=[
  [[.282,.736],[.337,.619],[.398,.574],[.450,.550],[.474,.476],[.534,.390]],
  [[.429,.839],[.447,.717],[.467,.630],[.486,.573],[.507,.530],[.541,.457]],
  [[.601,.654],[.633,.715],[.652,.788],[.654,.890]],
  [[.736,.797],[.746,.733],[.781,.658],[.800,.648],[.814,.635]],
  [[.821,.646],[.867,.685],[.901,.736],[.930,.831],[.949,.984]],
];
const VINYL_COLLAR_FOLDS=[
  [[.234,.948],[.266,.593],[.310,.478],[.348,.364],[.390,.246],[.432,.194],[.515,.130]],
  [[.224,.945],[.319,.882],[.395,.825],[.463,.774],[.506,.746],[.531,.743]],
  [[.408,.215],[.461,.172],[.501,.146],[.572,.119],[.637,.135],[.694,.164],[.785,.197],[.846,.222]],
  [[.516,.982],[.524,.846],[.531,.650],[.556,.425],[.578,.320],[.616,.156]],
  [[.617,.281],[.650,.328],[.709,.404]],
  [[.787,.430],[.805,.507],[.838,.587]],
  [[.886,.986],[.909,.802],[.926,.663],[.947,.522],[.972,.411]],
];

function canvasScale(width,height,dpr,maxPixels=Infinity,nativeResolution=false){
  const pixelBudgetScale=Math.sqrt(maxPixels/(width*height));
  return Math.min(dpr,pixelBudgetScale,nativeResolution?Infinity:1.5);
}
function imageCoverScale(width,height,image,zoom) {
  return Math.max(width/image.width,height/image.height)*zoom;
}
let sharedFieldEngine=null,fieldEngineUsers=0;

// Original finite-difference wave surface. Heights and velocities belong to one
// wallpaper, never the shared graphics context. The fixed step is stable even
// when pointer events arrive faster than frames or a preview seeks in time.
class MusicPhrase {
  constructor(){this.reset();}
  reset(){
    this.energy=0;this.lastSample=-Infinity;this.lastHit=-Infinity;this.lastAccent=-Infinity;this.armed=true;
  }
  accent(bass,mid,beat,now){
    if(bass===0&&mid===0&&beat===0){
      if(this.lastSample!==-Infinity)this.reset();
      return false;
    }
    if(now<this.lastSample||now-this.lastSample>.5)this.reset();
    this.lastSample=now;
    // The analyzer holds a decaying beat value. Require a new rise instead of
    // counting the same bass attack again on another render or audio callback.
    if(beat<=.15)this.armed=true;
    if(!this.armed||beat<.26)return false;
    this.armed=false;
    const elapsed=now-this.lastHit;
    if(elapsed<.24)return false;
    this.lastHit=now;
    // Once a beat qualifies, its timing matters more than the analyzer's peak.
    const hitWeight=(.67+.33*beat)*.29;
    this.energy=Math.min(1,this.energy*Math.exp(-elapsed/2.5)+hitWeight);
    if(this.energy<.77||now-this.lastAccent<2.35)return false;
    this.energy=0;this.lastAccent=now;
    return true;
  }
}

class RippleField {
  constructor(seed=17,style='ripple',aspect=16/9){
    this.seed=seed|0;this.style=style;this.aspect=clamp(aspect,.35,3.5);
    this.width=clamp(Math.round(128*Math.sqrt(this.aspect)),72,224);
    this.height=clamp(Math.round(this.width/this.aspect),64,224);
    const count=this.width*this.height;
    this.heights=new Float32Array(count);this.velocities=new Float32Array(count);
    this.nextVelocity=new Float32Array(count);this.packed=new Float32Array(count*4);this.damping=new Float32Array(count);
    for(let y=1;y<this.height-1;y++)for(let x=1;x<this.width-1;x++){const rim=Math.min(x,y,this.width-1-x,this.height-1-y);this.damping[y*this.width+x]=rim<8?.91+rim*.0104:.993;}
    this.queue=[];this.version=0;this.musicPhrase=new MusicPhrase();this.reset();
  }
  reset(){
    this.heights.fill(0);this.velocities.fill(0);this.nextVelocity.fill(0);this.queue.length=0;
    this.resetMusic();
    this.random=random(this.seed);this.lastTime=null;this.accumulator=0;this.steps=0;this.activity=0;this.lastStepCount=0;
    this.nextDrop=65+Math.floor(this.random()*90);
    this.traveler={x:.25+this.random()*.5,y:.25+this.random()*.5,tx:.2+this.random()*.6,ty:.2+this.random()*.6};
    // Valid, smooth initial conditions make a static thumbnail meaningful. The
    // velocity points outward; subsequent rings come from the wave equation.
    const w=this.width,h=this.height,short=Math.min(w,h);
    const centers=[[.38+this.random()*.13,.42+this.random()*.12,short*.29,.29],[.62+this.random()*.08,.52+this.random()*.1,short*.15,-.19]];
    for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
      const i=y*w+x;
      for(const [cx,cy,r,amplitude] of centers){
        const d=Math.hypot(x-cx*w,y-cy*h)-r,ring=amplitude*Math.exp(-d*d/9);
        this.heights[i]+=ring;this.velocities[i]+=ring*d*.075;
      }
    }
    this.pack();
  }
  enqueue(x,y,strength=1,radius=.035){
    if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(strength))return false;
    if(this.queue.length>=24)this.queue.shift();
    this.queue.push({x:clamp(x,0,1),y:clamp(y,0,1),strength:clamp(strength,-1.6,1.6),radius:clamp(radius,.012,.085)});
    this.activity=Math.min(1,this.activity+Math.abs(strength)*.3);return true;
  }
  resetMusic(){
    this.musicPhrase.reset();
    this.lastMusicTime=null;this.timbre=.5;
    this.previousBass=0;this.previousBeat=0;this.lastKick=-Infinity;this.kicks=0;
    this.lastFlow=-Infinity;this.highBaseline=0;this.trebleArmed=true;this.lastTreble=-Infinity;this.ticks=0;
  }
  music(bass,mid,high,beat,now){
    if(this.lastMusicTime!==null&&(now<this.lastMusicTime||now-this.lastMusicTime>.5))this.resetMusic();
    const dt=this.lastMusicTime===null?1/30:now-this.lastMusicTime;
    this.lastMusicTime=now;
    // Recent spectral balance spreads a bright passage across the water and
    // draws a bass-heavy passage inward, even at the same listening volume.
    const total=bass+mid+high, balance=total>.1?(high+.5*mid)/total:.5;
    this.timbre+=(balance-this.timbre)*(1-Math.exp(-dt/2.4));
    const risingBeat=beat>.08&&(this.previousBeat<=.08||beat>this.previousBeat+.06);
    const bassRise=bass>=Math.max(mid,high)-.12?Math.max(0,bass-this.previousBass-.08)*2:0;
    const onset=Math.max(risingBeat?beat:0,bassRise);
    this.previousBass=bass;this.previousBeat=beat;
    if(onset>.08&&now-this.lastKick>.14){
      this.lastKick=now;this.kicks++;
      const x=.5+(cellHash(this.kicks,3,this.seed)-.5)*(.30+.52*this.timbre);
      this.enqueue(x,.25+cellHash(this.kicks,9,this.seed)*.5,.4+onset*1.15,.03+bass*.018);
    }
    if(mid>.15&&now-this.lastFlow>.12){
      this.lastFlow=now;
      this.enqueue(.5+Math.sin(now*.27)*(.09+.25*this.timbre),
        .5+Math.cos(now*.19)*(.19-.09*this.timbre),mid*.28,.027+mid*.012);
    }
    const flux=high-this.highBaseline;
    this.highBaseline+=flux*(1-Math.exp(-dt/.32));
    if(total===0&&beat===0){this.highBaseline=0;this.trebleArmed=true;}
    if(flux<.035)this.trebleArmed=true;
    if(this.trebleArmed&&flux>.095&&high>.12&&now-this.lastTreble>.105){
      this.trebleArmed=false;this.lastTreble=now;this.ticks++;
      const side=this.ticks%2?1:-1;
      const x=.5+side*(.24+.07*Math.sin(this.ticks*1.7)), y=.43+.16*Math.sin(this.ticks*2.1);
      this.enqueue(x,y,.24+.55*high,.019);
      this.enqueue(x+side*.036,y+.022,-.14-.26*high,.015);
    }
    if(!this.musicPhrase.accent(bass,mid,beat,now))return;
    this.enqueue(.42,.55,1.32,.081);
    this.enqueue(.59,.43,-1.03,.074);
  }
  drop(x,y,strength,radius){
    const w=this.width,h=this.height,cx=x*(w-1),cy=y*(h-1),r=Math.max(2,radius*Math.min(w,h));
    const left=Math.max(1,Math.floor(cx-r)),right=Math.min(w-2,Math.ceil(cx+r));
    const top=Math.max(1,Math.floor(cy-r)),bottom=Math.min(h-2,Math.ceil(cy+r));
    for(let yy=top;yy<=bottom;yy++)for(let xx=left;xx<=right;xx++){
      const d=Math.hypot(xx-cx,yy-cy)/r;if(d>=1)continue;
      const bump=(.5+.5*Math.cos(Math.PI*d))*strength,i=yy*w+xx;
      this.heights[i]=clamp(this.heights[i]+bump,-2.5,2.5);
      this.velocities[i]=clamp(this.velocities[i]+bump*.075,-.8,.8);
    }
  }
  step(){
    const w=this.width,h=this.height,heights=this.heights,v=this.velocities,next=this.nextVelocity,damping=this.damping;
    for(const drop of this.queue)this.drop(drop.x,drop.y,drop.strength,drop.radius);
    this.queue.length=0;this.activity*=.988;
    if(this.steps>=this.nextDrop){
      if(this.activity<.18)this.drop(.18+this.random()*.64,.2+this.random()*.6,.42+this.random()*.36,.028+this.random()*.018);
      this.nextDrop=this.steps+135+Math.floor(this.random()*150);
      this.traveler.tx=.18+this.random()*.64;this.traveler.ty=.2+this.random()*.6;
    }
    if(this.style==='wake'&&this.activity<.15){
      const p=this.traveler;p.x+=(p.tx-p.x)*.004;p.y+=(p.ty-p.y)*.004;
      if(this.steps%10===0)this.drop(p.x,p.y,.11,.022);
    }
    for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
      const i=y*w+x,lap=heights[i-1]+heights[i+1]+heights[i-w]+heights[i+w]-4*heights[i];
      // .23 is comfortably below the four-neighbor stability limit of .5.
      const value=(v[i]+lap*.23-heights[i]*.00045)*damping[i];next[i]=value<-.8?-.8:value>.8?.8:value;
    }
    for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){const i=y*w+x;v[i]=next[i];const value=heights[i]+v[i];heights[i]=value<-2.5?-2.5:value>2.5?2.5:value;}
    this.steps++;
  }
  pack(){
    const w=this.width,h=this.height,p=this.packed;
    for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
      const i=y*w+x,j=i*4;p[j]=this.heights[i];p[j+1]=this.velocities[i];
      p[j+2]=(this.heights[i+1]-this.heights[i-1])*.5;p[j+3]=(this.heights[i+w]-this.heights[i-w])*.5;
    }
    this.version++;
  }
  advance(time){
    time=Math.max(0,Number(time)||0);
    if(this.lastTime!==null&&time<this.lastTime-1e-7)this.reset();
    let count;
    if(this.lastTime===null){count=Math.min(120,Math.floor(time*60+1e-7));this.accumulator=time% (1/60);}
    else{this.accumulator+=Math.min(8/60,time-this.lastTime);count=Math.min(8,Math.floor(this.accumulator*60+1e-7));this.accumulator=Math.max(0,this.accumulator-count/60);}
    this.lastTime=time;this.lastStepCount=count;
    for(let i=0;i<count;i++)this.step();
    if(count)this.pack();return this;
  }
  sample(x,y,out){
    const px=clamp(x,0,1)*(this.width-1),py=clamp(y,0,1)*(this.height-1),ix=Math.floor(px),iy=Math.floor(py),fx=px-ix,fy=py-iy;
    const a=(iy*this.width+ix)*4,b=(iy*this.width+Math.min(ix+1,this.width-1))*4,c=(Math.min(iy+1,this.height-1)*this.width+ix)*4,d=(Math.min(iy+1,this.height-1)*this.width+Math.min(ix+1,this.width-1))*4,p=this.packed;
    for(let k=0;k<4;k++)out[k]=(p[a+k]*(1-fx)+p[b+k]*fx)*(1-fy)+(p[c+k]*(1-fx)+p[d+k]*fx)*fy;
    return out;
  }
}

// Original parametric sculptures: triangle coverage makes the holes and
// self-occlusion real, rather than a rotating brightness pattern. Only immutable
// geometry is shared. Depth, light and projected vertices belong to each player.
const SCULPTURE_STYLES = new Set(['donut','knot','mobius']);
const SCULPTURE_PERIOD = 16;
const WINGBEAT_PERIOD = 7.2;
const GROWL_PERIOD = 8;
// Encoded WebP headers identify the original bundled cels, including in old saved scenes.
// Uploaded expression sets retain their own timing and alignment.
const WOLF_CELS = ['UklGRozkAQBXRUJQVlA4IIDkAQAQPgad', 'UklGRtLvAQBXRUJQVlA4IMbvAQAQRQad', 'UklGRizsAQBXRUJQVlA4ICDsAQBQSAad'];
function bundledWolfExpressions(image,frames) {
  return frames?.length===2 && WOLF_CELS.every((prefix,i)=>
    (i?frames[i-1]:image)?.startsWith?.('data:image/webp;base64,'+prefix));
}
function bundledPortrait(image) {
  if(typeof image!=='string')return 0;
  // The original and its uncropped Library derivative share eye coordinates.
  if(image.startsWith('data:image/webp;base64,UklGRkyuBQBXRUJQVlA4IECuBQBw7hGd') ||
     image.startsWith('data:image/webp;base64,UklGRoxmAABXRUJQVlA4IIBmAACQuQGd'))return 1;
  if(image.startsWith('data:image/webp;base64,UklGRmZ4BgBXRUJQVlA4IFp4BgBwNBOd') ||
     image.startsWith('data:image/webp;base64,UklGRpaIAABXRUJQVlA4IIqIAAAw4AGd'))return 2;
  if(image.startsWith('data:image/webp;base64,'+WOLF_CELS[0]) ||
     image.startsWith('data:image/webp;base64,'+'UklGRpBzAABXRUJQVlA4IIRzAADwwAGd'))return 3;
  return 0;
}
function portraitLids(rig,t) {
  const phase=positiveMod(t,11);
  const blink=(at,attack,release)=>smoothstep(1-Math.abs(phase-at)/(phase<at?attack:release));
  return [0,1].map(side=>rig===1
    ?Math.max(blink(1.48+.035*side,.14,.28),.67*blink(2.04+.047*side,.11,.22),blink(7.68+.04*side,.22,.43))
    :Math.max((side?.45:.79)*blink(2.45+.22*side,1.08,1.72),.91*blink(7.36+.065*side,.25,.56)));
}
// Per landmark: elliptical support in original photo coordinates, then events
// [peak seconds, attack, release, horizontal shift, vertical shift]. The baked
// native helper uses these same tracks. Rig IDs are Fox 1, Oni 2 and Wolf 3.
const PORTRAIT_TRACKS = [
[

],
[
  [[0.49,0.5,0.34,0.65],[2.82,1.37,2.08,0.036,-0.046],[7.55,1.1,1.65,-0.026,0.033]],
  [[0.49,0.8,0.145,0.31],[3.1,1.08,1.81,0.027,-0.024],[7.86,0.79,1.42,-0.014,0.034]],
  [[0.273,0.145,0.14,0.32],[1.03,0.43,0.95,-0.048,0.057],[2.61,0.81,1.46,0.024,-0.051],[7.13,0.38,0.9,0.025,0.038]],
  [[0.722,0.16,0.14,0.33],[1.58,0.53,1.08,0.049,0.047],[3.08,0.76,1.12,-0.032,-0.042],[8.03,0.45,1.02,-0.041,0.052]],
  [[0.235,0.72,0.23,0.37],[3.46,0.96,1.78,-0.021,0.046],[8.22,0.73,1.0,0.024,-0.026]],
  [[0.763,0.68,0.22,0.4],[3.66,1.11,1.63,0.035,0.037],[8.44,0.98,1.05,-0.022,-0.019]]
],
[
  [[0.5,0.49,0.35,0.66],[2.86,1.63,2.15,-0.042,0.065],[7.44,1.16,2.17,0.029,-0.04]],
  [[0.505,0.832,0.22,0.32],[3.26,1.05,1.9,-0.022,0.049],[7.88,0.88,1.65,0.017,-0.044]],
  [[0.392,0.4,0.116,0.22],[2.16,0.86,1.62,-0.014,0.042],[7.19,0.85,1.17,0.009,-0.024]],
  [[0.62,0.394,0.115,0.22],[2.56,0.95,1.48,0.016,0.038],[7.55,0.79,1.25,-0.011,-0.018]],
  [[0.172,0.405,0.23,0.42],[3.72,1.43,1.97,-0.036,-0.048],[8.03,1.09,1.56,0.024,0.026]],
  [[0.835,0.44,0.2,0.4],[4.18,1.49,1.74,-0.041,0.058],[8.7,1.02,1.42,0.029,-0.023]]
],
[
  [[0.498,0.49,0.35,0.68],[1.12,0.72,0.8,-0.01,0.071],[2.81,0.69,1.28,0.02,-0.078],[4.62,0.68,1.08,-0.009,0.024]],
  [[0.5,0.74,0.2,0.31],[1.31,0.67,0.65,0.005,0.035],[2.89,0.67,1.17,0.012,-0.035],[4.75,0.77,0.9,-0.007,0.02]],
  [[0.267,0.19,0.155,0.37],[1.38,0.77,1.85,-0.047,0.075],[4.1,0.65,0.91,0.026,-0.046],[6.34,0.32,0.54,-0.02,0.03]],
  [[0.737,0.178,0.155,0.36],[1.62,0.76,1.7,0.042,0.074],[4.37,0.65,0.91,-0.021,-0.043],[6.57,0.38,0.6,0.016,0.024]],
  [[0.235,0.68,0.236,0.5],[1.95,1.27,1.07,-0.029,-0.061],[3.66,0.78,1.44,-0.015,0.044]],
  [[0.76,0.69,0.245,0.51],[2.14,1.32,1.12,0.033,-0.06],[3.82,0.77,1.34,0.018,0.041]]
]
];
function portraitJoints(rig, seconds) {
  const phase=positiveMod(seconds,rig===3?8:11),joints=[];
  for (const [geometry,...events] of PORTRAIT_TRACKS[rig]) {
    let dx=0,dy=0;
    for (const [peak,attack,release,x,y] of events) {
      const u=1-Math.abs(phase-peak)/(phase<peak?attack:release);
      if(u>0){const k=u*u*(3-2*u);dx+=x*k;dy+=y*k;}
    }
    if(dx||dy)joints.push([...geometry,dx,dy]);
  }
  return joints;
}
function portraitSource(x,y,joints) {
  let dx=0,dy=0;
  for(const [cx,cy,rx,ry,tx,ty] of joints) {
    const nx=(x-cx)/rx,ny=(y-cy)/ry,q=1-nx*nx-ny*ny;
    if(q>0){const w=q*q*(3-2*q);dx+=tx*w;dy+=ty*w;}
  }
  // The photographic frame constrains the clipped ear tips and sides.
  const edge=smoothstep(Math.min(x,1-x,y,1-y)/.21);
  return [x-dx*edge,y-dy*edge];
}
const WOLF_ROWS = [
  [.22,.393,.535,.702,.814,.853,.952,1],
  [.22,.388,.526,.687,.793,.857,.957,1],
  [.22,.365,.468,.581,.684,.916,.977,1],
];
const WOLF_PRESSURE = [0,.014,.011,-.003,-.009,.022,.009,0];
const WOLF_BEATS = [[0,0],[.94,0],[1.72,1],[2.02,1],[2.62,2],[3.16,2],[3.73,1],[4.05,1],[5.02,0],[8,0]];

const FILM_PERIODS = Object.freeze({ 'hollow-current': 18, 'last-service': 20, 'argent-reach': 12, herbarium: 16 });
const ART_MOTION_PERIODS = Object.freeze({
  ...FILM_PERIODS, 'courtyard-cat': 24, 'atlas-spiral': 10, 'torii-flurry': 16, 'lantern-light': 12, 'reef-pulse': 10,
  'sky-stair': 32, 'card-glint': 11, 'vinyl-reflection': 13, 'vinyl-collar': 13, 'delay-line': 20,
});

// A radar display records where a return was when the beam passed. One
// sample per revolution leaves older bearings behind as the contact moves.
const delayPeriod=ART_MOTION_PERIODS['delay-line'], delayTurns=3, delayStart=-.63;
const delayRevolution=delayPeriod/delayTurns, delayAngularSpeed=2*Math.PI/delayRevolution;
const delayContacts=[
  [[.49,-.64],[.42,-.39],[.51,-.25]],
  [[-.47,.32],[-.60,.23],[-.56,.46]],
  [[.12,.48],[.23,.58],[.32,.51]],
].flatMap((points,track)=>points.map(([x,y],turn)=>{
  const bearing=Math.atan2(y,x);
  const hit=positiveMod(turn*delayRevolution+(bearing-delayStart)/delayAngularSpeed,delayPeriod);
  return {track,bearing,span:[.079,.053,.043][track],range:Math.hypot(x,y),hit};
}));
// These intermittent far returns stay registered to one stretch of the outer range ring.
const delayClutter=Array.from({length:29},(_,i)=>{
  const bearing=2.46+i*.035+.009*Math.sin(i*2.4);
  return {bearing,range:.77+.042*Math.sin(i*.42)+.018*Math.sin(i*1.87),
    gain:.22+.16*Math.sin(i*1.73)**2,span:.009+.015*Math.cos(i*.78)**2};
});
// The coordinates are surveyed on a 1000 × 563 copy of the original print.
// A full stride advances along the path; paw contacts live in the print's space.
const courtyardRoute=[
  [525,688,2.86],[554,557,2.56],[605,489,2.18],[634,426,1.71],
  [668,369,1.28],[674,343,.99],[687,305,.71],[700,284,.52],[719,265,.36],
];
const courtDepth=.55,courtUp=Math.sqrt(1-courtDepth*courtDepth);
function courtyardPlacement(stride){
  const u=clamp(stride/2.68,0,8),i=Math.min(7,Math.floor(u)),f=u-i;
  const a=courtyardRoute[Math.max(0,i-1)],b=courtyardRoute[i],c=courtyardRoute[i+1],d=courtyardRoute[Math.min(i+2,8)];
  return b.map((v,j)=>v+.5*f*(c[j]-a[j]+f*(2*a[j]-5*v+4*c[j]-d[j]+f*(3*v-a[j]-3*c[j]+d[j]))));
}
function courtyardHeading(stride){
  const a=courtyardPlacement(stride-.13),b=courtyardPlacement(stride+.13);
  const dx=b[0]-a[0],away=(a[1]-b[1])/courtDepth,length=Math.hypot(dx,away);
  return length?[dx/length,away/length]:[.39,.921];
}
function courtyardStride(t){
  if(t<=7)return t*1.55;
  if(t<8){const u=t-7;return (7+u-u*u/2)*1.55;}
  if(t<=9.1)return 7.5*1.55;
  if(t<10.1){const u=t-9.1;return (7.5+u*u/2)*1.55;}
  return (t-2.1)*1.55;
}
// Top and bottom of each stone riser at x=650, followed by its vanishing line.
const courtRisers=[[496,513,.32],[459,473,.258],[430,441,.205],[407,416,.167],[390,400,.145],
  [337,341,.095],[328,332,.09],[319,324,.080],[311,316,.070],[304,308,.066],[298,301,.054]];
function courtyardTread(x,y){
  for(const [face,base,slope] of courtRisers){
    const top=face+slope*(x-650),bottom=base+slope*(x-650);
    if(y>=top-.5&&y<=bottom+.5)return y<(top+bottom)/2?top-1.1:bottom+1.2;
  }
  return y;
}
function courtyardContact(stride,q,l){
  const [x,y,s]=courtyardPlacement(stride),[sn,cs]=courtyardHeading(stride);
  const u=x+s*(q*sn+l*cs),v=y-s*courtDepth*(q*cs-l*sn);
  return [u,courtyardTread(u,v)];
}
function courtyardFoot(stride,offset,q,l,root,sn,cs,pause){
  const phase=positiveMod(stride+offset,1),previous=stride-phase;
  const a=courtyardContact(previous+.29,q,l),b=courtyardContact(previous+1.29,q,l);
  const swing=clamp((phase-.62)/.38,0,1),s=smoothstep(swing);
  const lift=Math.sin(swing*Math.PI)*(5.7+Math.max(0,a[1]-b[1])/root[2]*.20)*(1-pause);
  const wx=a[0]+(b[0]-a[0])*s,wy=a[1]+(b[1]-a[1])*s;
  const dx=(wx-root[0])/root[2], dz=(root[1]-wy)/(root[2]*courtDepth);
  return {world:[wx,wy],point:[dx*sn+dz*cs,dx*cs-dz*sn,lift],swing};
}
function courtyardPose(time){
  const t=positiveMod(time,24);
  if(t<=1||t>=18)return null;
  const stride=courtyardStride(t-1),root=courtyardPlacement(stride),[sn,cs]=courtyardHeading(stride);
  const pause=smoothstep(t-8)*smoothstep(11.1-t),turn=smoothstep((t-8.4)/.85)*smoothstep((10.65-t)/.9);
  const feet=[[-1,true,.14],[-1,false,0],[1,true,.64],[1,false,.50]].map(([side,hind,offset])=>
    courtyardFoot(stride,offset,hind?-12.2:12.3,side*(hind?3.55:3.15),root,sn,cs,pause));
  return {x:root[0]/1000,y:root[1]/563,scale:root[2],stride,sn,cs,pause,turn,feet,
    tail:Math.sin(stride*1.3+.75*Math.sin(t*1.63)),root};
}
// Project a three-dimensional, jointed tabby. q runs from rump to nose, l across
// the hips and z upwards. The depth sort makes the near hind leg pass in front
// of the belly while the opposite foreleg disappears behind the chest.
function courtyardDrawing(p){
  const {sn,cs,stride,turn,pause}=p,beat=2*Math.PI*stride;
  const roll=Math.sin(beat)*(1-pause),step=Math.cos(beat*2)*(1-pause);
  const project=([q,l,z])=>[q*sn+l*cs,-(q*cs-l*sn)*courtDepth-z*courtUp];
  const depth=([q,l,z])=>(q*cs-l*sn)*courtUp-z*courtDepth;
  const parts=[],shadows=[];
  let group=[];
  const layer=(center,detail=0)=>{group=[];parts.push([depth(center)+detail,group]);};
  const ellipse=(a,rq,rl,rz,col,type=1)=>{
    const [x,y]=project(a),xx=(rq*sn)**2+(rl*cs)**2,xy=(rl*rl-rq*rq)*sn*cs*courtDepth;
    const yy=(rq*cs*courtDepth)**2+(rl*sn*courtDepth)**2+(rz*courtUp)**2;
    const ax=Math.sqrt(xx),ay=xy/ax;
    group.push([type,col,x,y,ax,ay,0,Math.sqrt(Math.max(.01,yy-ay*ay))]);
  };
  const tri=(a,b,c,col)=>{group.push([2,col,...project(a),...project(b),...project(c)]);};
  const stroke=(a,b,r0,r1,col,volume=false)=>{
    const [x,y]=project(a),[bx,by]=project(b);
    group.push([volume?4:3,col,x,y,bx,by,r0,r1]);
  };
  const mix=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t);
  // Near-contact and directional shadows use the same joints as the animal.
  group=shadows;
  ellipse([-1,4.8,.1],20,5.8,.1,.065,0);
  ellipse([-1,4.2,.1],16,4.6,.1,.075,0);
  for(const foot of p.feet){const [q,l,z]=foot.point;ellipse([q+.4,l+.55,0],3.1,1.7,.1,.33/(1+z*.24),0);}
  const hip=[-10.7,roll*.85,19.4+.58*step],chest=[10.7,-roll*.58,18.9+.38*step];
  for(let j=0;j<4;j++){
    const side=j<2?-1:1,hind=j%2===0,foot=p.feet[j].point;
    const anchor=hind?hip:chest;
    const top=[anchor[0],anchor[1]+side*(hind?4.15:3.75),anchor[2]+side*roll*(hind?.7:-.65)];
    const ankle=[foot[0]-(hind?3.1:1.4),foot[1],foot[2]+(hind?5.7:3.0)];
    const dq=ankle[0]-top[0],du=ankle[2]-top[2],d=Math.max(.01,Math.hypot(dq,du));
    const bend=(hind?1:-1)*Math.sqrt(Math.max(.55,(hind?9.0:9.7)**2-d*d/4));
    const knee=[(top[0]+ankle[0])*.5-du/d*bend,(top[1]+ankle[1])*.5+side*.35,(top[2]+ankle[2])*.5+dq/d*bend];
    layer(mix(top,foot,.48),26+(side<0?1.2:-1.2));
    const c=side<0?.085:.117;
    stroke(top,knee,hind?3.25:2.65,hind?2.3:1.7,c,true);
    stroke(knee,ankle,hind?2.2:1.75,hind?1.36:1.13,c+.005,true);
    stroke(ankle,foot,hind?1.36:1.15,1.02,c+.016,true);
    for(let h=0;h<5;h++){
      const u=(h+.6)/6,spot=mix(top,knee,u);spot[1]+=side*(1.55-u*.65);
      stroke(spot,[spot[0]-.18,spot[1]+side*.04,spot[2]-.68],.13,.035,c+.15);
    }
    for(const k of [.36,.69])stroke(mix(knee,ankle,k),mix(knee,ankle,k+.09),hind?1.63:1.28,hind?1.46:1.13,c-.025);
    ellipse([foot[0]+.82,foot[1],foot[2]+.40],1.92,1.17,.86,side<0?.132:.175);
  }
  // A tapered loft joins the pelvis, flank, rib cage and nape. The ring's
  // visible surface supplies fur shading and the registered tabby markings.
  const sections=[[-18,.30,1.4,18.6],[-17,3.3,4.45,19],[-14.2,5.55,6.9,19.7],
    [-10.4,6.25,7.55,20],[-6,5.40,6.95,19.65],[-1.3,4.65,5.85,19.65],
    [3.6,5.05,6.60,19.35],[8.1,5.50,7.05,19.25],[12.2,5.0,6.75,19.85],
    [15.2,4.20,5.35,21.1],[17.7,3.65,4.4,22.5],[19.8,3.55,3.55,23.35],[21.3,2.95,2.8,23.7]];
  const ring=(r,ang)=>{
    const bend=roll*.77*(1-2*(r[0]+17)/36);
    return [r[0],bend+r[1]*Math.cos(ang),r[3]+.46*step+r[2]*Math.sin(ang)];
  };
  // Draw the whole trunk as one group. Within it the fur rows wrap around
  // the volume and are sorted back-to-front independently of the limbs.
  layer([0,0,19],-.3);const faces=[];
  const n=16;
  for(let i=0;i<sections.length-1;i++)for(let k=0;k<n;k++){
    const a=k*2*Math.PI/n,b=(k+1)*2*Math.PI/n,m=(a+b)/2;
    const a0=ring(sections[i],a),a1=ring(sections[i],b),b0=ring(sections[i+1],a),b1=ring(sections[i+1],b);
    const normalQ=-(sections[i+1][1]-sections[i][1])/(sections[i+1][0]-sections[i][0]);
    if(normalQ*cs*courtUp-Math.cos(m)*sn*courtUp-Math.sin(m)*courtDepth>.06)continue;
    const center=mix(a0,b1,.5);
    const shade=clamp(.105+.037*Math.sin(m)+.017*Math.cos(m)-.011*normalQ,.073,.162);
    faces.push([depth(center),a0,b0,b1,a1,shade]);
  }
  for(const [,a,b,c,d,shade] of faces.sort((a,b)=>b[0]-a[0])){tri(a,b,c,shade);tri(a,c,d,shade);}
  // Stipple and fine tapered cuts are attached to the skin. Their density
  // describes the haunch, scapula and coat direction without outlining joints.
  for(let i=1;i<sections.length-1;i++)for(let j=0;j<17;j++){
    const salt=positiveMod(Math.sin(i*35.7+j*81.6)*13870.14,1);
    const alt=positiveMod(Math.sin(i*13.72+j*93.4)*19831.6,1);
    const angle=.05+(j+salt*.8)*.113,section=sections[i];
    const q=ring(section,angle);q[0]+=(alt-.48)*2.30;
    const upper=Math.sin(angle),haunch=i<5,blade=i>6&&i<10;
    const along=haunch?-.60:blade?-.99:-.76;
    const tip=[q[0]+along*(.48+salt*.85),q[1]+.20*(1-upper),q[2]-(.40+alt*.72)*(.34+upper*.65)];
    const light=.152+(salt>.44?.12:0)+(haunch||blade?.035:0);
    stroke(q,tip,.075+salt*.095,.022,light);
  }
  // Face remains ahead of the nape. A small independent yaw on the landing
  // exposes one cheek; it never rotates the body sideways along the stairs.
  const headOrigin=[17.8,-roll*.5,25.0+.3*step+turn*1.0];
  const yaw=.04+turn*.58;
  const head=(q,l,z)=>[headOrigin[0]+q*Math.cos(yaw)-l*Math.sin(yaw),
    headOrigin[1]+q*Math.sin(yaw)+l*Math.cos(yaw),headOrigin[2]+z];
  layer(head(1.5,0,1.4),.2);
  ellipse(head(2.0,0,.35),4.85,4.65,4.25,.126);
  ellipse(head(4.1,2.4,-.55),2.70,1.8,2.4,.149);
  ellipse(head(6.10,.35,-.62),2.05,2.6,1.70,.173);
  for(const side of [-1,1]){
    const a=head(-.85,side*4.55,2.30),b=head(-.25,side*1.20,3.35),c=head(-1.25,side*4.36,8.15);
    tri(a,b,c,.10);tri(mix(a,b,.20),mix(a,b,.80),mix(c,b,.35),.167);
    stroke(a,c,.17,.05,.21);
    for(let i=0;i<3;i++)stroke(head(-.8+i*.9,side*(3.4+i*.12),1.6-.35*i),head(-.3+i*.8,side*(4.15+i*.07),1.1-.36*i),.14,.035,.21);
  }
  // A feline tail grows continuously out of the sacrum. Its taper, alternating
  // rings and sideways bend make the nearer haunch legible in the rear view.
  const tailBase=[-15.4,hip[1],22.25+.48*step];
  layer([-19,0,24],-2);
  let last=tailBase;
  for(let i=1;i<=21;i++){
    const u=i/21,ang=u*Math.PI,lag=Math.sin(beat*.5-u*1.8)*u;
    const q=[tailBase[0]-11.5*Math.sin(u*2.04)+1.25*u*u,tailBase[1]-2.2*Math.sin(ang)+u*(3.8*p.tail+2.05*lag),
      tailBase[2]+29.8*Math.pow(u,.84)-3.9*u*u+Math.sin(ang)*1.2];
    const r=1.64-.77*u,old=1.64-.77*(i-1)/21;
    const tone=.119+.017*Math.cos(u*25.4);
    stroke(last,q,old,r,i>18?.095:tone,true);
    if(i%2===1){
      const h=mix(last,q,.55);h[1]+=.75*r;
      stroke(h,[h[0]-.26,h[1]+.06,h[2]+.63],.09,.025,.215);
    }
    last=q;
  }
  return shadows.concat(parts.sort((a,b)=>b[0]-a[0]).flatMap(part=>part[1]));
}
const LANDSCAPE_PERIODS = Object.freeze({ forest: 14, mountains: 14, space: 14.4 });
const sculptureMeshes = new Map();
const unit3 = (x,y,z) => {const length=Math.hypot(x,y,z)||1;return [x/length,y/length,z/length];};
function sculpturePoint(style,u,v) {
  if(style==='donut'){
    const radius=1+.43*Math.cos(v);
    return [radius*Math.cos(u),radius*Math.sin(u),.43*Math.sin(v)];
  }
  if(style==='mobius'){
    const radius=1+v*Math.cos(u/2);
    return [radius*Math.cos(u),radius*Math.sin(u),v*Math.sin(u/2)];
  }
  const c2=Math.cos(2*u),s2=Math.sin(2*u),c3=Math.cos(3*u),s3=Math.sin(3*u);
  const radius=2+c3,position=[radius*c2*.43,radius*s2*.43,s3*.43];
  const tangent=unit3(-3*s3*c2-2*radius*s2,-3*s3*s2+2*radius*c2,3*c3);
  // Frenet normal from the second derivative, projected off the tangent.
  const second=[-9*c3*c2+12*s3*s2-4*radius*c2,-9*c3*s2-12*s3*c2-4*radius*s2,-9*s3];
  const along=second[0]*tangent[0]+second[1]*tangent[1]+second[2]*tangent[2];
  const normal=unit3(second[0]-along*tangent[0],second[1]-along*tangent[1],second[2]-along*tangent[2]);
  const binormal=[tangent[1]*normal[2]-tangent[2]*normal[1],tangent[2]*normal[0]-tangent[0]*normal[2],tangent[0]*normal[1]-tangent[1]*normal[0]];
  const cv=Math.cos(v)*.205,sv=Math.sin(v)*.205;
  return position.map((n,i)=>n+normal[i]*cv+binormal[i]*sv);
}
function sculptureMesh(style) {
  if(!SCULPTURE_STYLES.has(style))throw Error('Unknown sculpture.');
  if(sculptureMeshes.has(style))return sculptureMeshes.get(style);
  const nu=style==='donut'?144:176,nv=style==='donut'?32:24,count=(nu+1)*(nv+1);
  const vertices=new Float32Array(count*6),indices=new Uint16Array(nu*nv*6),epsilon=.0001;
  let index=0;
  for(let i=0;i<=nu;i++)for(let j=0;j<=nv;j++){
    const u=i/nu*Math.PI*2,v=style==='mobius'?(j/nv-.5)*1.08:j/nv*Math.PI*2;
    const point=sculpturePoint(style,u,v),pu=sculpturePoint(style,u+epsilon,v),pv=sculpturePoint(style,u,v+epsilon);
    const a=pu.map((n,k)=>n-point[k]),b=pv.map((n,k)=>n-point[k]);
    let normal=unit3(a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]);
    // The tube's parameter frame has the opposite handedness to the torus.
    if(style==='knot')normal=normal.map(n=>-n);
    vertices.set([...point,...normal],index*6);index++;
  }
  let face=0;
  for(let i=0;i<nu;i++)for(let j=0;j<nv;j++){
    const a=i*(nv+1)+j,b=a+nv+1;
    indices.set([a,b,a+1,a+1,b,b+1],face);face+=6;
  }
  const mesh={style,vertices,indices,count,twoSided:style==='mobius'};
  sculptureMeshes.set(style,mesh);return mesh;
}
function sculpturePose(time,seed=17,pointer=null,audio=null) {
  const phase=positiveMod(Number(time)||0,SCULPTURE_PERIOD)/SCULPTURE_PERIOD*Math.PI*2;
  const variation=((Math.imul(seed|0,2654435761)>>>0)/4294967296-.5)*.8;
  const energy=clamp(pointer?.energy||0,0,1),bass=clamp(audio?.bass||0,0,1),mid=clamp(audio?.mid||0,0,1);
  return {x:.48+.22*Math.sin(phase)+((pointer?.y??.5)-.5)*energy*2.85+bass*.28,
    y:phase-.22+variation+((pointer?.x??.5)-.5)*energy*4.20+mid*.34,
    z:-.22+.21*Math.sin(phase)+mid*.32,scale:1+bass*.12};
}
class SculptureField {
  resize(cols,rows){
    cols=Math.max(8,Math.min(320,Math.round(cols)));rows=Math.max(8,Math.min(240,Math.round(rows)));
    if(this.cols===cols&&this.rows===rows)return;
    this.cols=cols;this.rows=rows;const count=cols*rows;
    this.depth=new Float32Array(count);this.light=new Float32Array(count);this.accent=new Float32Array(count);
  }
  draw(style,cols,rows,aspect,time,scene={},pointer=null,audio=null){
    this.resize(cols,rows);cols=this.cols;rows=this.rows;aspect=clamp(aspect,.25,4);
    const reactive=scene.animation!=='still'&&scene.speed!==0;
    pointer=reactive&&scene.interaction==='pointer'?pointer:null;audio=reactive&&scene.interaction==='music'?audio:null;
    const mesh=sculptureMesh(style),pose=sculpturePose(time,scene.seed,pointer,audio),vertices=mesh.vertices;
    if(this.projected?.length!==mesh.count*5)this.projected=new Float32Array(mesh.count*5);
    const projected=this.projected,depth=this.depth,light=this.light,accent=this.accent;
    depth.fill(0);light.fill(0);accent.fill(0);
    const cx=Math.cos(pose.x),sx=Math.sin(pose.x),cy=Math.cos(pose.y),sy=Math.sin(pose.y),cz=Math.cos(pose.z),sz=Math.sin(pose.z);
    const focal=2.9*Math.min(aspect,1)*pose.scale,high=clamp(audio?.high||0,0,1);
    // Matrix Rz * Ry * Rx; applies identically to positions and normals.
    const m00=cz*cy,m01=cz*sy*sx-sz*cx,m02=cz*sy*cx+sz*sx;
    const m10=sz*cy,m11=sz*sy*sx+cz*cx,m12=sz*sy*cx-cz*sx;
    const m20=-sy,m21=cy*sx,m22=cy*cx;
    for(let i=0;i<mesh.count;i++){
      const a=i*6,b=i*5,x=vertices[a],y=vertices[a+1],z=vertices[a+2];
      const px=m00*x+m01*y+m02*z,py=m10*x+m11*y+m12*z,pz=m20*x+m21*y+m22*z;
      const inverse=1/(5-pz),nx0=vertices[a+3],ny0=vertices[a+4],nz0=vertices[a+5];
      let nx=m00*nx0+m01*ny0+m02*nz0,ny=m10*nx0+m11*ny0+m12*nz0,nz=m20*nx0+m21*ny0+m22*nz0;
      // A Möbius strip has no globally consistent front side.
      if(mesh.twoSided&&nz<0){nx=-nx;ny=-ny;nz=-nz;}
      const diffuse=Math.max(0,nx*-.43+ny*.62+nz*.655),rim=Math.pow(1-Math.abs(nz),3);
      const specular=Math.pow(Math.max(0,nx*-.24+ny*.35+nz*.905),18);
      const luminance=clamp(.055+diffuse*.66+specular*.36+rim*.095+high*specular*.2,0,1);
      const tint=clamp((nx*.5+.5)*.7+(1-nz)*.14+high*.1,0,1);
      projected[b]=(px*focal*inverse/aspect*.5+.5)*cols;
      projected[b+1]=(.5-py*focal*inverse*.5)*rows;
      projected[b+2]=inverse;projected[b+3]=luminance*inverse;projected[b+4]=tint*inverse;
    }
    const indices=mesh.indices;
    for(let n=0;n<indices.length;n+=3){
      const a=indices[n]*5,b=indices[n+1]*5,c=indices[n+2]*5;
      const ax=projected[a],ay=projected[a+1],bx=projected[b],by=projected[b+1],cx=projected[c],cy=projected[c+1];
      const area=(by-cy)*(ax-cx)+(cx-bx)*(ay-cy);if(Math.abs(area)<1e-8)continue;
      const x0=Math.max(0,Math.ceil(Math.min(ax,bx,cx)-.5)),x1=Math.min(cols-1,Math.floor(Math.max(ax,bx,cx)-.5));
      const y0=Math.max(0,Math.ceil(Math.min(ay,by,cy)-.5)),y1=Math.min(rows-1,Math.floor(Math.max(ay,by,cy)-.5));
      const invArea=1/area,waX=(by-cy)*invArea,wbX=(cy-ay)*invArea;
      for(let y=y0;y<=y1;y++){
        let wa=((by-cy)*(x0+.5-cx)+(cx-bx)*(y+.5-cy))*invArea;
        let wb=((cy-ay)*(x0+.5-cx)+(ax-cx)*(y+.5-cy))*invArea;
        for(let x=x0;x<=x1;x++,wa+=waX,wb+=wbX){
          const wc=1-wa-wb;if(wa<-.00001||wb<-.00001||wc<-.00001)continue;
          const inverse=wa*projected[a+2]+wb*projected[b+2]+wc*projected[c+2],cell=y*cols+x;
          if(inverse<=depth[cell])continue;
          depth[cell]=inverse;
          light[cell]=(wa*projected[a+3]+wb*projected[b+3]+wc*projected[c+3])/inverse;
          accent[cell]=(wa*projected[a+4]+wb*projected[b+4]+wc*projected[c+4])/inverse;
        }
      }
    }
    return this;
  }
}

/* Original Typescape glyph-field renderer. A single GPU pass shades continuous
 * analytic surfaces and samples a local font atlas. No models or remote assets.
 * Canvas2D is a bounded fallback for disabled or lost WebGL contexts. */
const FIELD_GLYPHS = " .,:;-=+*xX#%@/\\|_(){}<>0123456789";
const FIELD_VERTEX = `#version 300 es
precision highp float;
out vec2 vUV;
void main(){
  vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
  vUV=p;gl_Position=vec4(p*2.-1.,0.,1.);
}`;
const FIELD_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 fragColor;
uniform sampler2D uAtlas;
uniform sampler2D uWave;
uniform vec2 uGrid;
uniform float uAspect;
uniform float uTime;
uniform float uSeed;
uniform float uGlow;
uniform int uStyle;
uniform vec3 uInk;
uniform vec3 uAccent;
uniform vec3 uPointer;
uniform vec4 uAudio;
uniform vec3 uRippleMusic;
uniform int uOriginal;
const float PI=3.14159265359;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7))+uSeed*.371)*43758.5453123);}
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
vec4 waveAt(vec2 uv){
  ivec2 size=textureSize(uWave,0),last=size-1;
  vec2 p=clamp(uv,0.,1.)*vec2(last),f=fract(p);ivec2 i=ivec2(floor(p));
  return mix(mix(texelFetch(uWave,i,0),texelFetch(uWave,min(i+ivec2(1,0),last),0),f.x),mix(texelFetch(uWave,min(i+ivec2(0,1),last),0),texelFetch(uWave,min(i+ivec2(1,1),last),0),f.x),f.y);
}
// Returns luminance, accent blend and local tangent.
vec3 surface(vec2 p){
  float t=uTime*.19+uSeed*.013;
  if(uStyle>=3){
    vec4 wave=waveAt(vec2(p.x/uAspect*.5+.5,.5-p.y*.5));
    float slope=length(wave.zw),facing=wave.z*.78-wave.w*.62;
    float light=clamp(abs(facing)*5.4+slope*2.5+abs(wave.y)*1.7+abs(wave.x)*.1,0.,1.);
    // Lift quiet wave contours while leaving the black water and bright peaks intact.
    light=clamp((light+.14*sqrt(light)*(1.-light))*(1.+uAudio.x*.25+uAudio.z*.18),0.,1.);
    float warm=smoothstep(.025,.11,facing)*smoothstep(.02,.12,slope);
    return vec3(light,warm,(wave.z-wave.w)/(slope+.00001));
  }
  vec2 delta=p-vec2((uPointer.x*2.-1.)*uAspect,1.-uPointer.y*2.);
  float radius2=dot(delta,delta);
  float influence=exp(-radius2*1.85)*uPointer.z;
  if(uStyle==0){
    p.y-=influence*(.42+.62*delta.x);
  }else if(uStyle==1){
    float turn=influence*1.85;
    p+=vec2(cos(turn)*delta.x-sin(turn)*delta.y,sin(turn)*delta.x+cos(turn)*delta.y)-delta;
  }else{
    p-=delta*influence*(.86+.22*cos(radius2*12.));
  }
  p.y+=sin(p.x*2.+t*.3)*uAudio.y*.19;p*=1.-uAudio.x*.105;
  if(uStyle==0){
    p=rot(-.13)*p;
    float light=0.,accent=0.,tangent=0.;
    for(int n=0;n<3;n++){
      float k=float(n),x=p.x+k*.16;
      float arch=sin(x*1.42+t*.64+k*.53);
      float fold=sin(x*2.34-t*.43+k*1.03);
      float middle=arch*.23+fold*.12+(k-1.)*.09;
      float width=.13+.115*(.5+.5*cos(x*2.12+t*.55+k*1.2));
      float y=(p.y-middle)/width;
      float envelope=1.-smoothstep(1.02,1.68,abs(x));
      float edge=1.-smoothstep(.92,1.025,abs(y));
      float normal=sqrt(max(0.,1.-y*y));
      float rib=.5+.5*sin(y*(22.+uAudio.z*11.)+x*8.-t*.65+k);
      float facing=.16+.72*pow(max(0.,normal*.76+y*.48),1.4);
      float glint=pow(max(0.,normal*.47-y*.88),12.)*.48;
      float shade=(facing+glint)*(.74+.26*rib)*edge*envelope;
      shade*=.7+.3*sin(x*1.3+t+k)*sin(x*1.3+t+k);
      if(shade>light){light=shade;accent=smoothstep(-.7,.95,x)*(.25+.6*(1.-normal));tangent=cos(x*1.42+t*.64+k*.53)*.32;}
    }
    return vec3(light,accent,tangent);
  }
  if(uStyle==1){
    p=rot(-.28)*p;
    vec2 q=vec2(p.x,p.y*1.62);
    float r=length(q),a=atan(q.y,q.x);
    float warp=.045*sin(a*3.+t*.67)+.021*sin(a*7.-t*.41);
    float rr=r+warp;
    float body=smoothstep(.31,.43,rr)*(1.-smoothstep(.91,1.13,rr));
    float threads=.5+.5*sin(rr*(43.+uAudio.z*13.)+a*2.-t*1.35+sin(a*3.+t)*1.6);
    threads=threads*threads;
    float inner=exp(-pow((rr-.405)*17.,2.));
    float light=body*(.09+threads*.65+inner*.29);
    light*=.48+.52*pow(.5+.5*sin(a-.4),2.);
    float arc=exp(-pow((rr-1.27)*60.,2.))*(.5+.5*sin(a*2.-t*.2));
    light+=arc*.18;
    float filament=exp(-pow((p.y+.08*sin(p.x*2.-t))/.017,2.))*(1.-smoothstep(.95,1.5,abs(p.x)));
    light=max(light,filament*.38*(1.-smoothstep(.22,.48,abs(p.x)))*smoothstep(.31,.4,r));
    return vec3(light,smoothstep(-.3,.9,q.x)*.78,cos(a));
  }
  p=rot(.12)*p;
  float x=p.x,y=p.y;
  float drift=sin(x*1.8+t*.43)*.24+cos(y*2.1-t*.31)*.13;
  float z=sin(x*2.2+drift+t*.32)+cos(y*2.75+drift*2.-t*.24);
  z+=.38*sin(x*4.3-y*2.6+t*.17)+.17*cos(y*6.1+x*2.3-t*.21);
  float lines=pow(.5+.5*cos(z*(13.+uAudio.z*6.)),5.);
  float broad=.5+.5*sin(z*2.2-.6);
  float shape=1.-smoothstep(.58,1.15,length(vec2(x*.65,y*1.01)));
  float cut=smoothstep(-1.15,-.62,x-y*.36);
  float light=(lines*.64+broad*.12)*shape*cut;
  return vec3(light,smoothstep(-.4,.9,z)*.55,cos(x*2.2+drift));
}
float glyph(float index,vec2 f){
  vec2 atlas=(vec2(mod(index,16.),floor(index/16.))+vec2(f.x,1.-f.y))/vec2(16.,3.);
  return texture(uAtlas,atlas).a;
}
void main(){
  vec2 cell=floor(vUV*uGrid),f=fract(vUV*uGrid);
  vec2 p=((cell+.5)/uGrid*2.-1.)*vec2(uAspect,1.);
  vec3 field=surface(p);
  float lum=clamp(field.x,0.,1.);
  float grain=hash(cell);
  float level=clamp(pow(lum,.7)*13.2+(grain-.5)*.62,0.,12.);
  float low=floor(level),blend=smoothstep(.23,.77,fract(level));
  float ink=mix(glyph(low,f),glyph(min(low+1.,12.),f),blend);
  // Directional punctuation only on the dim contour; dense areas retain weight.
  float direction=field.z>.35?14.:(field.z<-.35?15.:17.);
  float contour=(1.-smoothstep(.15,.35,lum))*smoothstep(.025,.13,lum);
  ink=mix(ink,glyph(direction,f),contour*.48);
  vec3 paper=vec3(.016,.021,.026);
  vec3 tone=mix(uInk,uAccent,clamp(field.y+uAudio.z*.22+uAudio.w*.12,0.,1.));
  if(uStyle>=3&&uOriginal==1){
    tone=mix(vec3(.32,.54,.79),vec3(.93,.95,.88),smoothstep(.07,.6,lum));
    tone=mix(tone,vec3(1.,.4,.28),clamp(field.y*.86+uAudio.z*.16,0.,1.));
  }
  if(any(greaterThan(uRippleMusic,vec3(0.)))){
    float ridge=smoothstep(.035,.33,lum),front=clamp(.5+.5*field.z,0.,1.);
    float copper=ridge*uRippleMusic.x*(.78+.2*front);
    float violet=ridge*uRippleMusic.y*.9;
    float cyan=ridge*uRippleMusic.z*(.94-.63*uRippleMusic.x*front);
    tone=mix(mix(mix(tone,vec3(1.,.29,.085),copper),vec3(.65,.22,1.),violet),vec3(.055,.78,1.),cyan);
  }
  float strength=pow(lum,.45)*1.55;
  vec3 color=paper+tone*ink*strength;
  // Bloom remains cell-shaped so the surface reads as type at any scale.
  float halo=exp(-dot((f-.5)*vec2(1.,.74),(f-.5)*vec2(1.,.74))*12.);
  color+=tone*lum*halo*uGlow*.075;
  float vignette=1.-.14*pow(length(vUV-.5),2.);
  fragColor=vec4(color*vignette,1.);
}`;

// Compare each band with its neighbors on the same dB scale. Low harmonics
// leaking into the high band should not turn the whole surface cyan.
function rippleMusicInk(scene,audio){
  if(scene.fieldStyle!=='ripple'||scene.interaction!=='music'||scene.palette==='mono'||!audio)return [0,0,0];
  const {bass,mid,high,level}=audio;
  const gain=smoothstep((level-.055)/.39);
  const warm=smoothstep((bass-.58*mid-.42*high+.025)/.27);
  const violet=smoothstep((mid-Math.max(bass,high)-.015)/.20);
  const cyan=smoothstep((high-.65*bass-.35*mid+.12)/.23)*smoothstep((high-.08)/.30);
  return [warm*gain,violet*gain,cyan*gain];
}

class FieldEngine {
  constructor(){
    this.canvas=document.createElement('canvas');
    this.fallback=document.createElement('canvas');
    this.fallbackCtx=this.fallback.getContext('2d',{alpha:false});
    this.backend='canvas2d';this.dead=false;this.lost=false;this.lastFallback=-Infinity;
    this.atlas=document.createElement('canvas');this.atlas.width=16*24;this.atlas.height=3*40;
    const ctx=this.atlas.getContext('2d');
    ctx.fillStyle='#fff';ctx.textAlign='center';ctx.textBaseline='middle';
    ctx.font='34px "SFMono-Regular",Consolas,"Liberation Mono",monospace';
    [...FIELD_GLYPHS].forEach((c,i)=>ctx.fillText(c,(i%16)*24+12,Math.floor(i/16)*40+20));
    this.onLost=e=>{e.preventDefault();this.lost=true;this.backend='canvas2d';};
    this.onRestored=()=>{if(!this.dead){this.lost=false;this.init();}};
    this.canvas.addEventListener('webglcontextlost',this.onLost);
    this.canvas.addEventListener('webglcontextrestored',this.onRestored);
  }
  prepareWebGL(){
    if(this.gl!==undefined)return;
    try{this.gl=this.canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,stencil:false,preserveDrawingBuffer:true,powerPreference:'low-power'});if(this.gl)this.init();}catch{this.gl=null;}
  }
  init(){
    const gl=this.gl;if(!gl||this.dead)return;
    const shaders=[];
    try{
      const compile=(type,source)=>{const s=gl.createShader(type);shaders.push(s);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));return s;};
      this.program=gl.createProgram();gl.attachShader(this.program,compile(gl.VERTEX_SHADER,FIELD_VERTEX));gl.attachShader(this.program,compile(gl.FRAGMENT_SHADER,FIELD_FRAGMENT));gl.linkProgram(this.program);
      if(!gl.getProgramParameter(this.program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(this.program));
      this.vao=gl.createVertexArray();gl.bindVertexArray(this.vao);
      this.texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,this.texture);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,this.atlas);
      this.waveTexture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,this.waveTexture);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,1,1,0,gl.RGBA,gl.FLOAT,new Float32Array(4));this.waveOwner=null;this.waveVersion=-1;
      this.uniforms={};for(const name of ['uAtlas','uWave','uGrid','uAspect','uTime','uSeed','uGlow','uStyle','uInk','uAccent','uPointer','uOriginal','uAudio','uRippleMusic'])this.uniforms[name]=gl.getUniformLocation(this.program,name);
      this.backend='webgl2';this.error=null;
    }catch(error){this.error=String(error.message||error);this.backend='canvas2d';this.release();}
    finally{for(const shader of shaders)gl.deleteShader(shader);}
  }
  colors(palette){
    const colors={
      mono:[[.86,.9,.88],[.86,.9,.88]],
      original:[[.86,.9,.88],[.96,.44,.28]],
      amber:[[.92,.78,.56],[1.,.3,.12]],
      ice:[[.65,.82,.91],[.31,.51,.98]],
      mint:[[.66,.86,.69],[.19,.68,.57]],
      miami:[[.75,.66,.9],[1.,.33,.52]]
    };
    return colors[palette]||colors.mono;
  }
  draw(t,scene,width,height,dpr=1,wave=null,pointer=null,audio=null){
    if(this.dead)return this.fallback;
    this.prepareWebGL();
    width=Math.max(1,Math.min(3840,Number(width)||1));height=Math.max(1,Math.min(2160,Number(height)||1));dpr=Math.max(.5,Math.min(1.5,Number(dpr)||1));
    const scale=Math.min(dpr,2048/width,1536/height),w=Math.max(1,Math.round(width*scale)),h=Math.max(1,Math.round(height*scale));
    const cols=Math.max(40,Math.min(320,Math.round(scene.density||180))),rows=Math.max(12,Math.min(240,Math.round(cols/width*height/1.58)));
    const style={ribbon:0,vortex:1,contour:2,ripple:3,wake:4}[scene.fieldStyle]||0;
    const [ink,accent]=this.colors(scene.palette),gl=this.gl;
    if(gl&&this.backend==='webgl2'&&!this.lost){
      if(this.canvas.width!==w||this.canvas.height!==h){this.canvas.width=w;this.canvas.height=h;}
      gl.viewport(0,0,w,h);gl.useProgram(this.program);gl.bindVertexArray(this.vao);
      gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,this.texture);
      gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,this.waveTexture);
      if(wave&&(this.waveOwner!==wave||this.waveVersion!==wave.version)){
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,wave.width,wave.height,0,gl.RGBA,gl.FLOAT,wave.packed);this.waveOwner=wave;this.waveVersion=wave.version;
      }
      const u=this.uniforms;gl.uniform1i(u.uAtlas,0);gl.uniform1i(u.uWave,1);gl.uniform2f(u.uGrid,cols,rows);gl.uniform1f(u.uAspect,width/height);
      gl.uniform1f(u.uTime,Number(t)||0);gl.uniform1f(u.uSeed,scene.seed||17);gl.uniform1f(u.uGlow,Math.max(0,Math.min(1,scene.glow||0)));
      gl.uniform3f(u.uRippleMusic,...rippleMusicInk(scene,audio));
      gl.uniform1i(u.uStyle,style);gl.uniform3fv(u.uInk,ink);gl.uniform3fv(u.uAccent,accent);gl.uniform3f(u.uPointer,pointer?.x??.5,pointer?.y??.5,pointer?.energy||0);gl.uniform4f(u.uAudio,audio?.bass||0,audio?.mid||0,audio?.high||0,audio?.level||0);gl.uniform1i(u.uOriginal,scene.palette==='original'?1:0);gl.drawArrays(gl.TRIANGLES,0,3);
      return this.canvas;
    }
    return this.drawFallback(Number(t)||0,scene,width,height,w,h,cols,style,ink,accent,wave,pointer,audio);
  }
  prepareFallback(w,h,requestedCols,style,aspect,detailedGlyphs=false){
    const cols=Math.min(320,requestedCols),rows=Math.max(12,Math.min(180,Math.round(cols/aspect/1.58)));
    // Rasterize the local atlas once at the actual cell size. Each frame then
    // writes glyph masks into one pixel buffer: no per-cell text or draw calls.
    const cw=clamp(Math.round(w/cols),4,detailedGlyphs?8:6),ch=clamp(Math.round(h/rows),6,detailedGlyphs?12:10);
    const key=[cols,rows,cw,ch,style,aspect].join('|');
    if(this.fallbackGrid?.key===key)return this.fallbackGrid;
    const width=cols*cw,height=rows*ch,canvas=document.createElement('canvas');
    canvas.width=cw*18;canvas.height=ch;const gc=canvas.getContext('2d',{willReadFrequently:true});
    for(let i=0;i<18;i++)gc.drawImage(this.atlas,(i%16)*24,Math.floor(i/16)*40,24,40,i*cw,0,cw,ch);
    const rgba=gc.getImageData(0,0,canvas.width,ch).data,masks=new Float32Array(18*cw*ch);
    for(let glyph=0;glyph<18;glyph++)for(let py=0;py<ch;py++)for(let px=0;px<cw;px++)masks[glyph*cw*ch+py*cw+px]=rgba[(py*canvas.width+glyph*cw+px)*4+3]/255;
    const image=this.fallbackCtx.createImageData(width,height),pixels=new Uint32Array(image.data.buffer);
    const back=new Uint8Array([4,5,6,255]);const background=new Uint32Array(back.buffer)[0];
    const coords=new Float32Array(cols*rows*4),colorRamp=new Float32Array(256*3);
    for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
      let px=((x+.5)/cols*2-1)*aspect,py=1-(y+.5)/rows*2;
      const angle=style===0?-.13:style===1?-.28:style===2?.12:0,c=Math.cos(angle),sn=Math.sin(angle);
      const rx=c*px+sn*py,ry=-sn*px+c*py,index=(y*cols+x)*4;
      coords[index]=rx;coords[index+1]=ry;
      if(style===1){coords[index+2]=Math.hypot(rx,ry*1.62);coords[index+3]=Math.atan2(ry*1.62,rx);}
      else if(style===2){const v=Math.max(0,Math.min(1,(Math.hypot(rx*.65,ry*1.01)-.58)/.57)),cut=Math.max(0,Math.min(1,(rx-ry*.36+1.15)/.53));coords[index+2]=(1-v*v*(3-2*v))*cut*cut*(3-2*cut);}
    }
    this.fallback.width=width;this.fallback.height=height;
    return this.fallbackGrid={key,cols,rows,cw,ch,width,height,masks,image,pixels,background,coords,colorRamp,column:new Float32Array(cols*3*6)};
  }
  drawFallback(t,scene,width,height,w,h,requestedCols,style,ink,accent,wave=null,pointer=null,audio=null){
    const key=[w,h,requestedCols,style,scene.interaction,scene.palette,scene.seed,scene.glow,wave?.version,pointer?.x,pointer?.y,pointer?.energy,audio?.bass,audio?.mid,audio?.high,audio?.level].join('|');
    if(this.fallbackKey===key&&t===this.lastFallback&&this.fallbackWave===wave)return this.fallback;
    this.lastFallback=t;this.fallbackKey=key;this.fallbackWave=wave;
    const grid=this.prepareFallback(w,h,requestedCols,style,width/height);
    const {cols,rows,cw,ch,masks,image,pixels,background,coords,column}=grid;
    pixels.fill(background);
    const data=image.data,phase=t*.19+(scene.seed||17)*.013,glow=Math.max(0,Math.min(1,scene.glow||0));
    const cp=phase*.43,sp=phase*.67,high=audio?.high||0;
    // The ribbon's expensive trigonometry depends mainly on x. A small y shear
    // preserves the twist while letting every row reuse these column profiles.
    if(style===0)for(let x=0;x<cols;x++)for(let k=0;k<3;k++){
      const px=((x+.5)/cols*2-1)*(width/height),xx=px+k*.16,i=(x*3+k)*6;
      column[i]=Math.sin(xx*1.42+phase*.64+k*.53)*.23+Math.sin(xx*2.34-cp+k*1.03)*.12+(k-1)*.09;
      column[i+1]=1/(.13+.115*(.5+.5*Math.cos(xx*2.12+phase*.55+k*1.2)));
      const ev=Math.max(0,Math.min(1,(1.68-Math.abs(xx))/.66));column[i+2]=ev*ev*(3-2*ev);
      column[i+3]=xx*8-phase*.65+k;
      column[i+4]=Math.max(0,Math.min(1,(xx+.7)/1.65));
      const facing=Math.sin(xx*1.3+phase+k);column[i+5]=.7+.3*facing*facing;
    }
    const blendInk=[(accent[0]-ink[0])*255,(accent[1]-ink[1])*255,(accent[2]-ink[2])*255],baseInk=[ink[0]*255,ink[1]*255,ink[2]*255];
    const [bassInk,midInk,trebleInk]=rippleMusicInk(scene,audio);
    const glyphPixels=cw*ch,sample=new Float32Array(4),pointerEnergy=pointer?.energy||0;
    const angle=style===0?-.13:style===1?-.28:.12,pc=Math.cos(angle),ps=Math.sin(angle);
    const pointX=((pointer?.x??.5)*2-1)*width/height,pointY=1-(pointer?.y??.5)*2,centerX=pc*pointX+ps*pointY,centerY=-ps*pointX+pc*pointY;
    for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
      const ci=(y*cols+x)*4;let px=coords[ci],py=coords[ci+1],lum=0,a=0,tangent=0;
      if(pointerEnergy>.001&&style<3){
        const dx=px-centerX,dy=py-centerY,radius2=dx*dx+dy*dy;
        const influence=Math.exp(-radius2*1.85)*pointerEnergy;
        if(style===0) py-=influence*(.42+.62*dx);
        else if(style===1){
          const turn=influence*1.85,cos=Math.cos(turn),sin=Math.sin(turn);
          px+=cos*dx-sin*dy-dx;py+=sin*dx+cos*dy-dy;
        }else{
          const lens=influence*(.86+.22*Math.cos(radius2*12));
          px-=dx*lens;py-=dy*lens;
        }
      }
      if(style<3&&audio){py+=Math.sin(px*2+phase*.3)*audio.mid*.19;px*=1-audio.bass*.105;py*=1-audio.bass*.105;}
      if(style>=3&&wave){
        wave.sample((x+.5)/cols,(y+.5)/rows,sample);
        const slope=Math.hypot(sample[2],sample[3]),facing=sample[2]*.78-sample[3]*.62;
        lum=clamp(Math.abs(facing)*5.4+slope*2.5+Math.abs(sample[1])*1.7+Math.abs(sample[0])*.1,0,1);
        lum+=.14*Math.sqrt(lum)*(1-lum);
        a=smoothstep((facing-.025)/.085)*smoothstep((slope-.02)/.1);tangent=(sample[2]-sample[3])/(slope+.00001);
      }else if(style===0){
        const sampleY=py;
        for(let k=0;k<3;k++){
          const i=(x*3+k)*6,v=(sampleY-column[i])*column[i+1];
          if(Math.abs(v)>=1||column[i+2]<=0)continue;
          const normal=Math.sqrt(1-v*v),edge=Math.min(1,(1-Math.abs(v))*12),spec=Math.max(0,normal*.47-v*.88),sq=spec*spec,six=sq*sq*sq;
          const facing=Math.max(0,normal*.76+v*.48);
          const shade=(.16+.72*facing*Math.sqrt(facing)+six*six*.48)*(.74+.26*(.5+.5*Math.sin(v*(22+high*11)+column[i+3])))*edge*column[i+2]*column[i+5];
          if(shade>lum){lum=shade;a=column[i+4]*(.25+.6*(1-normal));}
        }
      }else if(style===1){
        const displaced=pointerEnergy>.001||(audio?.level||0)>.001,r=displaced?Math.hypot(px,py*1.62):coords[ci+2],ang=displaced?Math.atan2(py*1.62,px):coords[ci+3],rr=r+.045*Math.sin(ang*3+sp)+.021*Math.sin(ang*7-phase*.41);
        if(rr>.31&&rr<1.13){
          const inEdge=Math.max(0,Math.min(1,(rr-.31)/.12)),outEdge=Math.max(0,Math.min(1,(1.13-rr)/.22)),body=inEdge*inEdge*(3-2*inEdge)*outEdge*outEdge*(3-2*outEdge);
          const thread=.5+.5*Math.sin(rr*(43+high*13)+ang*2-phase*1.35+Math.sin(ang*3+phase)*1.6),facing=.5+.5*Math.sin(ang-.4),ring=(rr-.405)*17;
          lum=body*(.09+thread*thread*.65+Math.exp(-ring*ring)*.29)*(.48+.52*facing*facing);
          const ac=Math.max(0,Math.min(1,(px+.3)/1.2));a=ac*ac*(3-2*ac)*.78;
        }
        const arc=(rr-1.27)*60;lum+=Math.exp(-arc*arc)*(.5+.5*Math.sin(ang*2-phase*.2))*.18;
      }else{
        const shape=coords[ci+2];if(shape<.025)continue;
        const drift=Math.sin(px*1.8+cp)*.24+Math.cos(py*2.1-phase*.31)*.13;
        const z=Math.sin(px*2.2+drift+phase*.32)+Math.cos(py*2.75+drift*2-phase*.24)+.38*Math.sin(px*4.3-py*2.6+phase*.17)+.17*Math.cos(py*6.1+px*2.3-phase*.21);
        const band=.5+.5*Math.cos(z*(13+high*6)),band2=band*band;
        lum=(band2*band2*band*.64+(.5+.5*Math.sin(z*2.2-.6))*.12)*shape;
        const ac=Math.max(0,Math.min(1,(z+.4)/1.3));a=ac*ac*(3-2*ac)*.55;
      }
      if(audio){lum=clamp(lum*(1+audio.bass*.25+audio.high*.18),0,1);a=clamp(a+audio.high*.22+audio.level*.12,0,1);}
      if(lum<.018)continue;
      // Interpolate masks and intensity instead of jumping between characters.
      const level=Math.min(12,Math.max(0,Math.pow(lum,.7)*13.2)),low=Math.floor(level),next=Math.min(12,low+1),frac=level-low;
      const b=Math.max(0,Math.min(1,(frac-.23)/.54)),blend=b*b*(3-2*b),strength=Math.min(1.55,Math.pow(lum,.45)*1.55)*(1+glow*.04);
      let red=(baseInk[0]+blendInk[0]*a)*strength,green=(baseInk[1]+blendInk[1]*a)*strength,blue=(baseInk[2]+blendInk[2]*a)*strength;
      if(style>=3&&scene.palette==='original'){
        const light=smoothstep((lum-.07)/.53),warm=a*.86;
        red=((.32+(.93-.32)*light)*(1-warm)+warm)*255*strength;
        green=((.54+(.95-.54)*light)*(1-warm)+.4*warm)*255*strength;
        blue=((.79+(.88-.79)*light)*(1-warm)+.28*warm)*255*strength;
      }
      if(bassInk+midInk+trebleInk>0){
        const ridge=smoothstep((lum-.035)/.295),front=clamp(.5+.5*tangent,0,1);
        const copper=ridge*bassInk*(.78+.2*front),cyan=ridge*trebleInk*(.94-.63*bassInk*front);
        const violet=ridge*midInk*.9,under=(1-violet)*(1-cyan);
        const base=(1-copper)*under,warm=copper*under,purple=violet*(1-cyan),gain=255*strength;
        red=red*base+gain*(warm+.65*purple+.055*cyan);
        green=green*base+gain*(.29*warm+.22*purple+.78*cyan);
        blue=blue*base+gain*(.085*warm+purple+cyan);
      }
      const contour=style>=3?(1-smoothstep((lum-.12)/.43))*.38:0,edge=(tangent>.35?14:tangent<-.35?15:17)*glyphPixels;
      const m1=low*glyphPixels,m2=next*glyphPixels,start=(y*ch*grid.width+x*cw)*4;
      for(let gy=0;gy<ch;gy++){
        let dst=start+gy*grid.width*4,mask=gy*cw;
        for(let gx=0;gx<cw;gx++,dst+=4,mask++){
          const alpha=(masks[m1+mask]*(1-blend)+masks[m2+mask]*blend)*(1-contour)+masks[edge+mask]*contour;
          if(alpha<.005)continue;
          data[dst]=4+red*alpha;data[dst+1]=5+green*alpha;data[dst+2]=6+blue*alpha;
        }
      }
    }
    this.fallbackCtx.putImageData(image,0,0);return this.fallback;
  }
  drawSculpture(t,scene,width,height,dpr,sculpture,pointer=null,audio=null,detailedGlyphs=false){
    const dither=scene.renderMode==='dither',aspect=width/height;
    const requested=Math.min(320,Math.round(scene.density||180),dither?Math.max(40,180*aspect):320);
    const grid=this.prepareFallback(Math.min(2048,width*dpr),Math.min(1536,height*dpr),requested,5,aspect/(dither?1.58:1),detailedGlyphs&&!dither);
    const {cols,rows,cw,ch,masks,image,pixels,background}=grid,data=image.data,glyphPixels=cw*ch;
    sculpture.draw(scene.fieldStyle,cols,rows,aspect,t,scene,pointer,audio);pixels.fill(background);
    // The shared compositor is just a scratch canvas; it never owns scene state.
    this.fallbackKey=null;
    const [ink,accent]=this.colors(scene.palette),palette=dither?ditherPalette(scene.palette):null;
    for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
      const cell=y*cols+x;if(!sculpture.depth[cell])continue;
      const lum=sculpture.light[cell],tint=sculpture.accent[cell],start=(y*ch*grid.width+x*cw)*4;
      if(dither){
        const color=palette[ditherQuantize(lum,x,y,palette.length)];
        for(let gy=0;gy<ch;gy++)for(let gx=0;gx<cw;gx++){
          const dst=start+(gy*grid.width+gx)*4;data[dst]=color[0];data[dst+1]=color[1];data[dst+2]=color[2];
        }
        continue;
      }
      const level=clamp(Math.pow(lum,.78)*12,0,12),low=Math.floor(level),next=Math.min(12,low+1),blend=smoothstep((level-low-.16)/.68);
      const strength=Math.min(1.32,.46+Math.sqrt(lum)*.98)*(1+clamp(scene.glow||0,0,1)*.08),a=low*glyphPixels,b=next*glyphPixels;
      const red=(ink[0]+(accent[0]-ink[0])*tint)*255*strength,green=(ink[1]+(accent[1]-ink[1])*tint)*255*strength,blue=(ink[2]+(accent[2]-ink[2])*tint)*255*strength;
      for(let gy=0;gy<ch;gy++)for(let gx=0;gx<cw;gx++){
        const mask=gy*cw+gx,alpha=masks[a+mask]*(1-blend)+masks[b+mask]*blend;
        if(alpha<.005)continue;
        const dst=start+(gy*grid.width+gx)*4;data[dst]=4+red*alpha;data[dst+1]=5+green*alpha;data[dst+2]=6+blue*alpha;
      }
    }
    this.fallbackCtx.putImageData(image,0,0);return this.fallback;
  }
  release(){
    const gl=this.gl;if(!gl)return;
    if(this.texture)gl.deleteTexture(this.texture);if(this.waveTexture)gl.deleteTexture(this.waveTexture);if(this.program)gl.deleteProgram(this.program);if(this.vao)gl.deleteVertexArray(this.vao);
    this.texture=null;this.waveTexture=null;this.waveOwner=null;this.program=null;this.vao=null;
  }
  dispose(){
    this.dead=true;this.fallbackGrid=null;this.canvas.removeEventListener('webglcontextlost',this.onLost);this.canvas.removeEventListener('webglcontextrestored',this.onRestored);this.release();
    this.gl?.getExtension('WEBGL_lose_context')?.loseContext();this.canvas.width=this.canvas.height=this.fallback.width=this.fallback.height=1;
  }
}


// Original ordered-dither treatment. A fixed screen-space threshold keeps the
// pixels still between frames; palette changes, rather than noise, carry tone.
const DITHER_BAYER_4 = Object.freeze([0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5]);
const DITHER_PALETTES = Object.freeze(Object.fromEntries(Object.entries({
  grayscale: [[7,7,7],[56,56,56],[141,141,141],[237,237,237]],
  mono: [[5,7,9],[48,59,64],[125,148,153],[228,241,235]],
  ice: [[5,12,21],[24,57,78],[72,126,161],[205,234,245]],
  amber: [[17,10,8],[80,43,27],[170,104,53],[255,224,165]],
  mint: [[5,16,14],[25,63,48],[91,148,102],[208,239,178]],
  miami: [[9,8,24],[57,30,80],[157,79,150],[174,238,225]],
}).map(([name,colors]) => [name,Object.freeze(colors.map(color => Object.freeze(color)))])));
const DITHER_ACCENT = Object.freeze([255,77,48]);
// The film crop always has opaque paper. Each fixed four-ink palette has
// three decision boundaries for every cell of the repeating Bayer tile.
const FILM_DITHER_INKS=new Map(Object.entries(DITHER_PALETTES).map(([name,colors])=>{
  const luma=colors.map(([r,g,b])=>299*r+587*g+114*b);
  const limits=new Float64Array(48);
  for(let cell=0;cell<16;cell++){
    const mix=(DITHER_BAYER_4[cell]+.5)/16;
    for(let i=0;i<3;i++)limits[i*16+cell]=luma[i]+mix*(luma[i+1]-luma[i]);
  }
  // Build from RGBA bytes so packed writes use the platform's byte order.
  const rgba=new Uint8Array([...colors,DITHER_ACCENT].flatMap(color=>[...color,255]));
  return [name,{limits,inks:new Uint32Array(rgba.buffer)}];
}));
function ditherOpaqueFilm(pixels,width,height,palette,preserveAccent) {
  const {limits,inks}=palette,words=new Uint32Array(pixels.buffer,pixels.byteOffset,width*height);
  for(let y=0,i=0;y<height;y++){
    const row=(y&3)*4;
    for(let x=0;x<width;x++,i++){
      const byte=i*4,r=pixels[byte],g=pixels[byte+1],b=pixels[byte+2];
      if(preserveAccent && warmAccent(r,g,b)){words[i]=inks[4];continue;}
      const luma=299*r+587*g+114*b,cell=row+(x&3);
      const ink=luma>limits[16+cell]?(luma>limits[32+cell]?3:2):(luma>limits[cell]?1:0);
      words[i]=inks[ink];
    }
  }
}
// Each Braille cell uses two columns of four samples. Five-row bands keep
// WebKit's clips rectangular while the train moves across a few rows of ink.
function changedBrailleBands(current,previous,cols,rows) {
  if(!previous || previous.length!==current.length)return null;
  const bandHeight=5, width=cols*2, bands=[];
  for(let top=0;top<rows;top+=bandHeight)bands.push([cols,top,0,Math.min(rows,top+bandHeight)]);
  for(let y=0;y<rows;y++){
    let left=width,right=0;
    for(let dy=0;dy<4;dy++){
      const offset=(y*4+dy)*width;
      let lo=0,hi=width;
      while(lo<left && current[offset+lo]===previous[offset+lo])lo++;
      while(hi>right && current[offset+hi-1]===previous[offset+hi-1])hi--;
      left=Math.min(left,lo);right=Math.max(right,hi);
    }
    if(right<=left)continue;
    // Raster ink can extend past its nominal cell. Invalidate its neighbors.
    const first=Math.floor(Math.max(0,y-1)/bandHeight),last=Math.floor(Math.min(rows-1,y+1)/bandHeight);
    for(let i=first;i<=last;i++){
      bands[i][0]=Math.min(bands[i][0],Math.max(0,(left>>1)-1));
      bands[i][2]=Math.max(bands[i][2],Math.min(cols,((right+1)>>1)+1));
    }
  }
  const changed=bands.filter(([left,,right])=>left<right);
  const area=changed.reduce((sum,[left,top,right,bottom])=>sum+(right-left)*(bottom-top),0);
  return area<cols*rows*.85 ? changed : null;
}
function ditherThreshold(x,y) {
  return (DITHER_BAYER_4[((y & 3) << 2) | (x & 3)] + .5) / 16;
}
function ditherQuantize(luminance,x,y,toneCount=4) {
  const count=Number.isFinite(toneCount)?Math.max(2,Math.min(16,Math.floor(toneCount))):4;
  const value=Number.isFinite(luminance)?Math.max(0,Math.min(1,luminance)):0;
  const scaled=value*(count-1),low=Math.floor(scaled);
  return Math.min(count-1,low+(scaled-low>ditherThreshold(x,y)?1:0));
}
function ditherPalette(name,pixels) {
  if(name!=='original'||!pixels?.length)return DITHER_PALETTES[name]||DITHER_PALETTES.mono;
  // Four luminance bands retain the photograph's own hue family. Sample at most
  // 16K pixels when making a cached plate; a huge photo does not increase work.
  const sums=new Float64Array(16),stride=Math.max(1,Math.ceil(pixels.length/4/16384));
  for(let i=0;i<pixels.length;i+=stride*4){
    const alpha=pixels[i+3]/255;if(alpha<=.01)continue;
    const r=pixels[i],g=pixels[i+1],b=pixels[i+2];
    if(r>105&&r>g*1.32&&r>b*1.48&&r-Math.min(g,b)>55)continue;
    const group=Math.min(3,Math.floor((r*.299+g*.587+b*.114)/64)),j=group*4;
    sums[j]+=r*alpha;sums[j+1]+=g*alpha;sums[j+2]+=b*alpha;sums[j+3]+=alpha;
  }
  return [0,1,2,3].map(group=>{
    const j=group*4,weight=sums[j+3];
    return weight?[Math.round(sums[j]/weight),Math.round(sums[j+1]/weight),Math.round(sums[j+2]/weight)]:[group*85,group*85,group*85];
  }).sort((a,b)=>(a[0]-b[0])*.299+(a[1]-b[1])*.587+(a[2]-b[2])*.114);
}
function ditherPixels(source,width,height,output,paletteName='mono',preserveAccent=true) {
  const count=width*height;
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||count>1048576
    ||!source||source.length<count*4||!output||output.length<count*4){
    throw new RangeError('Dither requires matching buffers of at most 1,048,576 pixels.');
  }
  // A 216-color RGB screen keeps equally bright greens, blues and skin tones distinct.
  if(paletteName==='original' && !preserveAccent){
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=(y*width+x)*4,threshold=ditherThreshold(x,y)*51;
      for(let k=0;k<3;k++){
        const value=source[i+k],dark=value-value%51;
        output[i+k]=dark+(value-dark>threshold?51:0);
      }
      output[i+3]=source[i+3];
    }
    return output;
  }
  const palette=Array.isArray(paletteName)?paletteName:ditherPalette(paletteName,source);
  if(palette.length<2||palette.length>16||palette.some(color=>!Array.isArray(color)||color.length!==3||color.some(value=>!Number.isFinite(value)||value<0||value>255))){
    throw new RangeError('Dither requires 2–16 RGB palette colors.');
  }
  // Use each actual palette tone, not equally spaced indices: a dark middle
  // color should not incorrectly represent a much brighter source sample.
  const tones=palette.map(color=>(color[0]*.299+color[1]*.587+color[2]*.114)/255);
  for(let i=1;i<tones.length;i++)if(tones[i]<tones[i-1])throw new RangeError('Dither palette colors must run dark to light.');
  let offset=0;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++,offset+=4){
    const r=source[offset],g=source[offset+1],b=source[offset+2],alpha=source[offset+3];
    let color;
    if(alpha===0)color=palette[0];
    else if(preserveAccent&&r>105&&r>g*1.32&&r>b*1.48&&r-Math.min(g,b)>55)color=DITHER_ACCENT;
    else{
      const luminance=(r*.299+g*.587+b*.114)/255;
      let index=0;
      while(index<tones.length-1&&luminance>tones[index+1])index++;
      if(index<tones.length-1){
        const range=tones[index+1]-tones[index];
        const amount=range>0?Math.max(0,Math.min(1,(luminance-tones[index])/range)):0;
        if(amount>ditherThreshold(x,y))index++;
      }
      color=palette[index];
    }
    output[offset]=color[0];output[offset+1]=color[1];output[offset+2]=color[2];output[offset+3]=alpha;
  }
  return output;
}

function loadImageElement(source) {
  return new Promise(resolve => {
    const image=new Image();image.onload=()=>resolve(image);image.onerror=()=>resolve(null);image.src=source;
  });
}

// Keep this metadata check in the standalone renderer so exported HTML uses
// the same limits as the studio and the native ImageIO player.
function pngSize(bytes) {
  if (bytes.byteLength < 33 || bytes.getUint32(0) !== 0x89504e47
      || bytes.getUint32(4) !== 0x0d0a1a0a || bytes.getUint32(8) !== 13
      || bytes.getUint32(12) !== 0x49484452) return null;
  return [bytes.getUint32(16), bytes.getUint32(20)];
}

function jpegSize(bytes) {
  if (bytes.byteLength < 2 || bytes.getUint16(0) !== 0xffd8) return null;
  let offset = 2;
  while (offset < bytes.byteLength) {
    if (bytes.getUint8(offset++) !== 0xff) return null;
    while (offset < bytes.byteLength && bytes.getUint8(offset) === 0xff) offset++;
    if (offset >= bytes.byteLength) return null;
    const marker = bytes.getUint8(offset++);
    if (marker === 0xd9 || marker === 0xda || offset + 2 > bytes.byteLength) return null;
    const size = bytes.getUint16(offset);
    if (size < 2 || offset + size > bytes.byteLength) return null;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (size < 8) return null;
      return [bytes.getUint16(offset + 5), bytes.getUint16(offset + 3)];
    }
    offset += size;
  }
  return null;
}

function webpSize(bytes) {
  if (bytes.byteLength < 20 || bytes.getUint32(0) !== 0x52494646 || bytes.getUint32(8) !== 0x57454250) return null;
  const end = bytes.getUint32(4, true) + 8;
  if (end > bytes.byteLength) return null;
  let canvas = null;
  for (let chunk = 12; chunk + 8 <= end;) {
    const tag = bytes.getUint32(chunk);
    const size = bytes.getUint32(chunk + 4, true);
    const data = chunk + 8;
    chunk = data + size + (size & 1);
    if (chunk > end) return null;

    let frame = null;
    if (tag === 0x56503858) { // VP8X
      if (data !== 20 || size !== 10) return null;
      const width = bytes.getUint32(data + 4, true) & 0xffffff;
      const height = bytes.getUint8(data + 7) | (bytes.getUint16(data + 8, true) << 8);
      canvas = [width + 1, height + 1];
    } else if (tag === 0x56503820 && size >= 10 && bytes.getUint8(data + 3) === 0x9d
        && bytes.getUint16(data + 4) === 0x012a) { // VP8
      frame = [bytes.getUint16(data + 6, true) & 0x3fff, bytes.getUint16(data + 8, true) & 0x3fff];
    } else if (tag === 0x5650384c && size >= 5 && bytes.getUint8(data) === 0x2f) { // VP8L
      const packed = bytes.getUint32(data + 1, true);
      frame = [(packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1];
    }
    if (frame) return !canvas || frame.every((value, axis) => value === canvas[axis]) ? frame : null;
  }
  // Animated WebP uses the declared canvas for compositing.
  return canvas;
}

const photoSizes = new Map([['image/png', pngSize], ['image/jpeg', jpegSize], ['image/webp', webpSize]]);

function checkPhotoBytes(data, type, original) {
  const read = photoSizes.get(type);
  const dimensions = read?.(new DataView(data.buffer, data.byteOffset, data.byteLength));
  if (!dimensions || !dimensions.every(Boolean)) throw Error('The artwork could not load. Its image header is invalid.');
  const [width, height] = dimensions;
  const edge = original ? 16384 : 8192;
  const megapixels = original ? 64 : 25;
  if (width > edge || height > edge || width * height > megapixels * 1_000_000) {
    throw Error(`Choose artwork up to ${megapixels} megapixels and ${edge} pixels on each edge.`);
  }
  return dimensions;
}

function checkedPhotoData(source, original = false) {
  const header = /^data:(image\/(?:png|jpeg|webp));base64,/.exec(source);
  if (!header) throw Error('The artwork must be PNG, JPEG, or WebP.');
  const type = header[1];
  const encoded = source.slice(header[0].length);
  let bytes;
  try {
    if (typeof Uint8Array.fromBase64 === 'function') {
      bytes = Uint8Array.fromBase64(encoded);
    } else {
      const binary = atob(encoded);
      bytes = new Uint8Array(binary.length);
      for (let offset = 0; offset < bytes.length; offset++) bytes[offset] = binary.charCodeAt(offset);
    }
  } catch {
    throw Error('The artwork could not load. Its image data is invalid.');
  }
  checkPhotoBytes(bytes, type, original);
  return { bytes, type };
}

async function decodeScenePhoto(source, preferBitmap) {
  const { bytes, type } = checkedPhotoData(source);
  if (preferBitmap && typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(new Blob([bytes], { type }));
    } catch { /* Retain the WebKit image decoder fallback. */ }
  }
  return loadImageElement(source);
}

// A preview and its variants can read the same bitmap. Close it once there
// are no visible readers, including when decoding finishes after disposal.
const managedPhotos=new Map();
// Main preview, hover, motion dialog, and export can coexist. Only their foremost
// animated landscape owns a media decoder; independent wallpaper windows have their own document.
const landscapePlayers=[];
function isFilmLandscape(scene) {
  return scene?.kind==='image' && Object.hasOwn(FILM_PERIODS, scene.artMotion);
}

// Work in the original photo's color space so selecting a monochrome print
// does not discard the distinction between foliage, sky and skin.
function greenery(r,g,b) {
  return smoothstep((g-r-2)/24)*smoothstep((g-b-6)/23)*smoothstep((g-18)/32);
}
function hasVegetationWind(scene) {
  return scene?.kind==='image' && (scene.vegetationWind==='ambient'||scene.vegetationWind==='pointer');
}
function hasPhotoNature(scene) {
  return hasVegetationWind(scene) || (scene?.kind==='image'&&scene.butterflyPass===true);
}
const WIND_PERIOD=8,BUTTERFLY_PERIOD=24;
const WIND_FLOW_W=56,WIND_FLOW_H=32;

// Wind stress propagates across the grass before each tuft settles under its own
// weight. The second, weaker rebound is phase-shifted from the first bending gust.
function windFlow(x,y,seconds,pointer,aspect) {
  const phase=positiveMod(seconds/WIND_PERIOD-x*.16-y*.025,1);
  const pulse=(center,width)=>Math.exp(-(((phase-center)/width)**2));
  const gust=pulse(.34,.13),rebound=pulse(.55,.095),after=pulse(.71,.075);
  const ripples=Math.sin(phase*4*Math.PI-8*x+3*y);
  let push=.09*Math.sin(phase*Math.PI*2+3*y)+.95*gust-.31*rebound+.095*after;
  let tremor=(.09+.4*gust+.24*rebound)*Math.sin(phase*12*Math.PI-24*x+5*y)
    +.13*ripples*gust;
  if(pointer?.energy>.005){
    const dx=(x-pointer.x)*aspect,dy=y-pointer.y;
    const wake=Math.exp(-45*dx*dx-70*dy*dy)*pointer.energy;
    push+=1.85*(pointer.windDirection??1)*wake;
    tremor+=.36*wake*Math.sin(phase*10*Math.PI+12*x);
  }
  return [push,tremor];
}
function makeWindFlow(seconds,pointer,aspect,data) {
  for(let y=0;y<WIND_FLOW_H;y++)for(let x=0;x<WIND_FLOW_W;x++){
    const i=4*(y*WIND_FLOW_W+x);
    const [push,flutter]=windFlow((x+.5)/WIND_FLOW_W,(y+.5)/WIND_FLOW_H,seconds,pointer,aspect);
    data[i]=Math.round(clamp(128+push*45,0,255));
    data[i+1]=Math.round(clamp(128+flutter*100,0,255));
  }
}

// A shared formula in the fragment program and software fallback samples the ink
// at a continuously displaced UV. There are no texture tiles or moving seams.
const VEGETATION_VERTEX=`#version 300 es
out vec2 localUV;
void main(){
  vec2 p=vec2((gl_VertexID<<1)&2, gl_VertexID&2);
  localUV=vec2(p.x,1.-p.y);
  gl_Position=vec4(p*2.-1.,0.,1.);
}`;
const VEGETATION_FRAGMENT=`#version 300 es
precision highp float;
in vec2 localUV;
out vec4 color;
uniform sampler2D plate, mask, flow;
uniform vec4 crop;
uniform vec2 amplitude,grid;
uniform vec3 inks[4];
uniform int dither,accent,originalRGB;
vec3 printDither(vec3 rgb,vec2 uv){
  if(accent!=0&&rgb.r>105./255.&&rgb.r>rgb.g*1.32&&rgb.r>rgb.b*1.48&&rgb.r-min(rgb.g,rgb.b)>55./255.)return vec3(1.,77./255.,48./255.);
  const int bayer[16]=int[16](0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5);
  ivec2 cell=ivec2(floor(uv*grid));
  float threshold=(float(bayer[(cell.y&3)*4+(cell.x&3)])+.5)/16.;
  if(originalRGB!=0){
    vec3 levels=rgb*5.;
    return min(floor(levels)+vec3(greaterThan(fract(levels),vec3(threshold))),vec3(5.))/5.;
  }
  vec3 lum=vec3(.299,.587,.114);
  float value=dot(rgb,lum);
  for(int i=0;i<3;i++){
    float lo=dot(inks[i],lum),hi=dot(inks[i+1],lum);
    if(value<=hi)return (value-lo)>threshold*(hi-lo)?inks[i+1]:inks[i];
  }
  return inks[3];
}
void main(){
  vec2 uv=crop.xy+localUV*crop.zw;
  vec3 plant=texture(mask,uv).rgb;
  vec2 force=(texture(flow,uv).rg*255.-128.)/vec2(45.,100.);
  float flex=plant.r;
  float bend=flex*(force.x+force.y*(.13+.42*plant.g));
  float down=flex*(.11*force.x*force.x+.07*force.y*(plant.b-.5));
  vec4 pixel=texture(plate,clamp(uv-amplitude*vec2(bend,down),0.,1.));
  color=dither!=0?vec4(printDither(pixel.rgb,uv),1.):pixel;
}`;
class WindProjector {
  constructor() {
    this.canvas=document.createElement('canvas');
    try{
      const gl=this.gl=this.canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,stencil:false,powerPreference:'low-power'});
      if(!gl)return;
      const program=gl.createProgram(),shaders=[];
      try{
        for(const [type,src] of [[gl.VERTEX_SHADER,VEGETATION_VERTEX],[gl.FRAGMENT_SHADER,VEGETATION_FRAGMENT]]){
          const shader=gl.createShader(type);shaders.push(shader);gl.shaderSource(shader,src);gl.compileShader(shader);
          if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error('Foliage shader is unavailable');
          gl.attachShader(program,shader);
        }
        gl.linkProgram(program);
        if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error('Foliage program is unavailable');
      }finally{for(const shader of shaders)gl.deleteShader(shader);}
      this.program=program;gl.useProgram(program);this.textures=[];
      for(const [i,name] of ['plate','mask','flow'].entries()){
        const texture=gl.createTexture();this.textures.push(texture);
        gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,texture);
        for(const axis of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,axis,gl.CLAMP_TO_EDGE);
        for(const f of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,f,gl.LINEAR);
        gl.uniform1i(gl.getUniformLocation(program,name),i);
      }
      this.crop=gl.getUniformLocation(program,'crop');this.amplitude=gl.getUniformLocation(program,'amplitude');
      this.dither=gl.getUniformLocation(program,'dither');this.grid=gl.getUniformLocation(program,'grid');
      this.originalRGB=gl.getUniformLocation(program,'originalRGB');this.inks=gl.getUniformLocation(program,'inks[0]');this.accent=gl.getUniformLocation(program,'accent');
      this.limit=gl.getParameter(gl.MAX_TEXTURE_SIZE);
    }catch{this.dispose();}
  }
  draw(context,patch,width,height){
    const gl=this.gl;
    if(!this.program||gl.isContextLost()||Math.max(patch.plate.width,patch.plate.height)>this.limit)return false;
    const src=patch.print?.photo||patch.plate,pw=src.width,ph=src.height;
    const left=Math.floor(patch.bounds[0]*pw)/pw,top=Math.floor(patch.bounds[1]*ph)/ph;
    const sw=Math.ceil(patch.bounds[2]*pw)/pw-left,sh=Math.ceil(patch.bounds[3]*ph)/ph-top;
    const ow=Math.max(1,Math.round(pw*sw)),oh=Math.max(1,Math.round(ph*sh));
    if(this.canvas.width!==ow||this.canvas.height!==oh){this.canvas.width=ow;this.canvas.height=oh;}
    gl.useProgram(this.program);gl.viewport(0,0,ow,oh);
    if(this.source!==patch){
      const mask=patch.mask;
      gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,this.textures[0]);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,src);
      gl.uniform1i(this.dither,patch.print?1:0);gl.uniform2f(this.grid,pw,ph);
      if(patch.print){gl.uniform3fv(this.inks,patch.print.uniform);gl.uniform1i(this.accent,patch.print.accent?1:0);gl.uniform1i(this.originalRGB,patch.print.originalRGB?1:0);}
      gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,this.textures[1]);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,mask.w,mask.h,0,gl.RGBA,gl.UNSIGNED_BYTE,mask.bytes);
      gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,this.textures[2]);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,WIND_FLOW_W,WIND_FLOW_H,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
      this.source=patch;
    }
    gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,this.textures[2]);
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,WIND_FLOW_W,WIND_FLOW_H,gl.RGBA,gl.UNSIGNED_BYTE,patch.flow);
    const reach=Math.min(width,height)*.022;
    gl.uniform4f(this.crop,left,top,sw,sh);gl.uniform2f(this.amplitude,reach/width,reach/height);
    gl.drawArrays(gl.TRIANGLES,0,3);
    context.drawImage(this.canvas,left*width,top*height,sw*width,sh*height);return true;
  }
  dispose(){
    const gl=this.gl;
    if(gl){for(const tex of this.textures||[])gl.deleteTexture(tex);if(this.program)gl.deleteProgram(this.program);
      gl.getExtension('WEBGL_lose_context')?.loseContext();}
    this.program=null;this.gl=null;this.source=null;
  }
}

class VegetationWind {
  constructor(renderer,image,plate) {
    const scale=Math.min(1,480/Math.max(renderer.width,renderer.height));
    const sample=document.createElement('canvas'),w=sample.width=Math.max(1,Math.round(renderer.width*scale)),h=sample.height=Math.max(1,Math.round(renderer.height*scale));
    const ctx=sample.getContext('2d',{willReadFrequently:true});renderer.imageCrop(ctx,image,w,h);
    const pixels=ctx.getImageData(0,0,w,h).data,coverage=new Float32Array(w*h),flex=new Float32Array(w*h);
    let left=w,top=h,right=-1,bottom=-1;this.horizon=new Float32Array(32);this.sky=new Uint8Array(32*3);
    for(let i=0;i<w*h;i++){
      const p=i*4,g=greenery(pixels[p],pixels[p+1],pixels[p+2]);coverage[i]=g;
      if(g>.09){const x=i%w,y=Math.floor(i/w);left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}
    }
    // Find the line of the garden/canopy and other foreground features. Positive
    // sky headroom lets the insect fly over whichever subject a user uploads.
    for(let i=0;i<this.horizon.length;i++){
      const col=Math.min(w-1,Math.floor((i+.5)*w/this.horizon.length));
      const anchor=4*(Math.floor(h*.14)*w+col);
      const skyR=pixels[anchor]-pixels[anchor+1],skyB=pixels[anchor+2]-pixels[anchor+1];
      let streak=0,level=.72;
      for(let y=Math.floor(h*.22);y<h*.91;y++){
        const index=y*w+col,k=index*4;
        const chroma=Math.abs(pixels[k]-pixels[k+1]-skyR)+Math.abs(pixels[k+2]-pixels[k+1]-skyB);
        streak=(coverage[index]>.16||chroma>55)?streak+1:0;
        if(streak>=3){level=(y-2)/h;break;}
      }
      this.horizon[i]=clamp(level,.25,.85);
      const surroundings=4*(Math.max(0,Math.floor((this.horizon[i]-.07)*h))*w+col);
      this.sky.set(pixels.subarray(surroundings,surroundings+3),i*3);
    }
    if(right<=left||bottom<=top)return;
    // At each stem the pixels near the tip bend furthest. Small highlights or
    // holes inside a leafy clump do not create artificial horizontal anchors.
    const gap=Math.max(2,Math.round(h*.013));
    for(let x=0;x<w;x++){
      let start=-1,last=-1;
      for(let y=0;y<=h+gap;y++){
        if(y<h&&coverage[y*w+x]>.12){if(start<0)start=y;last=y;continue;}
        if(start<0||y-last<=gap)continue;
        const length=Math.max(gap*2,last-start);
        for(let row=start;row<=last;row++){
          const i=row*w+x,tip=clamp((last-row)/length,0,1);
          flex[i]=coverage[i]*(.035+.965*tip*tip);
        }
        start=last=-1;
      }
    }
    // A leaning blade crosses several columns. Its green tip can appear as a
    // tiny, detached run in any single column even though it joins the turf
    // below. Use a local crown and root line across neighboring shoots.
    const bands=Math.max(1,Math.ceil(w/18)),roots=new Float32Array(bands),crowns=new Float32Array(bands);
    for(let band=0;band<bands;band++){
      const histogram=new Float32Array(h);let total=0;
      const middle=(band+.5)*w/bands,spread=Math.max(5,w*.04);
      for(let x=Math.max(0,Math.floor(middle-spread));x<Math.min(w,middle+spread);x++){
        for(let y=top;y<=bottom;y++){const green=coverage[y*w+x];histogram[y]+=green;total+=green;}
      }
      let acc=0;
      for(let y=top;y<=bottom;y++){
        acc+=histogram[y];
        if(acc<total*.014)crowns[band]=y;
        if(acc<total*.975)roots[band]=y;
      }
    }
    for(let x=left;x<=right;x++){
      const bx=clamp((x+.5)*bands/w-.5,0,bands-1),a=Math.floor(bx),b=Math.min(bands-1,a+1),part=bx-a;
      const crown=crowns[a]*(1-part)+crowns[b]*part,root=roots[a]*(1-part)+roots[b]*part;
      if(root-crown<h*.035)continue;
      for(let y=Math.max(top,Math.floor(crown-.16*h));y<Math.min(bottom+1,root);y++){
        const k=y*w+x,lever=clamp((root-y)/(root-crown),0,1);
        flex[k]=Math.max(flex[k],coverage[k]*.94*lever**1.5);
      }
    }
    const bytes=new Uint8Array(w*h*4);
    // Extend flex into the adjacent background by a few texels. This transports
    // the actual silhouette and avoids a static copy of each moving tip.
    const offsets=[[-3,0,.36],[3,0,.36],[-2,0,.70],[2,0,.70],[0,-2,.46],[0,2,.46],[-1,-1,.78],[1,-1,.78],[-1,1,.78],[1,1,.78]];
    for(let y=Math.max(0,top-3);y<=Math.min(h-1,bottom+3);y++)for(let x=Math.max(0,left-3);x<=Math.min(w-1,right+3);x++){
      const i=y*w+x,p=i*4;let mobile=flex[i];
      for(const [ax,ay,weight] of offsets){
        const xx=x+ax,yy=y+ay;
        if(xx>=0&&xx<w&&yy>=0&&yy<h)mobile=Math.max(mobile,weight*flex[yy*w+xx]);
      }
      // Warm foreground details such as fur retain their original ink.
      if(pixels[p]>pixels[p+1]*1.08&&pixels[p+1]>pixels[p+2]*1.04)mobile*=coverage[i];
      bytes[p]=Math.round(clamp(mobile,0,1)*255);
      bytes[p+1]=Math.round(clamp((pixels[p+1]-pixels[p+2])/85,0,1)*255);
      bytes[p+2]=pixels[p+1];bytes[p+3]=255;
    }
    this.mask={w,h,bytes};
    this.bounds=[Math.max(0,left-4)/w,Math.max(0,top-4)/h,Math.min(w,right+5)/w,Math.min(h,bottom+5)/h];
    this.flow=new Uint8Array(WIND_FLOW_W*WIND_FLOW_H*4);this.plate=plate;
    if(renderer.scene.renderMode==='dither'){
      // The four printing inks stay on the page. Move the source blades before
      // thresholding so a passing breeze never stretches a halftone dot.
      const photo=document.createElement('canvas');
      let pw=Math.min(640,Math.round(renderer.scene.density*2)),ph=Math.max(1,Math.round(pw*renderer.height/renderer.width));
      if(ph>640){pw=Math.max(1,Math.round(pw*640/ph));ph=640;}
      photo.width=pw;photo.height=ph;
      const raw=photo.getContext('2d',{willReadFrequently:true});
      raw.fillStyle='#050709';raw.fillRect(0,0,pw,ph);renderer.imageCrop(raw,image,pw,ph);
      const original=raw.getImageData(0,0,pw,ph).data;
      const inks=ditherPalette(renderer.neutralPhoto?'grayscale':renderer.scene.palette,original);
      this.print={photo,inks,originalRGB:!renderer.neutralPhoto&&renderer.scene.palette==='original'&&renderer.scene.preserveAccent===false,tones:inks.map(([r,g,b])=>.299*r+.587*g+.114*b),
        uniform:new Float32Array(inks.flat().map(v=>v/255)),accent:!renderer.neutralPhoto&&renderer.scene.preserveAccent!==false};
    }
    const pc=plate.getContext('2d');pc.save();pc.resetTransform();pc.globalCompositeOperation='destination-over';
    pc.fillStyle=renderer.scene.renderMode==='painted'?renderer.p[0]:renderer.photoPaper||'#050607';
    pc.fillRect(0,0,plate.width,plate.height);pc.restore();
  }
  draw(context,width,height,time,pointer,projector) {
    if(!this.bounds)return;
    makeWindFlow(time,pointer,width/height,this.flow);
    if(projector?.draw(context,this,width,height))return;
    this.drawSoftware(context,width,height);
  }
  drawSoftware(context,width,height) {
    if(!this.software){
      const source=this.print?.photo||this.plate;
      const sw=Math.max(1,Math.round(source.width*Math.min(1,1220/Math.max(source.width,source.height))));
      const sh=Math.max(1,Math.round(sw*source.height/source.width));
      const canvas=document.createElement('canvas');canvas.width=sw;canvas.height=sh;
      const c=canvas.getContext('2d',{willReadFrequently:true});c.drawImage(source,0,0,sw,sh);
      const src=c.getImageData(0,0,sw,sh),[l,t,r,b]=this.bounds;
      const x0=Math.floor(l*sw),y0=Math.floor(t*sh),rw=Math.max(1,Math.ceil(r*sw)-x0),rh=Math.max(1,Math.ceil(b*sh)-y0);
      canvas.width=rw;canvas.height=rh;
      this.software={canvas,c,src:src.data,sw,sh,x0,y0,rw,rh,out:c.createImageData(rw,rh)};
    }
    const {canvas,c,src,sw,sh,x0,y0,rw,rh,out}=this.software,{w,h,bytes}=this.mask;
    const sample=(buf,wide,high,x,y,ch)=>{
      const px=clamp(x*wide-.5,0,wide-1),py=clamp(y*high-.5,0,high-1);
      const ix=Math.floor(px),iy=Math.floor(py),fx=px-ix,fy=py-iy;
      const a=(iy*wide+ix)*4+ch,b=(iy*wide+Math.min(wide-1,ix+1))*4+ch;
      const below=Math.min(iy+1,high-1)-iy;
      return (1-fy)*(buf[a]*(1-fx)+buf[b]*fx)+fy*(buf[a+below*wide*4]*(1-fx)+buf[b+below*wide*4]*fx);
    };
    const reach=Math.min(width,height)*.022;
    for(let y=0;y<rh;y++)for(let x=0;x<rw;x++){
      const u=(x+x0+.5)/sw,v=(y+y0+.5)/sh,k=(y*rw+x)*4;
      const flex=sample(bytes,w,h,u,v,0)/255;
      let a=u,b=v;
      if(flex>.002){
        const force=(sample(this.flow,WIND_FLOW_W,WIND_FLOW_H,u,v,0)-128)/45;
        const flutter=(sample(this.flow,WIND_FLOW_W,WIND_FLOW_H,u,v,1)-128)/100;
        a-=reach/width*flex*(force+flutter*(.13+.42*sample(bytes,w,h,u,v,1)/255));
        b-=reach/height*flex*(.11*force*force+.07*flutter*(sample(bytes,w,h,u,v,2)/255-.5));
      }
      for(let ch=0;ch<3;ch++)out.data[k+ch]=sample(src,sw,sh,a,b,ch);
      if(this.print?.originalRGB){
        const threshold=ditherThreshold(x+x0,y+y0);
        for(let j=0;j<3;j++){
          const levels=out.data[k+j]/51,lo=Math.floor(levels);
          out.data[k+j]=51*Math.min(5,lo+(levels-lo>threshold?1:0));
        }
      }else if(this.print){
        const {tones,inks,accent}=this.print,r=out.data[k],g=out.data[k+1],blue=out.data[k+2];
        const lum=.299*r+.587*g+.114*blue;
        let i=0;while(i<3&&lum>tones[i+1])i++;
        if(i<3&&lum-tones[i]>(tones[i+1]-tones[i])*ditherThreshold(x+x0,y+y0))i++;
        const color=accent&&warmAccent(r,g,blue)?DITHER_ACCENT:inks[i];out.data.set(color,k);
      }
      out.data[k+3]=255;
    }
    c.putImageData(out,0,0);context.drawImage(canvas,x0/sw*width,y0/sh*height,rw/sw*width,rh/sh*height);
  }
}
function butterflyPose(seconds,horizon) {
  const phase=positiveMod(seconds,BUTTERFLY_PERIOD);
  if(phase<1.1||phase>8.9)return null;
  const p=(phase-1.1)/7.8, turn=p*Math.PI*2;
  const x=-.09+1.18*(p+.042*Math.sin(turn)+.024*Math.sin(turn*2));
  const ix=clamp(x,0,1)*(horizon.length-1),base=Math.floor(ix),frac=ix-base;
  const at=k=>horizon[clamp(k,0,horizon.length-1)];
  const level=k=>(at(k-2)+2*at(k-1)+3*at(k)+2*at(k+1)+at(k+2))/9;
  const canopy=level(base)*(1-frac)+level(base+1)*frac;
  const y=canopy-.063-.05*Math.sin(turn*.53)**2+.021*Math.sin(turn*1.8+.45)+.007*Math.sin(turn*5.4);
  const glide=smoothstep((Math.cos(turn*2.2+.6)-.61)/.29);
  const beat=phase*2*Math.PI*4.4+.96*Math.sin(phase*3.1)+.22*Math.sin(phase*5.7);
  const folded=(.5+.5*Math.sin(beat))*(1-glide*.84);
  return {x,y,fold:folded,bank:.38+.27*Math.sin(turn*1.6-.8),angle:-.15+.22*Math.cos(turn*1.8+.45),
    size:.031+.007*Math.sin(turn*.80+.35),sweep:.03*Math.sin(beat-.6),
    glint:.5+.5*Math.cos(beat),flutter:.002*Math.sin(beat-.65)*(1-glide)};
}
function butterflyWing(c,hind,ink,mark,lineWidth,rootTint,neutral) {
  c.fillStyle=ink;
  // WebKit spatially dithers a gradient's RGB channels independently; a
  // neutral paper uses a second flat shade to keep every channel identical.
  if(!neutral){
    const wash=c.createLinearGradient(-.2,0,.46,1.06);
    wash.addColorStop(0,rootTint);wash.addColorStop(.61,ink);wash.addColorStop(1,ink);c.fillStyle=wash;
  }
  c.beginPath();
  if(hind){
    c.moveTo(.07,.07);c.bezierCurveTo(.14,.29,.23,.61,.06,.79);
    c.bezierCurveTo(-.05,.92,-.18,.90,-.25,.84);
    c.bezierCurveTo(-.36,.87,-.44,.81,-.47,.72);
    c.bezierCurveTo(-.59,.69,-.61,.52,-.54,.37);
    c.bezierCurveTo(-.45,.20,-.21,.10,.07,.07);
  }else{
    c.moveTo(.16,.02);c.bezierCurveTo(.40,.23,.74,.73,.71,.99);
    c.bezierCurveTo(.61,1.08,.44,1.05,.29,.96);
    c.bezierCurveTo(.03,.88,-.24,.69,-.30,.51);
    c.bezierCurveTo(-.27,.29,-.06,.11,.16,.02);
  }
  c.closePath();c.fill();
  c.save();c.clip();
  if(neutral){c.fillStyle=rootTint;c.beginPath();c.moveTo(-.64,-.07);c.lineTo(.22,.04);c.quadraticCurveTo(.12,.42,-.54,.67);c.closePath();c.fill();}
  c.strokeStyle=mark;c.lineWidth=lineWidth;c.globalAlpha*=.32;
  for(const [u,v] of (hind?[[-.51,.43],[-.38,.86],[0,.84]]:[[.58,.98],[.35,.96],[-.08,.76]])){
    c.beginPath();c.moveTo(.10,.10);c.quadraticCurveTo((u+.14)/2,v*.40,u,v);c.stroke();
  }
  if(!hind){
    c.globalAlpha=.68;c.fillStyle=mark;
    c.beginPath();c.moveTo(.74,.77);c.quadraticCurveTo(.51,.83,.40,1.04);c.lineTo(.78,1.13);c.closePath();c.fill();
    c.beginPath();c.ellipse(.21,.59,.048,.070,-.4,0,Math.PI*2);c.fill();
  }
  // A fixed stipple on the forewing follows its material through each beat.
  c.fillStyle=mark;c.globalAlpha=.24;
  for(let i=0;i<17;i++){
    const x=cellHash(i,3,197),y=cellHash(i,7,49);
    c.fillRect(-.35+.92*x,.2+.70*y,.019+.017*x,.018+.012*y);
  }
  c.restore();
}
function butterflyPaper(renderer,patch,pose) {
  if(renderer.neutralPhoto||renderer.scene.blackAndWhite)return ['#292929','#414141','#777777','#adadad','#dedede'];
  const ix=clamp(Math.floor(pose.x*32),0,31)*3;
  const sky=patch.sky.subarray(ix,ix+3);
  const bases=[[31,37,33],[66,69,59],[121,128,111],[179,186,162],[228,229,206]];
  return bases.map((tone,i)=>'rgb('+tone.map((v,j)=>Math.round(v*.86+sky[j]*.14)).join(',')+')');
}
function drawPhotoButterfly(c,scene,palette,pose,width,height) {
  if(!pose)return;
  const scale=Math.max(2,Math.min(width,height)*pose.size);
  const ink=palette[0],light=palette[4],mid=palette[3],shade=palette[2];
  c.save();c.translate(pose.x*width,(pose.y+pose.flutter)*height);c.rotate(pose.angle);c.scale(scale,scale);
  const rough=scene.renderMode==='dither',neutral=scene.blackAndWhite||scene.palette==='mono'&&scene.preserveAccent===false;
  for(const side of [-1,1]){
    const fold=pose.fold*(side<0?1.23:1.34),spread=Math.cos(fold),lift=Math.sin(fold);
    const s=side*spread*Math.cos(pose.bank)-lift*Math.sin(pose.bank);
    c.save();
    c.transform(1,0,side*spread*.11-lift*.29+pose.sweep,s,0,0);
    butterflyWing(c,true,side<0?shade:mid,ink,rough?.034:.020,shade,neutral);
    butterflyWing(c,false,side<0?mid:light,ink,rough?.038:.024,side<0?shade:mid,neutral);
    c.restore();
  }
  c.fillStyle=ink;c.beginPath();c.ellipse(-.04,0,.41,.065,.06,0,Math.PI*2);c.fill();
  c.fillStyle=shade;c.beginPath();c.ellipse(.17,-.018,.14,.085,-.15,0,Math.PI*2);c.fill();
  c.fillStyle=ink;c.beginPath();c.arc(.31,-.028,.066,0,Math.PI*2);c.fill();
  c.strokeStyle=ink;c.lineWidth=.027;c.beginPath();c.moveTo(.33,-.03);c.quadraticCurveTo(.48,-.14,.53,-.26);c.moveTo(.34,-.01);c.quadraticCurveTo(.48,-.065,.58,-.10);c.stroke();
  c.restore();
}

// Print the passing insect at the same grid origin and ink levels as a Dither
// photo. A tiny scratch plate keeps the original anatomy at this print size.
function drawButterflyPrint(renderer,patch,pose) {
  const c=renderer.ctx,s=renderer.scene,w=renderer.width,h=renderer.height;
  const paper=butterflyPaper(renderer,patch,pose);
  if(s.renderMode!=='dither'){drawPhotoButterfly(c,s,paper,pose,w,h);return;}
  let cols=Math.min(640,Math.round(s.density*2)),rows=Math.max(1,Math.round(cols*h/w));
  if(rows>640){cols=Math.max(1,Math.round(cols*640/rows));rows=640;}
  const sx=cols/w,sy=rows/h,radius=Math.min(w,h)*.065;
  const pw=Math.ceil(radius*sx*2)+4,ph=Math.ceil(radius*sy*2)+4;
  const left=Math.floor(pose.x*cols-pw/2),top=Math.floor((pose.y+pose.flutter)*rows-ph/2);
  const stamp=patch.butterflyStamp??=document.createElement('canvas');
  if(stamp.width!==pw||stamp.height!==ph){stamp.width=pw;stamp.height=ph;}
  const ink=stamp.getContext('2d',{willReadFrequently:true});ink.resetTransform();ink.clearRect(0,0,pw,ph);
  ink.setTransform(sx,0,0,sy,-left,-top);drawPhotoButterfly(ink,s,paper,pose,w,h);
  const frame=ink.getImageData(0,0,pw,ph),arr=frame.data;
  const palette=patch.print?.inks||ditherPalette(renderer.neutralPhoto?'grayscale':s.palette);
  const tones=patch.print?.tones||palette.map(([r,g,b])=>.299*r+.587*g+.114*b);
  const original=!renderer.neutralPhoto&&s.palette==='original'&&s.preserveAccent===false;
  for(let y=0;y<ph;y++)for(let x=0;x<pw;x++){
    const p=(y*pw+x)*4,threshold=ditherThreshold(left+x,top+y);
    if(arr[p+3]/255<=threshold){arr[p+3]=0;continue;}
    arr[p+3]=255;
    if(original){
      for(let ch=0;ch<3;ch++){
        const level=arr[p+ch]/51,lo=Math.floor(level);
        arr[p+ch]=51*Math.min(5,lo+(level-lo>threshold?1:0));
      }
    }else{
      const value=.299*arr[p]+.587*arr[p+1]+.114*arr[p+2];let n=0;
      while(n<3&&value>tones[n+1])n++;
      if(n<3&&value-tones[n]>(tones[n+1]-tones[n])*threshold)n++;
      arr.set(palette[n],p);
    }
  }
  ink.putImageData(frame,0,0);c.drawImage(stamp,left/sx,top/sy,pw/sx,ph/sy);
}

export class AsciiRenderer {
  static desktopOptions = Object.freeze({
    maxPixels: 8_294_400, nativeResolution: true, detailedGlyphs: true, framesPerSecond: 30,
    managedPhotoBitmaps: true, photoPlatesOnly: true, desktopFilm: true,
  });

  static authoredPeriod(scene) {
    if(scene?.kind==='image'&&scene.butterflyPass===true)return BUTTERFLY_PERIOD;
    if(hasVegetationWind(scene))return WIND_PERIOD;
    if(scene.kind==='field'&&SCULPTURE_STYLES.has(scene.fieldStyle))return SCULPTURE_PERIOD;
    if(scene.subject!=='knight'&&Object.hasOwn(LANDSCAPE_PERIODS,scene.kind))return LANDSCAPE_PERIODS[scene.kind];
    if(scene.kind==='city'&&scene.subject!=='knight')return 24;
    if(scene.kind!=='image')return undefined;
    if(!scene.artMotion&&scene.animation==='breathe'){
      const rig=bundledPortrait(scene.image);
      if(rig && (!scene.frames?.length || rig===3 && bundledWolfExpressions(scene.image,scene.frames)))return rig===3?8:11;
    }
    if(Object.hasOwn(ART_MOTION_PERIODS,scene.artMotion))return ART_MOTION_PERIODS[scene.artMotion];
    if(scene.animation==='wingbeat'&&scene.wingRig==='luna')return WINGBEAT_PERIOD;
    if(scene.animation==='growl')return GROWL_PERIOD;
  }
  static async checkPhotoFile(file, type) {
    if (!photoSizes.has(type)) return null;
    const bytes = new Uint8Array(await file.arrayBuffer());
    return { bytes, dimensions: checkPhotoBytes(bytes, type, true) };
  }

  static checkGeneratedPhoto(source) {
    return checkedPhotoData(source, true).type;
  }

  static retainPhoto(source) {
    let entry=managedPhotos.get(source);
    if(!entry) {
      entry={users:0,image:null};
      entry.ready=decodeScenePhoto(source, true).then(image=>{
        if(entry.users)entry.image=image;
        else image?.close?.();
        return image;
      }, error=>{
        entry.error=error;
        return null;
      });
      managedPhotos.set(source,entry);
    }
    entry.users++;
    return {ready:entry.ready,get error(){return entry.error;},release(){
      if(--entry.users===0) {
        managedPhotos.delete(source);
        entry.image?.close?.();
        entry.image=null;
      }
    }};
  }

  constructor(canvas,scene={},options={}) {
    this.canvas=canvas;this.ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:options.thumbnail===true||options.readback===true});
    this.landscapeSource=options.landscapeSource;
    this.desktopFilm=options.desktopFilm===true;
    this.previewFilm=options.previewFilm===true;
    this.adaptiveRipplePreview=options.adaptiveRipplePreview===true;
    this.demoFieldInput=options.thumbnail===true&&options.demoFieldInput===true;
    this.pointer={x:.5,y:.5,tx:.5,ty:.5,energy:0,target:0,active:false,down:false,lastEvent:0,lastPhase:null};
    this.audio={bass:0,mid:0,high:0,level:0,target:{bass:0,mid:0,high:0,level:0},lastUpdate:null};
    this.interactive=options.interactive===true;this.inputListeners=[];
    this.managedPhotoBitmaps=options.managedPhotoBitmaps===true;
    this.photoPlatesOnly=this.managedPhotoBitmaps&&options.photoPlatesOnly===true;
    this.fullSizePaintedPlates=options.fullSizePaintedPlates===true;
    this.suspended=options.suspended===true;
    this.occluded=options.occluded===true;
    this.detailedGlyphs=options.detailedGlyphs===true;
    this.nativeResolution=options.nativeResolution===true;
    this.pixelRatio=options.pixelRatio;
    this.maxPixels=options.maxPixels;this.frameInterval=options.framesPerSecond?1000/options.framesPerSecond:FRAME_INTERVAL;
    this.base=document.createElement('canvas');this.baseCtx=this.base.getContext('2d');
    this.source=document.createElement('canvas');this.sourceCtx=this.source.getContext('2d',{willReadFrequently:true});
    this.creatureSample=document.createElement('canvas');this.creatureSampleCtx=this.creatureSample.getContext('2d',{willReadFrequently:true});
    this.creaturePlate=null;this.creatureReady=false;this.creatureFrame=-1;
    this.grainPatterns=[];
    this.running=false;this.dead=false;this.last=null;this.lastTick=null;this.time=0;this.phaseOffset=0;this.size='';this.image=null;this.images=[];this.imagePlates=[];this.imageSources=[];this.imageLoading=false;this.loadToken=0;this.growlOffset=0;this.creatureHistory=null;
    this.onVisibilityChange=()=>{
      this.lastTick=null;this.last=null;
      if(document.hidden)this.clearAudio();
      this.syncFrameLoop();
    };
    document.addEventListener('visibilitychange',this.onVisibilityChange);
    this.observer=typeof ResizeObserver!=='undefined'?new ResizeObserver(()=>{
      if(!this.photoPlatesOnly)this.size='';
      this.render(this.time);
    }):null;
    this.observer?.observe(canvas);this.setScene(scene);
    if(this.interactive)this.bindPointerInput(options.dragTouch===true);
  }
  get photoPalette() { return this.scene.blackAndWhite ? 'mono' : this.scene.palette; }
  get photoKeepsAccent() { return !this.scene.blackAndWhite && this.scene.preserveAccent; }
  setScene(scene) {
    const previous=this.scene;
    this.rippleInputUntil=-Infinity;
    const previousPhase=previous?this.motionTime(this.time):0;
    this.scene={kind:'coast',palette:'miami',density:112,speed:.65,glow:.3,seed:17,subject:'none',renderMode:'ascii',grain:.25,preserveAccent:true,eyePoints:[],animation:'drift',atmosphere:'none',charset:'mixed',frames:[],interaction:'ambient',...scene};
    const s=this.scene;
    if(hasPhotoNature(s))this.vegetationPlates??=new WeakMap();
    else this.vegetationPlates=null;
    if(!hasVegetationWind(s)||previous?.image!==s.image){this.windProjector?.dispose();this.windProjector=null;}
    if(previous?.artMotion!==s.artMotion){this.releaseLandscape();this.landscapeFailed=false;}
    this.landscapeFrameKey='';this.brailleFilmSample=null;
    this.quietArtworkDrawn=false;
    if(s.artMotion!=='torii-flurry')this.toriiWater=null;
    if(s.artMotion!=='lantern-light')this.beaconBounce=null;
    if(s.artMotion!=='delay-line')this.delayBeam=null;
    if(s.artMotion!=='atlas-spiral')this.atlasOverlay=null;
    if(s.artMotion!=='reef-pulse')this.reefPatch=null;
    if(s.artMotion!=='reef-pulse'||previous?.palette!==s.palette||previous?.blackAndWhite!==s.blackAndWhite)this.reefGlow=null;
    s.density=clamp(Number(s.density)||112,40,s.renderMode==='creature'||s.renderMode==='dither'||s.kind==='field'?320:s.kind==='image'&&s.renderMode==='ascii'?240:140);
    s.speed=clamp(Number(s.speed)||0,0,2);s.glow=clamp(Number(s.glow)||0,0,1);s.grain=clamp(Number(s.grain)||0,0,1);
    // Editing playback must not re-run image matching or reallocate every canvas.
    s.framing=s.kind==='image'?photoFraming(s.framing):centeredFraming;
    const previousFraming=previous?.framing||centeredFraming;
    const rasterChanged=!previous||hasPhotoNature(previous)!==hasPhotoNature(s)||s.framing.some((part,i)=>part!==previousFraming[i])
      ||['kind','renderMode','charset','palette','preserveAccent','blackAndWhite','glow','seed','subject'].some(key=>previous[key]!==s[key]);
    if(rasterChanged){this.creatureReady=false;this.creatureFrame=-1;this.imagePlates=[];this.creatureHistory=null;this.baseDirty=true;this.failedPhotoRefit=null;}
    this.neutralPhoto=s.kind==='image' && this.photoPalette==='mono' && !this.photoKeepsAccent;
    this.photoPaper=this.neutralPhoto?'#060606':'#050607';
    this.p=this.neutralPhoto?GRAYSCALE_PHOTO:PALETTES[s.palette]||PALETTES.miami;
    if(!previous||previous.seed!==s.seed){this.stars=[];let r=random(s.seed);for(let i=0;i<110;i++)this.stars.push([r()*1000,r()*625,r()*.9+.1,r()*6.28]);}
    if(previous&&(previous.speed!==s.speed||previous.animation==='still'&&s.animation!=='still'))this.phaseOffset=previousPhase-this.time*s.speed;
    if(previous&&(previous.interaction!==s.interaction||previous.vegetationWind!==s.vegetationWind)){this.clearPointer();this.clearAudio();if(this.wave)this.wave.queue.length=0;}
    if(!previous||previous.kind!==s.kind||previous.fieldStyle!==s.fieldStyle||previous.seed!==s.seed){this.wave=null;this.waveKey='';}
    if(s.kind!=='field')this.releaseFieldEngine();
    if(s.kind!=='field'||!SCULPTURE_STYLES.has(s.fieldStyle))this.sculpture=null;
    // Only moving Growl draws the two expression cels. Keep them in the
    // recipe so another motion or zero speed can return to Growl.
    const usesExpressions=s.animation==='growl'&&s.speed>0;
    const sources=s.image?[s.image,...(usesExpressions&&Array.isArray(s.frames)?s.frames.slice(0,2):[])]:[];
    const changed=sources.length!==this.imageSources.length||sources.some((source,i)=>source!==this.imageSources[i]);
    this.wolfRig=bundledWolfExpressions(s.image,s.frames);
    this.portraitRig=!s.frames?.length||this.wolfRig?bundledPortrait(s.image):0;
    if(changed||!this.portraitRig||s.speed===0||s.animation==='still')this.portraitSurface=null;
    if(changed){
      this.imageSources=sources;this.growlOffset=0;
      if(sources.length===1&&s.image===previous?.image&&!this.imageLoading&&this.imagePlates[0]){
        // Rest already has its final crop and print. Drop the unused cel
        // backings now, retaining the exact rest plate on screen.
        for(const lease of this.photoLeases?.splice(1)||[])lease.release();
        this.images.splice(1);
        for(const plate of this.imagePlates.splice(1))if(plate)plate.width=plate.height=1;
        this.creatureHistory=null;this.ready=Promise.resolve(true);
      }else this.loadPhotos(!!s.image&&s.image===previous?.image);
    }else if(!this.ready)this.ready=Promise.resolve(true);
    this.render(this.time);
    this.syncFrameLoop();
  }
  releasePhotos() {
    for(const lease of this.photoLeases||[])lease.release();
    this.photoLeases=[];this.images=[];this.image=null;
  }
  loadPhotos(keepRest=false) {
    // Transfer only the unchanged rest bitmap when switching expression sets.
    // For unrelated photos release the old bitmap before starting a new decode.
    const rest=keepRest&&!this.photoPlatesOnly&&!this.suspended?this.photoLeases?.shift():null;
    this.releasePhotos();this.imagePlates=[];
    this.photoSourcesReleased=false;this.failedPhotoRefit=null;
    const sources=this.imageSources;
    const token=++this.loadToken;
    // Retain the recipe while hidden. Reopening the Studio loads the latest artwork.
    this.imageLoading=sources.length>0&&(!this.managedPhotoBitmaps||!this.suspended);
    if(!this.imageLoading) { this.ready=Promise.resolve(true);return; }
    const layout=this.photoPlatesOnly?this.layout():null;
    if(layout){
      this.photoSourcesReleased=true;
      this.ready=this.refitPhotoPlates(layout);
      return;
    }
    if(this.managedPhotoBitmaps)this.photoLeases=sources.map((source,i)=>i===0&&rest?rest:AsciiRenderer.retainPhoto(source));
    const decoded=this.managedPhotoBitmaps?this.photoLeases.map(lease=>lease.ready)
      :sources.map(source=>decodeScenePhoto(source, false).catch(()=>null));
    this.ready=Promise.all(decoded).then(images=>{
      if(token!==this.loadToken||this.dead)return false;
      this.imageLoading=false;
      const loaded=images.every(Boolean);
      if(this.managedPhotoBitmaps&&this.suspended)this.releasePhotos();
      else {
        this.images=images;this.image=images[0]||images.find(Boolean)||null;
        this.baseDirty=true;this.imagePlates=[];this.render(this.time);
      }
      this.syncFrameLoop();
      return loaded;
    });
  }
  async refitPhotoPlates(layout) {
    const token=++this.loadToken;
    this.imageLoading=true;
    this.time=this.photoFrameTime??this.time;
    this.syncFrameLoop();
    // Build at the new geometry while the last frame remains on screen.
    // One lease at a time bounds re-decoding across multiple expressions.
    const builder=Object.assign(Object.create(this),layout,{creatureHistory:null});
    const plates=[];
    try{
      for(const source of this.imageSources){
        const lease=AsciiRenderer.retainPhoto(source);
        try {
          const image=await lease.ready;
          if(token!==this.loadToken||this.dead||this.suspended)return false;
          // Skip the old crop as soon as a newer display geometry is known.
          if(this.layout()?.key!==layout.key)break;
          if(!image)throw lease.error||Error('Could not reopen the wallpaper photo.');
          plates.push(builder.imagePlateFor(image));
        } finally {lease.release();}
      }
    } catch {
      if(token===this.loadToken)this.failedPhotoRefit=layout.key;
      return false;
    } finally {
      if(token===this.loadToken){
        this.imageLoading=false;
        this.creatureSample.width=this.creatureSample.height=1;
        this.syncFrameLoop();
      }
    }
    if(plates.length===this.imageSources.length&&!this.suspended&&this.layout()?.key===layout.key){
      this.resizeSurface(layout);
      this.imagePlates=plates;
      this.imageBounds=builder.imageBounds;
      this.failedPhotoRefit=null;
      this.render(this.time);
      return true;
    }
    this.render(this.time);
    return token!==this.loadToken?this.ready:false;
  }
  canReact(mode){
    if(this.dead||this.occluded||this.suspended||!this.running)return false;
    if(mode==='pointer'&&this.scene.kind==='image')return this.scene.vegetationWind==='pointer';
    return this.scene.kind==='field'&&this.scene.interaction===mode&&this.scene.speed>0&&this.scene.animation!=='still';
  }
  markRippleInput(now) {
    if(this.adaptiveRipplePreview&&this.scene.fieldStyle==='ripple'){
      const timestamp=now??performance.now();
      // The first input can paint on the next refresh, including on ProMotion.
      if(timestamp>=this.rippleInputUntil)this.last=null;
      this.rippleInputUntil=timestamp+RIPPLE_INPUT_HOLD_MS;
    }
  }
  ensureWave(){
    if(this.scene.kind!=='field'||!['ripple','wake'].includes(this.scene.fieldStyle))return null;
    const aspect=(this.width||1600)/(this.height||900),key=`${this.scene.seed}|${this.scene.fieldStyle}|${aspect.toFixed(3)}`;
    if(!this.wave||this.waveKey!==key){this.wave=new RippleField(this.scene.seed,this.scene.fieldStyle,aspect);this.waveKey=key;}
    return this.wave;
  }
  impulse(x=.5,y=.5,strength=1){
    if(!this.canReact('pointer')||![x,y,strength].every(Number.isFinite))return false;
    this.markRippleInput();
    const wave=this.ensureWave();
    if(wave)wave.enqueue(x,y,strength,.04);
    this.pointer.tx=clamp(x,0,1);this.pointer.ty=clamp(y,0,1);this.pointer.target=Math.max(this.pointer.target,clamp(strength,0,1.6));
    return true;
  }
  setPointer(x,y,down=false){
    if(!this.canReact('pointer')||!Number.isFinite(x)||!Number.isFinite(y))return false;
    if(x<0||x>1||y<0||y>1){this.clearPointer();return false;}
    const p=this.pointer,now=performance.now(),distance=p.active?Math.hypot(x-p.tx,y-p.ty):0;
    const elapsed=Math.max(.012,Math.min(.15,(now-p.lastEvent)/1000||.033)),velocity=clamp(distance/elapsed,0,4);
    const pressed=down&&!p.down,entered=!p.active;
    if(entered||distance>0||p.down!==!!down)this.markRippleInput(now);
    if(entered){p.x=x;p.y=y;}
    const wind=hasVegetationWind(this.scene);
    if(wind&&p.active&&Math.abs(x-p.tx)>.001)p.windDirection=Math.sign(x-p.tx);
    if(!wind||entered||distance>.001||pressed)p.target=Math.max(p.target,Math.min(1,.28+velocity*.62));
    p.tx=x;p.ty=y;p.active=true;p.down=!!down;p.lastEvent=now;
    const wave=this.ensureWave();
    if(wave&&(pressed||distance>.002||entered))wave.enqueue(x,y,pressed?1.2:Math.min(.55,.07+velocity*.2),pressed?.042:.019);
    return true;
  }
  clearPointer(){if(this.pointer){this.pointer.active=false;this.pointer.down=false;this.pointer.target=0;}}
  setAudio(features={}){
    if(!this.canReact('music')||this.suspended||globalThis.document?.hidden)return false;
    const a=this.audio,value=key=>clamp(Number(features[key])||0,0,1);
    a.target={bass:value('bass'),mid:value('mid'),high:value('high'),level:value('level')};
    const beat=value('beat'),now=performance.now();
    a.lastUpdate=now;
    const {bass,mid,high}=a.target;
    if(this.adaptiveRipplePreview&&Math.max(beat,bass,mid,high,a.target.level)>.04)this.markRippleInput(now);
    const wave=bass||mid||high||beat?this.ensureWave():this.wave;
    wave?.music(bass,mid,high,beat,now/1000);
    return true;
  }
  clearAudio(){
    if(this.audio){this.audio.target={bass:0,mid:0,high:0,level:0};this.audio.bass=this.audio.mid=this.audio.high=this.audio.level=0;this.audio.lastUpdate=null;}
    this.wave?.resetMusic();
  }
  bindPointerInput(dragTouch=false){
    const listen=(type,handler)=>{this.canvas.addEventListener(type,handler,{passive:true});this.inputListeners.push([type,handler]);};
    const point=(event,down)=>{const rect=this.canvas.getBoundingClientRect();if(rect.width&&rect.height)this.setPointer((event.clientX-rect.left)/rect.width,(event.clientY-rect.top)/rect.height,down);};
    listen('pointerdown',event=>point(event,true));
    listen('pointermove',event=>{if(event.pointerType==='touch'&&!dragTouch){this.clearPointer();return;}point(event,event.buttons>0);});
    listen('pointerup',event=>{if(event.pointerType==='touch')this.clearPointer();else point(event,false);});
    listen('pointerleave',()=>this.clearPointer());listen('pointercancel',()=>this.clearPointer());
    listen('keydown',event=>{if(event.key==='Enter'&&!event.repeat)this.impulse();});
  }
  updateInputs(t){
    const p=this.pointer,a=this.audio;
    if(!p||!a)return;
    if(a.lastUpdate!=null&&performance.now()-a.lastUpdate>=AUDIO_SAMPLE_MAX_AGE_MS)this.clearAudio();
    const dt=p.lastPhase===null?0:clamp(t-p.lastPhase,0,.14);p.lastPhase=t;
    const chase=1-Math.exp(-dt*11);p.x+=(p.tx-p.x)*chase;p.y+=(p.ty-p.y)*chase;
    const idleEnergy=p.active&&!hasVegetationWind(this.scene) ? .32 : 0;
    p.target*=Math.exp(-dt*3);p.energy+=(Math.max(idleEnergy,p.target)-p.energy)*(1-Math.exp(-dt*8));
    const blend=1-Math.exp(-dt*9);
    for(const key of ['bass','mid','high','level'])a[key]+=(a.target[key]-a[key])*blend;
  }
  triggerGrowl() {
    const frames=this.imagePlates?.length?this.imagePlates:this.images;
    if(frames.length<3||frames.some(frame=>!frame))return false;
    this.growlOffset=1.15-this.motionTime(this.time);
    this.render(this.time);return true;
  }
  layout() {
    const rect=this.canvas.getBoundingClientRect();
    // Hidden preview cards have no layout. Keep the last frame without allocating huge buffers.
    if(rect.width<=0||rect.height<=0)return null;
    const width=rect.width,height=rect.height;
    const dpr=canvasScale(width,height,this.pixelRatio??(window.devicePixelRatio||1),this.maxPixels,this.nativeResolution);
    let cols=Math.round(this.scene.density);
    let rows=Math.max(12,Math.round(height*cols/(width*1.58)));
    const kind=this.scene.kind;
    // Match the Metal photo renderer. A tall crop keeps its full output height
    // while the temporary glyph grid stays within the same 512-row budget.
    if(kind==='image' && rows>512){
      cols=Math.max(1,Math.round(cols*512/rows));
      rows=512;
    }
    const surface=kind==='image'||kind==='field'?kind:'landscape';
    const key=`${width}|${height}|${cols}|${dpr}|${surface}`;
    return {width,height,cols,rows,dpr,key};
  }
  resize() {
    const layout=this.layout();
    if(!layout)return false;
    const sameSize=layout.key===this.size;
    if(this.photoSourcesReleased&&(!sameSize||!this.imagePlates.length)){
      if(layout.key!==this.failedPhotoRefit)this.ready=this.refitPhotoPlates(layout);
      return false;
    }
    if(!sameSize)this.resizeSurface(layout);
    else if(this.baseDirty&&this.scene.kind!=='field'&&this.scene.kind!=='image')this.drawBase();
    this.baseDirty=false;return true;
  }
  resizeSurface({key,width,height,cols,rows,dpr}) {
    this.size=key;this.width=width;this.height=height;this.cols=cols;this.rows=rows;this.dpr=dpr;
    this.landscapeFrameKey='';this.brailleFilmSample=null;
    this.quietArtworkDrawn=false;
    const drawsBase=this.scene.kind!=='field'&&this.scene.kind!=='image';
    this.sizeDrawingBuffer();
    if(drawsBase){
      this.source.width=this.base.width=cols*3;this.source.height=this.base.height=rows*3;
    }else if(this.base.width!==1||this.base.height!==1){
      // Photos draw their own plates, and fields have a separate compositor.
      this.source.width=this.base.width=1;this.source.height=this.base.height=1;
    }
    this.creatureReady=false;this.creatureFrame=-1;this.imagePlates=[];this.creatureHistory=null;
    if(drawsBase)this.drawBase();this.baseDirty=false;
  }
  sizeDrawingBuffer() {
    const round=this.maxPixels?Math.floor:Math.round;
    this.canvas.width=Math.max(1,round(this.width*this.dpr));
    this.canvas.height=Math.max(1,round(this.height*this.dpr));
    this.ctx.setTransform(this.canvas.width/this.width,0,0,this.canvas.height/this.height,0,0);
  }
  sky(ctx) {
    const p=this.p;let g=ctx.createLinearGradient(0,0,0,625);g.addColorStop(0,p[0]);g.addColorStop(.56,p[1]);g.addColorStop(1,p[0]);ctx.fillStyle=g;ctx.fillRect(0,0,1000,625);
  }
  mountain(ctx,y,height,color,seed) {
    let r=random(seed);let points=[[0,625],[0,y]];
    for(let x=0;x<=1050;x+=45)points.push([x,y-Math.sin(x*.007+seed)*height*.3-r()*height]);
    points.push([1000,625]);polygon(ctx,points,color);
  }
  moon(ctx,x=720,y=170,radius=74) {
    const p=this.p;let glow=ctx.createRadialGradient(x,y,0,x,y,radius*1.8);glow.addColorStop(0,p[3]+'60');glow.addColorStop(1,p[3]+'00');ctx.fillStyle=glow;ctx.fillRect(x-radius*2,y-radius*2,radius*4,radius*4);
    let g=ctx.createLinearGradient(x,y-radius,x,y+radius);g.addColorStop(0,p[4]);g.addColorStop(1,p[3]);ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,radius,0,Math.PI*2);ctx.fill();
    ctx.fillStyle=p[1];for(let i=0;i<5;i++)ctx.fillRect(x-radius,y+radius*.15+i*radius*.16,radius*2,3+i*.7);
  }
  pine(ctx,x,y,h,col) {ctx.fillStyle=col;ctx.fillRect(x-2,y-h*.85,4,h*.85);for(let i=0;i<5;i++){const yy=y-h+i*h*.17,w=h*(.13+i*.034);polygon(ctx,[[x,yy],[x-w,yy+h*.38],[x+w,yy+h*.38]],col);}}
  drawBase() {
    const c=this.baseCtx,p=this.p,s=this.scene;c.setTransform(this.base.width/1000,0,0,this.base.height/625,0,0);this.sky(c);
    const kind=s.kind;let r=random(s.seed);
    if(kind==='space'){
      this.mountain(c,650,105,p[1],s.seed+1);return;
    }
    if(kind==='mountains')return; // Air and spindrift pass behind the ridges.
    this.moon(c,kind==='forest'?530:kind==='city'?745:710,kind==='forest'?150:174,kind==='forest'?65:73);
    this.mountain(c,370,120,p[2],s.seed+4);this.mountain(c,412,115,p[1],s.seed+7);
    if(kind==='forest') {
      for(let i=0;i<35;i++){let x=i*31;this.pine(c,x,460,115+r()*120,p[2]);}
      this.mountain(c,470,40,p[1],s.seed+8);
      const bank=[];
      for(let i=0;i<=32;i++){
        const d=i/32,[x,half]=this.forestStream(d);
        bank.push([x-half,365+260*d]);
      }
      for(let i=32;i>=0;i--){
        const d=i/32,[x,half]=this.forestStream(d);
        bank.push([x+half,365+260*d]);
      }
      polygon(c,bank,p[2]);
      for(let i=0;i<21;i++){let x=i*54; if(x<370||x>620)this.pine(c,x,640,220+r()*160,p[0]);}
    } else if(kind==='city') {
      for(let i=0;i<22;i++){
        const x=i*49-10,h=50+r()*195,y=390-h;c.fillStyle=i%3?p[1]:p[0];c.fillRect(x,y,38,625-y);
        if(i%4===0){c.fillStyle=p[3];c.fillRect(x+2,y,34,3);c.fillRect(x+18,y-25,2,25);}
        for(let yy=y+12;yy<410;yy+=12)for(let xx=x+5;xx<x+34;xx+=9){if(r()>.42){c.fillStyle=r()>.4?p[4]:p[3];c.globalAlpha=.4+r()*.5;c.fillRect(xx,yy,3,5);}}c.globalAlpha=1;
      }
      polygon(c,[[420,410],[570,410],[840,625],[140,625]],p[0]);
      line(c,[[420,410],[140,625]],p[3],3);line(c,[[570,410],[840,625]],p[4],3);
      for(let i=0;i<9;i++){let y=420+i*i*3;line(c,[[420-(y-410)*1.3,y],[570+(y-410)*1.3,y]],p[2],2);}
      for(let i=-2;i<4;i++)line(c,[[490+i*16,410],[490+i*140,625]],p[2],2);

    } else {
      let sea=c.createLinearGradient(0,365,0,625);sea.addColorStop(0,p[2]);sea.addColorStop(.2,p[1]);sea.addColorStop(1,p[0]);c.fillStyle=sea;c.fillRect(0,365,1000,260);
      polygon(c,[[0,625],[0,460],[80,449],[140,464],[220,493],[310,533],[450,625]],p[0]);
      polygon(c,[[1000,625],[1000,492],[948,481],[897,505],[840,523],[745,625]],p[0]);
      line(c,[[0,453],[80,446],[140,461],[220,490],[310,530],[450,625]],p[2],4);
    }
  }
  imageCrop(ctx,image,w,h) {
    const [horizontal,vertical,zoom]=this.scene.framing||centeredFraming;
    const scale=imageCoverScale(this.width,this.height,image,zoom);
    const width=image.width*scale/this.width,height=image.height*scale/this.height;
    const x=(1-width)*horizontal,y=(1-height)*vertical;
    ctx.drawImage(image,x*w,y*h,width*w,height*h);
    return {x,y,width,height};
  }
  newPlate(scale=this.dpr,retain=false) {
    if(this.landscapeFilterActive)scale=Math.min(scale,960/Math.max(this.width,this.height));
    const plate=this.landscapeFilterActive?(this.landscapePlate ||= document.createElement('canvas')):document.createElement('canvas');
    const w=Math.max(1,Math.round(this.width*scale)),h=Math.max(1,Math.round(this.height*scale));
    if(plate.width!==w || plate.height!==h){plate.width=w;plate.height=h;}
    const ctx=plate.getContext('2d',this.landscapeFilterActive && this.scene.renderMode==='painted'
      ? {willReadFrequently:true} : undefined);
    if(this.landscapeFilterActive&&!retain){ctx.resetTransform();ctx.clearRect(0,0,w,h);}
    ctx.setTransform(plate.width/this.width,0,0,plate.height/this.height,0,0);
    return {plate,ctx};
  }
  paintedPlate(image) {
    const zoom=(this.scene.framing||centeredFraming)[2];
    // Match the visible photo's sampling resolution when the playback surface is
    // larger. The final canvas still presents at full display resolution.
    const scale=this.photoPlatesOnly&&!this.fullSizePaintedPlates?Math.min(this.dpr,1/imageCoverScale(this.width,this.height,image,zoom)):this.dpr;
    const {plate,ctx}=this.newPlate(scale);
    this.imageBounds=this.imageCrop(ctx,image,this.width,this.height);
    if(this.photoPalette!=='original'){
      const frame=ctx.getImageData(0,0,plate.width,plate.height),d=frame.data,low=rgb(this.p[0]),high=rgb(this.p[4]);
      for(let i=0;i<d.length;i+=4){if(this.photoKeepsAccent&&warmAccent(d[i],d[i+1],d[i+2]))continue;
        const f=Math.pow((d[i]*.299+d[i+1]*.587+d[i+2]*.114)/255,.93);
        for(let j=0;j<3;j++)d[i+j]=Math.round(low[j]*(1-f)+high[j]*f);
      }ctx.putImageData(frame,0,0);
    }
    return plate;
  }
  sampleImage(image,cellWidth=4,cellHeight=6,t=0) {
    const w=this.cols*cellWidth,h=this.rows*cellHeight,canvas=this.creatureSample,ctx=this.creatureSampleCtx;
    if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
    ctx.setTransform(1,0,0,1,0,0);ctx.fillStyle=this.photoPaper;ctx.fillRect(0,0,w,h);
    if(image)this.imageBounds=this.imageCrop(ctx,image,w,h);
    else{this.drawMotion(t);ctx.drawImage(this.source,0,0,w,h);}
    return {pixels:ctx.getImageData(0,0,w,h).data,w,h};
  }
  creaturePlateFor(image,t=0) {
    if(this.scene.charset==='braille')return this.braillePlateFor(image,t);
    if(this.scene.charset==='dots')return this.dotsPlateFor(image,t);
    const s=this.scene,cols=this.cols,rows=this.rows,{pixels,w}=this.sampleImage(image,4,6,t),atlas=getCreatureAtlas();
    const means=new Float32Array(cols*rows),colors=new Float32Array(cols*rows*3);
    for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
      const cell=y*cols+x;let red=0,green=0,blue=0;
      for(let sy=0;sy<6;sy++)for(let sx=0;sx<4;sx++){const i=((y*6+sy)*w+x*4+sx)*4;red+=pixels[i];green+=pixels[i+1];blue+=pixels[i+2];}
      colors[cell*3]=red/24;colors[cell*3+1]=green/24;colors[cell*3+2]=blue/24;means[cell]=(red*.299+green*.587+blue*.114)/(255*24);
    }
    const edges=sobelEdges(means,cols,rows),{plate,ctx:pc}=this.newPlate(),cw=this.width/cols,ch=this.height/rows,tile=new Float32Array(24);
    pc.font=`${ch*.95}px "SFMono-Regular",Consolas,"Liberation Mono",monospace`;pc.textAlign='center';pc.textBaseline='middle';
    const history=new Array(cols*rows),previous=this.creatureHistory;
    for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
      const cell=y*cols+x,mean=means[cell],tone=Math.pow(clamp((mean-.014)/.88,0,1),.76);
      if(tone<.032)continue;
      let norm=0,k=0;
      for(let sy=0;sy<6;sy++)for(let sx=0;sx<4;sx++){
        const i=((y*6+sy)*w+x*4+sx)*4,v=(pixels[i]*.299+pixels[i+1]*.587+pixels[i+2]*.114)/255-mean;
        tile[k++]=v;norm+=v*v;
      }
      norm=Math.sqrt(norm);const contrast=clamp(norm*2.6,0,1);
      if(norm>1e-5)for(let i=0;i<24;i++)tile[i]/=norm;else tile.fill(0);
      const group=tone<.13?0:tone<.27?1:tone<.44?2:tone<.60?3:tone<.77?4:5;
      const scoreGlyph=glyph=>{let score=0;for(let i=0;i<24;i++)score+=tile[i]*glyph.mask[i];return score*contrast+cellHash(x+glyph.character.charCodeAt(0)*13,y,s.seed)*.035;};
      const candidates=atlas[group];let score=-Infinity,best=candidates[0];
      for(const candidate of candidates){const next=scoreGlyph(candidate);if(next>score){score=next;best=candidate;}}
      // Port of glif_match_smoother_apply: a small improvement is not worth a
      // glyph change. This keeps the unchanged fur/background stable between cels.
      const old=previous?.[cell];
      if(old&&Math.abs(old.group-group)<=1){const oldScore=scoreGlyph(old.glyph);if(keepPreviousGlyph(Math.max(0,1-oldScore),Math.max(0,1-score))){best=old.glyph;score=oldScore;}}
      let character=best.character;
      if(edges.magnitude[cell]>.19&&tone>.12&&tone<.82)character=edgeCharacter(edges.direction[cell]);
      history[cell]={glyph:best,group};
      pc.fillStyle=this.glyphColor(colors[cell*3],colors[cell*3+1],colors[cell*3+2],mean,tone);
      pc.fillText(character,(x+.5)*cw,(y+.5)*ch,cw*1.04);
    }
    this.creatureHistory=history;return plate;
  }
  glyphColor(red,green,blue,mean,tone) {
    const s=this.scene,accent=this.photoKeepsAccent&&warmAccent(red,green,blue);
    if(this.photoPalette!=='original'&&!accent){const tint=rgb(this.p[4]),lum=mean*255;red=tint[0]*mean*.8+lum*.2;green=tint[1]*mean*.8+lum*.2;blue=tint[2]*mean*.8+lum*.2;}
    const lum=red*.299+green*.587+blue*.114,saturation=accent?1:.74,lift=accent?1.65:1.27+s.glow*.12;
    const channel=value=>Math.round(clamp((lum*(1-saturation)+value*saturation)*lift+tone*8,0,255));
    return `rgb(${channel(red)},${channel(green)},${channel(blue)})`;
  }
  braillePlateFor(image,t=0) {
    const {pixels,w}=this.sampleImage(image,2,4,t),cw=this.width/this.cols,ch=this.height/this.rows;
    let dirty=null;
    if(this.landscapeFilterActive && pixels.byteLength<=4*1024*1024){
      const current=new Uint32Array(pixels.buffer,pixels.byteOffset,pixels.length/4);
      dirty=changedBrailleBands(current,this.brailleFilmSample,this.cols,this.rows);
      this.brailleFilmSample=current;
      if(dirty?.length===0)return this.landscapePlate;
    }
    const {plate,ctx}=this.newPlate(this.dpr,Boolean(dirty));
    const boxes=dirty || [[0,0,this.cols,this.rows]];
    const bits=[1,8,2,16,4,32,64,128],thresholds=[0,.5,.75,.25,.1875,.6875,.9375,.4375];
    ctx.font=`${ch*.96}px "DejaVu Sans Mono","SFMono-Regular",monospace`;ctx.textAlign='center';ctx.textBaseline='middle';
    for(const [left,top,right,bottom] of boxes){
      if(dirty){
        ctx.save();ctx.resetTransform();ctx.beginPath();
        const px=Math.floor(left*plate.width/this.cols),py=Math.floor(top*plate.height/this.rows);
        const pw=Math.floor(right*plate.width/this.cols)-px,ph=Math.floor(bottom*plate.height/this.rows)-py;
        ctx.rect(px,py,pw,ph);ctx.clip();ctx.clearRect(px,py,pw,ph);
        ctx.setTransform(plate.width/this.width,0,0,plate.height/this.height,0,0);
      }
      for(let y=Math.max(0,top-1);y<Math.min(this.rows,bottom+1);y++)for(let x=Math.max(0,left-1);x<Math.min(this.cols,right+1);x++){
        let mask=0,red=0,green=0,blue=0,mean=0;
        for(let sy=0;sy<4;sy++)for(let sx=0;sx<2;sx++){
          const n=sy*2+sx,i=((y*4+sy)*w+x*2+sx)*4,r=pixels[i],g=pixels[i+1],b=pixels[i+2],lum=(r*.299+g*.587+b*.114)/255;
          red+=r;green+=g;blue+=b;mean+=lum;if(lum>.055+thresholds[n]*.72)mask|=bits[n];
        }
        if(!mask)continue;mean/=8;ctx.fillStyle=this.glyphColor(red/8,green/8,blue/8,mean,Math.pow(mean,.76));
        ctx.fillText(String.fromCharCode(0x2800+mask),(x+.5)*cw,(y+.5)*ch,cw*1.04);
      }
      if(dirty)ctx.restore();
    }
    return plate;
  }
  dotsPlateFor(image,t=0) {
    const {pixels,w,h}=this.sampleImage(image,1,2,t);
    const {plate,ctx}=this.newPlate();
    const spacing=this.width/this.cols;
    const rows=Math.ceil(this.height/spacing);
    const offset=(this.height-rows*spacing)/2;
    for(let y=0;y<rows;y++){
      const row=Math.min(h-1,Math.floor((y+.5)*h/rows));
      for(let x=0;x<this.cols;x++){
        const i=(row*w+x)*4,red=pixels[i],green=pixels[i+1],blue=pixels[i+2];
        const luminance=(red*.299+green*.587+blue*.114)/255;
        const area=clamp((luminance-.026)/.91,0,1);
        if(area<.002)continue;
        const lift=255/Math.max(124,red,green,blue);
        ctx.fillStyle=this.glyphColor(red*lift,green*lift,blue*lift,Math.min(1,luminance*lift),area);
        ctx.beginPath();
        ctx.arc((x+.5)*spacing,offset+(y+.5)*spacing,.465*spacing*Math.sqrt(area),0,Math.PI*2);
        ctx.fill();
      }
    }
    return plate;
  }
  classicPlateFor(image) {
    const {pixels,w}=this.sampleImage(image,3,3),{plate,ctx}=this.newPlate(),cw=this.width/this.cols,ch=this.height/this.rows,ramp=' .,:;i+=xX#%@';
    ctx.font=`${ch*.94}px "SFMono-Regular",Consolas,"Liberation Mono",monospace`;ctx.textAlign='center';ctx.textBaseline='middle';
    for(let y=0;y<this.rows;y++)for(let x=0;x<this.cols;x++){
      const i=((y*3+1)*w+x*3+1)*4,r=pixels[i],g=pixels[i+1],b=pixels[i+2],lum=(r*.299+g*.587+b*.114)/255,tone=Math.pow(lum,.7);
      if(tone<.03)continue;
      ctx.fillStyle=this.glyphColor(r,g,b,lum,tone);
      // A terminal cell can carry paper as well as ink. Tint the paper with the
      // same sample so the subject still reads when the characters shrink.
      ctx.globalAlpha=.29;
      ctx.fillRect(x*cw,y*ch,cw,ch);
      ctx.globalAlpha=1;
      ctx.fillText(ramp[Math.floor(clamp(tone,0,1)*(ramp.length-1))],(x+.5)*cw,(y+.5)*ch);
    }return plate;
  }
  ditherPlateFor(image) {
    // Cache a square-pixel conversion. Motion reuses the finished plate instead
    // of quantizing the photograph again every frame.
    let w=Math.min(640,Math.round(this.scene.density*2)),h=Math.max(1,Math.round(w*this.height/this.width));
    if(h>640){w=Math.max(1,Math.round(w*640/h));h=640;}
    const sample=this.photoPlatesOnly&&!this.landscapeFilterActive?document.createElement('canvas'):this.creatureSample;
    const c=this.photoPlatesOnly?sample.getContext('2d',{willReadFrequently:true}):this.creatureSampleCtx;
    if(sample.width!==w||sample.height!==h){sample.width=w;sample.height=h;}
    c.fillStyle='#050709';c.fillRect(0,0,w,h);this.imageBounds=this.imageCrop(c,image,w,h);
    const pixels=c.getImageData(0,0,w,h);
    const palette=this.neutralPhoto?'grayscale':this.photoPalette;
    const inks=this.landscapeFilterActive && FILM_DITHER_INKS.get(palette);
    if(inks)ditherOpaqueFilm(pixels.data,w,h,inks,this.photoKeepsAccent);
    else ditherPixels(pixels.data,w,h,pixels.data,palette,this.photoKeepsAccent);
    c.putImageData(pixels,0,0);
    // Desktop playback scales the quantized pixels with nearest-neighbor filtering.
    if(this.photoPlatesOnly)return sample;
    const {plate,ctx}=this.newPlate();ctx.imageSmoothingEnabled=false;ctx.drawImage(sample,0,0,this.width,this.height);
    return plate;
  }
  imagePlateFor(image) {
    let plate;
    if(this.scene.renderMode==='painted')plate=this.paintedPlate(image);
    else if(this.scene.renderMode==='dither')plate=this.ditherPlateFor(image);
    else if(this.scene.renderMode==='creature')plate=this.creaturePlateFor(image);
    else plate=this.classicPlateFor(image);
    if(image&&hasPhotoNature(this.scene)&&!this.landscapeFilterActive){
      this.vegetationPlates.set(plate,new VegetationWind(this,image,plate));
    }
    return plate;
  }
  prepareImagePlates() {
    if(this.imagePlates.length||!this.image)return;
    this.creatureHistory=null;
    this.imagePlates=this.images.map(image=>image?this.imagePlateFor(image):null);
    if(this.photoPlatesOnly&&this.imagePlates.every(Boolean)){
      // Wallpaper playback uses the finished plates. Reopen the source
      // artwork only when a display change requires a new crop.
      this.releasePhotos();this.photoSourcesReleased=true;
      this.creatureSample.width=this.creatureSample.height=1;
      this.creatureHistory=null;
    }
  }
  growlPose(t) {
    const frames=this.imagePlates?.length?this.imagePlates:this.images;
    if(this.scene.animation!=='growl'||frames.length<3||frames.some(frame=>!frame)||this.scene.speed===0)return {from:0,to:0,mix:0,intensity:0};
    const phase=positiveMod(t+this.growlOffset,GROWL_PERIOD),keys=this.wolfRig?WOLF_BEATS:[[0,0],[1.25,0],[1.45,1],[2,1],[2.18,2],[3.15,2],[3.38,1],[3.85,1],[4.1,0],[GROWL_PERIOD,0]];
    for(let i=1;i<keys.length;i++)if(phase<=keys[i][0]){
      const [start,from]=keys[i-1],[end,to]=keys[i],mix=smoothstep((phase-start)/(end-start));
      return {from,to,mix,intensity:(from*(1-mix)+to*mix)/2};
    }return {from:0,to:0,mix:0,intensity:0};
  }
  drawPortraitLids(plate,lids) {
    this.drawImagePlate(plate,0,false);
    const b=this.imageBounds,c=this.ctx,w=this.width,h=this.height;
    if(!b)return;
    const fox=this.portraitRig===1, cx=fox?.410:.396,cy=fox?.480:.474;
    const radius=fox?.061:.063,slope=fox?1.08:.60;
    for(let side=0;side<2;side++){
      if(lids[side]===0)continue;
      const center=side?1-cx:cx;
      for(let i=0;i<16;i++){
        const x=center-radius+2*radius*i/16,mid=x+radius/16;
        const weight=smoothstep(1-Math.pow((mid-center)/radius,2));
        const baseline=cy+(mid-center)*(side?-slope:slope);
        const origin=[-.095,-.034,.034,.095];
        const shifted=[-.095,-.034+.064*lids[side]*weight,.034-.002*lids[side]*weight,.095];
        const left=Math.max(0,Math.round((b.x+b.width*x)*w*this.dpr)/this.dpr);
        const right=Math.min(w,Math.round((b.x+b.width*(x+radius/8))*w*this.dpr)/this.dpr);
        if(left>=right)continue;
        const y=v=>(b.y+b.height*(baseline+v))*h;
        for(let j=0;j<3;j++){
          const top=Math.round(y(shifted[j])*this.dpr)/this.dpr,bottom=Math.round(y(shifted[j+1])*this.dpr)/this.dpr;
          if(bottom<=top||top>=h||bottom<=0)continue;
          c.fillStyle=this.scene.renderMode==='painted'?this.p[0]:this.photoPaper;c.fillRect(left-w/2,top-h/2,right-left,bottom-top);
          c.drawImage(plate,left*plate.width/w,y(origin[j])*plate.height/h,(right-left)*plate.width/w,
            (y(origin[j+1])-y(origin[j]))*plate.height/h,left-w/2,top-h/2,right-left,bottom-top);
        }
      }
    }
  }
  drawPortraitMotion(rig,t) {
    const joints=portraitJoints(rig,t),b=this.imageBounds;
    if(!joints.length||!b)return;
    const c=this.ctx,w=this.width,h=this.height;
    // All edited looks share the already composited ink, eyelids and wolf cels.
    // Reuse one readback-free surface only while this specific subject is open.
    const surface=this.portraitSurface ||= document.createElement('canvas');
    if(surface.width!==this.canvas.width)surface.width=this.canvas.width;
    if(surface.height!==this.canvas.height)surface.height=this.canvas.height;
    surface.getContext('2d',{alpha:false}).drawImage(this.canvas,0,0);
    const cols=22,rows=14,vertices=[];
    for(let iy=0;iy<=rows;iy++)for(let ix=0;ix<=cols;ix++){
      const u=ix/cols,v=iy/rows,x=(u-b.x)/b.width,y=(v-b.y)/b.height;
      const [sx,sy]=portraitSource(x,y,joints);
      vertices.push([u*w,v*h,(b.x+sx*b.width)*w,(b.y+sy*b.height)*h]);
    }
    const kx=surface.width/w,ky=surface.height/h;
    c.save();c.imageSmoothingEnabled=this.scene.renderMode!=='dither';
    function triangle(a,b,d) {
      if([a,b,d].every(p=>Math.abs(p[0]-p[2])+Math.abs(p[1]-p[3])<.01))return;
      const ax=b[2]-a[2],ay=b[3]-a[3],bx=d[2]-a[2],by=d[3]-a[3];
      const det=ax*by-ay*bx;
      if(Math.abs(det)<.0001)return;
      const ex=b[0]-a[0],ey=b[1]-a[1],fx=d[0]-a[0],fy=d[1]-a[1];
      const mx=(ex*by-fx*ay)/det,my=(ey*by-fy*ay)/det;
      const nx=(fx*ax-ex*bx)/det,ny=(fy*ax-ey*bx)/det;
      const cx=(a[0]+b[0]+d[0])/3,cy=(a[1]+b[1]+d[1])/3;
      c.save();c.beginPath();
      let i=0;for(const p of [a,b,d]){
        const dx=p[0]-cx,dy=p[1]-cy,k=.64/Math.max(1,Math.hypot(dx,dy));
        if(i++===0)c.moveTo(p[0]+k*dx,p[1]+k*dy);else c.lineTo(p[0]+k*dx,p[1]+k*dy);
      }
      c.closePath();c.clip();c.transform(mx,my,nx,ny,a[0]-mx*a[2]-nx*a[3],a[1]-my*a[2]-ny*a[3]);
      const l=Math.max(0,Math.floor(Math.min(a[2],b[2],d[2]))-2),r=Math.min(w,Math.ceil(Math.max(a[2],b[2],d[2]))+2);
      const top=Math.max(0,Math.floor(Math.min(a[3],b[3],d[3]))-2),bottom=Math.min(h,Math.ceil(Math.max(a[3],b[3],d[3]))+2);
      if(r>l&&bottom>top)c.drawImage(surface,l*kx,top*ky,(r-l)*kx,(bottom-top)*ky,l,top,r-l,bottom-top);
      c.restore();
    }
    for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
      const i=y*(cols+1)+x,a=vertices[i],b=vertices[i+1],d=vertices[i+cols+1],e=vertices[i+cols+2];
      triangle(a,b,e);triangle(a,e,d);
    }
    c.restore();
  }
  drawWolfGrowl(t,pose) {
    const phase=positiveMod(t+this.growlOffset,GROWL_PERIOD);
    const pulse=(center,span)=>smoothstep(1-Math.abs(phase-center)/span);
    const pressure=.86*pulse(.97,.57)-.53*pulse(2.34,.29)+.56*pulse(2.92,.46)-.30*pulse(4.35,.43)+.32*pulse(6.3,.42);
    const [rest]=this.imagePlates, {from,to,mix}=pose;
    const c=this.ctx,w=this.width,h=this.height,b=this.imageBounds;
    this.drawImagePlate(rest,t,false);
    if(!b||from===0&&to===0&&pressure===0)return;
    const sourceRow=(cel,row,influence)=>WOLF_ROWS[0][row]+(WOLF_ROWS[cel][row]-WOLF_ROWS[0][row])*influence;
    // Sample both drawings at corresponding brow, nose, gum and chin positions.
    // The rest drawing underneath keeps the ears, shoulders and backdrop perfectly still.
    const columns=16;
    for(let i=0;i<columns;i++){
      const x=.26+i*.48/columns,center=x+.24/columns;
      const influence=smoothstep((.24-Math.abs(center-.5))/.115);
      const left=Math.max(0,Math.round((b.x+x*b.width)*w*this.dpr)/this.dpr);
      const right=Math.min(w,Math.round((b.x+(x+.48/columns)*b.width)*w*this.dpr)/this.dpr);
      if(right<=left)continue;
      const screenY=y=>(b.y+b.height*y)*h;
      const dest=row=>screenY((1-mix)*sourceRow(from,row,influence)+mix*sourceRow(to,row,influence)+pressure*WOLF_PRESSURE[row]*influence);
      for(let row=0;row<WOLF_ROWS[0].length-1;row++){
        const top=Math.round(dest(row)*this.dpr)/this.dpr,bottom=Math.round(dest(row+1)*this.dpr)/this.dpr;
        if(bottom<=0||top>=h||bottom<=top)continue;
        const mask=influence*(row===0?.58:1);
        c.globalAlpha=mask;c.fillStyle=this.scene.renderMode==='painted'?'#000':this.photoPaper;
        c.fillRect(left-w/2,top-h/2,right-left,bottom-top);
        c.globalCompositeOperation='lighter';
        const draw=(cel,weight)=>{
          if(weight<=0)return;
          const plate=this.imagePlates[cel],scaleY=plate.height/h;
          const start=screenY(sourceRow(cel,row,influence)),end=screenY(sourceRow(cel,row+1,influence));
          c.globalAlpha=weight*mask;
          c.drawImage(plate,left*plate.width/w,start*scaleY,(right-left)*plate.width/w,(end-start)*scaleY,
            left-w/2,top-h/2,right-left,bottom-top);
        };
        // Reveal the registered tooth drawing while the jaw gap is still narrow.
        // A long crossfade here would show two transparent rows of enamel.
        const teeth=to>from?smoothstep((mix-.10)/.24):1-smoothstep((1-mix-.10)/.24);
        const ink=row>=3?mix+(teeth-mix)*influence:mix;
        draw(from,1-ink);draw(to,ink);
        c.globalCompositeOperation='source-over';c.globalAlpha=1;
      }
    }
  }
  drawImagePlate(plate,t,moving) {
    const c=this.ctx,w=this.width,h=this.height;
    if(!moving){c.drawImage(plate,-w/2,-h/2,w,h);return;}
    // Bend only the outer silhouette. The central face and its glyph grid stay
    // readable; this is a small continuous deformation of the cached drawing.
    const strips=32;
    for(let i=0;i<strips;i++){
      const u=(i+.5)/strips,edge=smoothstep((Math.abs(u-.5)-.18)/.32);
      const dy=Math.sin(t*.85+u*4.2)*h*.0014*edge;
      const sx=plate.width*i/strips,sw=plate.width/strips;
      c.drawImage(plate,sx,0,sw,plate.height,-w/2+w*i/strips,-h/2+dy,w/strips,h);
    }
  }
  static wingbeatPose(time) {
    const pulse=(phase,peak,attack,release)=>smoothstep(1-(phase<peak?(peak-phase)/attack:(phase-peak)/release));
    const beats=[[1.10,.24,.44,1],[1.82,.19,.43,.80],[3.45,.22,.52,.58],[5.48,.18,.42,.31]];
    return [0,.064].map(lag=>{
      const phase=positiveMod(time-lag,WINGBEAT_PERIOD);
      let fold=0,rebound=0;
      for(const [peak,attack,release,strength] of beats){
        fold=Math.max(fold,pulse(phase,peak,attack,release)*strength);
        rebound=Math.max(rebound,pulse(phase,peak+.36,.13,.21)*strength);
      }
      return [fold,fold-.28*rebound];
    });
  }
  drawWingbeatSpan(plate,left,right,scale,shear,offsetX,offsetY) {
    const c=this.ctx,w=this.width,h=this.height,edgeX=w/2,edgeY=h/2;
    left=Math.max(-edgeX,left);
    right=Math.min(edgeX,right);
    if(left>=right)return;
    const sourceLeft=(left-offsetX)/scale,sourceRight=(right-offsetX)/scale;
    const yLeft=shear*sourceLeft+offsetY,yRight=shear*sourceRight+offsetY;
    const above=Math.max(0,yLeft,yRight),below=Math.max(0,-yLeft,-yRight);
    // Overlap the main plate by two backing pixels to seal the fractional
    // edges of adjacent Canvas draws.
    const padX=2*w/(this.canvas.width*scale),padY=2*h/this.canvas.height;
    c.save();c.beginPath();c.rect(left,-edgeY,right-left,h);c.clip();
    c.transform(scale,shear,0,1,offsetX,offsetY);
    // Match clamp-to-edge sampling in Metal. Stretch the nearest edge row or
    // column only where the warped crop would leave the cached plate.
    const drawColumn=(sx,sw,x,width)=>{
      if(above>0)c.drawImage(plate,sx,0,sw,1,x,-edgeY-above-padY,width,above+2*padY);
      if(below>0)c.drawImage(plate,sx,plate.height-1,sw,1,x,edgeY-padY,width,below+2*padY);
      c.drawImage(plate,sx,0,sw,plate.height,x,-edgeY,width,h);
    };
    if(sourceLeft<-edgeX)drawColumn(0,1,sourceLeft-padX,-edgeX-sourceLeft+2*padX);
    if(sourceRight>edgeX)drawColumn(plate.width-1,1,edgeX-padX,sourceRight-edgeX+2*padX);
    drawColumn(0,plate.width,-edgeX,w);
    c.restore();
  }
  drawWingbeatPlate(plate,t) {
    const poses=AsciiRenderer.wingbeatPose(t);
    if(poses.every(([fold,lift])=>fold===0&&lift===0)){this.drawImagePlate(plate,t,false);return;}
    const c=this.ctx,w=this.width,h=this.height,bounds=this.imageBounds;
    const hinge=(bounds.x+bounds.width/2)*w-w/2,span=bounds.width*w,height=bounds.height*h;
    const source=[.036,.175,.34,.50];
    // Each side has two flex zones and a final section that pins the edge of the plate.
    // The thorax stays fixed while the outer wings close and the tips sweep up and rebound.
    for(const [side,[fold,lift]] of poses.entries()){
      const direction=side===0?-1:1;
      const target=[.036,.175-.044*fold,.34-.153*fold,.50];
      const offsets=[0,-.027*lift*height,-.086*lift*height,0];
      for(let i=1;i<source.length;i++){
        const x=hinge+direction*source[i-1]*span;
        const dest=hinge+direction*target[i-1]*span,end=hinge+direction*target[i]*span;
        const scale=(target[i]-target[i-1])/(source[i]-source[i-1]);
        const shear=(offsets[i]-offsets[i-1])/(direction*(source[i]-source[i-1])*span);
        this.drawWingbeatSpan(plate,Math.min(dest,end)-.55,Math.max(dest,end)+.55,
          scale,shear,dest-scale*x,offsets[i-1]-shear*x);
      }
    }
    c.save();c.beginPath();c.rect(hinge-.036*span-.55,-h/2,.072*span+1.1,h);c.clip();
    this.drawImagePlate(plate,t,false);c.restore();
  }
  static courtyardCatPose(t){return courtyardPose(t);}
  static courtyardCatDrawing(pose){return courtyardDrawing(pose);}
  drawCourtyardCat(t){
    const pose=courtyardPose(Math.round(t*30)/30);
    if(!pose)return;
    const c=this.ctx,b=this.imageBounds,w=this.width,h=this.height;
    const right=(b.x+b.width*.7093)*w-w/2;
    const foot=(b.y+b.height*(274/563))*h-h/2;
    c.save();
    // Only the first arcade pier covers the animal. The threshold is above
    // its plinth, so the cat can still step in front of the masonry.
    c.beginPath();c.moveTo(-w/2,-h/2);c.lineTo(right,-h/2);c.lineTo(right,foot);
    c.lineTo(w/2,foot);c.lineTo(w/2,h/2);c.lineTo(-w/2,h/2);c.closePath();c.clip();
    c.translate((b.x+b.width*pose.x)*w-w/2,(b.y+b.height*pose.y)*h-h/2);
    c.scale(b.width*w*pose.scale/1000,b.height*h*pose.scale/563);
    const original=this.photoPalette==='original';
    const paintKey=original?'original':String(this.scene.palette);
    if(this.courtyardPaint?.key!==paintKey){
      const dark=original?[39,43,32]:rgb(this.p[2]),light=original?[246,219,156]:rgb(this.p[4]);
      const rgbAt=n=>dark.map((v,j)=>Math.round(v+(light[j]-v)*clamp(n,0,255)/255));
      const colors=Array.from({length:256},(_,n)=>'rgb('+rgbAt(n).join(',')+')');
      this.courtyardPaint={key:paintKey,colors,brushes:new Map(),rgbAt};

    }
    const {colors,brushes,rgbAt}=this.courtyardPaint;
    const brush=(shade)=>{
      const tone=clamp(Math.round(shade*255),0,255);
      if(!brushes.has(tone)){
        const tile=document.createElement('canvas');tile.width=tile.height=24;
        const g=tile.getContext('2d'),pixels=g.createImageData(24,24);
        for(let i=0;i<24*24;i++){
          const x=i%24,y=Math.floor(i/24),n=(x*37+y*71+x*y*19)%47;
          const d=n<8?7:n>40?-5:0,off=i*4;
          pixels.data.set([...rgbAt(tone+d),255],off);
        }
        g.putImageData(pixels,0,0);
        const pattern=c.createPattern(tile,'repeat');
        pattern.setTransform(new DOMMatrix().scale(.41));
        brushes.set(tone,pattern);
      }
      return brushes.get(tone);
    };
    c.lineCap='round';c.lineJoin='round';
    for(const [type,shade,x,y,a,d,e,f] of courtyardDrawing(pose)){
      c.fillStyle=type===0?colors[0]:brush(shade);
      if(type===0||type===1){
        c.save();c.transform(a,d,e,f,x,y);c.beginPath();c.arc(0,0,1,0,2*Math.PI);c.restore();
        if(type===0){c.save();c.globalAlpha=shade;c.fill();c.restore();}else c.fill();
      }else if(type===2){
        c.beginPath();c.moveTo(x,y);c.lineTo(a,d);c.lineTo(e,f);c.closePath();c.fill();
        // Seal subpixel cracks between adjacent loft facets in Canvas.
        c.strokeStyle=c.fillStyle;c.lineWidth=Math.max(.13,.68/(b.height*h*pose.scale*this.dpr/563));c.stroke();
      }else{
        const len=Math.hypot(a-x,d-y)||1,nx=(y-d)/len,ny=(a-x)/len;
        c.beginPath();c.moveTo(x+nx*e,y+ny*e);c.lineTo(a+nx*f,d+ny*f);
        c.arc(a,d,f,Math.atan2(ny,nx),Math.atan2(-ny,-nx),true);
        c.lineTo(x-nx*e,y-ny*e);c.arc(x,y,e,Math.atan2(-ny,-nx),Math.atan2(ny,nx),true);c.fill();
      }
    }c.restore();
  }
  static tideAtlasAngle(t) {
    return .31*Math.sin(positiveMod(t,ART_MOTION_PERIODS['atlas-spiral'])*Math.PI/5);
  }
  static delayLinePose(t) {
    const phase=positiveMod(t,delayPeriod);
    let lamp=0;
    const echoes=delayContacts.map(contact=>{
      const age=positiveMod(phase-contact.hit,delayPeriod);
      // Fast electron excitation, long phosphor persistence. The last few
      // seconds extinguish the old mark completely before it is sampled again.
      const rise=1-Math.exp(-age/.072), tail=clamp((14-age)/2,0,1);
      const level=rise*(.51*Math.exp(-age/1.63)+.49*Math.exp(-age/5.1))*tail;
      if(contact.track===0){
        const thermal=(1-Math.exp(-age/.44))**2*Math.exp(-age/1.08)*tail;
        lamp=Math.max(lamp,thermal*(contact.range<.65?2.1:.62));
      }
      return {...contact,level};
    });
    return {sweep:positiveMod(delayStart+delayAngularSpeed*phase,2*Math.PI),echoes,lamp:clamp(lamp,0,1)};
  }
  delayLineBeam(ink,hot,side) {
    if(this.delayBeam?.ink===ink && this.delayBeam.side===side)return this.delayBeam.canvas;
    // Only the narrow trailing sector occupies a backing store. The glass
    // texture and engraved range rings already belong to the photograph.
    const beam=document.createElement('canvas');
    beam.width=side;beam.height=Math.ceil(side*.76);
    const ctx=beam.getContext('2d'),image=ctx.createImageData(beam.width,beam.height);
    const green=rgb(ink),tip=rgb(hot);
    for(let y=0;y<beam.height;y++)for(let x=0;x<side;x++){
      const dx=(x+.5)/side,dy=(y+.5)/side-.72,r=Math.hypot(dx,dy);
      if(r>=1)continue;
      const aft=-Math.atan2(dy,dx);
      if(aft<-.035||aft>.82)continue;
      const edge=clamp((1-r)/.042,0,1)*clamp(r/.055,0,1);
      const head=Math.exp(-aft*aft/(.00011+.00005*r));
      const trail=aft<0?0:.46*Math.exp(-aft*4.9)*clamp((.82-aft)/.16,0,1);
      const response=clamp(.80*head+trail,0,1)*edge*(.46+.54*Math.sqrt(r));
      const i=(y*side+x)*4;
      for(let k=0;k<3;k++)image.data[i+k]=green[k]+(tip[k]-green[k])*head;
      image.data[i+3]=255*response;
    }
    ctx.putImageData(image,0,0);
    this.delayBeam={ink,side,canvas:beam};
    return beam;
  }
  drawDelayLine(t) {
    const c=this.ctx,b=this.imageBounds,w=this.width,h=this.height;
    const artW=b.width*w,artH=b.height*h,pose=AsciiRenderer.delayLinePose(t);
    const original=this.photoPalette==='original';
    const ink=original?'#26ee4f':this.p[3],hot=original?'#c2ffa1':this.p[4];
    c.save();
    c.translate(b.x*w-w/2,b.y*h-h/2);
    c.scale(artW,artH);
    c.globalCompositeOperation='screen';
    c.save();c.translate(.6463,.4045);c.scale(.203,.327);
    c.save();c.rotate(pose.sweep);
    const side=clamp(2**Math.ceil(Math.log2(Math.max(1,artW*.203*this.dpr))),128,512);
    const beam=this.delayLineBeam(ink,hot,side);
    c.imageSmoothingEnabled=true;
    c.drawImage(beam,0,-.72,1,beam.height/side);
    c.restore();
    c.lineCap='round';
    const arc=(r,a,span,width,opacity,color)=>{
      c.globalAlpha=opacity;c.strokeStyle=color;c.lineWidth=width;
      c.beginPath();c.arc(0,0,r,a-span,a+span);c.stroke();
    };
    for(const mark of delayClutter){
      const age=positiveMod(pose.sweep-mark.bearing,2*Math.PI)/delayAngularSpeed;
      const glow=mark.gain*(1-Math.exp(-age/.065))*Math.exp(-age/.74);
      if(glow>.007)arc(mark.range,mark.bearing,mark.span,.009,glow,ink);
    }
    for(const {bearing,range,span,track,level} of pose.echoes){
      if(level<.006)continue;
      arc(range,bearing,span,.033,level*.30,ink);
      arc(range,bearing-.12*span,.77*span,.012,level,hot);
      arc(range-.013,bearing+.72*span,.35*span,.006,level*.81,ink);
      arc(range+.036,bearing-.40*span,.31*span,.008,level*.53,ink);
      if(track===0){
        arc(range-.054,bearing+.094,.022,.010,level*.78,hot);
        arc(range-.091,bearing+.119,.015,.007,level*.56,ink);
      }
    }
    c.restore();
    // The real glass jewel sits below the tube. Its spill follows the
    // horizontal lip of the panel and cannot light the room or the display.
    if(pose.lamp>.002){
      const amber=original?'#ff940e':this.p[3],filament=original?'#ffe49a':this.p[4];
      c.translate(.863,.934);c.scale(.049,.062);
      const glow=c.createRadialGradient(0,0,.1,0,0,1);
      glow.addColorStop(0,amber);glow.addColorStop(.40,amber+'69');glow.addColorStop(1,amber+'00');
      c.globalAlpha=.64*pose.lamp;c.fillStyle=glow;c.fillRect(-1,-1,2,2);
      c.globalAlpha=.78*pose.lamp;c.fillStyle=filament;
      c.beginPath();c.ellipse(0,0,.135,.16,0,0,2*Math.PI);c.fill();
      c.globalAlpha=.42*pose.lamp;c.strokeStyle=amber;c.lineWidth=.037;
      c.beginPath();c.moveTo(-1.34,-.95);c.quadraticCurveTo(-.53,-1.04,.49,-.93);c.stroke();
    }
    c.restore();
  }
  drawTideAtlas(plate,t) {
    const angle=AsciiRenderer.tideAtlasAngle(t);
    if(Math.abs(angle)<.0001)return;
    const c=this.ctx,b=this.imageBounds,w=this.width,h=this.height;
    const centerX=(b.x+b.width*.5915)*w,centerY=(b.y+b.height*.445)*h,r=b.height*h*.245;
    if(centerX+b.height*h*.63<0||centerX-b.height*h*.63>w||centerY+b.height*h*.63<0||centerY-b.height*h*.63>h)return;
    // Turn the whole specimen and its dotted orbital guide about the umbilicus.
    // The small chambers lead at a different rate while the outer lip carries momentum.
    const phase=positiveMod(t,10)*Math.PI/5;
    const outer=.27*Math.sin(phase)+.073*Math.sin(2*phase);
    const reach=b.height*h*.63;
    c.save();
    c.translate(centerX-w/2,centerY-h/2);
    c.beginPath();c.arc(0,0,reach,0,2*Math.PI);c.clip();
    c.rotate(outer);
    // Keep the original page wherever rotation has no source texels. Filling the
    // entire circle introduces triangular corners when the crop meets the screen.
    c.fillStyle=this.scene.renderMode==='painted'?this.p[0]:this.photoPaper;
    c.fillRect(-centerX,-centerY,w,h);
    c.drawImage(plate,-centerX,-centerY,w,h);
    c.restore();
    const side=Math.min(1024,Math.ceil(2*r*this.dpr));
    if(!this.atlasOverlay||this.atlasOverlay.canvas.width!==side){
      const canvas=document.createElement('canvas');canvas.width=canvas.height=side;
      const layer=canvas.getContext('2d'),middle=side/2;
      const mask=layer.createRadialGradient(middle,middle,middle*.56,middle,middle,middle);
      mask.addColorStop(0,'#000');mask.addColorStop(1,'#0000');
      this.atlasOverlay={canvas,layer,mask};
    }
    const {canvas,layer,mask}=this.atlasOverlay;
    // The feather follows the dark septa between the faster core and the turning body.
    layer.clearRect(0,0,side,side);layer.save();
    layer.translate(side/2,side/2);layer.scale(side/(2*r),side/(2*r));layer.rotate(outer+angle);
    layer.imageSmoothingEnabled=this.scene.renderMode!=='dither';
    layer.drawImage(plate,-centerX,-centerY,w,h);layer.restore();
    layer.globalCompositeOperation='destination-in';layer.fillStyle=mask;layer.fillRect(0,0,side,side);
    layer.globalCompositeOperation='source-over';
    c.drawImage(canvas,centerX-w/2-r,centerY-h/2-r,2*r,2*r);
  }
  static lanternFlame(t) {
    const phase=positiveMod(t,ART_MOTION_PERIODS['lantern-light'])*Math.PI/6;
    const angle=.112*Math.sin(phase*2-.6)+.033*Math.sin(phase*5+.4);
    const sway=.63*Math.sin(phase*9)+.25*Math.sin(phase*17+.4);
    const aspect=1672/941,dx=(-.002+.003*sway)*aspect,dy=.115;
    return {light:.54+.22*Math.sin(phase*7)+.15*Math.sin(phase*13+.8)+.08*Math.sin(phase*29),
      sway,angle,sourceX:.594+(dx*Math.cos(angle)-dy*Math.sin(angle))/aspect,
      sourceY:.743+dx*Math.sin(angle)+dy*Math.cos(angle)};
  }
  static lanternReceiver(x,y,ink) {
    // The curled glove and the folds below its cuff are separate receivers.
    // Between them the lantern swings in front of bare black paper.
    const glove=smoothstep((x-.566)/.016)*smoothstep((.696-x)/.023)*
      smoothstep((y-.583)/.043)*smoothstep((.746-y)/.031);
    const hem=.660-.044*clamp((y-.66)/.34,0,1);
    const cloth=smoothstep((x-hem)/.021)*smoothstep((.751-x)/.063)*smoothstep((y-.62)/.071);
    return Math.max(glove,cloth)*smoothstep((ink-7)/75);
  }
  drawLanternBounce(plate,flame,width,height) {
    const b=this.imageBounds,c=this.ctx;
    const left=.559,top=.578,span=.194,depth=.422;
    const rw=clamp(Math.ceil(span*width*this.dpr),40,440),rh=clamp(Math.ceil(depth*height*this.dpr),40,560);
    let patch=this.beaconBounce;
    if(!patch||patch.plate!==plate||patch.material.width!==rw||patch.material.height!==rh){
      const material=document.createElement('canvas'),layer=document.createElement('canvas');
      material.width=layer.width=rw;material.height=layer.height=rh;
      const source=material.getContext('2d',{willReadFrequently:true});
      source.drawImage(plate,(b.x+left*b.width)*plate.width,(b.y+top*b.height)*plate.height,
        span*b.width*plate.width,depth*b.height*plate.height,0,0,rw,rh);
      const pixels=source.getImageData(0,0,rw,rh),d=pixels.data;
      const tone=this.photoPalette==='original'?[255,154,64]:rgb(this.p[4]);
      for(let y=0;y<rh;y++)for(let x=0;x<rw;x++){
        const i=4*(y*rw+x);
        const ink=Math.max(d[i],d[i+1],d[i+2])*(d[i+3]/255);
        const weight=AsciiRenderer.lanternReceiver(left+(x+.5)/rw*span,top+(y+.5)/rh*depth,ink);
        d[i]=tone[0];d[i+1]=tone[1];d[i+2]=tone[2];d[i+3]=255*weight;
      }
      source.putImageData(pixels,0,0);
      patch=this.beaconBounce={plate,material,layer,ctx:layer.getContext('2d')};
    }
    const ctx=patch.ctx;
    ctx.save();ctx.clearRect(0,0,rw,rh);ctx.drawImage(patch.material,0,0);
    // Work in original artwork-height units to keep the light and cage shadows
    // circular through window crops and display changes.
    const aspect=width/height,sx=(flame.sourceX-left)*aspect,sy=flame.sourceY-top;
    ctx.scale(rw/(span*aspect),rh/depth);
    ctx.globalCompositeOperation='destination-in';
    const spill=ctx.createRadialGradient(sx,sy,.018,sx,sy,.375);
    spill.addColorStop(0,'#fff');spill.addColorStop(.35,'#ffffffe6');spill.addColorStop(.72,'#ffffff6b');spill.addColorStop(1,'#fff0');
    ctx.fillStyle=spill;ctx.fillRect(0,0,span*aspect,depth);
    ctx.globalCompositeOperation='destination-out';
    // The cage's metal lips cast short dark sectors onto facing cloth and fingers.
    // Their penumbrae fan out as the distance from the glass increases.
    const bars=[[.284,0.038],[1.26,.052],[2.64,.050]];
    for(const [direction,half] of bars){
      const a=direction+flame.angle*2.6;
      const dx=Math.sin(a),dy=-Math.cos(a),normalX=-dy,normalY=dx;
      ctx.save();ctx.transform(dx,dy,normalX,normalY,sx,sy);
      for(let j=0;j<3;j++){
        const edge=half*(1.75-j*.43);
        ctx.beginPath();ctx.moveTo(.015,-.002);ctx.lineTo(.37,-edge);ctx.lineTo(.37,edge);ctx.lineTo(.015,.002);ctx.closePath();
        ctx.fillStyle='rgba(0,0,0,.24)';ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();
    c.save();c.globalCompositeOperation='screen';c.globalAlpha=.40+.52*flame.light;
    c.drawImage(patch.layer,left*width,top*height,span*width,depth*height);c.restore();
  }
  drawLanternLight(plate,t) {
    const c=this.ctx,b=this.imageBounds,w=this.width,h=this.height;
    const width=b.width*w,height=b.height*h;
    const flame=AsciiRenderer.lanternFlame(t),{light,sway,angle}=flame;
    const phase=positiveMod(t,ART_MOTION_PERIODS['lantern-light'])*Math.PI/6;
    const originX=b.x*w-w/2,originY=b.y*h-h/2;
    const outline=()=>{
      c.beginPath();
      for(const [index,[x,y]] of LANTERN_OUTLINE.entries()){
        if(index)c.lineTo(x*width,y*height);
        else c.moveTo(x*width,y*height);
      }
      c.closePath();
    };
    c.save();c.translate(originX,originY);
    this.drawLanternBounce(plate,flame,width,height);
    // Replace only the silhouette below the fixed ring with adjacent black paper.
    // A narrow strip keeps the sampled paper aligned vertically with the scene.
    c.save();outline();c.clip();
    const sourceX=clamp((b.x+.52*b.width)*plate.width,0,plate.width-1);
    c.drawImage(plate,sourceX,0,1,plate.height,-b.x*w,-b.y*h,w,h);
    c.restore();
    c.translate(.594*width,.743*height);
    c.rotate(angle);
    c.translate(-.594*width,-.743*height);
    c.save();outline();c.clip();c.drawImage(plate,-b.x*w,-b.y*h,w,h);c.restore();
    const x=(.592+.003*sway)*width,y=.858*height,r=height*.068;
    const ink=this.photoPalette==='original'?'255,153,35':rgb(this.p[4]).join(',');
    c.translate(x,y);c.globalCompositeOperation='screen';
    const glow=c.createRadialGradient(0,0,0,0,0,r);
    glow.addColorStop(0,`rgba(${ink},${.24+.70*light})`);
    glow.addColorStop(.35,`rgba(${ink},${.10+.36*light})`);
    glow.addColorStop(1,`rgba(${ink},0)`);
    c.fillStyle=glow;c.fillRect(-r,-r,r*2,r*2);
    // A pair of insects cross at different depths. Their wings catch the lamp
    // only on the lit side of the orbit.
    for(let i=0;i<2;i++){
      const orbit=phase*(2+i)+i*2.2;
      const dx=-r*(.82+.76*Math.cos(orbit)),dy=r*(.68*Math.sin(orbit*2+.3)-.47);
      const wing=r*(.042+.055*Math.abs(Math.sin(phase*(21+4*i))));
      c.save();c.translate(dx,dy);c.rotate(.5*Math.sin(orbit));
      c.globalAlpha=.22+.54/(1+Math.hypot(dx,dy)/r);
      c.fillStyle=`rgb(${ink})`;
      c.beginPath();c.ellipse(-wing*.5,-wing*.25,wing*.66,wing*.28,.5,0,Math.PI*2);
      c.ellipse(wing*.5,-wing*.25,wing*.66,wing*.28,-.5,0,Math.PI*2);c.fill();c.restore();
    }
    c.restore();
  }
  static reefPulse(t,arm) {
    return Math.max(0,Math.min(1,positiveMod(t-arm*.62,ART_MOTION_PERIODS['reef-pulse'])/5.6));
  }
  drawReefArms(plate,t) {
    const c=this.ctx,b=this.imageBounds,w=this.width,h=this.height;
    const span=b.width*w, height=b.height*h;
    const side=Math.min(640,Math.max(1,Math.ceil(height*.29*this.dpr)));
    if(!this.reefPatch || this.reefPatch.canvas.width!==side) {
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=side;
      const layer=canvas.getContext('2d'),middle=side/2;
      const feather=layer.createRadialGradient(middle,middle,middle*.57,middle,middle,middle);
      feather.addColorStop(0,'#000');feather.addColorStop(1,'#0000');
      this.reefPatch={canvas,layer,feather};
    }
    const {canvas,layer,feather}=this.reefPatch;
    const phase=positiveMod(t,ART_MOTION_PERIODS['reef-pulse'])*Math.PI/5;
    for(const [cx,cy,hingeX,hingeY,radius,delay,amplitude] of REEF_CURLS) {
      const x=(b.x+b.width*cx)*w,y=(b.y+b.height*cy)*h,r=radius*height;
      if(x+r<=0||x-r>=w||y+r<=0||y-r>=h)continue;
      const beat=phase-delay;
      const angle=amplitude*(Math.sin(beat)+.42*Math.sin(2*beat-.8));
      const px=(hingeX-cx)*span,py=(hingeY-cy)*height;
      layer.clearRect(0,0,side,side);layer.save();
      layer.translate(side/2,side/2);layer.scale(side/(2*r),side/(2*r));
      layer.translate(px,py);layer.rotate(angle);layer.translate(-px,-py);
      layer.imageSmoothingEnabled=this.scene.renderMode!=='dither';
      layer.drawImage(plate,-x,-y,w,h);
      layer.restore();
      layer.globalCompositeOperation='destination-in';
      layer.fillStyle=feather;layer.fillRect(0,0,side,side);
      layer.globalCompositeOperation='source-over';
      c.drawImage(canvas,x-r-w/2,y-r-h/2,2*r,2*r);
    }
  }
  drawReefPulse(t) {
    const c=this.ctx,b=this.imageBounds,w=this.width,h=this.height;
    const artHeight=b.height*h,artWidth=b.width*w;
    const age=positiveMod(t,ART_MOTION_PERIODS['reef-pulse'])*Math.PI/5;
    if(!this.reefGlow){
      const glow=document.createElement('canvas');
      glow.width=glow.height=64;
      const layer=glow.getContext('2d');
      const tint=this.photoPalette==='original'?'93,216,245':rgb(this.p[4]).join(',');
      const edge=layer.createRadialGradient(32,32,0,32,32,32);
      edge.addColorStop(0,`rgba(${tint},1)`);
      edge.addColorStop(1,`rgba(${tint},0)`);
      layer.fillStyle=edge;
      layer.fillRect(0,0,64,64);
      this.reefGlow=glow;
    }
    c.save();
    c.translate(b.x*w-w/2,b.y*h-h/2);
    c.globalCompositeOperation='screen';
    for(const [arm,[[x0,y0],[x1,y1],[x2,y2],[x3,y3]]] of REEF_ARMS.entries()){
      const head=AsciiRenderer.reefPulse(t,arm);
      const strength=Math.sin(Math.PI*head)*(.8+.2*Math.sin(age*3+arm*.61));
      if(strength<.01)continue;
      for(let i=0;i<7;i++){
        const p=Math.max(0,head-(6-i)*.028),q=1-p;
        const a=q*q*q,m=3*q*q*p,n=3*q*p*p,d=p*p*p;
        const x=(x0*a+x1*m+x2*n+x3*d)*artWidth;
        const y=(y0*a+y1*m+y2*n+y3*d)*artHeight;
        const r=artHeight*(.007+i*.0036);
        c.globalAlpha=strength*(i+1)*.057;
        c.drawImage(this.reefGlow,x-r,y-r,r*2,r*2);
      }
    }
    c.restore();
  }
  static skyStairPose(t) {
    const time = positiveMod(t, ART_MOTION_PERIODS['sky-stair']);
    const progress = (start, duration) => smoothstep(clamp((time-start)/duration,0,1));
    const dock = progress(0,5.4);
    const drift = progress(6.3,3);
    const flight = progress(9.3,12);
    const fold = progress(9.1,2.1);
    const boat = {
      x:-90+294*dock+10*drift-365*flight,
      y:507+(1-dock+drift*(1-flight))*.85*Math.sin(time*2.4)-175*flight-62*Math.sin(Math.PI*flight),
      fold, flap:fold*(.27+.65*Math.sin(time*3.2+.62*Math.sin(time*1.3))),
    };
    const seat = index => {
      const last=SKY_TREADS.length-1;
      if(index>last) return {x:829+Math.min(index-last,4)*11.5,y:185-Math.min(index-last,4)*1.5};
      const y=SKY_TREADS[clamp(index,0,last)];
      return {x:216+(507-y)*1.905,y};
    };
    const count=SKY_TREADS.length+4;
    const step=clamp((time-5.4)/.61,0,count);
    const index=Math.floor(step), fraction=step-index;
    const support=seat(index), from=seat(index-1), to=seat(index+1);
    const transfer=smoothstep(clamp((fraction-.09)/.75,0,1));
    const stride=smoothstep(fraction);
    const ground=from.y+(to.y-from.y)*stride;
    const depth=clamp((507-(support.y+ground)/2)/322,0,1);
    const scale=1-.49*depth;
    const swingLift=Math.sin(Math.PI*transfer);
    const moving={x:from.x+(to.x-from.x)*transfer,y:from.y+(to.y-from.y)*transfer-12.5*scale*swingLift};
    const feet=index%2?[support,moving]:[moving,support];
    const boatOffset=time<5.4?boat.x-204:0;
    const bob=time<5.4?boat.y-507:0;
    const climbLoad=clamp(step,0,1)*clamp(count-step,0,1);
    const footPose=feet.map((f,i)=>{
      const atFoot=1-.49*clamp((507-f.y)/322,0,1);
      const toeOff=f===moving ? 1-smoothstep(clamp(fraction/.33,0,1))
        : smoothstep(clamp((fraction-.64)/.36,0,1));
      return {x:f.x+boatOffset+(i?2:-2)*atFoot,y:f.y+bob+(i?.3:-.3)*atFoot,
        swing:f===moving?swingLift:0,tilt:.61*climbLoad*toeOff+(f===moving?Math.sin(2*Math.PI*transfer)*.2:0)};
    });
    // Hips move over a planted instep before the other heel clears the riser.
    const x=(support.x+from.x+(to.x-from.x)*stride)/2+boatOffset;
    const y=(support.y+ground)/2+bob;
    const climbing=step>0 && step<count;
    return {time,boat,x,y,scale,feet:footPose,climbing,
      swing:climbing?Math.sin(Math.PI*step):0,
      compress:climbing?Math.sin(2*Math.PI*fraction)*1.55:0,
      lean:climbing?2.5+2.5*Math.sin(Math.PI*fraction):.4*Math.sin(time*2.4),
      hidden:x>869 || x< -30};
  }

  drawSkyStair(t) {
    const pose=AsciiRenderer.skyStairPose(t);
    const c=this.ctx,b=this.imageBounds,w=this.width,h=this.height;
    const [ink,coat,light,paper,fold]=this.photoPalette==='original'
      ? ['#263749','#935742','#bf8060','#e7d8b1','#8499a4']
      : [this.p[1],this.p[2],this.p[3],this.p[4],this.p[3]];
    c.save();
    c.translate(b.x*w-w/2,b.y*h-h/2);
    c.scale(b.width*w/960,b.height*h/540);
    const shape=(color,points)=>{
      c.fillStyle=color;c.beginPath();c.moveTo(points[0],points[1]);
      for(let i=2;i<points.length;i+=2)c.lineTo(points[i],points[i+1]);
      c.closePath();c.fill();
    };
    const {boat}=pose;
    if(boat.x> -75 && boat.x<1030){
      c.save();c.translate(boat.x,boat.y);
      const f=boat.fold, roll=boat.flap;
      c.rotate(f*(-.09+.055*roll));
      const crease=(a,b)=>a.map((v,i)=>v+(b[i]-v)*f);
      if(f<1){
        c.save();c.globalAlpha=.21*(1-f);c.scale(1,-.4);
        shape(ink,[-50,-5,-14,5,24,4,48,-8,12,1]);c.restore();
        c.strokeStyle=paper;c.globalAlpha=.58*(1-f);c.lineWidth=.7;c.beginPath();
        c.moveTo(-67,5);c.quadraticCurveTo(-39,8,-22,5);c.moveTo(13,6);c.lineTo(41,5);c.stroke();c.globalAlpha=1;
      }
      // The original hull creases become the swept wings and keel of a paper dart.
      shape(paper,crease([-49,-6,-15,4,21,5,49,-9,10,-3],[-54,-2,-2,2,36,13+5*roll,14,-1,36,-22-6*roll]));
      shape(fold,crease([-49,-6,-14,4,22,5,28,2],[-54,-2,-2,2,36,13+5*roll,9,1]));
      shape('#f4e7c9',crease([-16,0,2,-15,15,0],[-54,-2,36,-22-6*roll,9,1]));
      shape('#bac3bd',crease([2,-15,20,-4,35,-7,15,0],[36,-22-6*roll,24,-6,13,3,9,1]));
      c.strokeStyle=fold;c.globalAlpha=.5;c.lineWidth=.8;c.beginPath();
      const seam=crease([-48,-6,-10,2,16,2],[-48,-2,-12,-2,10,-1]);c.moveTo(seam[0],seam[1]);c.lineTo(seam[2],seam[3]);c.lineTo(seam[4],seam[5]);c.stroke();
      c.restore();
    }
    if(pose.hidden){c.restore();return;}
    // The far jamb hides the person as they step into the painted black opening.
    if(pose.x>814){c.beginPath();c.rect(-50,-80,907,700);c.clip();}
    c.translate(pose.x,pose.y);c.scale(pose.scale,pose.scale);
    const rise=pose.climbing ? 4.4 : 6;
    const hi=pose.compress-rise, lean=pose.lean, swing=pose.swing;
    if(pose.climbing && pose.x<817){
      c.fillStyle=ink;
      for(const foot of pose.feet){
        c.globalAlpha=.28*(1-foot.swing);
        c.beginPath();c.ellipse((foot.x-pose.x)/pose.scale+2,(foot.y-pose.y)/pose.scale+.5,6.5,1.1,-.06,0,2*Math.PI);c.fill();
      }
      c.globalAlpha=1;
    }
    const legs=pose.feet.map((foot,i)=>{
      // Roll the heel upward around the planted toe before the ankle swings through.
      const cs=Math.cos(foot.tilt),sn=Math.sin(foot.tilt);
      const ankle=[(foot.x-pose.x)/pose.scale+5-6*cs+3*sn,(foot.y-pose.y)/pose.scale-6*sn-3*cs];
      const hip=[(i?1:-2.2)-1,-41+hi];
      const dx=ankle[0]-hip[0],dy=ankle[1]-hip[1],span=Math.max(1,Math.hypot(dx,dy));
      const bend=Math.sqrt(Math.max(0,24.5**2-span**2/4));
      return {ankle,foot,hip,knee:[(hip[0]+ankle[0])/2+dy/span*bend,(hip[1]+ankle[1])/2-dx/span*bend]};
    });
    const leg=({ankle:[ax,ay],knee:[kx,ky],hip:[hx,hy],foot},near)=>{
      c.fillStyle=near?'#53606a':ink;
      c.beginPath();c.moveTo(hx-5,hy-2);
      c.quadraticCurveTo(hx-3,(hy+ky)/2,kx-3,ky+1);
      c.lineTo(ax-2.8,ay);c.lineTo(ax+2.6,ay+.2);
      c.quadraticCurveTo(kx+2,ky+6,kx+4,ky);
      c.quadraticCurveTo(kx+3,ky-8,hx+5,hy);c.closePath();c.fill();
      c.save();c.translate(ax,ay);c.rotate(foot.tilt);
      shape(ink,[-3,-3,2,-2,4,0,8,1.1,8.5,2.7,-3.1,2.9]);c.restore();
    };
    leg(legs[0],false);leg(legs[1],true);
    c.translate(0,hi);
    c.save();c.translate(5.5+lean,-64);c.rotate(.16-.29*swing);
    c.fillStyle=ink;c.beginPath();c.moveTo(-2,-2);c.quadraticCurveTo(2,-5,4,0);
    c.lineTo(5,10);c.lineTo(12,16);c.lineTo(11,19);c.lineTo(2,14);c.closePath();c.fill();
    shape(paper,[11,15,14,15,17,18,16,20,12,19]);c.restore();
    // A cropped jacket, raised heel and swinging cuff keep the knees readable.
    c.fillStyle=coat;c.beginPath();c.moveTo(-8+lean,-66);
    c.quadraticCurveTo(-5+lean,-73,3+lean,-72);
    c.quadraticCurveTo(9+lean,-69,8+lean,-60);
    c.quadraticCurveTo(6,-51,8,-40);c.lineTo(4,-35);c.lineTo(-10,-38);
    c.quadraticCurveTo(-7,-48,-8+lean,-66);c.fill();
    shape(light,[-6+lean,-64,-4+lean,-69,-1+lean,-69,-3,-46,-6,-41]);
    c.strokeStyle=ink;c.globalAlpha=.42;c.lineWidth=.7;c.beginPath();
    c.moveTo(-4,-42);c.lineTo(5,-40);c.moveTo(-2,-56);c.quadraticCurveTo(-3,-48,-1,-45);
    c.moveTo(1,-47);c.lineTo(5,-48);c.stroke();c.globalAlpha=1;
    c.save();c.translate(1.5+lean,-66);c.rotate(.06+.40*swing);
    c.fillStyle=coat;c.beginPath();c.moveTo(-3,-1);c.quadraticCurveTo(2,-3,4,1);
    c.lineTo(5,14);c.lineTo(11,23);c.lineTo(7.5,25);c.lineTo(.5,16);c.closePath();c.fill();
    shape(paper,[7,23,10,21,13,24,13,26.5,10,27,8,25]);c.restore();
    // A strip of scarf changes curvature in the updraft while the torso takes weight.
    const wind=Math.sin(pose.time*2.15)+.45*Math.sin(pose.time*4.1);
    c.fillStyle=paper;c.beginPath();c.moveTo(1+lean,-71);
    c.quadraticCurveTo(-8,-68,-14,-69+wind*1.7);
    c.quadraticCurveTo(-18,-70+wind*1.6,-22,-66+wind*2.1);
    c.lineTo(-20,-64+wind*2.1);c.quadraticCurveTo(-15,-68+wind,-10,-67+wind);
    c.lineTo(1+lean,-68);c.fill();
    c.save();c.translate(2.5+lean,-76);c.rotate(-.06+swing*.035);
    c.fillStyle='#c59e7d';c.beginPath();c.moveTo(-4,-2);
    c.quadraticCurveTo(-3,-8,3,-7);c.quadraticCurveTo(7,-5,6,-1);
    c.lineTo(8,1);c.lineTo(6.2,2);c.quadraticCurveTo(5.5,6,1,5);c.lineTo(-1,8);c.lineTo(-4,4);c.fill();
    c.fillStyle=ink;c.beginPath();c.moveTo(-4.4,3);c.quadraticCurveTo(-8,-5,-2,-8);
    c.quadraticCurveTo(3,-10,6,-6);c.quadraticCurveTo(8,-5,8,-3);c.lineTo(1,-4);c.lineTo(-1,-1);c.closePath();c.fill();c.restore();
    c.restore();
  }
  static cardGlint(t) {
    const phase=positiveMod(t,ART_MOTION_PERIODS['card-glint']);
    return phase>1.6&&phase<3.8?(phase-1.6)/2.2:null;
  }
  drawCardGlint(t) {
    const phase=AsciiRenderer.cardGlint(t);
    if(phase===null)return;
    const c=this.ctx,b=this.imageBounds,w=this.width,h=this.height;
    const width=b.width*w,height=b.height*h;
    const card=[[.606,.666],[.727,.626],[.741,.759],[.631,.797],[.633,.772],[.618,.738]];
    c.save();
    c.translate(b.x*w-w/2,b.y*h-h/2);
    c.beginPath();
    for(const [i,[x,y]] of card.entries()){
      if(i===0)c.moveTo(x*width,y*height);
      else c.lineTo(x*width,y*height);
    }
    c.closePath();
    c.clip();
    const x=(.585+phase*.178)*width;
    const sheen=c.createLinearGradient(x-width*.024,height*.67,x+width*.024,height*.70);
    const tint=this.photoPalette==='original'?'255,232,196':rgb(this.p[4]).join(',');
    sheen.addColorStop(0,`rgba(${tint},0)`);
    sheen.addColorStop(.46,`rgba(${tint},${.23*Math.sin(phase*Math.PI)})`);
    sheen.addColorStop(.65,`rgba(${tint},${.1*Math.sin(phase*Math.PI)})`);
    sheen.addColorStop(1,`rgba(${tint},0)`);
    c.globalCompositeOperation='screen';
    c.fillStyle=sheen;
    c.fillRect(width*.60,height*.62,width*.15,height*.19);
    c.restore();
  }
  static vinylReflection(t) {
    const phase=positiveMod(t,ART_MOTION_PERIODS['vinyl-reflection']);
    return phase>1.1&&phase<4.7?smoothstep((phase-1.1)/3.6):null;
  }
  drawVinylReflection(t) {
    const phase=AsciiRenderer.vinylReflection(t);
    if(phase===null)return;
    const c=this.ctx,b=this.imageBounds,w=this.width,h=this.height;
    const artWidth=b.width*w,artHeight=b.height*h;
    const closeUp=this.scene.artMotion==='vinyl-collar';
    const folds=closeUp?VINYL_COLLAR_FOLDS:VINYL_FOLDS;
    const x=(closeUp ? .10+phase*1.04 : .23+phase*.79)*artWidth,radius=artWidth*.082;
    const tint=this.photoPalette==='original'?'182,220,250':rgb(this.p[4]).join(',');
    c.save();
    c.translate(b.x*w-w/2,b.y*h-h/2);
    c.globalCompositeOperation='screen';
    c.lineJoin='round';
    c.lineCap='round';
    const light=c.createLinearGradient(x-radius,0,x+radius,0);
    light.addColorStop(0,`rgba(${tint},0)`);
    light.addColorStop(.45,`rgba(${tint},.52)`);
    light.addColorStop(.54,`rgba(${tint},.94)`);
    light.addColorStop(1,`rgba(${tint},0)`);
    c.strokeStyle=light;
    c.beginPath();
    for(const [[x0,y0],...points] of folds){
      c.moveTo(x0*artWidth,y0*artHeight);
      for(const [x,y] of points)c.lineTo(x*artWidth,y*artHeight);
    }
    c.globalAlpha=.14;
    c.lineWidth=artHeight*.008;
    c.stroke();
    c.globalAlpha=.64;
    c.lineWidth=artHeight*.0018;
    c.stroke();
    c.restore();
  }
  static landscapeAsset(scene) {
    return isFilmLandscape(scene) ? 'art/' + scene.artMotion + '.mp4' : null;
  }
  updateLandscapeOwner(wanted) {
    const i=landscapePlayers.indexOf(this);
    if(wanted && !this.landscapeFailed){
      if(i<0){
        landscapePlayers.at(-1)?.releaseLandscape();
        landscapePlayers.push(this);
      }
      if(landscapePlayers.at(-1)===this && !this.landscape)this.loadLandscape();
    }else if(i>=0){
      const wasActive=i===landscapePlayers.length-1;
      landscapePlayers.splice(i,1);
      this.releaseLandscape();
      if(wasActive)landscapePlayers.at(-1)?.loadLandscape();
    }
  }
  releaseLandscape() {
    const clip=this.landscape;
    if(!clip)return;
    this.landscape=null;
    this.removeDesktopFilm(clip);
    clip.controller.abort();
    clip.video.pause();
    clip.video.removeAttribute('src');
    clip.video.load();
    if(clip.url)URL.revokeObjectURL(clip.url);
    this.landscapePlate=null;this.landscapeFiltered=null;
    this.landscapeFrameKey='';this.brailleFilmSample=null;
  }
  get presentingFilm() {return Boolean(this.landscape?.desktopFraming);}
  presentDesktopFilm(clip) {
    const scene=this.scene;
    if(!(this.desktopFilm || this.previewFilm) || this.landscapeSeeking || !this.running || !clip.playing
      || scene.animation==='still' || scene.speed===0 || scene.renderMode!=='painted'
      || scene.palette!=='original' || scene.grain>0 || scene.atmosphere!=='none')return false;
    const video=clip.video;
    if(!clip.desktopFraming){
      video.setAttribute('aria-hidden','true');
      Object.assign(video.style,{position:this.previewFilm?'absolute':'fixed',inset:'0',width:'100%',height:'100%',
        display:'block',pointerEvents:'none',objectFit:'cover'});
      this.canvas.after(video);
    }
    if(clip.desktopFraming!==scene.framing){
      const [x,y,zoom]=scene.framing;
      const position=`${x*100}% ${y*100}%`;
      video.style.objectPosition=position;
      video.style.transformOrigin=position;
      video.style.transform=`scale(${zoom})`;
      clip.desktopFraming=scene.framing;
    }
    // Studio uses its canvas dimensions for exports. The desktop has a dedicated
    // viewport and can release its backing until a still or effect needs it.
    if(this.desktopFilm && (this.canvas.width!==1 || this.canvas.height!==1))this.canvas.width=this.canvas.height=1;
    return true;
  }
  removeDesktopFilm(clip,freeze=true) {
    if(!clip?.desktopFraming)return;
    if(freeze && !this.suspended){
      if(this.desktopFilm)this.sizeDrawingBuffer();
      // A hidden WebKit media layer can suppress pixel delivery even at
      // HAVE_ENOUGH_DATA. The existing cropped poster also covers that case.
      const poster=this.imagePlates[0];
      if(poster)this.ctx.drawImage(poster,0,0,this.width,this.height);
      if(clip.video.readyState>=2)this.imageBounds=this.imageCrop(this.ctx,clip.video,this.width,this.height);
    }
    clip.video.remove();
    clip.desktopFraming=null;
  }
  loadLandscape() {
    if(this.landscape || !isFilmLandscape(this.scene) || this.dead)return;
    const controller=new AbortController(), video=document.createElement('video');
    const clip={controller,video,url:null,playing:false};
    this.landscape=clip;
    video.muted=true;video.defaultMuted=true;video.playsInline=true;video.loop=true;video.preload='auto';
    clip.ready=(async()=>{
      const asset=AsciiRenderer.landscapeAsset(this.scene);
      let src=this.landscapeSource ? await this.landscapeSource(this.scene.artMotion) : asset;
      if(controller.signal.aborted)return false;
      if(typeof src==='string'){
        const url=new URL(src,document.baseURI);
        if(url.protocol!==location.protocol || url.host!==location.host)throw Error('Landscape film must be local.');
        // WKWebView custom protocols differ in range-request support. One bounded
        // Blob gives the media decoder random access in both Studio and portable HTML.
        const res=await fetch(url,{signal:controller.signal});
        if(!res.ok)throw Error('The landscape film is unavailable.');
        src=await res.blob();
      }
      if(!(src instanceof Blob) || src.size<1 || src.size>42*1024*1024)throw Error('Invalid landscape film.');
      if(controller.signal.aborted)return false;
      clip.url=URL.createObjectURL(src.type==='video/mp4'?src:new Blob([src],{type:'video/mp4'}));
      const ready=this.waitLandscapeEvent(clip,'loadeddata');
      video.src=clip.url;
      video.load();
      await ready;
      if(controller.signal.aborted)return false;
      video.width=video.videoWidth;video.height=video.videoHeight;
      if(!video.width || !video.height || !Number.isFinite(video.duration) || video.duration<=0)throw Error('Unreadable landscape film.');
      if(!this.landscapeSeeking)this.resumeLandscape(clip);
      return true;
    })().catch(()=>{
      if(!controller.signal.aborted){this.landscapeFailed=true;this.updateLandscapeOwner(false);}
      return false;
    });
    return clip;
  }
  waitLandscapeEvent(clip,event) {
    const video=clip.video, signal=clip.controller.signal;
    return new Promise((resolve,reject)=>{
      const finish=(ok)=>{
        clearTimeout(timer);
        video.removeEventListener(event,ready);video.removeEventListener('error',fail);
        signal.removeEventListener('abort',fail);
        if(ok)resolve();else reject(Error('Could not decode this landscape frame.'));
      };
      const ready=()=>finish(true), fail=()=>finish(false), timer=setTimeout(fail,8000);
      video.addEventListener(event,ready,{once:true});video.addEventListener('error',fail,{once:true});
      signal.addEventListener('abort',fail,{once:true});
      if(signal.aborted)fail();
    });
  }
  resumeLandscape(clip) {
    const video=clip.video;
    if(!this.running || !video.videoWidth || this.landscapeSeeking || clip.controller.signal.aborted)return;
    clip.usePoster=false;
    video.currentTime=positiveMod(this.motionTime(this.time),video.duration);
    video.playbackRate=this.scene.speed;
    video.play().then(()=>{clip.playing=true;},()=>{clip.playing=false;});
  }
  async renderAt(seconds) {
    if(!isFilmLandscape(this.scene) || this.scene.speed===0 || this.scene.animation==='still'){
      this.render(seconds,true);return;
    }
    this.landscapeSeeking=true;
    this.updateLandscapeOwner(true);
    const clip=this.landscape;
    if(!clip || !await clip.ready)throw Error('Could not load the film for this export.');
    const video=clip.video;
    video.pause();
    const frames=Math.round(video.duration*25);
    const index=Math.floor(positiveMod(this.motionTime(seconds),video.duration)*25+1e-6)%frames;
    const target=Math.min(video.duration-.001,(index+.5)/25);
    clip.usePoster=index===0;
    if(!clip.usePoster && (video.seeking || Math.abs(video.currentTime-target)>.001)){
      // seeked can fire before WebKit has replaced the frame drawImage reads.
      // Register before seeking, and wait for the requested presentation timestamp.
      let callback;
      const presented=typeof video.requestVideoFrameCallback==='function' && new Promise(resolve=>{
        const receive=(_,frame)=>{
          if(Math.abs(frame.mediaTime-index/25)<.035)resolve(true);
          else callback=video.requestVideoFrameCallback(receive);
        };
        callback=video.requestVideoFrameCallback(receive);
      });
      try{
        const ready=this.waitLandscapeEvent(clip,'seeked');
        video.currentTime=target;
        await ready;
        // Engines can withhold presentation callbacks for an offscreen export.
        // Give their completed seek two presentation intervals to reach the canvas.
        await Promise.race([...(presented?[presented]:[]),new Promise(resolve=>setTimeout(resolve,80))]);
        if(clip.controller.signal.aborted)throw Error('Landscape frame was cancelled.');
      }finally{if(callback!==undefined)video.cancelVideoFrameCallback(callback);}
    }
    this.render(seconds,true);
  }
  drawLandscapeFrame(t,retainFrame=false) {
    const clip=this.landscape, s=this.scene;
    if(!clip)return false;
    if(clip.usePoster || s.animation==='still' || s.speed===0){
      this.removeDesktopFilm(clip);
      this.landscapeFrameKey='';this.brailleFilmSample=null;
      return false;
    }
    if(clip.video.readyState<2 || !clip.video.videoWidth)return clip.hasPainted && !this.landscapeSeeking;
    const video=clip.video;
    if(!this.landscapeSeeking && this.running){
      if(video.playbackRate!==s.speed)video.playbackRate=s.speed;
      const desired=positiveMod(t,video.duration),distance=Math.abs(video.currentTime-desired);
      // The scene clock freezes across background/sleep gaps. Keep the same phase
      // at resume; WebKit engines that restrict muted autoplay use timed seeks.
      if(!video.seeking && (clip.playing ? Math.min(distance,video.duration-distance)>.4 : distance>.08)){
        video.currentTime=desired;
      }
    }
    if(this.presentDesktopFilm(clip)){clip.hasPainted=true;return true;}
    this.removeDesktopFilm(clip);
    const c=this.ctx;
    if(s.renderMode==='painted' && this.photoPalette==='original'){
      this.imageBounds=this.imageCrop(c,video,this.width,this.height);
    }else{
      // Reuse a bounded work surface for edited treatments. Keep native detail
      // in the stock Painted look and retain the same glyph / dither algorithms as photos.
      const key=this.size+':'+Math.floor(video.currentTime*25);
      const cached=key===this.landscapeFrameKey && this.landscapeFiltered;
      if(cached && retainFrame && !this.landscapeSeeking && s.renderMode!=='painted' && s.atmosphere==='none')return true;
      // Glyph plates have transparent paper; clear the previous pose and atmosphere.
      c.fillStyle=s.renderMode==='painted'?this.p[0]:this.photoPaper;
      c.fillRect(0,0,this.width,this.height);
      if(!cached){
        this.landscapeFilterActive=true;
        try{this.landscapeFiltered=this.imagePlateFor(video);}
        finally{this.landscapeFilterActive=false;}
        this.landscapeFrameKey=key;
      }
      c.save();c.imageSmoothingEnabled=s.renderMode!=='dither';
      c.drawImage(this.landscapeFiltered,0,0,this.width,this.height);c.restore();
    }
    if(s.renderMode==='painted')this.drawGrain(t);
    this.drawAtmosphere(t);
    clip.hasPainted=true;
    return true;
  }
  drawImageAnimation(t) {
    const c=this.ctx,w=this.width,h=this.height,s=this.scene;this.prepareImagePlates();
    c.fillStyle=s.renderMode==='painted'?this.p[0]:this.photoPaper;c.fillRect(0,0,w,h);if(!this.imagePlates.length)return;
    if(hasPhotoNature(s)){
      const plate=this.imagePlates[0],patch=this.vegetationPlates?.get(plate);
      if(!plate)return;
      c.save();c.imageSmoothingEnabled=s.renderMode!=='dither';c.drawImage(plate,0,0,w,h);
      if(hasVegetationWind(s)&&patch?.bounds){
        if(s.vegetationWind==='pointer')this.updateInputs(this.time);
        this.windProjector??=new WindProjector();
        patch.draw(c,w,h,this.time,s.vegetationWind==='pointer'?this.pointer:null,this.windProjector);
      }
      if(s.butterflyPass&&patch){
        const flight=butterflyPose(this.time,patch.horizon);
        if(flight)drawButterflyPrint(this,patch,flight);
      }
      c.restore();
      if(s.renderMode==='painted')this.drawGrain(t);
      this.drawAtmosphere(t);
      return;
    }
    const moving=s.animation!=='still'&&s.speed>0,wingbeat=s.animation==='wingbeat'&&s.wingRig==='luna';
    const pose=moving?this.growlPose(t):{from:0,to:0,mix:0,intensity:0};
    const portrait=this.portraitRig&&moving&&!s.artMotion&&s.animation==='breathe';
    const lids=portrait&&this.portraitRig!==3?portraitLids(this.portraitRig,t):null;
    const wolf=this.wolfRig&&moving&&s.animation==='growl';
    const breathing=moving&&!s.artMotion&&!wolf&&!portrait&&(s.animation==='breathe'||s.animation==='growl'),breath=breathing?Math.sin(t*1.4)*.004:0;
    const drift=moving&&!s.artMotion&&s.animation==='drift',dx=drift?Math.sin(t*.25)*w*.004:0,dy=drift?Math.sin(t*.19)*h*.003:breathing?Math.sin(t*1.4)*h*.0015:0;
    const tension=wolf?0:pose.intensity*(.00055*Math.sin(t*7.2)+.00025*Math.sin(t*11.3));
    c.save();if(s.renderMode==='dither')c.imageSmoothingEnabled=false;c.translate(w/2+dx+tension*w,h/2+dy);const zoom=moving&&!wolf&&!portrait&&!wingbeat&&!s.artMotion?1.014+breath+pose.intensity*.008:1;c.scale(zoom,zoom);
    const from=this.imagePlates[pose.from]||this.imagePlates.find(Boolean),to=this.imagePlates[pose.to]||from;
    // Add weighted plates over the cleared background. Ordinary source-over
    // leaves the previous glyphs visible through transparent areas of the next cel.
    c.globalAlpha=!wolf&&to!==from?1-pose.mix:1;
    if(lids)this.drawPortraitLids(from,lids);else if(wolf)this.drawWolfGrowl(t,pose);else if(wingbeat&&moving)this.drawWingbeatPlate(from,t);else this.drawImagePlate(from,t,breathing);
    if(!wolf&&to!==from&&pose.mix>0){c.globalCompositeOperation='lighter';c.globalAlpha=pose.mix;this.drawImagePlate(to,t,breathing);}
    c.globalCompositeOperation='source-over';c.globalAlpha=1;
    if(s.artMotion==='sky-stair'&&this.imageBounds)this.drawSkyStair(moving?t:0);
    if(s.artMotion==='delay-line'&&this.imageBounds)this.drawDelayLine(moving?t:0);
    if(moving&&this.imageBounds){
      if(s.artMotion==='torii-flurry')this.drawToriiWater(t);
      if(s.artMotion==='courtyard-cat')this.drawCourtyardCat(t);
      if(s.artMotion==='atlas-spiral')this.drawTideAtlas(from,t);
      if(s.artMotion==='lantern-light')this.drawLanternLight(from,t);
      if(s.artMotion==='reef-pulse'){this.drawReefArms(from,t);this.drawReefPulse(t);}
      if(s.artMotion==='card-glint')this.drawCardGlint(t);
      if(s.artMotion==='vinyl-reflection'||s.artMotion==='vinyl-collar')this.drawVinylReflection(t);
    }
    if(s.glow&&Array.isArray(s.eyePoints)&&s.renderMode==='painted'&&this.imagePlates.length===1&&!s.frames?.length){
      // Expression cels contain their own eye glow; fixed rest coordinates would
      // drift below the eyes when the brow tightens in the roar drawing.
      const b=this.imageBounds||{x:0,y:0,width:1,height:1};
      for(const point of s.eyePoints){
        if(!Array.isArray(point)||point.length!==2)continue;
        const x=(b.x+point[0]*b.width)*w-w/2,y=(b.y+point[1]*b.height)*h-h/2,r=Math.max(3,w*.009);
        const glow=c.createRadialGradient(x,y,0,x,y,r);glow.addColorStop(0,'#ff9b4870');glow.addColorStop(.3,'#ff452849');glow.addColorStop(1,'#ff381000');
        c.globalCompositeOperation='screen';c.globalAlpha=s.glow*(.55+pose.intensity*.4)*(lids?1-.95*Math.max(...lids):1);c.fillStyle=glow;c.fillRect(x-r,y-r,r*2,r*2);
      }
    }
    c.restore();
    if(wolf||portrait)this.drawPortraitMotion(wolf?3:this.portraitRig,wolf?t+this.growlOffset:t);
    if(s.renderMode==='painted')this.drawGrain(t);this.drawAtmosphere(t);
  }
  drawGrain(t) {
    if(!this.scene.grain)return;const c=this.ctx;
    if(!this.grainPatterns.length){
      const noise=random(9317);
      for(let frame=0;frame<4;frame++){
        const tile=document.createElement('canvas');tile.width=tile.height=128;
        const ctx=tile.getContext('2d'),pixels=ctx.createImageData(128,128);
        for(let i=0;i<pixels.data.length;i+=4){
          const value=Math.floor(noise()*256);
          pixels.data[i]=pixels.data[i+1]=pixels.data[i+2]=value;pixels.data[i+3]=255;
        }
        ctx.putImageData(pixels,0,0);this.grainPatterns.push(c.createPattern(tile,'repeat'));
      }
    }
    c.save();c.globalCompositeOperation='soft-light';c.globalAlpha=this.scene.grain*.28;c.fillStyle=this.grainPatterns[Math.abs(Math.floor(t*7))%this.grainPatterns.length];c.fillRect(0,0,this.width,this.height);c.restore();
  }
  drawGlitter(t) {
    const c=this.ctx,w=this.width,h=this.height;
    c.save();
    for(let i=0;i<36;i++){
      const [sx,sy,depth,offset]=this.stars[i];
      const phase=positiveMod(t/8+offset/6.28,1);
      if(phase>=.34)continue;
      const pulse=Math.sin(Math.PI*phase/.34);
      const x=positiveMod(sx/1000+Math.sin(phase*Math.PI*2)*.004,1)*w;
      const y=positiveMod(sy/625-Math.sin(phase*Math.PI)*.008*depth,1)*h;
      const glint=i%5===0,radius=glint?1.55+depth*1.25:.55+depth*.75;
      c.globalAlpha=pulse*pulse*(.22+depth*.53);
      c.fillStyle=i%3?'#fae0ae':'#cce8ff';
      c.beginPath();
      if(glint){
        const halfStroke=radius*.175;
        c.rect(x-radius,y-halfStroke,radius*2,halfStroke*2);
        c.rect(x-halfStroke,y-radius,halfStroke*2,radius*2);
      }else c.arc(x,y,radius,0,Math.PI*2);
      c.fill();
    }
    c.restore();
  }
  // The shore starts at x=.60. The fish rises through the clear water to its left,
  // then dives. Its split wake continues across the print after the body fades.
  static toriiFish(t) {
    const time=positiveMod(t,16);
    if(time<=2||time>=13.8)return null;
    const u=clamp((time-2)/10,0,1),turn=Math.PI*2;
    return {x:.302+.232*u+.008*Math.sin(turn*u),y:.758-.038*u+.004*Math.sin(turn*u),
      beat:turn*(u*6+.10*Math.sin(turn*u)),body:smoothstep((time-2)/1.7)*smoothstep((11.9-time)/2.3),
      wake:smoothstep((time-2.1)/2.4)*smoothstep((13.8-time)/2.7),spread:clamp((time-10.5)/3.3,0,1)};
  }
  drawToriiWater(t) {
    const pose=AsciiRenderer.toriiFish(t);
    if(!pose)return;
    const b=this.imageBounds,w=b.width*this.width,h=b.height*this.height;
    const xStep=.0145*w,yStep=.0081*h;
    const rw=clamp(Math.round(xStep*8.4*this.dpr),24,384),rh=clamp(Math.round(yStep*8*this.dpr),14,160);
    let patch=this.toriiWater;
    if(!patch||patch.canvas.width!==rw||patch.canvas.height!==rh){
      const canvas=document.createElement('canvas');canvas.width=rw;canvas.height=rh;
      const ctx=canvas.getContext('2d');
      patch=this.toriiWater={canvas,ctx,pixels:ctx.createImageData(rw,rh)};
    }
    const data=patch.pixels.data,original=this.photoPalette==='original';
    const water=original?[159,172,165]:rgb(this.p[3]),flank=original?[168,134,96]:rgb(this.p[4]);
    for(let i=0;i<rw;i++){
      const x=(i+.5)/rw*8.4-7,back=-x;
      const spine=.27*clamp(-x,0,2)*Math.sin(pose.beat+1.75*x);
      const girth=.80*Math.sqrt(Math.max(0,1-((x+.11)/1.07)**2));
      const tail=clamp((-x-.93)/.84,0,1);
      const fin=x<-.86 && x>-1.88 ? .13+.69*tail:0;
      const finSplit=x<-1.48 ? (-1.48-x)*.83:0;
      const shell=Math.max(girth,fin);
      const dorsal=.49*clamp(1-Math.abs((x+.32)/.42),0,1);
      const pectoral=(.23+.12*Math.sin(pose.beat*.5))*clamp(1-Math.abs((x-.20)/.30),0,1);
      const opening=.37+.43*back+.20*pose.spread+.07*Math.sin(1.5*back-pose.beat*.13);
      const ripple=clamp((back+.4)/.8,0,1)*clamp((6.7-back)/3.8,0,1)*pose.wake;
      for(let j=0;j<rh;j++){
        const y=(j+.5)/rh*8-4,side=Math.abs(y+.40),q=y-spine;
        const edge=shell+(q<0?dorsal:pectoral);
        const fish=shell>0?clamp((edge-Math.abs(q))/.25,0,1)*(finSplit?clamp((Math.abs(q)-finSplit)/.15,0,1):1)*pose.body:0;
        const ridge=clamp((q+.72)/1.28,0,1),line=clamp(1-Math.abs(q+.25)/.22,0,1)*girth;
        const band=clamp(1-Math.abs(side-opening)/.23,0,1)+.41*clamp(1-Math.abs(side-opening-.59)/.18,0,1);
        const wake=clamp(band*ripple*.49,0,1),a=fish*.77+wake*(1-fish*.77),idx=(j*rw+i)*4;
        const cheek=clamp(1-Math.abs((x-.49)/.32)-Math.abs((q+.11)/.47),0,1);
        const lit=.10+.57*ridge+.31*line+.32*cheek;
        for(let k=0;k<3;k++){
          const shadow=k===0?17:k===1?32:42,body=shadow+(flank[k]-shadow)*lit;
          data[idx+k]=a ? (body*fish*.77+water[k]*wake*(1-fish*.77))/a:0;
        }
        data[idx+3]=255*a;
      }
    }
    patch.ctx.putImageData(patch.pixels,0,0);
    this.ctx.drawImage(patch.canvas,(b.x+pose.x*b.width)*this.width-this.width/2-7*xStep,
      (b.y+pose.y*b.height)*this.height-this.height/2-4*yStep,8.4*xStep,8*yStep);
  }
  // Coordinates and radii are measured on the original Torii print. A seeded particle keeps
  // its depth, and the sixteen transient particles fall from three snow-laden pine tips.
  static toriiSnow(t, index, seed, out = {}) {
    const time = positiveMod(t, 16), cycle = time / 16, turn = 2 * Math.PI;
    const sx = seed[0] / 1000, sy = seed[1] / 625, z = (seed[2] - .1) / .9, angle = seed[3];
    if (index >= 52) {
      const branch = (index - 52) % 3;
      const age = time - (4.3 + .64 * branch + .8 * sx);
      const life = 2.9 + sy * 2.2;
      if (age <= 0 || age >= life) return null;
      const travel = age / life;
      const startX = branch === 0 ? .444 : branch === 1 ? .586 : .669;
      const startY = branch === 0 ? .267 : branch === 1 ? .119 : .103;
      out.x = startX + (z-.5)*.025 - (.14+.16*sx)*travel + .014*Math.sin(age*3+angle)*travel;
      out.y = startY + (.23+.20*sy)*travel**1.55;
      out.radius = .0014 + .0015*z;
      out.opacity = .87*Math.min(1, age/.22, (life-age)/.7);
      out.tilt = -.58+.37*Math.cos(age*3+angle);
    } else {
      const layer = index < 20 ? 0 : index < 40 ? 1 : 2;
      const depth = .21 + .29*layer + .16*z;
      const fall = positiveMod(sy + cycle*(layer+1), 1);
      const sweep = Math.max(0, Math.cos(turn*(cycle-.34-.12*(1-sx))))**4;
      out.x = -.10 + 1.20*positiveMod(sx + .015*depth*Math.sin(turn*(cycle*2+sy)) - depth*.13*sweep, 1);
      out.y = -.04 + fall*(layer === 0 ? .70 : 1.10);
      const tumble=Math.sin(turn*cycle*(layer+2)+angle);
      if(layer===2)out.x+=.012*tumble*depth+.008*Math.sin(turn*cycle*5+angle);
      out.radius = layer===2 ? (.0042+.0022*z)*(.88+.12*tumble) : .0008+.0021*depth*depth;
      out.opacity = (.34+.44*depth)*Math.min(1, fall/.025, (1-fall)/.08);
      out.tilt = -.72*sweep+(layer===2?.58:.18)*tumble;
    }
    return out;
  }
  drawToriiSnow(t) {
    const c = this.ctx, b = this.imageBounds;
    if (!b) return;
    const pose = this.toriiParticle ||= {};
    c.save(); c.fillStyle = '#e1e8e7';
    for (let i=0; i<68; i++) {
      if (!AsciiRenderer.toriiSnow(t, i, this.stars[i], pose)) continue;
      const radius = pose.radius*b.height*this.height;
      c.globalAlpha = pose.opacity;
      c.beginPath();
      c.ellipse((b.x+b.width*pose.x)*this.width, (b.y+b.height*pose.y)*this.height,
        radius*.56, radius, pose.tilt, 0, Math.PI*2);
      c.fill();
    }
    c.restore();
  }
  drawAtmosphere(t) {
    const s=this.scene;if(s.atmosphere==='none')return;
    if(s.artMotion==='torii-flurry'&&s.atmosphere==='snow'){this.drawToriiSnow(t);return;}
    if(s.atmosphere==='glitter'){this.drawGlitter(t);return;}
    const c=this.ctx,w=this.width,h=this.height,embers=s.atmosphere==='embers';c.save();
    c.font=`${Math.max(5,w/180)}px "SFMono-Regular",monospace`;c.textAlign='center';c.textBaseline='middle';
    for(let i=0;i<68;i++){
      const [sx,sy,depth,phase]=this.stars[i],x=positiveMod(sx/1000*w+Math.sin(t*.45+phase)*w*.015,w),travel=t*(embers?-1:1)*(10+depth*23),y=positiveMod(sy/625*h+travel,h);
      c.globalAlpha=(.15+depth*.5)*(embers?.75+.25*Math.sin(t*2+phase):1);c.fillStyle=embers?(i%3?'#ef9355':'#ffd796'):'#b8d9e8';
      if(s.renderMode==='painted'){c.beginPath();c.arc(x,y,.5+depth*1.4,0,Math.PI*2);c.fill();}
      else c.fillText(embers?(i%4?'.':'+'):(i%6?'.':'*'),x,y);
    }c.restore();
  }
  drawCreature(t) {
    const frame=Math.floor(t*8),c=this.ctx;
    if(!this.creatureReady||frame!==this.creatureFrame){this.creaturePlate=this.creaturePlateFor(null,t);this.creatureReady=true;this.creatureFrame=frame;}
    c.fillStyle=this.photoPaper;c.fillRect(0,0,this.width,this.height);c.drawImage(this.creaturePlate,0,0,this.width,this.height);this.drawAtmosphere(t);
  }
  palm(c,x,y,h,t) {
    const p=this.p;let lean=Math.sin(t*.3)*4;
    line(c,[[x,y],[x+12,y-h*.35],[x+18+lean,y-h*.7],[x+30+lean,y-h]],p[2],11);
    const xx=x+30+lean,yy=y-h;
    for(let i=0;i<7;i++){let a=-Math.PI+i*Math.PI/6;let xx2=xx+Math.cos(a)*100,yy2=yy+Math.sin(a)*35+20;line(c,[[xx,yy],[xx+Math.cos(a)*55,yy+Math.sin(a)*50-15],[xx2,yy2]],i%2?p[3]:p[2],7);}
  }
  knight(c,t) {
    const x=794,y=501,p=this.p;
    polygon(c,[[x-4,y+12],[x-23,y+55],[x-75-Math.sin(t*1.4)*6,y+45],[x-37,y+5]],p[3]);
    c.fillStyle=p[4];c.fillRect(x-15,y-20,28,27);c.fillStyle=p[1];c.fillRect(x-16,y-9,30,8);c.fillStyle=p[4];c.fillRect(x-11,y-6,6,2);c.fillRect(x+3,y-6,6,2);
    polygon(c,[[x-14,y+10],[x+12,y+10],[x+18,y+34],[x-16,y+34]],p[2]);
    line(c,[[x-9,y+33],[x-13,y+59]],p[4],7);line(c,[[x+8,y+33],[x+13,y+59]],p[4],7);
    line(c,[[x+24,y+8],[x+35,y+64]],p[4],4);line(c,[[x+19,y+26],[x+36,y+23]],p[3],4);
    polygon(c,[[735,625],[749,566],[781,553],[819,557],[849,579],[885,625]],p[1]);
  }
  static cityTraffic(t, vehicle) {
    const approaching = vehicle % 3 !== 1;
    // The far end is behind the skyline. At the near end the entire vehicle is below frame.
    const seconds = positiveMod(t + [0,15,8,19][vehicle], 24);
    const pass = approaching ? seconds / 17 : 1 - seconds / 17;
    if (pass < 0 || pass > 1) return null;
    // Drivers slow as they reach the junction in the foreground.
    const distance = .9 + 51.1 * (1-pass)**2.45;
    const scale = 1 / distance;
    const lane = approaching ? (vehicle%2 ? 120 : 82) : -95;
    return { x:494+lane*scale, y:403+260*scale, scale, approaching };
  }
  drawCityTraffic(c,t) {
    const p=this.p;
    c.save();
    // This street emerges from behind the row of buildings at y=410.
    c.beginPath();c.rect(0,411,1000,220);c.clip();
    for(let vehicle=0;vehicle<4;vehicle++){
      const car=AsciiRenderer.cityTraffic(t,vehicle);
      if(!car || car.y-40*car.scale>625)continue;
      c.save();
      c.translate(car.x,car.y);c.scale(car.scale,car.scale);
      c.globalAlpha=.26;
      polygon(c,[[-44,3],[-24,3],[-35,37],[-55,53]],p[3]);
      polygon(c,[[26,3],[43,3],[57,48],[32,33]],p[3]);
      c.globalAlpha=1;
      polygon(c,[[-48,-8],[-44,-20],[-27,-26],[-18,-39],[21,-39],[32,-25],[44,-20],[48,-8],[42,0],[-41,0]],p[2]);
      polygon(c,[[-24,-26],[-15,-36],[18,-36],[26,-26]],p[1]);
      c.fillStyle=p[0];c.fillRect(-43,-4,12,8);c.fillRect(31,-4,12,8);
      c.fillStyle=p[3];c.fillRect(-17,-34,34,3);c.fillRect(-40,-8,80,2);
      c.fillStyle=car.approaching ? p[4] : p[3];
      c.fillRect(-42,-18,18,7);c.fillRect(25,-18,17,7);
      c.restore();
    }
    c.restore();
  }
  drawOrbit(c, phase) {
    const p=this.p, turn=phase*2*Math.PI, cx=630, cy=260, radius=134;
    // Inclined, concentric paths. A negative depth puts the satellite behind
    // the disk. Drawing the near half of the ring last lets it span the limb.
    const satellite=(angle,orbit,rise,tilt,size,front)=>{
      const depth=Math.sin(angle);
      if((depth>=0)!==front)return;
      const x=cx+Math.cos(angle)*orbit;
      const y=cy+rise*depth-Math.cos(angle)*tilt;
      const r=size*(.84+.16*depth);
      c.save();c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.clip();
      const light=c.createRadialGradient(x-r*.47,y-r*.46,0,x,y,r*1.12);
      light.addColorStop(0,p[4]);light.addColorStop(.38,p[3]);
      light.addColorStop(.67,p[2]);light.addColorStop(1,p[0]);
      c.fillStyle=light;c.fillRect(x-r,y-r,2*r,2*r);
      c.fillStyle=p[1];c.globalAlpha=.52;
      for(const [dx,dy,size] of [[-.27,.23,.20],[.18,-.22,.13],[.4,.36,.12]]){
        c.beginPath();c.arc(x+dx*r,y+dy*r,r*size,0,Math.PI*2);c.fill();
      }
      c.restore();
    };
    const satellites=front=>{
      satellite(turn-.65,318,73,63,48,front);
      satellite(2*turn+1.3,207,137,-44,24,front);
    };
    const rings=front=>{
      c.save();c.translate(cx,cy);c.rotate(-.31);c.scale(1,.235);
      for(const [r,width,ink] of [[185,7,p[2]],[197,11,p[3]],[210,4,p[4]],[222,6,p[2]],[230,2,p[4]]]){
        c.strokeStyle=ink;c.lineWidth=width;
        c.beginPath();c.arc(0,0,r,front?0:Math.PI,front?Math.PI:2*Math.PI);c.stroke();
      }
      c.restore();
    };
    // The moons can transit the planet and its rings on different schedules.
    satellites(false);rings(false);
    c.save();c.beginPath();c.arc(cx,cy,radius,0,Math.PI*2);c.clip();
    const sun=c.createLinearGradient(cx-110,cy-90,cx+100,cy+100);
    sun.addColorStop(0,p[4]);sun.addColorStop(.47,p[3]);sun.addColorStop(1,p[1]);
    c.fillStyle=sun;c.fillRect(cx-radius,cy-radius,2*radius,2*radius);
    for(let band=0;band<9;band++){
      const y=cy-112+band*28;
      c.globalAlpha=band%3===0?.58:.33;c.fillStyle=band%2?p[4]:p[1];
      c.beginPath();c.moveTo(cx-radius-3,y);
      for(let i=0;i<=16;i++){
        const x=(i-8)/8;
        c.lineTo(cx+x*(radius+3),y+12*(1-x*x)+5*Math.sin(x*6+turn*(band%2+1)+band));
      }
      for(let i=16;i>=0;i--){
        const x=(i-8)/8;
        c.lineTo(cx+x*(radius+3),y+22*(1-x*x)+8+4*Math.sin(x*6+turn*(band%2+1)+band+.6));
      }
      c.closePath();c.fill();
    }
    // A rotating oval storm narrows in projection and passes over the limb.
    const longitude=turn+.2;
    if(Math.cos(longitude)>0){
      const x=cx+115*Math.sin(longitude), y=cy+34, width=34*Math.cos(longitude);
      c.globalAlpha=.86;c.fillStyle=p[1];c.beginPath();c.ellipse(x,y,width,12,-.08,0,2*Math.PI);c.fill();
      c.fillStyle=p[3];c.beginPath();c.ellipse(x-2,y-1,width*.69,7,-.08,0,2*Math.PI);c.fill();
    }
    const terminator=c.createLinearGradient(cx-15,cy,cx+111,cy+48);
    terminator.addColorStop(0,p[0]+'00');terminator.addColorStop(.68,p[0]+'66');terminator.addColorStop(1,p[0]+'df');
    c.globalAlpha=1;c.fillStyle=terminator;c.fillRect(cx-radius,cy-radius,2*radius,2*radius);c.restore();
    rings(true);satellites(true);
  }
  drawMountainAir(c, phase) {
    const p=this.p, turn=phase*2*Math.PI;
    // A folded auroral curtain changes height along the sky, with the bright
    // lower edge resolving into individual rays as the folds approach.
    const ribbon=x=>187+48*Math.sin(x*.008+turn)+22*Math.sin(x*.017-turn*2)
      +15*Math.sin(x*.029+turn);
    const aurora=c.createLinearGradient(0,45,0,269);
    aurora.addColorStop(0,p[2]+'00');aurora.addColorStop(.56,p[3]+'7c');aurora.addColorStop(1,p[4]);
    c.fillStyle=aurora;c.beginPath();
    for(let x=-16;x<=1024;x+=16){const y=ribbon(x);if(x===-16)c.moveTo(x,y);else c.lineTo(x,y);}
    for(let x=1024;x>=-16;x-=16)c.lineTo(x,ribbon(x)-65-34*Math.sin(x*.013+turn));
    c.closePath();c.fill();
    for(let x=0;x<=1000;x+=13){
      const y=ribbon(x), fold=(1+Math.cos(x*.025-turn*2))*.5;
      c.globalAlpha=.14+.47*fold;
      line(c,[[x,y],[x+3,y-13-fold*39]],p[4],4+3*fold);
    }
    c.globalAlpha=1;
    this.moon(c,710,174,73);
    this.mountain(c,370,120,p[2],this.scene.seed+4);
    this.mountain(c,412,115,p[1],this.scene.seed+7);
    this.mountain(c,450,170,p[2],this.scene.seed+10);
    // Wind sweeps a bank of spindrift *between* two ridge silhouettes.
    // Each bank wraps only once it is clear of both edges of the picture.
    for(let i=0;i<6;i++){
      const span=155+(i%3)*40;
      const x=positiveMod(phase*(i%2+1)*1600+i*277,1600)-300;
      const y=342+(i%3)*24+11*Math.sin(turn+i);
      c.fillStyle=i%2?p[3]:p[4];c.globalAlpha=.23+(i%3)*.055;
      c.beginPath();c.moveTo(x-span,y);
      c.bezierCurveTo(x-span*.48,y-8,x-span*.32,y-28,x,y-23);
      c.bezierCurveTo(x+span*.16,y-41,x+span*.34,y-14,x+span*.72,y-9);
      c.quadraticCurveTo(x+span*.94,y-4,x+span,y);
      c.bezierCurveTo(x+span*.33,y+11,x-span*.43,y+6,x-span,y);c.fill();
    }
    c.globalAlpha=1;
    this.mountain(c,530,180,p[1],this.scene.seed+3);
    this.mountain(c,680,150,p[0],this.scene.seed+4);
    line(c,[[40,440],[100,358],[128,370],[157,313],[191,380]],p[4],4);
    line(c,[[530,390],[610,300],[646,320],[676,280],[710,331]],p[3],3);
    // Two birds share a rising thermal. The near wing widens through the
    // bank and their strokes give way to a glide for most of each circuit.
    for(let i=0;i<2;i++){
      const a=turn+i*2.26+.4;
      const depth=(1+Math.sin(a))*.5;
      const x=485+Math.cos(a)*(276-i*98)+28*Math.sin(a*2);
      const y=195+Math.sin(a)*65+Math.sin(a*2+.8)*33-i*30;
      const scale=(.54+depth*.66)*(i?.67:1);
      const flap=Math.max(0,Math.sin(a-.4))**3*Math.sin(8*a);
      c.save();c.translate(x,y);c.scale(scale,scale);c.rotate(-.28*Math.cos(a));
      const bank=.50+.46*depth;
      c.fillStyle=p[0];c.beginPath();c.moveTo(-38*bank,-10-13*flap);
      c.quadraticCurveTo(-20*bank,-2-6*flap,-6,2);c.lineTo(-2,7);
      c.lineTo(3,8);c.lineTo(7,2);c.quadraticCurveTo(21,-3-4*flap,39,-13-7*flap);
      c.quadraticCurveTo(23,-14-4*flap,10,-8);c.lineTo(2,-3);c.lineTo(-4,-4);
      c.quadraticCurveTo(-19*bank,-12-5*flap,-38*bank,-10-13*flap);c.fill();
      line(c,[[-31*bank,-10-11*flap],[-18*bank,-7-5*flap],[-5,-1]],p[3],2.8);
      c.restore();
    }
  }
  forestStream(depth) {
    return [462+49*Math.sin(1.35*Math.PI*depth)-31*depth,6+100*depth**1.22];
  }
  drawFireflyRiver(c, phase) {
    const p=this.p, turn=phase*2*Math.PI;
    // Ripple trains grow and accelerate along the perspective of the stream.
    for(let i=0;i<28;i++){
      const lane=(i%4-1.5)*.29;
      const depth=positiveMod(phase*2+i/28,1)**1.48;
      const [mid,half]=this.forestStream(depth), y=365+260*depth;
      const x=mid+lane*half+Math.sin(4*turn+i)*depth*9;
      c.globalAlpha=Math.min(1,depth*14,(1-depth)*10)*(.50+.38*Math.sin(i)**2);
      c.strokeStyle=i%4===0?p[1]:p[4];c.lineWidth=2.4+5.4*depth;
      c.beginPath();c.moveTo(x-half*.29,y);
      c.quadraticCurveTo(x,y+2+6*depth,x+half*.27,y-1);c.stroke();
    }
    c.save();
    for(let i=0;i<28;i++){
      // Three colonies trace different loops. Their light travels down each
      // colony in sequence, with larger, slower afterglows in the foreground.
      const group=i%3, k=Math.floor(i/3), a=turn*(1+group%2)+group*2.3;
      const near=group===2, orbit=a+i*.86;
      const x=[295,691,472][group]+Math.sin(a)*[104,79,139][group]
        +Math.cos(orbit*2+k*.9)*(31+k*5)+k*(group===1?6:-4);
      const y=[337,321,446][group]+Math.cos(a*2+.4*group)*[22,34,38][group]
        +Math.sin(orbit*2+k)*[20,28,55][group];
      const flash=(.5+.5*Math.cos(turn*(group+2)-k*.65+group))**3;
      const glow=.23+.77*flash, radius=(near?18:9)+flash*(near?14:6);
      c.fillStyle=near&&this.scene.palette==='mint'?'#e9c978':p[3];c.globalAlpha=glow*.37;
      c.beginPath();c.ellipse(x,y,radius,radius*.84,0,0,2*Math.PI);c.fill();
      c.fillStyle=near&&this.scene.palette==='mint'?'#fff1a8':p[4];c.globalAlpha=glow;
      c.beginPath();c.ellipse(x,y,near?7.8:4.2,near?5.8:3.5,0,0,2*Math.PI);c.fill();
      const waterDepth=(y-367)/258;
      const [mid,half]=this.forestStream(Math.max(0,waterDepth));
      if(waterDepth>0&&Math.abs(x-mid)<half){
        c.globalAlpha=glow*.61;line(c,[[x-7,y+14],[x+7,y+14]],p[3],2.1);
      }
    }
    c.restore();c.globalAlpha=1;
  }
  drawMotion(t) {
    const c=this.sourceCtx,p=this.p,s=this.scene;c.setTransform(1,0,0,1,0,0);c.drawImage(this.base,0,0);c.setTransform(this.source.width/1000,0,0,this.source.height/625,0,0);
    if(s.kind==='image') {
      // A restrained moving light wash preserves the picture and its silhouette.
      c.globalAlpha=.035;let g=c.createLinearGradient(0,0,1000,625);g.addColorStop(0,p[3]);g.addColorStop(.5+Math.sin(t*.25)*.3,'#00000000');g.addColorStop(1,p[4]);c.fillStyle=g;c.fillRect(0,0,1000,625);c.globalAlpha=1;return;
    }
    const period=LANDSCAPE_PERIODS[s.kind], phase=period?positiveMod(t,period)/period:0;
    const starPhase=period?phase*Math.PI*2:s.kind==='city'?t*Math.PI/6:t*.5;
    for(let i=0;i<this.stars.length;i++){const [x,y,a,offset]=this.stars[i];if(s.kind!=='space'&&y>270)continue;c.globalAlpha=a*(.65+Math.sin(starPhase+offset)*.35);c.fillStyle=i%3?p[4]:p[3];c.fillRect(x,y,i%13===0?4:2,i%13===0?4:2);}c.globalAlpha=1;
    if(s.kind==='space')this.drawOrbit(c,phase);
    if(s.kind==='mountains')this.drawMountainAir(c,phase);
    if(s.kind==='coast') {
      for(let i=0;i<45;i++){
        let y=372+i*5.8;let spread=(y-355)*1.4;const wave=Math.sin(i*2.1+t*.8)*20;
        let x=710+wave-spread/2;c.globalAlpha=.22+(1-i/45)*.55;
        line(c,[[x,y],[x+spread*(.35+Math.sin(i*4.7+t)*.15),y]],i%3?p[3]:p[4],2);
      }
      c.globalAlpha=.5;for(let i=0;i<26;i++){let y=381+i*9;let x=(i*137+Math.sin(t*.35+i)*15)%1000;line(c,[[x,y],[x+25+(y-380)*.13,y]],p[2],2);}c.globalAlpha=1;
      this.palm(c,105,490,215,t);this.palm(c,911,520,150,t+1);
    }
    if(s.kind==='city')this.drawCityTraffic(c,t);
    if(s.kind==='forest')this.drawFireflyRiver(c,phase);
    if(s.subject==='knight'&&s.kind!=='image')this.knight(c,t);
  }
  motionTime(seconds) {
    return this.scene.animation==='still'||this.scene.speed===0?0:seconds*this.scene.speed+this.phaseOffset;
  }
  isQuietArtworkFrame(t) {
    const s=this.scene;
    if(s.atmosphere!=='none'||s.renderMode==='painted'&&s.grain>0)return false;
    if(hasPhotoNature(s)){
      const patch=this.vegetationPlates?.get(this.imagePlates[0]);
      return !!patch&&(!hasVegetationWind(s)||!patch.bounds)&&(!s.butterflyPass||!butterflyPose(this.time,patch.horizon));
    }
    if(this.portraitRig && !s.artMotion && s.animation==='breathe') {
      return !portraitJoints(this.portraitRig,t).length &&
        (this.portraitRig===3 || portraitLids(this.portraitRig,t).every(lid=>lid===0));
    }
    if(s.animation==='wingbeat'&&s.wingRig==='luna'&&!s.artMotion){
      return AsciiRenderer.wingbeatPose(t).every(([fold,lift])=>fold===0&&lift===0);
    }
    if(s.animation!=='drift'&&s.animation!=='breathe')return false;
    switch(s.artMotion){
      case 'courtyard-cat':return AsciiRenderer.courtyardCatPose(t)===null;
      case 'card-glint':return AsciiRenderer.cardGlint(t)===null;
      case 'vinyl-reflection':
      case 'vinyl-collar':return AsciiRenderer.vinylReflection(t)===null;
      default:return false;
    }
  }
  releaseFieldEngine() {
    if(!this.fieldEngine)return;
    this.fieldEngine=null;
    if(--fieldEngineUsers===0){sharedFieldEngine.dispose();sharedFieldEngine=null;}
  }
  setOccluded(occluded) {
    if(this.dead||occluded===!!this.occluded)return;
    this.occluded=occluded;
    if(occluded){this.clearPointer();this.clearAudio();}
    this.syncFrameLoop();
    if(!occluded && this.needsVisibleFrame)this.render(this.time);
  }
  setSuspended(suspended) {
    if(this.dead||suspended===!!this.suspended)return;
    this.suspended=suspended;this.lastTick=null;this.last=null;
    this.syncFrameLoop();
    if(!suspended){
      if(this.managedPhotoBitmaps&&this.imageSources.length&&!this.imageLoading&&!this.photoLeases?.length)this.loadPhotos();
      this.render(this.time);return;
    }
    this.clearAudio();this.windProjector?.dispose();this.windProjector=null;
    for(const canvas of [this.canvas,this.base,this.source,this.creatureSample,this.creaturePlate,this.portraitSurface,...this.imagePlates]){
      if(canvas)canvas.width=canvas.height=1;
    }
    this.size='';this.imagePlates=[];this.creaturePlate=null;this.portraitSurface=null;this.atlasOverlay=null;this.reefGlow=null;this.reefPatch=null;this.toriiWater=null;this.beaconBounce=null;this.delayBeam=null;this.grainPatterns=[];
    this.creatureHistory=null;
    if(this.managedPhotoBitmaps&&!this.imageLoading)this.releasePhotos();
    this.releaseFieldEngine();
  }
  render(seconds=0,reuseQuietArtwork=false) {
    if(this.dead||this.suspended)return;this.time=seconds;
    // Resizing and image decodes can also request a frame outside the animation loop.
    if(this.occluded){this.needsVisibleFrame=true;return;}
    this.needsVisibleFrame=false;
    // Do not resize or clear the visible canvas until replacement artwork is
    // decoded. The load token prevents older requests from releasing this gate.
    if(this.imageLoading||!this.resize()||!this.ctx||!this.cols)return;
    const t=this.motionTime(seconds);
    if(this.scene.kind==='field'){
      if(!this.fieldEngine){this.fieldEngine=sharedFieldEngine||(sharedFieldEngine=new FieldEngine());fieldEngineUsers++;}
      this.updateInputs(t);
      if(SCULPTURE_STYLES.has(this.scene.fieldStyle)){
        this.sculpture ||= new SculptureField();
        const field=this.fieldEngine.drawSculpture(t,this.scene,this.width,this.height,this.dpr,this.sculpture,this.pointer,this.audio,this.detailedGlyphs);
        this.ctx.save();this.ctx.imageSmoothingEnabled=this.scene.renderMode!=='dither';
        this.ctx.drawImage(field,0,0,this.width,this.height);this.ctx.restore();return;
      }
      const wave=this.ensureWave();if(wave)wave.advance(t);
      const field=this.fieldEngine.draw(t,this.scene,this.width,this.height,this.dpr,wave,this.pointer,this.audio);
      this.ctx.drawImage(field,0,0,this.width,this.height);return;
    }
    if(this.scene.kind==='image'){
      if(this.drawLandscapeFrame(t,reuseQuietArtwork))return;
      const quiet=this.isQuietArtworkFrame(t);
      if(!reuseQuietArtwork||!quiet||!this.quietArtworkDrawn){
        this.drawImageAnimation(t);
        this.quietArtworkDrawn=quiet&&this.imagePlates.length>0;
      }
      // The last painted pixels still represent this phase while the art is quiet.
      if(this.photoPlatesOnly)this.photoFrameTime=seconds;
      return;
    }
    if(this.scene.renderMode==='creature'){this.drawCreature(t);return;}
    this.drawMotion(t);
    const c=this.ctx,w=this.width,h=this.height,cols=this.cols,rows=this.rows;
    c.fillStyle=this.p[0];c.fillRect(0,0,w,h);
    const data=this.sourceCtx.getImageData(0,0,this.source.width,this.source.height).data;
    const cellW=w/cols,cellH=h/rows;const fontSize=cellH*.94;
    c.font=`${fontSize}px "SFMono-Regular",Consolas,"Liberation Mono",monospace`;c.textAlign='center';c.textBaseline='middle';
    const ramp=' .,:;i+=xX#%@';let prev='';const photo=this.scene.kind==='image';
    for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
      let idx=((y*3+1)*this.source.width+x*3+1)*4;let r=data[idx],g=data[idx+1],b=data[idx+2];
      let lum=(r*.299+g*.587+b*.114)/255;
      if(photo&&this.photoPalette!=='original'&&!(this.photoKeepsAccent&&warmAccent(r,g,b))){
        const hex=this.p[4];const lo=this.p[2];const f=clamp(lum*1.4,0,1);r=parseInt(lo.slice(1,3),16)*(1-f)+parseInt(hex.slice(1,3),16)*f;g=parseInt(lo.slice(3,5),16)*(1-f)+parseInt(hex.slice(3,5),16)*f;b=parseInt(lo.slice(5,7),16)*(1-f)+parseInt(hex.slice(5,7),16)*f;
      }
      const v=clamp(Math.pow(lum,.7),0,1);let n=Math.floor(v*(ramp.length-1));
      if(!photo&&lum<.035)continue;
      const boost=1.12+this.scene.glow*.4;
      const col=`rgb(${Math.min(255,Math.round(r*boost))},${Math.min(255,Math.round(g*boost))},${Math.min(255,Math.round(b*boost))})`;
      if(col!==prev){c.fillStyle=col;prev=col;}
      c.fillText(ramp[n],(x+.5)*cellW,(y+.5)*cellH);
    }
    this.drawAtmosphere(t);
  }
  syncFrameLoop() {
    const windPlate=this.vegetationPlates?.get(this.imagePlates?.[0]);
    const windActive=hasVegetationWind(this.scene)&&(!windPlate||!!windPlate.bounds);
    const animating=this.running&&!this.dead&&!this.suspended&&!this.occluded&&!document.hidden
      &&!(this.photoPlatesOnly&&this.imageLoading)
      &&(windActive||this.scene.butterflyPass===true||(this.scene.animation!=='still'&&this.scene.speed!==0));
    this.updateLandscapeOwner(isFilmLandscape(this.scene) && (animating ||
      this.landscapeSeeking && !this.suspended && !this.occluded && !document.hidden && !this.dead));
    if(!animating){
      if(this.frame!=null)cancelAnimationFrame(this.frame);
      this.frame=null;this.lastTick=null;this.last=null;
    }else if(this.frame==null){
      this.onFrame??=now=>this.drawFrame(now);
      this.frame=requestAnimationFrame(this.onFrame);
    }
    return animating;
  }
  drawFrame(now) {
    this.frame=null;
    if(!this.syncFrameLoop())return;
    const studioRipple=this.adaptiveRipplePreview&&this.scene.kind==='field'&&this.scene.fieldStyle==='ripple';
    const interval=studioRipple&&now>=this.rippleInputUntil?QUIET_RIPPLE_INTERVAL:this.frameInterval??FRAME_INTERVAL;
    // WebKit can round a 16.67 ms refresh down to 16 ms after an input resets the deadline.
    const tolerance=studioRipple?1:.2;
    // A logical clock freezes during pause, hidden tabs and sleep/wake gaps.
    const delta=this.lastTick===null?0:now-this.lastTick;this.lastTick=now;
    if(delta>=0&&delta<250)this.time+=delta/1000;
    const elapsed=this.last===null?interval:now-this.last;
    if(elapsed<interval-tolerance)return;
    this.last=this.last===null?now:this.last+Math.max(1,Math.floor((elapsed+tolerance)/interval))*interval;
    // Demonstrate the stock field in the Library with the same inputs as desktop
    // playback. Browsing never opens the microphone or moves the system cursor.
    if(this.demoFieldInput){
      const t=this.time;
      if(this.scene.interaction==='pointer')this.setPointer(.5+.34*Math.sin(t*1.37),.5+.23*Math.sin(t*2.13));
      if(this.scene.interaction==='music'){
        const kick=Math.exp(-8*(t%.55)),hat=Math.exp(-14*((t+.1375)%.275));
        this.setAudio({bass:.12+.72*kick,mid:.3+.19*Math.sin(t*3.5),high:.1+.58*hat,level:.3+.42*kick,beat:kick});
      }
    }
    this.render(this.time,true);
  }
  start() {
    if(this.dead || this.running && !this.landscapeSeeking)return;
    const wasSeeking=this.landscapeSeeking;
    this.landscapeSeeking=false;this.running=true;
    this.syncFrameLoop();
    if(wasSeeking && this.landscape)this.resumeLandscape(this.landscape);
  }
  stop(){this.running=false;this.syncFrameLoop();this.clearPointer();this.clearAudio();if(this.wave)this.wave.queue.length=0;}
  dispose(){this.windProjector?.dispose();this.windProjector=null;this.removeDesktopFilm(this.landscape,false);this.landscapeSeeking=false;this.stop();this.updateLandscapeOwner(false);this.releaseLandscape();if(this.managedPhotoBitmaps)this.setSuspended(true);this.dead=true;this.loadToken++;this.imagePlates=[];this.portraitSurface=null;this.atlasOverlay=null;this.reefGlow=null;this.reefPatch=null;this.toriiWater=null;this.beaconBounce=null;this.delayBeam=null;this.releasePhotos();this.creatureHistory=null;this.wave=null;this.sculpture=null;for(const [type,listener] of this.inputListeners||[])this.canvas.removeEventListener(type,listener);this.inputListeners=[];this.observer?.disconnect();document.removeEventListener('visibilitychange',this.onVisibilityChange);this.releaseFieldEngine();}
}
