import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudioDraft, readStudioDraft, treatmentSettings } from '../dist/studio-draft.js';
import { validateScene } from '../dist/scene.js';

const artwork = 'data:image/png;base64,AAAA';
const photo = { kind: 'image', image: artwork, title: 'Draft photo', renderMode: 'painted' };

test('studio draft reuses artwork and preserves variations and the saved baseline', () => {
  const original = { ...photo, framing: [.5, .45, 1] };
  const edit = { ...photo, framing: [.2, .8, 1.5] };
  const variants = [{ kind: 'field', title: 'Knot' }, edit, { ...photo, palette: 'amber' }];
  const draft = createStudioDraft({ variants, selected: 1, paused: true,
    savedVersions: [undefined, { id: 'saved-photo', scene: original, prompt: 'Original framing' }],
    prompts: ['', 'Keep the ears in frame', 'Amber dusk'],
    engine: { apiKey: 'local secret' },
  });
  assert.deepEqual(draft.pack.assets, [artwork]);
  assert.ok(!JSON.stringify(draft).includes('local secret'));
  const restored = readStudioDraft(draft);
  assert.equal(restored.selected, 1);
  assert.equal(restored.paused, true);
  assert.deepEqual(restored.variants[1].framing, [.2, .8, 1.5]);
  assert.deepEqual(restored.savedVersions[1].scene.framing, [.5, .45, 1]);
  assert.equal(restored.savedVersions[1].id, 'saved-photo');
  assert.equal(restored.savedVersions[1].prompt, 'Original framing');
  assert.equal(restored.prompts[1], 'Keep the ears in frame');
  delete draft.links[1].prompt;
  assert.equal(readStudioDraft(draft).savedVersions[1].prompt, '');
});

test('studio draft rejects invalid bounds and missing artwork', () => {
  const draft = createStudioDraft({ variants: [photo], selected: 0, paused: false });
  assert.throws(() => readStudioDraft({ ...draft, selected: 3 }), /draft/i);
  assert.throws(() => readStudioDraft({ ...draft, pack: { ...draft.pack, assets: [] } }), /artwork/i);
  assert.throws(() => readStudioDraft({ ...draft, links: [{ id: 'saved-photo', index: 0 }] }), /draft/i);
});

test('studio recovery retains an intentionally empty photo prompt and its saved baseline', () => {
  const draft = createStudioDraft({
    variants: [photo, { ...photo, palette: 'amber' }], selected: 0, paused: true,
    prompts: [null], savedVersions: [{ id: 'saved-photo', scene: photo, prompt: null }],
  });
  const restored = readStudioDraft(JSON.parse(JSON.stringify(draft)));
  assert.deepEqual(restored.prompts, [null, '']);
  assert.equal(restored.savedVersions[0].prompt, null);
});

test('studio recovery keeps generated image options, edits and prompts without the reference attachment', () => {
  const first = {
    variants: [photo, { ...photo, renderMode: 'dither' }], selected: 1,
    prompts: ['Light through cedars', 'Light through cedars, hand-inked'], savedVersions: [],
    prompt: 'Light through cedars', usesReference: true,
    reference: { data: 'data:image/jpeg;base64,PRIVATEPHOTO', name: 'Private original.jpg' },
  };
  const image = 'data:image/webp;base64,BBBB';
  const edited = { ...photo, image, framing: [.3, .55, 1.4] };
  const previous = {
    variants: [{ ...photo, image }], selected: 0, prompts: ['Rain at dusk'],
    savedVersions: [], prompt: 'Rain at dusk', usesReference: false,
  };
  const draft = createStudioDraft({
    variants: [edited], selected: 0, paused: true, prompts: ['Rain at dusk, closer crop'],
    savedVersions: [{ id: 'saved-rain', scene: previous.variants[0], prompt: 'Rain at dusk' }],
    comparison: { selected: 1, options: [first, previous] },
  });
  const stored = JSON.stringify(draft);
  assert.ok(!stored.includes('PRIVATEPHOTO'));
  assert.ok(!stored.includes('Private original.jpg'));
  assert.equal(stored.split(image).length - 1, 1);
  const restored = readStudioDraft(JSON.parse(stored));
  assert.deepEqual(restored.comparison.options.map(({ prompt, usesReference }) => [prompt, usesReference]), [
    ['Light through cedars', true], ['Rain at dusk', false],
  ]);
  assert.equal(restored.comparison.selected, 1);
  assert.equal(restored.comparison.options[0].selected, 1);
  assert.equal(restored.comparison.options[0].prompts[1], 'Light through cedars, hand-inked');
  const selected = restored.comparison.options[1];
  assert.equal(selected.variants, restored.variants);
  assert.deepEqual(selected.variants[0].framing, [.3, .55, 1.4]);
  assert.equal(selected.prompts[0], 'Rain at dusk, closer crop');
  assert.equal(selected.savedVersions[0].id, 'saved-rain');
  assert.ok(!restored.comparison.options[0].reference);
});

test('invalid generated comparison metadata leaves the primary studio edit available', () => {
  const draft = createStudioDraft({
    variants: [photo], selected: 0, paused: false, prompts: ['Keep this draft'],
    comparison: { selected: 0, options: [{ prompt: 'One image', usesReference: true }] },
  });
  assert.equal(readStudioDraft(draft).comparison.options[0].usesReference, true);
  draft.comparison.selected = 3;
  const restored = readStudioDraft(draft);
  assert.equal(restored.prompts[0], 'Keep this draft');
  assert.equal(restored.comparison, undefined);
});

test('Reset keeps each treatment’s authored settings through recovery without copying artwork', () => {
  const authored = validateScene({ ...photo, palette: 'original', framing: [1, 0, 1], grain: 0, glow: 0, speed: 1 });
  const alternate = validateScene({ ...authored, title: 'Lantern · Amber', palette: 'amber', renderMode: 'dither', density: 260 });
  const edited = validateScene({ ...authored, framing: [.3, .5, 1.4], palette: 'ice' });
  const comparison = { selected: 0, options: [
    { prompt: 'lantern', usesReference: true },
    { prompt: 'another lantern', usesReference: false, variants: [edited], selected: 0,
      treatmentDefaults: [treatmentSettings(alternate)] },
  ] };
  const draft = createStudioDraft({ variants: [edited, authored], selected: 0, paused: false, comparison,
    treatmentDefaults: [authored, alternate].map(treatmentSettings) });
  const serialize = JSON.stringify(draft);
  assert.equal(serialize.split(artwork).length - 1, 2, 'once for each comparison option, never in a baseline');
  const restored = readStudioDraft(JSON.parse(serialize));
  assert.deepEqual(validateScene({ ...restored.variants[0], ...restored.treatmentDefaults[0] }), authored);
  assert.deepEqual(validateScene({ ...restored.variants[1], ...restored.treatmentDefaults[1] }), alternate);
  assert.deepEqual(restored.comparison.options[1].treatmentDefaults[0], treatmentSettings(alternate));
});

test('older drafts reset to their matching saved treatment or their recovered working settings', () => {
  const original = validateScene({ ...photo, palette: 'amber' });
  const edit = validateScene({ ...original, palette: 'ice', framing: [.25, .5, 1.5] });
  const elsewhere = validateScene({ ...original, image: 'data:image/webp;base64,BBBB' });
  const draft = createStudioDraft({ variants: [edit, edit, edit], selected: 0, paused: false,
    savedVersions: [{ id: 'photo', scene: original }, { id: 'other-photo', scene: elsewhere }] });
  delete draft.treatmentDefaults;
  assert.deepEqual(readStudioDraft(draft).treatmentDefaults, [original, edit, edit].map(treatmentSettings));
});
