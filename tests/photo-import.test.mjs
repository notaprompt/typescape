import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { closestPhotoAspect, encodePhoto, photoDimensions, photoSourceType } from '../dist/photo-import.js';
import { boundedPrompt, MAX_SCENE_ART_LENGTH } from '../dist/scene.js';

test('photo import preserves detail while bounding the longest edge and decoded area', () => {
  assert.deepEqual(photoDimensions(3456, 2234), [2781, 1797]);
  assert.deepEqual(photoDimensions(800, 600), [800, 600]);
  assert.deepEqual(photoDimensions(5000, 1), [3200, 1]);
  assert.throws(() => photoDimensions(0, 0), /dimensions/);
});

test('choose the closest advertised artwork ratio for the intended desktop', () => {
  const advertised = ['auto', '16:9', '3:2', '2:3', '1:1', '0:8', '1e2:1', 'NaN:1'];
  assert.equal(closestPhotoAspect(advertised, [3456, 2234]), '3:2');
  assert.equal(closestPhotoAspect(advertised, [2234, 3456]), '2:3');
  assert.equal(closestPhotoAspect(advertised, [3840, 2160]), '16:9');
  assert.equal(closestPhotoAspect(['2.39:1', '16:9'], [2560, 1080]), '2.39:1');
  assert.equal(closestPhotoAspect(['auto', '0:1', '1e2:1']), undefined);
  assert.equal(closestPhotoAspect(advertised, [0, 0]), '3:2');
});

function fakeCanvas(compress, lastAlpha = 255) {
  const draws = [];
  return {
    width: 300, height: 150, draws,
    getContext() {
      return {
        drawImage: (_, x, y, w, h) => draws.push([w, h]),
        getImageData: (_x, y, w, h) => {
          const data = new Uint8ClampedArray(w * h * 4).fill(255);
          if (y + h === this.height) data[data.length - 1] = lastAlpha;
          return { data };
        },
      };
    },
    toBlob(done, type, quality) {
      done(compress(this.width, this.height, type, quality));
    },
  };
}

test('JPEG tries a quality reduction before giving up pixels', async () => {
  const calls = [];
  const canvas = fakeCanvas((w, h, type, quality) => {
    calls.push([w, h, type, quality]);
    return { size: quality === 0.92 ? 2_000_000 : 400_000, type };
  });
  const blob = await encodePhoto({ naturalWidth: 3200, naturalHeight: 1000 }, 'image/jpeg', canvas);
  assert.deepEqual(calls.map(call => call.slice(0, 3)), [[3200, 1000, 'image/jpeg'], [3200, 1000, 'image/jpeg']]);
  assert.equal(blob.size, 400_000);
  assert.deepEqual(canvas.draws, [[3200, 1000]]);
  assert.deepEqual([canvas.width, canvas.height], [1, 1]);
});

test('transparent formats keep an alpha-capable encoding when adapting to the budget', async () => {
  const formats = [];
  const canvas = fakeCanvas((w, h, type) => {
    formats.push(type);
    // Model a WebKit version with no WebP encoder.
    return { size: w >= 2400 ? 2_000_000 : 450_000, type: 'image/png' };
  }, 254);
  const blob = await encodePhoto({ naturalWidth: 2800, naturalHeight: 1400 }, 'image/png', canvas);
  assert.equal(blob.type, 'image/png');
  assert.ok(canvas.draws.length > 1);
  assert.ok(!formats.includes('image/jpeg'));
});

test('opaque PNG pixels keep their dimensions when only JPEG fits the portable budget', async () => {
  const canvas = fakeCanvas((width, _height, type, quality) => ({
    size: type === 'image/jpeg' && quality === 0.82 ? width * 100 : width * 800,
    type: type === 'image/webp' ? 'image/png' : type,
  }));
  const blob = await encodePhoto({ naturalWidth: 2800, naturalHeight: 1401 }, 'image/png', canvas);
  assert.equal(blob.type, 'image/jpeg');
  assert.deepEqual(canvas.draws, [[2800, 1401]]);
});

test('a smaller expression budget reduces size before storing a frame', async () => {
  const canvas = fakeCanvas((width, _height, type) => ({ size: width * 300, type }));
  const blob = await encodePhoto({ naturalWidth: 2600, naturalHeight: 1300 }, 'image/jpeg', canvas, 390_000);
  assert.ok(blob.size <= 390_000);
  assert.ok(canvas.draws.length > 1);
  assert.deepEqual([canvas.width, canvas.height], [1, 1]);
});


test('recognizes iPhone photo MIME types and file extensions when the picker supplies no type', () => {
  assert.equal(photoSourceType({ type: 'image/heic', name: 'IMG_1234.HEIC' }), 'image/heic');
  assert.equal(photoSourceType({ type: '', name: 'IMG_1234.HEIF' }), 'image/heif');
  assert.equal(photoSourceType({ type: 'application/octet-stream', name: 'camera.JPEG' }), 'image/jpeg');
  assert.equal(photoSourceType({ type: 'image/svg+xml', name: 'drawing.heic' }), null);
  assert.equal(photoSourceType({ type: '', name: 'backup.heic.exe' }), null);
});

const studio = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
function sourceSection(start, end) {
  const first = studio.indexOf(start), last = studio.indexOf(end, first);
  assert.ok(first >= 0 && last > first, start);
  return studio.slice(first, last);
}

function openPhotoEditor() {
  const nodes = new Map(), messages = [], requests = [], nativeImports = [];
  const previous = { data: 'previous-photo', name: 'Previous photo' };
  const state = { revision: 0, mode: 'photo', busy: false, photo: previous, engine: { provider: 'openrouter-image' } };
  const byId = id => {
    if (!nodes.has(id)) nodes.set(id, {
      attributes: {}, classList: { toggle() {} },
      append() {}, focus() {}, click() {},
      setAttribute(name, value) { this.attributes[name] = value; },
    });
    return nodes.get(id);
  };
  byId('createDialog').open = true;
  byId('prompt').value = 'painted still';
  const editor = runInNewContext(
    sourceSection('function setMode(', 'async function requestAiScenes(')
    + sourceSection('const expressionNames', 'let generationRequest')
    + sourceSection('function expressionCount(', 'function updateExpressionPhotos(')
    + sourceSection('async function generate(', 'function openLibrary(')
    + sourceSection('async function uploadPhoto(', 'const artworkCache')
    + '({ uploadPhoto, generate, setMode })',
    {
      AsciiRenderer: { checkPhotoFile: file => file.metadata },
      photoSourceType, photoDimensions,
      state, byId, photoImportRevision: undefined, generationRequest: 0,
      imageModelDetails: new Map(),
      creatorSnapshot: { photoEditPrompt: 'painted still' },
      MAX_PHOTO_BYTES: 12 * 1024 * 1024,
      boundedPrompt, MAX_SCENE_ART_LENGTH,
      invoke: async (name, bytes) => { nativeImports.push(name); return bytes; },
      Blob: class { constructor(parts) { this.data = String(parts[0][0]); } },
      imageDataURL: async blob => blob.data,
      localPhotoScenes: () => { requests.push('local'); },
      requestAiArtwork: () => { requests.push('provider'); },
      editPhotoScene: () => ({}),
      applySourceEdit: () => { requests.push('apply'); },
      setPhoto: photo => { state.photo = photo; },
      notify: message => messages.push(message),
      reportError: error => messages.push(String(error)),
      updatePhotoThumbnail() {},
      refreshPromptSuggestions() {},
    },
  );
  function choose(name, { delayed = false, code = 12, invalid = false, expressionIndex, jpeg = false, dimensions = [4000, 2200] } = {}) {
    const original = { bytes: [code], dimensions };
    let release;
    const metadata = delayed ? new Promise(resolve => { release = () => resolve(original); }) : Promise.resolve(original);
    const result = editor.uploadPhoto({
      name: name + (invalid ? '.txt' : jpeg ? '.jpg' : '.png'),
      type: invalid ? 'text/plain' : jpeg ? 'image/jpeg' : 'image/png',
      size: 32, metadata,
    }, expressionIndex);
    return { release, result };
  }
  return { editor, state, previous, byId, choose, messages, requests, nativeImports };
}

test('an already-small JPEG uses native preparation before any browser re-encode', async () => {
  const h = openPhotoEditor();
  await h.choose('Portable', { jpeg: true, dimensions: [1200, 800], code: 255 }).result;
  assert.deepEqual(h.nativeImports, ['resize_camera_photo']);
  assert.equal(h.state.photo.data, '255');
});

test('loading a replacement blocks Apply and reference generation and only commits the newest file', async () => {
  const h = openPhotoEditor();
  const older = h.choose('Older', { delayed: true, code: 31 });
  assert.equal(h.byId('generate').disabled, true);
  assert.equal(h.byId('generateReference').disabled, true);
  assert.equal(h.byId('generate').attributes['aria-busy'], 'true');
  assert.equal(h.state.photo, h.previous);
  const revision = h.state.revision;
  await h.editor.generate();
  await h.editor.generate({ reference: true });
  assert.deepEqual(h.requests, []);
  assert.equal(h.state.revision, revision);
  await h.choose('Newest', { code: 32 }).result;
  older.release();
  await older.result;
  assert.equal(h.state.photo.name, 'Newest');
  assert.equal(h.state.photo.data, '32');
  assert.equal(h.byId('generate').disabled, false);
});

test('Expression selection keeps the source and blocks Apply until both slots are filled', async () => {
  const h = openPhotoEditor();
  await h.choose('Snarl', { code: 31, expressionIndex: 0 }).result;
  assert.equal(h.state.photo.data, h.previous.data);
  assert.equal(h.state.photo.frames[0], '31');
  assert.equal(h.byId('generate').disabled, true);
  await h.editor.generate();
  assert.deepEqual(h.requests, []);
  await h.choose('Growl', { code: 32, expressionIndex: 1 }).result;
  assert.equal(h.byId('generate').disabled, false);
  assert.equal(h.state.photo.frames[1], '32');
  await h.choose('New source', { code: 33 }).result;
  assert.equal(h.state.photo.data, '33');
  assert.equal(h.state.photo.frames.length, 0);
});

test('a failed newer selection leaves the current photo and invalidates an older pending import', async () => {
  const h = openPhotoEditor();
  const older = h.choose('Older', { delayed: true });
  await h.choose('Invalid', { invalid: true }).result;
  assert.match(h.messages[0], /Choose a JPG/);
  older.release();
  await older.result;
  assert.equal(h.state.photo, h.previous);
  assert.equal(h.byId('generate').disabled, false);
});

test('switching tabs or closing the dialog discards an unfinished photo', async () => {
  const h = openPhotoEditor();
  const first = h.choose('First', { delayed: true });
  h.editor.setMode('imagine');
  assert.equal(h.byId('generate').disabled, false);
  h.editor.setMode('photo');
  first.release();
  await first.result;
  assert.equal(h.state.photo, h.previous);
  const second = h.choose('Second', { delayed: true });
  h.byId('createDialog').open = false;
  second.release();
  await second.result;
  assert.equal(h.state.photo, h.previous);
  assert.equal(h.byId('generate').disabled, false);
});
