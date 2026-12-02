import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// Load the same classic script used by the browser, including on file://.
const context = { TextEncoder };
runInNewContext(readFileSync(new URL('../dist/playroom-review.js', import.meta.url), 'utf8'), context);
const api = context.PlayroomReview;
const study = { title: 'Evening ink', mode: 'ink', ink: '#1b8ae0', pace: 1.25 };
const plain = value => JSON.parse(JSON.stringify(value));

test('canonical playroom studies survive a JSON round trip in every mode', () => {
  for (const mode of ['football', 'ink', 'rally']) {
    const raw = { ...study, title: '  Evening ink  ', ink: '#1B8AE0', mode };
    const expected = { ...study, mode };
    assert.deepEqual(plain(api.normalizeStudy(raw)), expected);
    const packet = api.makeStudy(raw);
    assert.equal(packet.format, 'typescape-playroom-study');
    assert.equal(packet.version, 1);
    assert.equal(packet.engineRevision, api.engineRevision);
    raw.pace = 1.9;
    assert.deepEqual(plain(api.readStudy(packet)), expected);
    assert.deepEqual(plain(api.readStudy(JSON.stringify(packet))), expected);
  }
  for (const pace of [.5, 2]) assert.equal(api.normalizeStudy({ ...study, pace }).pace, pace);
});

test('each review records an independent exact study, revision, date and human feedback', () => {
  for (const kind of ['bug', 'wish', 'design', 'approved']) {
    const raw = { ...study };
    const note = kind === 'approved' ? '' : 'On the trackpad,\nthe ball sticks at the corner.';
    const packet = api.makeReview(raw, { kind, note });
    raw.ink = '#000000';
    assert.equal(packet.format, 'typescape-playroom-review');
    assert.equal(packet.version, 1);
    assert.equal(packet.engineRevision, api.engineRevision);
    assert.equal(new Date(packet.createdAt).toISOString(), packet.createdAt);
    assert.deepEqual(plain(api.readReview(JSON.stringify(packet))), { study, kind, note });
    assert.throws(() => api.readStudy(packet));
  }
  assert.throws(() => api.readReview(api.makeStudy(study)));
});

test('rejects unsupported fields and values without executing accessors', () => {
  for (const change of [
    { title: '   ' }, { title: 'line\nbreak' }, { title: 'a'.repeat(81) },
    { mode: 'other' }, { ink: '#12ff' }, { pace: '1' }, { pace: Infinity }, { pace: NaN },
    { pace: .499 }, { pace: 2.01 }, { script: 'anything' }, { [Symbol('extra')]: true },
  ]) assert.throws(() => api.normalizeStudy({ ...study, ...change }));
  assert.throws(() => api.normalizeStudy({ ...study, title: undefined }));
  let called = false;
  const accessor = { ...study, get title() { called = true; return 'title'; } };
  assert.throws(() => api.normalizeStudy(accessor));
  assert.equal(called, false);
  assert.throws(() => api.makeReview(study, { kind: 'maybe', note: '' }));
  assert.throws(() => api.makeReview(study, { kind: 'wish', note: 'a'.repeat(2001) }));
});

test('rejects oversized JSON, unknown versions, engine mismatches and invalid review dates', () => {
  const review = api.makeReview(study, { kind: 'design', note: 'Try less drag.' });
  for (const change of [
    { version: '1' }, { version: 2 }, { engineRevision: 'other' }, { createdAt: 'today' },
    { createdAt: '2026-02-31T00:00:00.000Z' }, { kind: 'other' }, { note: 'nul\u0000byte' },
    { study: { ...study, ink: null } }, { extra: null },
  ]) assert.throws(() => api.readReview({ ...review, ...change }));
  assert.throws(() => api.readStudy('{"study":'));
  assert.throws(() => api.readReview(' '.repeat(api.maxPacketBytes + 1)));
  assert.throws(() => api.readStudy('"'+ '海'.repeat(6000) +'"'), /large/i);
  const maxReview = api.makeReview({ ...study, title: '海'.repeat(80) }, { kind: 'design', note: '海'.repeat(2000) });
  assert.ok(Buffer.byteLength(JSON.stringify(maxReview)) <= api.maxPacketBytes);
  assert.equal(api.readReview(JSON.stringify(maxReview)).note.length, 2000);
});

test('official v1 studies and historical reviews open while fresh packets identify the new physics', () => {
  const oldStudy = { ...api.makeStudy(study), engineRevision: 'playroom-1' };
  const oldReview = { ...api.makeReview(study, { kind: 'bug', note: 'Near misses used to kick.' }),
    engineRevision: 'playroom-1', createdAt: '2026-11-01T12:02:00.000Z' };
  assert.deepEqual(plain(api.readStudy(oldStudy)), study);
  assert.equal(api.readReview(oldReview).note, oldReview.note);
  assert.equal(api.makeStudy(api.readStudy(oldStudy)).engineRevision, 'playroom-2');
  assert.equal(oldReview.createdAt, '2026-11-01T12:02:00.000Z');
  assert.equal(oldReview.engineRevision, 'playroom-1');
  assert.throws(() => api.readStudy({ ...oldStudy, engineRevision: 'custom-unrelated' }));
});
