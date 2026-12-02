import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { AsciiRenderer } from '../dist/renderer.js';
import { validateScene } from '../dist/scene.js';

const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const selection = app.slice(app.indexOf('function sceneArtwork('), app.indexOf('async function finishSelection('));
const library = app.slice(app.indexOf('function openLibrary('), app.indexOf('function showCollection('));
const artworkLoader = app.slice(app.indexOf('async function loadArtwork('), app.indexOf('function openStarter('));

test('the preset catalog features one copy of each wallpaper and groups fields separately from moving art', () => {
  const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  const fields = app.slice(app.indexOf('const FIELD_PRESETS ='), app.indexOf('const initialSculptures'));
  const starters = app.slice(app.indexOf('const STARTERS ='), app.indexOf('/** One DOM construction path'));
  const render = app.slice(app.indexOf('function renderStarters()'), app.indexOf('function libraryPresetCard('));
  const sections = {};
  const catalog = runInNewContext(`${fields}\n${starters}\n${render}\nrenderStarters(); STARTERS;`, {
    DEFAULT_SCENE: {}, startLibraryThumbnails() {}, watchPlayroomThumbnails() {}, syncLibraryPreviews() {}, libraryPresetCard: starter => starter,
    byId: id => ({ replaceChildren(...cards) { sections[id] = cards; } }),
  });
  assert.deepEqual(sections.featuredRows.map(s => s.title), ['Last Service', 'Hollow Current', 'Ripple']);
  assert.deepEqual(sections.liveRows.slice(0, 4).map(s => s.title), ['The Hollow Beacon', 'Herbarium', 'First Snow at the Torii', 'Cypress Court']);
  assert.ok(sections.liveRows.every(s => s.asset));
  assert.equal(sections.musicRows[0].fieldStyle, 'wake');
  assert.ok(sections.musicRows.every(s => s.kind === 'field'));
  const rendered = Object.values(sections).flat();
  assert.equal(rendered.length, catalog.length);
  assert.equal(new Set(rendered).size, catalog.length);
  assert.ok(rendered.every(s => s.libraryDetail));
  const playroom = [...html.matchAll(/data-play-preview="(\w+)"/g)].map(match => match[1]);
  assert.deepEqual(playroom, ['football', 'ink', 'rally']);
  assert.ok(html.indexOf('id="featuredRows"') < html.indexOf('data-play-preview="football"'));
  assert.ok(html.indexOf('data-play-preview="football"') < html.indexOf('id="liveRows"'));
});

test('switching a sculpture between ASCII and Dither retains its selected detail', () => {
  const bind = app.slice(app.indexOf("  byId('renderMode').addEventListener"), app.indexOf("  byId('grain').addEventListener"));
  for (const [fieldStyle, density, interaction] of [['donut', 80, 'pointer'], ['knot', 40, 'music'], ['mobius', 260, 'ambient']]) {
    const state = { scene: validateScene({ kind: 'field', fieldStyle, density, interaction }) };
    let onChange;
    const control = { addEventListener(_, listener) { onChange = listener; } };
    runInNewContext(bind, {
      byId: () => control, state, renderVariants() {},
      adjustTreatment: changes => { state.scene = validateScene({ ...state.scene, ...changes }); },
    });
    for (const mode of ['dither', 'ascii']) {
      control.value = mode;
      onChange();
      assert.equal(state.scene.renderMode, mode);
      assert.equal(state.scene.density, density);
      assert.equal(state.scene.interaction, interaction);
    }
  }
});

test('photo presets keep authored playback speed with reduced motion enabled', async () => {
  const loadArtwork = runInNewContext(`${artworkLoader}\nloadArtwork;`, {
    reducedMotion: true,
    artworkCache: new Map(),
    loadEmbeddedArtwork: async asset => asset,
    DEFAULT_SCENE: {},
    validateScene: scene => scene,
  });
  assert.equal((await loadArtwork({ asset: 'courtyard.webp' })).speed, 1);
  assert.equal((await loadArtwork({ asset: 'slow.webp', speed: .75 })).speed, .75);
  assert.equal((await loadArtwork({ asset: 'still.webp', speed: 0 })).speed, 0);
});

test('a bundled card loads its own small image and leaves the original expression set available for opening', async () => {
  const requests = [];
  const load = runInNewContext(`${artworkLoader}\nloadArtwork;`, {
    artworkCache: new Map(), DEFAULT_SCENE: {}, validateScene: scene => scene,
    loadEmbeddedArtwork: async asset => { requests.push(asset); return asset; },
  });
  const wolf = { asset: 'art/wolf-rest.webp', frameAssets: ['art/wolf-snarl.webp', 'art/wolf-roar.webp'] };
  const card = await load(wolf, { thumbnail: true });
  assert.deepEqual(requests, ['art/wolf-rest-thumb.webp']);
  assert.equal(card.frames.length, 0);
  assert.equal(card.animation, 'breathe');
  assert.equal(await load(wolf, { thumbnail: true }), card);
  const [full, overlapping] = await Promise.all([load(wolf), load(wolf)]);
  assert.equal(overlapping, full);
  assert.equal(full.image, wolf.asset);
  assert.deepEqual([...full.frames], wolf.frameAssets);
  assert.equal(full.animation, 'growl');
  assert.deepEqual(requests, ['art/wolf-rest-thumb.webp', wolf.asset, ...wolf.frameAssets]);
  const reopened = await load(wolf);
  assert.deepEqual([...reopened.frames], wolf.frameAssets);
  assert.equal(await load(wolf, { thumbnail: true }), card);
  assert.deepEqual(requests, ['art/wolf-rest-thumb.webp', wolf.asset, ...wolf.frameAssets, wolf.asset, ...wolf.frameAssets]);
});

test('a failed original or thumbnail read can be retried after overlapping requests settle', async () => {
  for (const thumbnail of [false, true]) {
    let reads = 0;
    const load = runInNewContext(`${artworkLoader}\nloadArtwork;`, {
      artworkCache: new Map(), DEFAULT_SCENE: {}, validateScene: scene => scene,
      loadEmbeddedArtwork: async asset => {
        if (++reads === 1) throw Error('Artwork unavailable');
        return asset;
      },
    });
    const artwork = { asset: 'art/fox.webp' };
    const results = await Promise.allSettled([load(artwork, { thumbnail }), load(artwork, { thumbnail })]);
    for (const result of results) {
      assert.equal(result.status, 'rejected');
      assert.match(result.reason.message, /Artwork unavailable/);
    }
    assert.equal(reads, 1);
    const retried = await load(artwork, { thumbnail });
    assert.equal(retried.image, thumbnail ? 'art/fox-thumb.webp' : artwork.asset);
    assert.equal(reads, 2);
  }
});

test('bundled portrait card images retain their authored blink cycle', () => {
  for (const portrait of ['fox', 'oni']) {
    for (const suffix of ['', '-thumb']) {
      const asset = new URL(`../dist/art/${portrait}${suffix}.webp`, import.meta.url);
      const image = 'data:image/webp;base64,' + readFileSync(asset).toString('base64');
      assert.equal(AsciiRenderer.authoredPeriod({ kind: 'image', image, animation: 'breathe' }), 11, asset.pathname);
    }
  }
});

test('a Library film card chooses its clip at playback size and keeps the saved treatment', () => {
  const start = app.slice(app.indexOf('function startLibraryThumbnails('), app.indexOf('function watchLibraryCard('));
  let paint;
  runInNewContext(`let libraryThumbnails;\n${start}\nstartLibraryThumbnails();`, {
    byId() {}, reducedMotion: false, studioOccluded: false, AsciiRenderer,
    observeThumbnails(_root, callback) { paint = callback; return { setOccluded() {} }; },
    studioPreview: (_canvas, scene, options) => ({ scene, options }),
  });
  const canvas = { width: 440, height: 244 };
  for (const artMotion of ['hollow-current', 'last-service', 'argent-reach', 'herbarium']) {
    const scene = { kind: 'image', artMotion, palette: 'amber', renderMode: 'dither',
      animation: 'drift', speed: .75, framing: [.9, .3, 1] };
    const card = paint(canvas, scene);
    assert.equal(card.options.landscapeSource(), `art/${artMotion}-thumb.mp4`);
    assert.equal(card.scene.speed, scene.speed);
    assert.equal(card.scene.palette, scene.palette);
    assert.deepEqual(card.scene.framing, scene.framing);
    const zoom = paint(canvas, { ...scene, framing: [.9, .3, 2.5] });
    assert.equal(zoom.options.landscapeSource(), `art/${artMotion}.mp4`);
  }
  assert.equal(paint(canvas, { kind: 'field', fieldStyle: 'donut' }).options.landscapeSource, undefined);
  const pointer = { kind: 'field', fieldStyle: 'ripple', interaction: 'pointer' };
  assert.equal(paint(canvas, pointer, true).options.demoFieldInput, true);
  assert.equal(paint(canvas, pointer, false).options.demoFieldInput, false);
});

test('catalog motion has its own pause and defaults to the device data and motion preferences', () => {
  const sync = app.slice(app.indexOf('function syncLibraryPreviews()'), app.indexOf('function watchPlayroomThumbnails()'));
  for (const [explicit, saveData, reduced, expected] of [
    [undefined, false, false, true], [true, false, false, false],
    [undefined, true, false, false], [false, true, false, true], [false, false, true, false],
  ]) {
    let motion;
    const control = {};
    runInNewContext(sync + '\nsyncLibraryPreviews();', {
      byId: () => control, matchMedia: () => ({ matches: reduced }), libraryPreviewsPaused: explicit,
      state: { paused: true }, navigator: { connection: { saveData } }, libraryTab: 'presets',
      libraryThumbnails: { setMotionEnabled(enabled) { motion = enabled; } },
    });
    assert.equal(motion, expected);
    assert.equal(control.hidden, reduced);
  }
});

function selectionFixture(assets) {
  const retained = [], released = [], notices = [];
  const state = { revision: 0 };
  const dialog = { open: false };
  const controls = new Map([['libraryDialog', dialog], ['savedQuery', { value: '' }]]);
  const { prepare, openLibrary } = runInNewContext(selection + library + '\n({ prepare: prepareSelection, openLibrary });', {
    state,
    libraryTab: 'presets',
    playroom: undefined,
    byId(id) {
      if (!controls.has(id)) controls.set(id, { classList: { toggle() {} }, setAttribute() {} });
      return controls.get(id);
    },
    openDialog() { dialog.open = true; },
    renderer: { stop() {} },
    renderCollection() {}, renderStarters() {},
    AsciiRenderer: {
      retainPhoto(source) {
        retained.push(source);
        return { ready: assets[source], release: () => released.push(source) };
      },
    },
    notify: (message) => notices.push(message),
    reportError: (error) => notices.push(error.message),
  });
  return { prepare, openLibrary, dialog, retained, released, notices };
}

test('an unreadable expression prevents committing the scene and releases prepared artwork', async () => {
  const fixture = selectionFixture({ portrait: Promise.resolve({}), unreadable: Promise.resolve(null) });
  const opened = await fixture.prepare({ image: 'portrait', frames: ['unreadable', 'portrait'] }, () => assert.fail('invalid scene committed'));
  assert.equal(opened, false);
  assert.deepEqual(fixture.retained, ['portrait', 'unreadable']);
  assert.deepEqual(fixture.released, fixture.retained);
  assert.match(fixture.notices[0], /could not load/);
});

test('closing the owning dialog discards artwork even when decoding succeeds', async () => {
  let decode;
  const fixture = selectionFixture({ portrait: new Promise(resolve => { decode = resolve; }) });
  const dialog = { open: true };
  const request = fixture.prepare({ image: 'portrait' }, () => assert.fail('cancelled scene committed'), { dialog });
  dialog.open = false;
  decode({});
  assert.equal(await request, false);
  assert.deepEqual(fixture.released, ['portrait']);
  assert.deepEqual(fixture.notices, []);
});

test('Studio fits the primary artwork, reuses its dimensions during adjustments and ignores an older pending selection', async () => {
  const properties = new Map();
  const stage = { dataset: {}, style: {
    setProperty: (key, value) => properties.set(key, value),
    removeProperty: key => properties.delete(key),
  } };
  const frame = app.slice(app.indexOf('let previewArtwork;'), app.indexOf('function updateScene('));
  const { setPreviewArtworkFrame, previewArtworkSize } = runInNewContext(frame + '\n({setPreviewArtworkFrame, previewArtworkSize})', { byId: () => stage });
  let finishPortrait;
  const portrait = {kind:'image', image:'portrait'};
  const landscape = {kind:'image', image:'landscape', frames:['expression']};
  const fixture = selectionFixture({
    portrait: new Promise(resolve => { finishPortrait = resolve; }),
    landscape: Promise.resolve({width:640,height:400}),
    expression: Promise.resolve({width:100,height:250}),
  });
  const older = fixture.prepare(portrait, image => setPreviewArtworkFrame(portrait, image));
  await fixture.prepare(landscape, image => setPreviewArtworkFrame(landscape, image));
  finishPortrait({width:200,height:450});
  assert.equal(await older, false);
  setPreviewArtworkFrame({...landscape,framing:[1, .25, 2]});
  assert.deepEqual([...previewArtworkSize(landscape)], [640,400]);
  assert.equal(properties.get('--artwork-aspect'), '1.6');
  assert.deepEqual(fixture.retained, ['portrait','landscape','expression']);
  assert.equal(previewArtworkSize(portrait), undefined);
  setPreviewArtworkFrame({kind:'field'});
  assert.equal(stage.dataset.kind, 'field');
  assert.ok(!properties.has('--artwork-aspect'));
  assert.equal(previewArtworkSize(landscape), undefined);
});

test('switching Library tabs discards artwork selected on the previous tab', async () => {
  for (const [from, to] of [['presets', 'saved'], ['saved', 'presets']]) {
    let decode;
    const fixture = selectionFixture({ portrait: new Promise(resolve => { decode = resolve; }) });
    fixture.openLibrary(from);
    const committed = [];
    const request = fixture.prepare({ image: 'portrait' }, () => committed.push(from), { dialog: fixture.dialog });
    fixture.openLibrary(to);
    decode({});
    assert.equal(await request, false);
    assert.deepEqual(committed, []);
    assert.deepEqual(fixture.released, ['portrait']);
    assert.deepEqual(fixture.notices, []);
  }
});

test('the prepared image stays available until the scene takes ownership', async () => {
  const fixture = selectionFixture({ portrait: Promise.resolve({}) });
  assert.equal(await fixture.prepare({ image: 'portrait' }, async () => {
    await Promise.resolve();
    assert.deepEqual(fixture.released, []);
    return true;
  }), true);
  assert.deepEqual(fixture.released, ['portrait']);
  assert.deepEqual(fixture.notices, []);
});
