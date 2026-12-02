import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { crc32 } from 'node:zlib';

// Set this to the compiled macOS helper to run its real, offscreen Metal path.
const helper = process.env.TYPESCAPE_TEST_PHOTO_HELPER;
const fixtures = new URL('./fixtures/', import.meta.url);

function addChunk(png, type, payload) {
  const contents = Buffer.concat([Buffer.from(type), payload]);
  const chunk = Buffer.alloc(contents.length + 8);
  chunk.writeUInt32BE(payload.length, 0);
  contents.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(contents), chunk.length - 4);
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
}

function snapshot(png, renderMode) {
  const scene = {
    kind: 'image', image: 'data:image/png;base64,' + png.toString('base64'),
    renderMode, palette: 'original', density: 102, preserveAccent: true,
    animation: 'still', speed: 0, grain: 0, glow: 0, framing: [.39, .64, 1.05],
  };
  return execFileSync(helper, ['--studio', '--photo', '--snapshot', '256', '192', '0'], {
    input: JSON.stringify(scene) + '\n', timeout: 15000,
  });
}

test('native plain PNGs match ImageIO thumbnail rendering for opaque and translucent photos', {
  skip: !helper && 'Set TYPESCAPE_TEST_PHOTO_HELPER to run the native Metal renderer.',
}, () => {
  for (const fixture of ['paper-opaque.png', 'paper-cutout.png']) {
    const png = readFileSync(new URL(fixture, fixtures));
    // Neutral text metadata sends an otherwise identical image through the
    // established thumbnail path. An explicit linear gamma must affect color.
    const reference = addChunk(png, 'tEXt', Buffer.from('Comment\0print proof'));
    const linearGamma = Buffer.alloc(4);
    linearGamma.writeUInt32BE(100000);
    const tagged = addChunk(png, 'gAMA', linearGamma);
    for (const mode of ['painted', 'dither']) {
      const plain = snapshot(png, mode);
      assert.ok(plain.equals(snapshot(reference, mode)), `${fixture} ${mode} changed pixels`);
      if (mode === 'painted') {
        assert.ok(!plain.equals(snapshot(tagged, mode)), `${fixture} lost its color metadata`);
      }
    }
  }
});
