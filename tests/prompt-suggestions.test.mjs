import assert from 'node:assert/strict';
import test from 'node:test';
import { appendPromptDetail, artworkProviderPrompt, parsePromptSuggestions, promptSuggestions } from '../dist/prompt-suggestions.js';
import { editPhotoScene, generatedArtworkScenes, localPhotoScenes, localScenes, validateScene } from '../dist/scene.js';

test('artwork suggestions add context to a portrait and leave supplied details alone', () => {
  const draft = 'A wallpaper of my friend Shane';
  const first = promptSuggestions(draft, 'artwork');
  assert.ok(first.includes('Wooded backdrop'));
  const continued = appendPromptDetail(draft, 'Wooded backdrop');
  assert.equal(continued, 'A wallpaper of my friend Shane, wooded backdrop');
  const next = promptSuggestions(continued, 'artwork');
  assert.ok(!next.includes('Wooded backdrop'));
  assert.ok(next.includes('Soft daylight'));
  assert.ok(promptSuggestions('A mountain lake', 'artwork').includes('Wide composition'));
});

test('local photo suggestions stay within effects the renderer can apply', () => {
  const first = promptSuggestions('A wallpaper of my friend Shane', 'photo');
  assert.ok(first.includes('Slow breathing'));
  assert.ok(!first.includes('Wooded backdrop'));
  const edited = promptSuggestions('Dither, slow breathing, amber', 'photo');
  assert.ok(!edited.includes('Slow breathing'));
  assert.ok(!edited.includes('Original colors'));
  assert.ok(edited.includes('Subtle glitter'));
});

test('Subtle glitter becomes an editable atmosphere for generated artwork and local photos', () => {
  const photo = { name: 'Portrait', data: 'data:image/png;base64,YQ==' };
  const draft = 'A portrait of my friend Shane, slow breathing';
  assert.ok(promptSuggestions(draft, 'artwork').includes('Subtle glitter'));
  const prompt = appendPromptDetail(draft, 'Subtle glitter');
  for (const makeScenes of [generatedArtworkScenes, localPhotoScenes]) {
    const scenes = makeScenes(prompt, photo);
    assert.ok(scenes.every(scene => scene.atmosphere === 'glitter'));
    assert.equal(validateScene(JSON.parse(JSON.stringify(scenes[0]))).atmosphere, 'glitter');
    assert.equal(editPhotoScene(prompt + ', glitter off', prompt, photo, scenes[0]).atmosphere, 'none');
  }
  assert.ok(!promptSuggestions(prompt, 'photo').includes('Subtle glitter'));
  assert.equal(generatedArtworkScenes('A portrait, sparkling embers', photo)[0].atmosphere, 'embers');
  assert.equal(generatedArtworkScenes('A portrait, no glitter, still', photo)[0].animation, 'still');
  assert.equal(localScenes('A 3D donut with glitter')[0].atmosphere, 'none');
});

test('adding a detail retains the existing prompt and honors the composer limit', () => {
  assert.equal(appendPromptDetail('', 'A misty forest'), 'A misty forest');
  assert.equal(appendPromptDetail('A friend. ', 'Soft daylight'), 'A friend. Soft daylight');
  assert.equal(appendPromptDetail('Already animated', 'animated'), 'Already animated');
  const full = 'a'.repeat(1497);
  assert.equal(appendPromptDetail(full, 'Add detail'), full);
});

test('AI suggestions accept a small set of bounded plain-text additions', () => {
  const response = JSON.stringify({ suggestions: ['Wooded backdrop', 'Soft daylight', ' soft  daylight ', '<script>', null, 'x'.repeat(81), 'Subtle glitter', 'Wide crop', 'Extra suggestion'] });
  assert.deepEqual(parsePromptSuggestions(response, 'A wooded backdrop for Shane'), ['Soft daylight', 'Subtle glitter', 'Wide crop']);
  assert.deepEqual(parsePromptSuggestions('```json\n{"suggestions":["Golden hour"]}\n```', ''), ['Golden hour']);
  assert.throws(() => parsePromptSuggestions('{"scenes":[]}', ''), /suggestions/i);
});

test('the first generated reference preserves the provider image and requested motion', () => {
  const photo = { name: 'Test portrait', data: 'data:image/png;base64,YQ==' };
  const [original, glyphs, dither] = generatedArtworkScenes('A friend in a chrome jacket, violet sky, amber light, slow breathing', photo);
  assert.deepEqual([original.image, original.renderMode, original.palette, original.grain, original.glow],
    [photo.data, 'painted', 'original', 0, 0]);
  assert.ok([original, glyphs, dither].every(scene => scene.animation === 'breathe' && scene.speed === .35));
  assert.deepEqual([original.title, glyphs.title, dither.title], ['Test portrait · Original', 'Test portrait · Braille', 'Test portrait · Dither']);
});

test('AI artwork with a style in the prompt still begins with the original and offers that style in treatments', () => {
  const photo = { name: 'Test portrait', data: 'data:image/png;base64,YQ==' };
  const [original, glyphs, dither] = generatedArtworkScenes('An ASCII portrait in violet, detail 110, still', photo);
  assert.deepEqual([original.renderMode, glyphs.renderMode, dither.renderMode], ['painted', 'ascii', 'dither']);
  assert.equal(original.palette, 'original');
  assert.equal(glyphs.density, 110);
  assert.ok([original, glyphs, dither].every(scene => scene.animation === 'still'));
  assert.ok(localPhotoScenes('Dither, soft daylight', photo).every(scene => scene.renderMode === 'dither'));
});

test('Midnight stipple is discoverable and sends a finished-pixel-art brief', () => {
  assert.ok(promptSuggestions('An armored watchkeeper', 'artwork').includes('Midnight stipple'));
  assert.ok(promptSuggestions('', 'artwork').some(suggestion => /midnight stipple/i.test(suggestion)));
  const draft = 'An armored watchkeeper, midnight stipple';
  assert.ok(!promptSuggestions(draft, 'artwork').includes('Midnight stipple'));
  const prompt = artworkProviderPrompt(draft, { hasReference: true, framing: 'in a 16:9 frame' });
  assert.ok(prompt.startsWith(draft + '\n'));
  assert.match(prompt, /attached photo.*16:9/);
  for (const detail of ['near-black', 'electric-blue', 'stipple', 'silhouette']) assert.ok(prompt.includes(detail));
  assert.doesNotMatch(artworkProviderPrompt('A forest portrait'), /pixel stipple/);
});

test('a generated stipple scene keeps the original pixels and offers distinct alternate treatments', () => {
  const photo = { name: 'Beacon', data: 'data:image/png;base64,YQ==' };
  const variants = generatedArtworkScenes('Midnight stipple, dithered cobalt armor with amber eyes, still', photo);
  assert.deepEqual(variants.map(scene => scene.renderMode), ['painted', 'creature', 'dither']);
  assert.equal(variants[1].charset, 'braille');
  assert.ok(variants.every(scene => scene.image === photo.data && scene.palette === 'original' && scene.animation === 'still'));
  assert.equal(variants[0].grain, 0);
  assert.equal(variants[0].glow, 0);
});

test('atlas and print each get a distinct one-shot brief and preserve the baked detail', () => {
  const photo = { name: 'Sample', data: 'data:image/png;base64,YQ==' };
  for (const [subject, look, cue] of [
    ['A luminous nautilus fossil', 'Celestial atlas', /hairline orbital arcs/],
    ['A cypress courtyard', 'Two-ink print', /halftone dots/],
  ]) {
    assert.ok(promptSuggestions(subject, 'artwork').includes(look));
    assert.ok(promptSuggestions('', 'artwork').some(example => example.toLowerCase().includes(look.toLowerCase())));
    assert.ok(!promptSuggestions(subject, 'photo').includes(look));
    const prompt = appendPromptDetail(subject, look) + ', slow breathing';
    assert.ok(!promptSuggestions(prompt, 'artwork').includes(look));
    assert.match(artworkProviderPrompt(prompt), cue);
    assert.doesNotMatch(artworkProviderPrompt(subject), cue);
    const [original, ...alternates] = generatedArtworkScenes(prompt, photo);
    assert.equal(original.renderMode, 'painted');
    assert.equal(original.palette, 'original');
    assert.equal(original.grain, 0);
    assert.equal(original.glow, 0);
    assert.equal(original.speed, .35);
    assert.ok([original, ...alternates].every(scene => scene.image === photo.data));
  }
});
