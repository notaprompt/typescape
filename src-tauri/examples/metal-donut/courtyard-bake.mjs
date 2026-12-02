// The Metal player reuses the projected print marks from the Canvas rig. The
// helper build bakes them once, so the installed player requires no JS runtime.
import { writeFileSync } from 'node:fs';
import { AsciiRenderer } from '../../../dist/renderer.js';

const fps = 30, frameCount = fps * 24;
const index = Buffer.alloc((frameCount + 1) * 16);
const shapes = [];
for (let frame = 0; frame < frameCount; frame++) {
  const pose = AsciiRenderer.courtyardCatPose(frame / fps);
  const offset = frame * 16;
  index.writeUInt32LE(shapes.length, offset + 12);
  if (!pose) continue;
  for (const [i, value] of [pose.x, pose.y, pose.scale].entries()) index.writeFloatLE(value, offset + 4*i);
  for (const [kind, shade, ...geometry] of AsciiRenderer.courtyardCatDrawing(pose)) {
    const mark = Buffer.alloc(16);
    mark.writeUInt8(kind, 0);
    mark.writeUInt8(Math.round(255 * shade), 1);
    geometry.forEach((value,i) => mark.writeInt16LE(Math.round(value*64), 2+i*2));
    shapes.push(mark);
  }
}
index.writeUInt32LE(shapes.length, frameCount*16+12);
const header = Buffer.alloc(16);
header.write('TCAT'); header.writeUInt32LE(fps,4); header.writeUInt32LE(frameCount,8); header.writeUInt32LE(shapes.length,12);
// Nearby vertices and adjacent brush marks share high bytes. Store deltas in
// byte planes before LZFSE packing; the GPU receives regular 16-byte instances.
const planes = Buffer.alloc(shapes.length*16);
let lastX = 0, lastY = 0;
for (const [i,mark] of shapes.entries()) {
  const kind = mark[0], x = mark.readInt16LE(2), y = mark.readInt16LE(4);
  if (kind >= 2) {
    mark.writeInt16LE(mark.readInt16LE(6)-x,6);
    mark.writeInt16LE(mark.readInt16LE(8)-y,8);
  }
  if (kind === 2) {
    mark.writeInt16LE(mark.readInt16LE(10)-x,10);
    mark.writeInt16LE(mark.readInt16LE(12)-y,12);
  }
  mark.writeInt16LE(x-lastX,2); mark.writeInt16LE(y-lastY,4);
  lastX=x; lastY=y;
  for (let j=0;j<16;j++) planes[j*shapes.length+i]=mark[j];
}
writeFileSync(process.argv[2], Buffer.concat([header,index,planes]));
