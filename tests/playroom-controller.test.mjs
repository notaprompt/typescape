import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const script = name => readFileSync(new URL('../dist/' + name, import.meta.url), 'utf8');
const controller = script('playroom-review.js') + '\n' + script('playroom.js');

class Control extends EventTarget {
  value = '';
  files = [];
  setAttribute() {}
  setCustomValidity() {}
  reportValidity() { return true; }
  click() { this.dispatchEvent(new Event('click')); }
  remove() {}
}

function openWorkbench(storage) {
  const fields = new Map();
  const field = name => {
    if (!fields.has(name)) fields.set(name, new Control());
    return fields.get(name);
  };
  const root = {
    querySelector: selector => field(selector.match(/"(.+)"/)[1]),
    querySelectorAll: () => [],
    append() {},
  };
  const document = Object.assign(new EventTarget(), {
    body: { classList: { contains: () => false } }, createElement: () => new Control(),
  });
  let download;
  const context = {
    AbortController, Blob, document, TextEncoder,
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    matchMedia: () => Object.assign(new EventTarget(), { matches: false }),
    URL: { createObjectURL: blob => { download = blob; return 'blob:test'; } },
    setTimeout() {},
    PlayroomEngine: class { configure() {} setPaused() {} reset() {} dispose() {} },
  };
  runInNewContext(controller, context);
  const room = context.mountTypescapePlayroom(root);
  return {
    field, room,
    async importReview(packet) {
      field('file').files = [new Blob([JSON.stringify(packet)])];
      field('file').dispatchEvent(new Event('change'));
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(field('review').open, true);
    },
    async exportReview() {
      field('return').click();
      return JSON.parse(await download.text());
    },
  };
}

test('unchanged reviews keep their date through import, reload and re-export', async () => {
  const packet = {
    format: 'typescape-playroom-review', version: 1, engineRevision: 'playroom-2',
    createdAt: '2026-01-10T16:12:34.000Z',
    study: { title: 'Violet paper', mode: 'ink', pace: 1.85, ink: '#8e54d4' },
    kind: 'wish', note: 'Keep the violet.',
  };
  const storage = new Map();
  const first = openWorkbench(storage);
  await first.importReview(packet);
  first.room.dispose();
  const reopened = openWorkbench(storage);
  assert.deepEqual(await reopened.exportReview(), packet);

  reopened.field('note').value = 'The wider stroke works.';
  reopened.field('note').dispatchEvent(new Event('input'));
  const updated = await reopened.exportReview();
  assert.equal(updated.note, 'The wider stroke works.');
  assert.notEqual(updated.createdAt, packet.createdAt);
  assert.deepEqual(updated.study, packet.study);
  reopened.room.dispose();
  const next = openWorkbench(storage);
  assert.deepEqual(await next.exportReview(), updated);
  next.room.dispose();
});
