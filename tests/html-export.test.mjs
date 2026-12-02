import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const source = app.slice(app.indexOf('async function exportHtml()'), app.indexOf('async function exportMotion('));

test('a delayed HTML export keeps the requested scene and ignores a second click', async () => {
  const scene = { kind: 'image', title: 'First <snow>', framing: [.78, .5, 1.25], atmosphere: 'snow' };
  const state = { scene };
  const control = { disabled: false };
  const renderer = Promise.withResolvers();
  const reads = [], downloads = [];
  const exportHtml = runInNewContext(`${source}\nexportHtml;`, {
    Blob, state,
    byId: () => control,
    filename: () => state.scene.title === scene.title ? 'first-snow' : 'donut',
    fetch(path) {
      reads.push(path);
      if (path === './renderer.js') return renderer.promise;
      return Promise.resolve({ ok: true, text: async () => 'MIT License' });
    },
    download: (blob, name) => downloads.push({ blob, name }),
    reportError: (error) => assert.fail(error.message),
  });

  const pending = exportHtml();
  assert.equal(control.disabled, true);
  state.scene = { kind: 'field', title: 'Donut' };
  await exportHtml();
  renderer.resolve({ ok: true, text: async () => 'export class AsciiRenderer {}' });
  await pending;

  assert.equal(control.disabled, false);
  assert.deepEqual(reads, ['./renderer.js', './licenses/THIRD_PARTY.txt']);
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].name, 'first-snow.html');
  const html = await downloads[0].blob.text();
  assert.deepEqual(JSON.parse(html.match(/^const scene=(.+);$/m)[1]), scene);
  assert.ok(!html.includes('First <snow>'));
  assert.ok(html.includes('MIT License'));
});
