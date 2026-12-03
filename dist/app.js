import { observeThumbnails } from './library-thumbnails.js';
import { openCollection } from './collection-store.js';
import { createStudioDraft, MAX_ARTWORK_OPTIONS, readStudioDraft, treatmentSettings } from './studio-draft.js';
import { closestPhotoAspect, encodePhoto, imageDataURL, photoDimensions, photoSourceType } from './photo-import.js';
import { appendPromptDetail, artworkProviderPrompt, parsePromptSuggestions, promptSuggestions } from './prompt-suggestions.js';
import { AsciiRenderer } from './renderer.js';
import { exportVideo, canExportVideo, videoLoopPlan } from './export-video.js';
import {
  createLibraryBackup, createScenePack, LIBRARY_BACKUP_EXTENSION,
  MAX_PACK_SCENES as MAX_SAVED_SCENES, MAX_SCENE_PACK_BYTES,
  readLibraryBackup, readScenePack, SCENE_PACK_EXTENSION, SCENE_PACK_FORMAT,
} from './scene-pack.js';
import {
  DEFAULT_SCENE,
  CENTERED_FRAMING,
  densityLimit,
  MAX_SCENE_ART_LENGTH,
  boundedPrompt,
  storedSourcePrompt,
  validateScene,
  sameScene,
  parseAiScenes,
  parseAiPhotoPlan,
  localScenes,
  localPhotoScenes,
  generatedArtworkScenes,
  photoDisplayTreatment,
  photoVariantCaption,
  updatedPhotoTreatmentTitle,
  withMotionSpeed,
  editLocalScene,
  titleForFormChange,
  editPhotoScene,
  scenePrompt,
  SCULPTURE_STYLES,
} from './scene.js';

const byId = (id) => document.getElementById(id);
const native = window.__TAURI__;
const invoke = native?.core?.invoke;
let studioOccluded = false;
let playroom;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const COLLECTION_KEY = 'typescape.collection.v1';
const MAX_PHOTO_BYTES = 12 * 1024 * 1024;
const MAX_SCENE_BYTES = 4_500_000;
const FRAME_CONTROLS = ['frameHorizontal', 'frameVertical', 'frameZoom'];
const FIELD_PRESETS = [
  { ...DEFAULT_SCENE, kind: 'field', fieldStyle: 'ripple', interaction: 'ambient', title: 'Ripple', libraryDetail: 'Disturb the water with your cursor, or switch to Music.', palette: 'ice', density: 200, subject: 'none', speed: .8, animation: 'breathe', seed: 37 },
  { ...DEFAULT_SCENE, kind: 'field', fieldStyle: 'wake', interaction: 'ambient', title: 'Wake', libraryDetail: 'A moving current drawn in glyphs.', palette: 'original', density: 200, subject: 'none', speed: .8, animation: 'breathe', seed: 17 },
  { ...DEFAULT_SCENE, kind: 'field', fieldStyle: 'knot', interaction: 'ambient', title: 'Trefoil', libraryDetail: 'A luminous knot turns through itself.', palette: 'miami', density: 220, subject: 'none', speed: .6, animation: 'drift', seed: 37 },
  { ...DEFAULT_SCENE, kind: 'field', fieldStyle: 'mobius', interaction: 'ambient', title: 'Möbius', libraryDetail: 'An amber ribbon with a single twist.', palette: 'amber', density: 220, subject: 'none', speed: .6, animation: 'drift', seed: 53 },
  { ...DEFAULT_SCENE, kind: 'field', fieldStyle: 'donut', interaction: 'ambient', title: 'Donut', libraryDetail: 'A rotating ring of type.', palette: 'mono', density: 180, subject: 'none', speed: .6, animation: 'drift', seed: 17 },
  { ...DEFAULT_SCENE, kind: 'field', fieldStyle: 'vortex', title: 'Event horizon', libraryDetail: 'A vortex curls around its dark center.', palette: 'amber', density: 240, subject: 'none', speed: .6, animation: 'breathe', seed: 63 },
  { ...DEFAULT_SCENE, kind: 'field', fieldStyle: 'ribbon', title: 'Undertow', libraryDetail: 'Layered ribbons fold through a flowing field.', palette: 'original', density: 220, subject: 'none', speed: .6, animation: 'breathe', seed: 17 },
  { ...DEFAULT_SCENE, kind: 'field', fieldStyle: 'contour', title: 'Strata', libraryDetail: 'Contour lines rise and recede.', palette: 'ice', density: 240, subject: 'none', speed: .6, animation: 'breathe', seed: 31 },
];

const initialSculptures = SCULPTURE_STYLES.map(style => FIELD_PRESETS.find(scene => scene.fieldStyle === style));
const state = {
  scene: { ...initialSculptures[0] },
  variants: initialSculptures.map(scene => validateScene(scene)),
  prompts: [],
  savedVersions: [],
  selected: 0,
  paused: reducedMotion,
  mode: 'imagine',
  photo: null,
  collection: [],
  engine: { provider: 'local', model: '', apiKey: '' },
  busy: false,
  revision: 0,
};
state.treatmentDefaults = state.variants.map(treatmentSettings);

let renderer;
let collectionStore;
let collectionPending = false;
let resumeOpenedPackImport;
let rememberStudio = true;
let draftDirty = false;
let draftTimer;
let draftWriteFailed = false;
let variantRenderers = [];
let libraryThumbnails;
let libraryPreviewsPaused;
const watchedLibraryCards = new WeakSet();
let libraryMotion;
let toastTimer;
let libraryTab = 'presets';
let renameTarget;
let creatorSnapshot;
let creatorCommitted = false;
let artworkComparison;
let photoImportRevision;
const expressionNames = ['Snarl', 'Growl'];
let generationRequest = 0;
let generationController;
let refreshPromptSuggestions = () => {};
let imageModelRequest = 0;
let ollamaListRequest = 0, ollamaCheckRequest = 0;
const imageModelDetails = new Map();
let referenceSettings = false;
let settingsKeyService;
let motionExportAbort;
let wallpaperInstall, applyLiveScene;
let audioInput;
let audioLoading;
let musicRequest = 0;
let nativeAudioActive = false;
let nativeAudioPending = false;
let nativeAudioStopping = false;
let nativeStopFailed = false;
let nativeStopPromise;
let settleNativeStop;
let nativeAudioListeners;
let queuedWallpaperAudio;
let audioForwarding;
let audioState = { status: 'idle', source: null, name: '' };
const QUIET_AUDIO = { bass: 0, mid: 0, high: 0, level: 0, beat: 0 };

const RECIPE_INSTRUCTION = `First decide whether this limited renderer can actually depict the main subject AND its requested motion. For a subject it cannot draw or animate, return {"fit":"needs_original_art","scenes":[]}. A generic landscape with a related title does not depict an independently moving subject. If the request fits, return {"fit":"supported","scenes":[...]} with exactly three recipes. Each object: {"kind":"coast|forest|city|space|mountains|field","fieldStyle":"donut|knot|mobius|ribbon|vortex|contour|ripple|wake","renderMode":"ascii|dither","animation":"still|drift","interaction":"ambient|pointer|music","palette":"miami|mint|amber|ice|mono|original","density":180,"speed":0.6,"glow":0.35,"seed":17,"subject":"knight|none","title":"short title"}. Choose actual allowed values, not pipe-separated strings. Fields support real 3D donut, trefoil knot and Möbius surfaces, plus abstract Ribbon/Vortex/Contour and reactive Ripple/Wake. Dither is only available for donut, knot and mobius fields; other recipes use ASCII. 3D drift is a seamless rotation loop; still freezes motion. fieldStyle applies only to fields. Start interaction ambient unless pointer or music was explicitly requested; music capture requires the user to choose a source later. Honor requested palette, speed, detail and still/loop. Density 40-140 for scenery or 40-320 for fields, speed 0-2, glow 0-1, seed integer 0-999999. Only the small generic knight is available as a scenery character. Only reinterpret an unsupported subject as an abstract form if the user explicitly asks for abstraction. You cannot draw arbitrary new objects, reconstruct 3D from photos, generate images, browse, or execute code. User concept: `;

const STARTERS = [
  { asset: 'art/last-service.webp', title: 'Last Service', libraryDetail: 'A late train passes above a rain-slick street.', artMotion: 'last-service',
    renderMode: 'painted', speed: 1, grain: 0, glow: 0, treatments: [
      { renderMode: 'dither', palette: 'amber', density: 240, preserveAccent: false, title: 'Last Service · Sodium' },
      { renderMode: 'creature', charset: 'braille', palette: 'ice', density: 250, preserveAccent: false, title: 'Last Service · Night print' },
    ] },
  { asset: 'art/hollow-current.webp', title: 'Hollow Current', libraryDetail: 'Lights travel across the reservoir’s relay station.', artMotion: 'hollow-current',
    renderMode: 'painted', speed: 1, grain: 0, glow: 0, treatments: [
      { renderMode: 'dither', palette: 'mint', density: 210, title: 'Hollow Current · Phosphor' },
      { renderMode: 'painted', palette: 'ice', preserveAccent: false, title: 'Hollow Current · Ice' },
    ] },
  { asset: 'art/hollow-beacon.webp', title: 'The Hollow Beacon', libraryDetail: 'Lantern light crosses the painted scene.', renderMode: 'painted', grain: 0, glow: 0,
    artMotion: 'lantern-light', framing: [1, 0, 1], treatments: [
      { renderMode: 'creature', charset: 'braille', title: 'The Hollow Beacon · Braille' },
      { renderMode: 'dither', density: 240, title: 'The Hollow Beacon · Dither' },
    ] },
  { asset: 'art/herbarium.webp', title: 'Herbarium', libraryDetail: 'A current bends the branches of a cyanotype.', artMotion: 'herbarium',
    renderMode: 'painted', speed: 1, grain: 0, glow: 0, treatments: [
      { renderMode: 'dither', palette: 'ice', density: 285, title: 'Herbarium · Ice print' },
      { renderMode: 'creature', charset: 'braille', palette: 'amber', density: 250, title: 'Herbarium · Amber dots' },
    ] },
  { asset: 'art/first-snow-torii.webp', title: 'First Snow at the Torii', libraryDetail: 'Snow drifts across the shoreline.', renderMode: 'painted', grain: 0, glow: 0,
    artMotion: 'torii-flurry', atmosphere: 'snow', framing: [.78, .5, 1], speed: 1, treatments: [
      { renderMode: 'dither', density: 260, title: 'First Snow at the Torii · Dither' },
      { renderMode: 'painted', palette: 'ice', preserveAccent: false, title: 'First Snow at the Torii · Ice' },
    ] },
  { asset: 'art/cypress-court.webp', title: 'Cypress Court', libraryDetail: 'A cat wanders through a stone courtyard.', renderMode: 'painted', grain: 0, glow: 0,
    artMotion: 'courtyard-cat', framing: [.8, .5, 1], treatments: [
      { renderMode: 'dither', density: 260, title: 'Cypress Court · Dither' },
      { renderMode: 'painted', palette: 'mono', preserveAccent: false, title: 'Cypress Court · Monochrome' },
    ] },
  { asset: 'art/delay-line.webp', title: 'Delay Line', libraryDetail: 'A radar sweep leaves traces on green glass.', creatorCredit: { name: 'Typescape' },
    artMotion: 'delay-line', framing: [.64, .45, 1], renderMode: 'painted', speed: 1, grain: 0, glow: 0,
    treatments: [
      { renderMode: 'dither', palette: 'amber', density: 240, preserveAccent: false, title: 'Delay Line · Amber return' },
      { renderMode: 'creature', charset: 'braille', palette: 'ice', density: 250, preserveAccent: false, title: 'Delay Line · Ice trace' },
    ] },
  { asset: 'art/lantern-reef.webp', title: 'Lantern Reef', libraryDetail: 'Light pulses through the reef.', renderMode: 'painted', grain: 0, glow: 0,
    artMotion: 'reef-pulse', treatments: [
      { renderMode: 'creature', charset: 'dots', title: 'Lantern Reef · Dots' },
      { renderMode: 'dither', palette: 'ice', density: 260, title: 'Lantern Reef · Dither' },
    ] },
  { asset: 'art/moonlit-moth.webp', title: 'Moonlit moth', libraryDetail: 'A luna moth opens and folds its wings.', wingRig: 'luna', animation: 'wingbeat', treatments: [
    { renderMode: 'dither', palette: 'mint', title: 'Moonlit moth · Dither' },
    { renderMode: 'painted', palette: 'original', title: 'Moonlit moth · Painted' },
  ] },
  { asset: 'art/tide-atlas.webp', title: 'Tide Atlas', libraryDetail: 'A shell turns within its spiral.', renderMode: 'painted', grain: 0, glow: 0,
    artMotion: 'atlas-spiral', framing: [1, .5, 1], treatments: [
      { renderMode: 'creature', charset: 'dots', title: 'Tide Atlas · Dots' },
      { renderMode: 'dither', density: 240, title: 'Tide Atlas · Dither' },
    ] },
  { asset: 'art/argent-reach.webp', title: 'Argent Reach', libraryDetail: 'Chrome rings orbit above their reflection.', artMotion: 'argent-reach',
    renderMode: 'painted', speed: 1, grain: 0, glow: 0, treatments: [
      { renderMode: 'dither', palette: 'mono', density: 230, title: 'Argent Reach · Graphite' },
      { renderMode: 'painted', palette: 'amber', preserveAccent: false, title: 'Argent Reach · Amber' },
    ] },
  { asset: 'art/edge-of-the-sky.webp', title: 'The Edge of the Sky', libraryDetail: 'A figure climbs a stairway above the clouds.', renderMode: 'painted', grain: 0, glow: 0,
    artMotion: 'sky-stair', framing: [1, .5, 1], treatments: [
      { renderMode: 'dither', density: 260, title: 'The Edge of the Sky · Dither' },
      { renderMode: 'creature', charset: 'dots', title: 'The Edge of the Sky · Dots' },
    ] },
  { asset: 'art/wolf-rest.webp', frameAssets: ['art/wolf-snarl.webp', 'art/wolf-roar.webp'], title: 'Blue wolf', libraryDetail: 'A glyph portrait with a shifting expression.', eyePoints: [[0.4006, 0.399], [0.610, 0.395]] },
  { asset: 'art/oni.webp', title: 'Cloud oni', libraryDetail: 'A breathing ink mask.', eyePoints: [[0.396, 0.474], [0.605, 0.474]] },
  { asset: 'art/fox.webp', title: 'Ember fox', libraryDetail: 'A fox portrait in glowing glyphs.', eyePoints: [[0.410, 0.480], [0.603, 0.480]] },
  ...FIELD_PRESETS,
];

/** One DOM construction path keeps visible names and accessibility names aligned. */
function element(tag, { className, text, attributes } = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  for (const [name, value] of Object.entries(attributes || {})) {
    node.setAttribute(name, String(value));
  }
  return node;
}

function button(text, className, onClick, attributes) {
  const node = element('button', {
    className,
    text,
    attributes: { type: 'button', ...attributes },
  });
  node.addEventListener('click', onClick);
  return node;
}

function notify(message, { error = false } = {}) {
  const toast = byId('toast');
  // Native dialogs occupy the top layer. Keep feedback in the active dialog
  // so errors remain visible and announced instead of falling behind its backdrop.
  const openDialogs = [...document.querySelectorAll('dialog[open]')];
  const host = document.activeElement?.closest('dialog[open]') || openDialogs.at(-1) || document.body;
  if (toast.parentElement !== host) host.append(toast);
  toast.setAttribute('role', error ? 'alert' : 'status');
  toast.setAttribute('aria-live', error ? 'assertive' : 'polite');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 4600);
}

function reportError(error, fallback) {
  notify(error?.message || (typeof error === 'string' ? error : fallback), { error: true });
}

function openDialog(id) {
  const dialog = byId(id);
  if (!dialog.open) dialog.showModal();
}

function currentSourcePrompt() {
  const prompt = state.prompts[state.selected];
  return prompt === null ? '' : prompt || scenePrompt(state.scene);
}

function openCreator(fresh = false, artworkRetry) {
  state.revision += 1;
  photoImportRevision = undefined;
  byId('libraryDialog').close();
  creatorCommitted = false;
  const artwork = artworkRetry?.options[artworkRetry.selected];
  const sourcePrompt = artwork?.prompt ?? (fresh ? '' : currentSourcePrompt());
  creatorSnapshot = {
    mode: state.mode, prompt: byId('prompt').value, photo: state.photo,
    photoEditPrompt: !fresh && !artwork && state.scene.kind === 'image' ? sourcePrompt : undefined,
    sceneEditPrompt: !fresh && !artwork && state.scene.kind !== 'image' ? sourcePrompt : undefined,
    artworkRetry,
  };
  byId('expressionPhotos').open = false;
  if (artwork) {
    setMode(artwork.usesReference ? 'photo' : 'imagine');
    setPhoto(artwork.reference);
  } else if (fresh) {
    setMode('imagine');
    setPhoto(null);
  } else {
    if (state.scene.kind === 'image') {
      const name = state.photo?.data === state.scene.image ? state.photo.name : state.scene.title;
      setPhoto({ data: state.scene.image, name, frames: [...state.scene.frames] });
    }
    setMode(state.scene.kind === 'image' ? 'photo' : 'imagine');
  }
  byId('prompt').value = sourcePrompt;
  openDialog('createDialog');
  updatePhotoThumbnail();
  refreshPromptSuggestions();
  byId('prompt').focus();
}

function closeCreator() {
  if (byId('createDialog').open) return;
  photoImportRevision = undefined;
  if (!creatorCommitted) {
    state.revision += 1;
    generationRequest += 1;
    generationController?.abort();
    setBusy(false);
    if (creatorSnapshot) {
      setMode(creatorSnapshot.mode);
      byId('prompt').value = creatorSnapshot.prompt;
      setPhoto(creatorSnapshot.photo);
    }
  }
  creatorSnapshot = null;
  creatorCommitted = false;
  updatePhotoThumbnail();
  refreshPromptSuggestions();
}

function sceneArtwork(scene) {
  return scene.image ? [scene.image, ...(scene.frames || [])] : [];
}

async function prepareSelection(scene, commit, { revision = ++state.revision, dialog } = {}) {
  const current = () => revision === state.revision && (!dialog || dialog.open);
  if (!current()) return false;
  const artwork = [...new Set(sceneArtwork(scene))].map(AsciiRenderer.retainPhoto);
  try {
    // Hold the decoded artwork through handoff so the visible renderer and
    // variation previews can reuse it.
    const images = artwork.length ? await Promise.all(artwork.map(lease => lease.ready)) : [];
    if (!current()) return false;
    if (!images.every(Boolean)) {
      const error = artwork.find(lease => lease.error)?.error;
      notify(error?.message || 'The artwork could not load. Choose another scene.', { error: true });
      return false;
    }
    return (await commit(images[0])) !== false;
  } catch (error) {
    if (current()) reportError(error, 'The artwork could not load. Choose another scene.');
    return false;
  } finally {
    for (const lease of artwork) lease.release();
  }
}

async function finishSelection() {
  const revision = state.revision;
  const ready = await renderer.ready;
  if (revision !== state.revision) return false;
  if (!ready) { notify('The artwork could not load. Choose another scene.', { error: true }); return false; }
  creatorCommitted = true;
  creatorSnapshot = null;
  byId('createDialog').close();
  byId('libraryDialog').close();
  if (!state.paused) renderer.start();
  byId('variations').querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
  return true;
}

function selectedSavedVersion() {
  const source = state.savedVersions[state.selected];
  return source && state.collection.some(item => item.id === source.id) ? source : undefined;
}

function updateSaveControl() {
  const saved = state.collection.some(item => sameScene(item.scene, state.scene));
  const source = selectedSavedVersion();
  const canUpdate = source && (!sameScene(source.scene, state.scene) || source.prompt !== storedSourcePrompt(state.prompts[state.selected]));
  byId('save').textContent = saved ? 'Saved' : canUpdate ? 'Save copy' : 'Save';
  byId('save').disabled = collectionPending;
  byId('saveLiveWallpaper').disabled = collectionPending;
  byId('backupLibrary').disabled = collectionPending || !state.collection.length;
  byId('save').setAttribute('aria-pressed', String(saved));
  const update = byId('updateSaved');
  update.hidden = !canUpdate;
  update.disabled = collectionPending;
  if (canUpdate) {
    update.title = `Update saved wallpaper ${source.scene.title}`;
    update.setAttribute('aria-label', update.title);
  }
  if (!collectionPending) resumeOpenedPackImport?.();
}

function updateSceneAccent() {
  const palette = { ice: '#9fc9dc', amber: '#dcc08a', mint: '#a7cbb8', miami: '#dda5ca', original: '#b6c8cf', mono: '#c7cdcc' };
  const accent = state.scene.kind === 'image' && state.scene.palette === 'original'
    ? '#e5a58e' : palette[state.scene.palette] || '#b6c8cf';
  document.documentElement.style.setProperty('--accent', accent);
  document.documentElement.style.setProperty('--accent-ink', '#101315');
}


function readLegacyCollection() {
  try {
    const records = JSON.parse(localStorage.getItem(COLLECTION_KEY) || '[]');
    if (!Array.isArray(records)) return [];
    return records.slice(0, MAX_SAVED_SCENES).flatMap((record) => {
      try {
        return [{ id: String(record.id), scene: validateScene(record.scene), prompt: storedSourcePrompt(record.prompt) }];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

function writeStudioDraft(record, changePreference = false) {
  collectionStore.writeStudioDraft(record, changePreference).then(() => { draftWriteFailed = false; }).catch(() => {
    if (!draftWriteFailed) notify('Could not save the studio recovery setting or draft.', { error: true });
    draftWriteFailed = true;
  });
}

function saveCurrentStudioDraft(changePreference = false) {
  const { variants, selected, paused, savedVersions, prompts, treatmentDefaults } = state;
  const comparison = artworkComparison?.options[artworkComparison.selected].variants === variants ? artworkComparison : undefined;
  writeStudioDraft(createStudioDraft({ variants, selected, paused, savedVersions, prompts, treatmentDefaults, comparison }), changePreference);
}

function flushStudioDraft() {
  clearTimeout(draftTimer);
  if (!draftDirty || !rememberStudio) return;
  draftDirty = false;
  saveCurrentStudioDraft();
}

function scheduleStudioDraft(defer = false) {
  if (!collectionStore || !rememberStudio) return;
  draftDirty = true;
  clearTimeout(draftTimer);
  if (defer) draftTimer = setTimeout(flushStudioDraft, 300);
  else flushStudioDraft();
}

async function restoreStudioDraft() {
  if (!collectionStore) return;
  const record = await collectionStore.readStudioDraft();
  rememberStudio = record?.enabled !== false;
  if (!record || !rememberStudio) return;
  const draft = readStudioDraft(record);
  const active = draft.variants[draft.selected];
  await prepareSelection(active, artwork => {
    state.variants = draft.variants;
    state.treatmentDefaults = draft.treatmentDefaults;
    state.selected = draft.selected;
    state.scene = active;
    state.paused = reducedMotion || draft.paused;
    state.savedVersions = draft.savedVersions.map(currentSavedVersion);
    state.prompts = draft.prompts;
    artworkComparison = draft.comparison;
    if (artworkComparison) rememberArtworkSelection(artworkComparison);
    // Keep the selected photo lease alive until the preview can reuse it.
    setPreviewArtworkFrame(active, artwork);
    renderer = studioPreview(byId('mainCanvas'), active, { interactive: true });
  });
}

function bindStudioRecovery() {
  const option = byId('rememberStudio');
  option.checked = rememberStudio;
  option.disabled = !collectionStore;
  option.addEventListener('change', () => {
    rememberStudio = option.checked;
    clearTimeout(draftTimer);
    draftDirty = false;
    if (rememberStudio) saveCurrentStudioDraft(true);
    else writeStudioDraft({ enabled: false }, true);
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushStudioDraft(); });
  window.addEventListener('pagehide', flushStudioDraft);
}

function currentSavedVersion(source) {
  return source && state.collection.find(item => item.id === source.id && sameScene(item.scene, source.scene)
    && item.prompt === source.prompt);
}

function updateCollectionCount() {
  byId('collectionCount').textContent = state.collection.length;
}

function motionLabel(speed) {
  if (speed === 0) return 'Still';
  return `${Number(speed.toFixed(2))}×`;
}

// Retain dimensions only. The selection lease already decoded the oriented photo.
let previewArtwork;
function previewArtworkSize(scene) {
  return scene.kind === 'image' && previewArtwork?.source === scene.image ? previewArtwork?.size : undefined;
}

function setPreviewArtworkFrame(scene, artwork) {
  const stage = byId('previewStage');
  stage.dataset.kind = scene.kind;
  if (scene.kind === 'image' && artwork) {
    const width = artwork.naturalWidth || artwork.width, height = artwork.naturalHeight || artwork.height;
    if (width > 0 && height > 0) previewArtwork = { source: scene.image, size: [width, height] };
  }
  const size = previewArtworkSize(scene);
  if (size) stage.style.setProperty('--artwork-aspect', String(size[0] / size[1]));
  else {
    previewArtwork = undefined;
    stage.style.removeProperty('--artwork-aspect');
  }
}

function showSceneCredit(credit) {
  const line = byId('sceneCredit');
  line.hidden = !credit;
  line.replaceChildren();
  if (!credit) return;
  line.append('By ');
  if (!credit.url) line.append(credit.name);
  else if (!invoke) {
    line.append(element('a', { text: credit.name, attributes: {
      href: credit.url, target: '_blank', rel: 'noopener noreferrer',
    } }));
  } else {
    // Studio uses a single native webview. Keep external artist pages in the buyer's browser.
    const copy = button(credit.name, '', async () => {
      try {
        await navigator.clipboard.writeText(credit.url);
        notify('Creator link copied.');
      } catch {
        line.replaceChildren('By ' + credit.name + ' · ' + credit.url);
      }
    }, { 'aria-label': 'Copy creator link for ' + credit.name, title: 'Copy creator link' });
    line.append(copy);
  }
}

function updateScene(value, { artwork, previewDensity, deferDraft, persist = true } = {}) {
  state.scene = validateScene(value);
  updateWallpaperActionLabel();
  if (state.scene.kind !== 'field' || state.scene.interaction !== 'music' || isStillScene(state.scene)) stopMusic();
  state.revision += 1;
  state.variants[state.selected] = { ...state.scene };
  setPreviewArtworkFrame(state.scene, artwork);
  const preview = previewDensity !== undefined && previewDensity < state.scene.density;
  renderer.setScene(preview ? { ...state.scene, density: previewDensity } : state.scene);
  byId('sceneTitle').textContent = state.scene.title;
  showSceneCredit(state.scene.creatorCredit);
  byId('studioCatReference').hidden = state.scene.artMotion !== 'courtyard-cat';
  const field = state.scene.kind === 'field';
  const wind = state.scene.vegetationWind;
  byId('vegetationWindControl').hidden = state.scene.kind !== 'image' || !!state.scene.artMotion || !!state.scene.wingRig || state.scene.frames.length > 0;
  byId('butterflyControl').hidden = byId('vegetationWindControl').hidden;
  byId('butterflyPass').checked = state.scene.butterflyPass === true;
  byId('monochromeControl').hidden = state.scene.kind !== 'image';
  byId('blackAndWhite').checked = state.scene.blackAndWhite === true;
  byId('vegetationWind').value = wind || 'off';
  byId('speedControl').hidden = !!wind || !!state.scene.butterflyPass;
  const sculpture = field && SCULPTURE_STYLES.includes(state.scene.fieldStyle);
  byId('fieldControl').hidden = !field;
  byId('fieldStyle').value = state.scene.fieldStyle;
  byId('reactionControl').hidden = !field;
  byId('reaction').value = state.scene.interaction;
  document.querySelectorAll('[data-reaction]').forEach(control => {
    const selected = control.dataset.reaction === state.scene.interaction;
    control.classList.toggle('selected', selected);
    control.setAttribute('aria-pressed', String(selected));
  });
  byId('musicControl').hidden = (!field || state.scene.interaction !== 'music') && !nativeStopFailed && !nativeAudioActive && !nativeAudioPending && !nativeAudioStopping;
  if (field && state.scene.interaction === 'music') ensureAudio().catch(error => reportError(error, 'Could not prepare audio.'));
  byId('disturb').hidden = true;
  updatePauseControl();
  byId('previewStage').dataset.interaction = wind === 'pointer' ? 'pointer' : state.scene.interaction;
  byId('renderControl').hidden = field && !sculpture;
  byId('animationControl').hidden = !!wind || !!state.scene.butterflyPass;
  const driftOption = byId('animation').querySelector('option[value="drift"]');
  driftOption.textContent = sculpture ? 'Loop' : field ? 'Flow' : 'Drift';
  for (const value of ['breathe', 'growl']) byId('animation').querySelector(`option[value="${value}"]`).hidden = field;
  byId('animation').querySelector('option[value="wingbeat"]').hidden = !state.scene.wingRig;
  byId('atmosphereControl').hidden = field;
  byId('density').max = densityLimit(state.scene.kind, state.scene.renderMode);
  byId('density').value = state.scene.density;
  byId('densityOut').textContent = state.scene.density;
  byId('speed').value = state.scene.speed;
  byId('speedOut').textContent = motionLabel(state.scene.speed);
  byId('speed').setAttribute('aria-valuetext', motionLabel(state.scene.speed));
  byId('glow').checked = state.scene.glow > 0;
  byId('glow').closest('.switch-row').hidden = state.scene.renderMode === 'dither';
  byId('renderMode').value = state.scene.renderMode;
  byId('charset').value = state.scene.charset;
  byId('charsetControl').hidden = field || state.scene.renderMode !== 'creature';
  byId('animation').value = field && state.scene.animation !== 'still' ? 'drift' : state.scene.animation;
  byId('atmosphere').value = state.scene.atmosphere;
  const canGrowl = state.scene.frames.length === 2;
  byId('animation').querySelector('option[value="growl"]').disabled = !canGrowl;
  byId('growl').hidden = !canGrowl;
  byId('speed').disabled = state.scene.animation === 'still';
  for (const option of byId('renderMode').options) {
    const allowed = option.value === 'ascii' || option.value === 'dither' && (sculpture || state.scene.kind === 'image') || option.value === 'creature' && !field || option.value === 'painted' && state.scene.kind === 'image';
    option.disabled = !allowed;
    option.hidden = !allowed;
  }
  byId('grain').value = state.scene.grain;
  byId('grainOut').textContent = `${Math.round(state.scene.grain * 100)}%`;
  byId('grainControl').hidden = state.scene.renderMode !== 'painted';
  byId('densityControl').hidden = state.scene.renderMode === 'painted';
  byId('photoFraming').hidden = state.scene.kind !== 'image';
  if (state.scene.kind === 'image') {
    const framing = state.scene.framing || CENTERED_FRAMING;
    FRAME_CONTROLS.forEach((id, i) => { byId(id).value = framing[i]; });
    byId('frameHorizontal').setAttribute('aria-valuetext', framing[0] === .5 ? 'Centered' : `${Math.round(framing[0] * 100)}% from left`);
    byId('frameVertical').setAttribute('aria-valuetext', framing[1] === .5 ? 'Centered' : `${Math.round(framing[1] * 100)}% from top`);
    byId('frameZoomOut').textContent = `${Number(framing[2].toFixed(2))}×`;
  }
  byId('previewStage').dataset.renderMode = state.scene.renderMode;

  document.querySelectorAll('[data-palette]').forEach((control) => {
    const selected = control.dataset.palette === state.scene.palette;
    control.classList.toggle('selected', selected);
    control.setAttribute('aria-pressed', String(selected));
  });
  updateSaveControl();
  updateSceneAccent();
  if (state.paused) renderer.render(renderer.time);
  if (persist) scheduleStudioDraft(deferDraft);
}

function adjustTreatment(changes, options) {
  const scene = { ...state.scene, ...withMotionSpeed(state.scene, changes) };
  scene.title = updatedPhotoTreatmentTitle(state.scene, scene);
  updateScene(scene, options);
}

function selectVariant(index) {
  const scene = state.variants[index];
  if (!scene) return;
  return prepareSelection(scene, artwork => {
    state.selected = index;
    updateScene(scene, { artwork });
    // Preserve the selected button and keyboard focus instead of rebuilding it.
    byId('variations').querySelectorAll('button').forEach((control, controlIndex) => {
      const selected = controlIndex === index;
      control.classList.toggle('selected', selected);
      control.setAttribute('aria-pressed', String(selected));
    });
  });
}

function studioPreview(canvas, scene, options) {
  return new AsciiRenderer(canvas, scene, {
    previewFilm: !!native && canvas.id === 'mainCanvas',
    adaptiveRipplePreview: canvas.id === 'mainCanvas',
    managedPhotoBitmaps: true, photoPlatesOnly: options.thumbnail === true,
    suspended: !!native && document.hidden, occluded: studioOccluded, ...options,
  });
}

function rememberArtworkSelection(comparison) {
  Object.assign(comparison.options[comparison.selected], {
    selected: state.selected, savedVersions: state.savedVersions, prompts: state.prompts, treatmentDefaults: state.treatmentDefaults,
  });
}

function addArtworkOption(variants, prompt, reference, retry) {
  if (retry && retry === artworkComparison) {
    rememberArtworkSelection(retry);
  } else {
    artworkComparison = { options: [], selected: 0 };
  }
  const comparison = artworkComparison;
  if (comparison.options.length < MAX_ARTWORK_OPTIONS) comparison.selected = comparison.options.length;
  comparison.options[comparison.selected] = { variants, prompt, reference, usesReference: !!reference };
}

function selectArtwork(comparison, index, control) {
  if (comparison.selected === index) return;
  const option = comparison.options[index];
  const scene = option.variants[option.selected];
  return prepareSelection(scene, artwork => {
    if (artworkComparison !== comparison) return false;
    const focused = document.activeElement === control;
    rememberArtworkSelection(comparison);
    comparison.selected = index;
    state.variants = option.variants;
    state.treatmentDefaults = option.treatmentDefaults;
    state.selected = option.selected;
    state.savedVersions = option.savedVersions.map(currentSavedVersion);
    state.prompts = option.prompts;
    updateScene(scene, { artwork });
    renderVariants();
    if (focused) byId('artworkOptions').children[index].focus({ preventScroll: true });
  });
}

function renderArtworkComparison() {
  const comparison = artworkComparison;
  const group = byId('artworkOptions');
  byId('artworkComparison').hidden = !comparison;
  group.hidden = (comparison?.options.length ?? 0) < 2;
  group.replaceChildren(...(comparison?.options.map((_, index) => button(`Image ${index + 1}`, '',
    event => selectArtwork(comparison, index, event.currentTarget),
    { 'aria-pressed': comparison.selected === index },
  )) ?? []));
  byId('tryAnotherArtwork').textContent = comparison?.options.length === MAX_ARTWORK_OPTIONS
    ? 'Replace this image…' : 'Try another image…';
}

function renderVariants() {
  if (artworkComparison && artworkComparison.options[artworkComparison.selected].variants !== state.variants) {
    artworkComparison = undefined;
  }
  renderArtworkComparison();
  variantRenderers.forEach((preview) => preview.dispose());
  variantRenderers = [];
  byId('variations').replaceChildren();

  const treatments = artworkComparison ? state.variants.map(photoDisplayTreatment) : [];
  state.variants.forEach((scene, index) => {
    const selected = index === state.selected;
    const treatment = treatments[index];
    const name = treatment && treatments.some((other, otherIndex) => other === treatment && otherIndex !== index)
      ? `${treatment} ${index + 1}` : treatment || scene.title;
    const control = button('', `variant${selected ? ' selected' : ''}`, () => selectVariant(index), {
      'aria-label': name,
      'aria-pressed': selected,
      'data-action': 'select-variant',
      'data-variant-index': index,
    });
    const canvas = element('canvas', { attributes: { 'aria-hidden': true } });
    const label = element('span', { className: 'variant-label', text: treatment ? name : photoVariantCaption(scene) });
    control.append(canvas, label);
    byId('variations').append(control);
    const preview = studioPreview(canvas, { ...scene, frames: [], animation: 'still', density: scene.kind === 'field' ? 80 : ['creature', 'dither'].includes(scene.renderMode) ? Math.round(40 + (scene.density - 40) * .35) : Math.round(30 + (scene.density - 40) * .5) }, { thumbnail: true });
    preview.render(2);
    variantRenderers.push(preview);
  });
}

function setMode(mode) {
  if (state.mode !== mode) {
    state.revision += 1;
    photoImportRevision = undefined;
  }
  state.mode = mode;
  const controls = [
    ['imagineTab', 'imaginePanel', 'imagine'],
    ['photoTab', 'photoPanel', 'photo'],
  ];
  for (const [tabId, panelId, value] of controls) {
    const selected = mode === value;
    const tab = byId(tabId);
    tab.classList.toggle('selected', selected);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    byId(panelId).hidden = !selected;
  }
  byId(mode === 'photo' ? 'photoPanel' : 'imaginePanel').append(byId('promptField'));
  updatePhotoThumbnail();
  updateEngineControls();
}

function providerService(provider) {
  if (provider === 'openai-image') return 'OpenAI';
  if (provider.startsWith('openrouter')) return 'OpenRouter';
}

function isArtworkProvider(provider) {
  return provider === 'openai-image' || provider === 'openrouter-image';
}

function artworkSetupProvider() {
  return providerService(state.engine.provider) === 'OpenRouter' ? 'openrouter-image' : 'openai-image';
}

function referenceArtworkReady() {
  const { provider, model } = state.engine;
  return provider === 'openai-image' || (provider === 'openrouter-image' && imageModelDetails.get(model)?.supportsReference !== false);
}

function sceneSourceEditPrompt() {
  return state.mode === 'imagine' ? creatorSnapshot?.sceneEditPrompt : undefined;
}

function promptSuggestionMode() {
  const photo = state.mode === 'photo';
  if (photo && creatorSnapshot?.photoEditPrompt !== undefined) return 'photo';
  if (sceneSourceEditPrompt() === undefined && isArtworkProvider(state.engine.provider) && (!photo || referenceArtworkReady())) return 'artwork';
  return photo ? 'photo' : 'scene';
}

function primaryPhotoPlanner() {
  return Boolean(invoke && state.mode === 'photo' && state.photo && state.engine.provider === 'ollama'
    && state.engine.vision === true && !creatorSnapshot?.artworkRetry
    && creatorSnapshot?.photoEditPrompt === undefined && expressionCount() === 0);
}

function updateEngineControls() {
  const photoMode = state.mode === 'photo';
  const provider = state.engine.provider;
  const service = providerService(provider);
  const referenceReady = referenceArtworkReady();
  const importing = photoImportRevision !== undefined;
  const busy = state.busy || importing;
  const incomplete = state.mode === 'photo' && expressionCount() === 1;
  const artworkRetry = creatorSnapshot?.artworkRetry;
  const localPlanner = provider === 'ollama' && !artworkRetry;
  const localVision = localPlanner && state.engine.vision === true;
  const imageEngine = isArtworkProvider(provider);
  const chooseImageModel = artworkRetry && !photoMode && !imageEngine;
  const editingPhoto = photoMode && creatorSnapshot?.photoEditPrompt !== undefined;
  const editingScene = sceneSourceEditPrompt() !== undefined;
  const editingSource = editingPhoto || editingScene;
  const primaryVision = primaryPhotoPlanner();
  byId('attachPhoto').hidden = photoMode;
  byId('attachPhoto').disabled = busy;
  byId('prompt').placeholder = referenceReady && !editingSource ? 'A portrait in a wooded setting, soft light, slow breathing…'
    : photoMode ? 'Dither, amber, slow drift…' : 'A chrome 3D knot, slow loop, reacts to my pointer…';
  byId('referenceAction').hidden = !(invoke && photoMode && (state.photo || artworkRetry));
  byId('generateReference').textContent = primaryVision ? 'Use photo locally' : localVision ? 'Plan photo looks with Ollama' : localPlanner ? 'Choose an Ollama vision model' : referenceReady ? 'Generate from reference' : 'Choose a reference model';
  byId('referenceDisclosure').textContent = !state.photo && artworkRetry
    ? 'Attach a reference photo to generate another version.'
    : primaryVision ? 'Or use the built-in print settings.'
    : localVision ? 'Ollama plans three print treatments for this picture.'
    : localPlanner ? 'Your current model plans scenes. A local vision model can also choose three photo treatments.'
    : referenceReady
    ? `Sends the reference photo and prompt to ${service}. Charges may apply.`
    : 'Choose an image model that accepts photos.';
  byId('generateReference').disabled = busy || !state.photo;
  byId('recipePromptDisclosure').hidden = photoMode || editingScene || !!artworkRetry || imageEngine;
  const artworkDisclosure = byId('artworkPromptDisclosure');
  artworkDisclosure.hidden = photoMode || editingScene || !imageEngine;
  artworkDisclosure.textContent = service ? `Sends your prompt to ${service} to generate a still image. Charges may apply.` : '';
  byId('generate').hidden = !!artworkRetry && photoMode;
  byId('generate').disabled = busy || incomplete;
  byId('generate').setAttribute('aria-busy', String(busy));
  byId('uploadButton').disabled = state.busy;
  byId('replacePhoto').disabled = state.busy;
  byId('removePhoto').disabled = state.busy;
  for (const name of expressionNames) {
    byId(`choose${name}`).disabled = state.busy;
    byId(`remove${name}`).disabled = busy;
  }
  let title = editingPhoto ? 'Edit photo source' : editingScene ? 'Edit scene source' : 'Create wallpaper';
  if (artworkRetry) title = artworkRetry.options.length === MAX_ARTWORK_OPTIONS
    ? `Replace Image ${artworkRetry.selected + 1}` : 'Try another image';
  byId('createTitle').textContent = title;
  const sceneLabel = artworkRetry ? 'Generate' : imageEngine ? 'Generate still image'
    : provider === 'local' ? 'Create 3 variations' : 'Plan 3 variations';
  const label = editingSource ? 'Apply' : primaryVision ? 'Plan photo looks with Ollama' : photoMode ? (state.photo ? 'Use photo' : 'Create') : sceneLabel;
  byId('generateLabel').textContent = importing ? 'Opening photo…'
    : state.busy ? (editingSource ? 'Applying…' : 'Creating…') : chooseImageModel ? 'Choose an image model' : label;
  byId('connectionLabel').textContent = editingScene || (editingPhoto && provider !== 'local') ? 'AI settings' : {
    local: 'Local', ollama: 'Ollama', openrouter: 'OpenRouter', 'openrouter-image': 'OpenRouter artwork', 'openai-image': 'OpenAI artwork',
  }[provider];
  refreshPromptSuggestions();
}

function setBusy(busy) {
  state.busy = busy;
  byId('variations').setAttribute('aria-busy', String(busy));
  updateEngineControls();
}

async function requestAiScenes(prompt, engine, photo, sourceScene) {
  const controller = new AbortController();
  generationController = controller;
  try {
    if (photo) {
      const existingMotion = sourceScene?.artMotion || sourceScene?.wingRig || (sourceScene?.frames?.length === 2 && 'expression sequence');
      const direction = prompt || 'Choose three photo treatments.';
      const context = existingMotion ? `This source already plays ${existingMotion}.\n` : '';
      const reply = await requestAiText(context + direction, engine, controller, 'photo_treatments', photo.data);
      return parseAiPhotoPlan(reply, photo, sourceScene, prompt);
    }
    return { scenes: parseAiScenes(await requestAiText(RECIPE_INSTRUCTION + prompt, engine, controller)) };
  } finally {
    if (generationController === controller) generationController = null;
  }
}

async function requestAiText(request, engine, controller, purpose, imageDataUrl) {
  if (invoke) {
    return invoke('provider_generate', {
      provider: engine.provider,
      model: engine.model,
      prompt: request,
      apiKey: engine.apiKey || null,
      ...(purpose ? { purpose } : {}),
      ...(imageDataUrl ? { imageDataUrl } : {}),
    });
  }
  if (engine.provider !== 'openrouter') throw Error('Ollama requires the Mac app.');
  const timeout = setTimeout(() => controller.abort(), purpose ? 30_000 : 90_000);
  try {
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${engine.apiKey}`,
        'X-Title': 'Typescape',
      },
      body: JSON.stringify({
        model: engine.model,
        max_tokens: purpose ? 320 : 1800,
        messages: [{ role: 'user', content: request }],
      }),
      redirect: 'error',
      signal: controller.signal,
    });
    if (!response.ok) throw Error(`OpenRouter returned ${response.status}. Check your key, model and credits.`);
    const content = (await response.json()).choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw Error('The model did not return text.');
    return content;
  } catch (error) {
    if (error.name === 'AbortError') throw Error('The model request ended before it returned a result.');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function bindPromptAssistant() {
  const dialog = byId('createDialog');
  const settings = byId('settingsDialog');
  const input = byId('prompt');
  const list = byId('promptSuggestions');
  const suggest = byId('suggestPrompt');
  const disclosure = byId('suggestPromptDisclosure');
  const status = byId('promptSuggestionStatus');
  let enabledEngine, draft, requestedDraft, pending, timer;
  let composing = false, modelDetails = [], visibleDetails = '';

  function report(text) {
    status.textContent = text;
    status.hidden = !text;
  }

  function refresh(delay = 1200) {
    const text = input.value.trim();
    const engine = state.engine;
    const mode = promptSuggestionMode();
    const open = dialog.open && !settings.open;
    if (!open) composing = false;
    if (!open || enabledEngine !== engine) enabledEngine = undefined;
    const enabled = enabledEngine === engine;
    const changed = !draft || draft.text !== text || draft.engine !== engine || draft.mode !== mode || draft.open !== open;
    if (changed) {
      draft = { text, engine, mode, open };
      modelDetails = [];
      report('');
    }
    const busy = state.busy || photoImportRevision !== undefined;
    const canRequest = enabled && !busy && !composing && !!text;
    if (changed || !canRequest) {
      clearTimeout(timer);
      timer = undefined;
      if (pending && !pending.signal.aborted) {
        pending.abort();
        report('');
      }
    }
    if (canRequest && !pending && timer === undefined && requestedDraft !== draft) {
      timer = setTimeout(() => {
        timer = undefined;
        requestSuggestions(draft);
      }, delay);
    }
    const details = open ? modelDetails.length ? modelDetails : promptSuggestions(text, mode) : [];
    const signature = JSON.stringify(details);
    if (signature !== visibleDetails && (!open || !list.contains(document.activeElement))) {
      visibleDetails = signature;
      list.replaceChildren(...details.map(detail => button(detail, '', () => {
        input.value = appendPromptDetail(input.value, detail);
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        refresh();
      }, { 'data-action': 'add-prompt-detail' })));
      list.hidden = !details.length;
    }
    for (const control of list.children) control.disabled = busy;
    suggest.hidden = engine.provider === 'local';
    suggest.disabled = busy && !enabled;
    suggest.setAttribute('aria-pressed', String(enabled));
    disclosure.hidden = suggest.hidden;
    disclosure.textContent = engine.provider === 'ollama'
      ? 'Uses your local Ollama model after you pause typing.'
      : suggest.hidden ? '' : `Sends only prompt text to ${providerService(engine.provider)} after you pause typing. Charges may apply.`;
  }

  async function requestSuggestions(requested) {
    requestedDraft = requested;
    const controller = new AbortController();
    pending = controller;
    report('Getting suggestions…');
    const current = () => draft === requested && !controller.signal.aborted && dialog.open && !settings.open;
    const engine = {
      'openrouter-image': { provider: 'openrouter', model: 'openai/gpt-4.1-mini' },
      'openai-image': { provider: 'openai', model: 'gpt-4.1-mini' },
    }[requested.engine.provider];
    const constraint = {
      artwork: 'Suggest visual details for a still illustration or motion treatment for playback. Do not claim to see a photo.',
      photo: 'The photo itself cannot change. Suggest only photo treatments (Painted, Dither, ASCII, Braille), palettes, drift, breathing, snowfall, embers, or subtle glitter.',
      scene: 'Suggest details for a built-in landscape (coast, city, forest, mountains, space) or abstract ASCII field, such as palette, motion, and density.',
    }[requested.mode];
    const instruction = `Return JSON only: {"suggestions":["short addition"]}. Provide up to three concrete, different additions, each under 80 characters. ${constraint} Preserve the subject and do not repeat existing details. Draft: ${JSON.stringify(requested.text)}`;
    try {
      const content = await requestAiText(instruction, { ...requested.engine, ...engine }, controller, 'prompt_suggestions');
      if (!current()) return;
      modelDetails = parsePromptSuggestions(content, requested.text);
      report(modelDetails.length ? '' : 'No new suggestions. Try adding another detail.');
    } catch {
      if (current()) report('AI suggestions are unavailable. You can still use the suggestions below.');
    } finally {
      pending = undefined;
      refresh();
    }
  }

  input.addEventListener('input', () => refresh());
  input.addEventListener('compositionstart', () => { composing = true; refresh(); });
  input.addEventListener('compositionend', () => { composing = false; refresh(); });
  list.addEventListener('focusout', () => queueMicrotask(() => refresh()));
  suggest.addEventListener('click', () => {
    if (!dialog.open || settings.open || suggest.hidden || suggest.disabled) return;
    if (enabledEngine) {
      enabledEngine = undefined;
      modelDetails = [];
      report('');
    } else {
      enabledEngine = state.engine;
      requestedDraft = undefined;
    }
    refresh(0);
  });
  refreshPromptSuggestions = refresh;
}

async function requestAiArtwork(prompt, engine, request, revision, referenceImage) {
  if (!invoke) throw Error('Artwork generation requires the Mac app.');
  if (engine.provider === 'openrouter-image' && !referenceImage && imageModelDetails.get(engine.model)?.requiresReference) {
    throw Error('This image model needs a reference. Attach a photo or choose a text-to-image model.');
  }
  const current = () => request === generationRequest && revision === state.revision && byId('createDialog').open;
  const direct = engine.provider === 'openai-image';
  const advertised = direct ? undefined : imageModelDetails.get(engine.model)?.aspectRatios;
  const displaySize = direct || advertised?.length ? await invoke('get_wallpaper_preview_size').catch(() => undefined) : undefined;
  if (!current()) return;
  const aspectRatio = closestPhotoAspect(advertised, displaySize);
  const framing = aspectRatio ? `in a ${aspectRatio} frame` : direct && displaySize ? 'for the requested display proportions' : 'in a landscape frame';
  const { source, prepared } = await invoke('provider_image', {
    provider: direct ? 'openai' : 'openrouter',
    model: engine.model,
    apiKey: engine.apiKey,
    referenceImage: referenceImage ?? null,
    aspectRatio: aspectRatio ?? null,
    ...(direct && displaySize ? { displaySize } : {}),
    prompt: artworkProviderPrompt(prompt, { hasReference: Boolean(referenceImage), framing }),
  });
  if (!current()) return;
  let photo = source;
  if (!prepared) {
    const type = AsciiRenderer.checkGeneratedPhoto(source);
    const image = new Image();
    image.src = source;
    await image.decode();
    if (!current()) return;
    photo = await imageDataURL(await encodePhoto(image, type));
  }
  const name = prompt.length > 48 ? `${prompt.slice(0, 47).trimEnd()}…` : prompt;
  return generatedArtworkScenes(prompt, { data: photo, name });
}

async function applySourceEdit(scene, prompt, previousPrompt, revision, dialog) {
  const previous = state.scene;
  const changed = !sameScene(scene, previous);
  const commit = artwork => {
    if (prompt !== previousPrompt) state.prompts[state.selected] = prompt || null;
    if (changed) {
      if (scene.image !== previous.image) artworkComparison = undefined;
      state.treatmentDefaults[state.selected] = treatmentSettings(scene);
      updateScene(scene, { artwork });
      renderVariants();
    } else {
      updateSaveControl();
      scheduleStudioDraft();
    }
    return finishSelection();
  };
  if (changed) await prepareSelection(scene, commit, { revision, dialog });
  else await commit();
}

async function generate({ reference = false } = {}) {
  const dialog = byId('createDialog');
  if (!dialog.open || state.busy || photoImportRevision !== undefined) return;
  if (reference && (state.mode !== 'photo' || !state.photo || (state.engine.provider !== 'ollama' && !referenceArtworkReady()))) return;
  const artworkRetry = creatorSnapshot?.artworkRetry;
  if (artworkRetry && (!isArtworkProvider(state.engine.provider) || (state.mode === 'photo' && !reference))) return;
  const localPhoto = !reference && state.mode === 'photo';
  const photoEditPrompt = localPhoto ? creatorSnapshot?.photoEditPrompt : undefined;
  const sceneEditPrompt = sceneSourceEditPrompt();
  if (localPhoto && expressionCount() === 1) {
    byId('expressionPhotos').open = true;
    byId(state.photo.frames[0] ? 'chooseGrowl' : 'chooseSnarl').focus();
    return;
  }
  if (localPhoto && !state.photo) {
    byId('photoFile').click();
    return;
  }
  const draft = boundedPrompt(byId('prompt').value);
  const prompt = localPhoto || sceneEditPrompt !== undefined ? draft : draft.trim();
  if (!localPhoto && !(reference && state.engine.provider === 'ollama') && sceneEditPrompt === undefined && !prompt) {
    notify('Enter a scene.', { error: true });
    byId('prompt').focus();
    return;
  }
  const engine = { ...state.engine };
  const generatesArtwork = !localPhoto && isArtworkProvider(engine.provider);
  const referencePhoto = reference ? { data: state.photo.data, name: state.photo.name, frames: [],
    creatorCredit: state.photo.data === state.scene.image ? state.scene.creatorCredit : undefined } : null;
  const revision = ++state.revision;
  const request = ++generationRequest;
  setBusy(true);
  try {
    if (photoEditPrompt !== undefined) {
      const scene = editPhotoScene(prompt, photoEditPrompt, state.photo, state.scene);
      await applySourceEdit(scene, prompt, photoEditPrompt, revision, dialog);
      return;
    }
    if (sceneEditPrompt !== undefined) {
      const scene = editLocalScene(prompt, sceneEditPrompt, state.scene);
      await applySourceEdit(scene, prompt, sceneEditPrompt, revision, dialog);
      return;
    }
    const sourceScene = referencePhoto && engine.provider === 'ollama' && creatorSnapshot?.photoEditPrompt !== undefined && state.scene.image === referencePhoto.data
      ? editPhotoScene(draft, creatorSnapshot.photoEditPrompt, state.photo, state.scene) : undefined;
    let scenes, motionNotice;
    if (localPhoto) scenes = localPhotoScenes(prompt, state.photo, state.scene);
    else if (engine.provider === 'local') scenes = localScenes(prompt, state.scene);
    else if (generatesArtwork) scenes = await requestAiArtwork(prompt, engine, request, revision, referencePhoto?.data);
    else ({ scenes, motionNotice } = await requestAiScenes(prompt, engine, referencePhoto, sourceScene));
    if (!scenes || request !== generationRequest || state.revision !== revision) return;
    if (artworkRetry?.options.some(option => option.variants[0].image === scenes[0].image)) {
      notify('This image is already in the comparison. Try changing the prompt.');
      return;
    }
    const applied = await prepareSelection(scenes[0], artwork => {
      if (generatesArtwork) addArtworkOption(scenes, prompt, referencePhoto, artworkRetry);
      state.variants = scenes;
      state.treatmentDefaults = scenes.map(treatmentSettings);
      state.prompts = scenes.map(() => draft || null);
      state.savedVersions = [];
      state.selected = 0;
      updateScene(scenes[0], { artwork });
      renderVariants();
      return finishSelection();
    }, { revision, dialog });
    if (applied && motionNotice && request === generationRequest) notify(motionNotice);
  } catch (error) {
    if (request === generationRequest) reportError(error, 'Could not create scenes.');
  } finally {
    if (request === generationRequest) setBusy(false);
  }
}

function openLibrary(tab = libraryTab) {
  const opening = !byId('libraryDialog').open;
  if (opening || tab !== libraryTab) state.revision += 1;
  if (opening) byId('savedQuery').value = '';
  libraryTab = tab;
  openDialog('libraryDialog');
  const saved = tab === 'saved';
  if (saved) playroom?.close();
  byId('collectionPanel').hidden = !saved;
  byId('starterSection').hidden = saved;
  for (const [id, selected] of [['presetTab', !saved], ['collectionTab', saved]]) {
    const control = byId(id);
    control.classList.toggle('selected', selected);
    control.setAttribute('aria-selected', String(selected));
    control.tabIndex = selected ? 0 : -1;
  }
  renderer.stop();
  if (saved) renderCollection();
  else renderStarters();
}

function showCollection(visible) {
  if (visible) openLibrary('saved');
  else byId('libraryDialog').close();
}

function setPhoto(photo) {
  state.photo = photo;
  updatePhotoThumbnail();
  byId('photoName').textContent = photo?.name ?? '';
  byId('photoLoaded').hidden = !photo;
  byId('uploadButton').hidden = !!photo;
  updateEngineControls();
}

function updatePhotoThumbnail() {
  const thumb = byId('photoThumb');
  const sourceVisible = state.photo && byId('createDialog').open && state.mode === 'photo';
  if (sourceVisible && (!native || !document.hidden)) {
    if (thumb.getAttribute('src') !== state.photo.data) thumb.src = state.photo.data;
  } else {
    thumb.removeAttribute('src');
  }
  updateExpressionPhotos(sourceVisible && (!native || !document.hidden));
}

function expressionCount() {
  return state.photo?.frames?.filter(Boolean).length ?? 0;
}

function updateExpressionPhotos(sourceVisible) {
  const panel = byId('expressionPhotos');
  panel.hidden = !state.photo;
  const count = expressionCount();
  byId('expressionCount').textContent = count ? `${count} of 2` : '';
  const message = count === 1 ? 'Add the second expression photo or remove the first.' : 'Use photos with similar framing.';
  const help = byId('expressionHelp');
  if (help.textContent !== message) help.textContent = message;
  expressionNames.forEach((name, index) => {
    const source = state.photo?.frames?.[index];
    const thumb = byId(`${name.toLowerCase()}Thumb`);
    const control = byId(`choose${name}`);
    control.textContent = source ? 'Replace' : 'Add';
    control.setAttribute('aria-label', `${control.textContent} ${name} photo`);
    byId(`remove${name}`).hidden = !source;
    thumb.hidden = !source;
    if (sourceVisible && panel.open && source) {
      if (thumb.getAttribute('src') !== source) thumb.src = source;
    } else thumb.removeAttribute('src');
  });
}

function openLibraryScene(scene, variants, options) {
  return prepareSelection(scene, artwork => {
    state.variants = variants;
    state.treatmentDefaults = variants.map(variant => treatmentSettings(validateScene(variant)));
    state.savedVersions = options?.savedRecord ? [options.savedRecord] : [];
    state.selected = 0;
    state.prompts = options?.savedRecord ? variants.map(() => options.savedRecord.prompt) : [];
    setPhoto(scene.kind === 'image' ? { data: scene.image, name: scene.title } : null);
    setMode(scene.kind === 'image' ? 'photo' : 'imagine');
    updateScene(scene, { artwork });
    byId('prompt').value = currentSourcePrompt();
    renderVariants();
    return finishSelection();
  }, options);
}

function openSavedScene(scene, options = { dialog: byId('libraryDialog') }) {
  const variants = [
    { ...scene },
    { ...scene, seed: scene.seed + 1, palette: 'mono', title: `${scene.title} · Mono` },
    { ...scene, seed: scene.seed + 2, palette: 'amber', title: `${scene.title} · Amber` },
  ];
  return openLibraryScene(scene, variants, options);
}

async function removeSavedScene(item) {
  if (collectionPending) return;
  collectionPending = true;
  updateSaveControl();
  try {
    if (!collectionStore) throw Error('Saved scenes are unavailable.');
    const { id } = item;
    const result = await collectionStore.remove(item);
    if (result === 'removed') state.collection = state.collection.filter(record => record.id !== id);
    else await refreshSavedScenes();
    state.savedVersions = state.savedVersions.map(source => source?.id === id ? undefined : source);
    scheduleStudioDraft();
    updateCollectionCount();
    if (byId('libraryDialog').open && libraryTab === 'saved') {
      renderCollection();
      const grid = byId('collectionGrid');
      const updated = grid.querySelector(`.saved-item:not([hidden])[data-saved-id="${CSS.escape(id)}"] button`);
      const nextControl = updated || grid.querySelector('.saved-item:not([hidden]) button')
        || byId(state.collection.length ? 'savedQuery' : 'emptyCreate');
      nextControl.focus();
    }
    const message = {
      removed: 'Removed.',
      missing: 'This wallpaper was already removed.',
      changed: 'This wallpaper changed in another window. Review the updated version before removing it.',
    }[result];
    notify(message, { error: result === 'changed' });
  } catch (error) {
    reportError(error, 'Could not remove this saved scene.');
  } finally {
    collectionPending = false;
    updateSaveControl();
  }
}

function desktopThumbnail(media) {
  const desktop = element('span', { className: 'library-desktop', attributes: { 'aria-hidden': true } });
  const bar = element('span', { className: 'mini-menu' });
  bar.append(element('span', { text: 'Finder　View' }), element('span', { text: '9:41' }));
  desktop.append(media, bar, element('span', { className: 'mini-folders' }), element('span', { className: 'mini-dock' }));
  return desktop;
}

function clipThumbnail(poster, source) {
  const video = element('video', { className: 'mini-film', attributes: { 'aria-hidden': true } });
  video.muted = video.defaultMuted = video.loop = video.playsInline = true;
  video.preload = 'none';
  let requested = false, covered = false;
  const sync = () => {
    if (requested && !covered) {
      if (!video.hasAttribute('src')) video.src = source;
      video.play().catch(() => {});
    } else video.pause();
  };
  video.addEventListener('playing', () => { video.classList.add('shown'); });
  poster.after(video);
  return {
    ready: true,
    start() { requested = true; sync(); },
    stop() { requested = false; sync(); },
    setOccluded(value) { covered = value; sync(); },
    dispose() { requested = false; video.pause(); video.removeAttribute('src'); video.load(); video.remove(); },
  };
}

function syncLibraryPreviews() {
  const control = byId('libraryPreviews');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const enabled = !reduced && !(libraryPreviewsPaused ?? navigator.connection?.saveData);
  control.hidden = reduced || libraryTab === 'saved';
  control.textContent = enabled ? 'Pause previews' : 'Play previews';
  libraryThumbnails?.setMotionEnabled(enabled);
}

function watchPlayroomThumbnails() {
  for (const action of byId('starterGrid').querySelectorAll('[data-play-preview]')) {
    const media = action.querySelector('img');
    if (!media.closest('.library-desktop')) {
      const anchor = media.nextSibling;
      action.insertBefore(desktopThumbnail(media), anchor);
    }
    const mode = action.dataset.playPreview;
    watchLibraryCard(action.closest('.library-row'), media, () => ({ previewClip: `art/playroom-${mode}-thumb.mp4` }), true);
  }
}

function startLibraryThumbnails() {
  if (libraryThumbnails) {
    libraryThumbnails.clear();
    return;
  }
  libraryThumbnails = observeThumbnails(byId('libraryDialog'), (canvas, scene, automatic) => {
    if (scene.previewClip) return clipThumbnail(canvas, scene.previewClip);
    const animation = scene.animation === 'growl' ? 'breathe' : scene.animation ?? 'drift';
    const film = AsciiRenderer.landscapeAsset(scene);
    let landscapeSource;
    if (film) {
      const thumb = film.replace(/\.mp4$/, '-thumb.mp4');
      const zoom = scene.framing?.[2] ?? 1;
      // Read the backing size when playback starts, after the card has been laid out.
      landscapeSource = () => canvas.width * zoom <= 640 && canvas.height * zoom <= 360 ? thumb : film;
    }
    return studioPreview(canvas, {
      ...scene, frames: [], animation, density: scene.renderMode === 'creature' ? 110 : 80,
    }, { thumbnail: true, demoFieldInput: automatic && scene.kind === 'field', framesPerSecond: 15, maxPixels: 150_000, landscapeSource });
  });
  libraryThumbnails.setOccluded(studioOccluded);
}

function watchLibraryCard(card, canvas, load, automatic = false) {
  libraryThumbnails.watch(canvas, load, automatic);
  if (watchedLibraryCards.has(card)) return;
  watchedLibraryCards.add(card);
  card.addEventListener('pointerenter', event => {
    if (event.pointerType !== 'touch') libraryThumbnails.play(canvas);
  });
  card.addEventListener('pointerleave', () => {
    if (!card.contains(document.activeElement)) libraryThumbnails.pause(canvas);
  });
  card.addEventListener('focusin', () => libraryThumbnails.play(canvas));
  card.addEventListener('focusout', event => {
    if (!card.contains(event.relatedTarget) && !card.matches(':hover')) libraryThumbnails.pause(canvas);
  });
}

function releaseLibraryMotion() {
  const preview = libraryMotion;
  libraryMotion = undefined;
  preview?.player?.dispose();
  return preview;
}

function libraryMotionButton(title, load, openControl) {
  return button('', 'library-motion-trigger', (event) => previewLibraryMotion(title, load, openControl, event.currentTarget), {
    'aria-label': `Preview motion for ${title}`,
    'aria-haspopup': 'dialog',
    'data-action': 'preview-library-motion',
    title: 'Preview motion',
  });
}

async function previewLibraryMotion(title, load, openControl, opener) {
  const dialog = byId('libraryMotionDialog');
  const library = byId('libraryDialog');
  if (dialog.open || document.hidden || !library.open) return;
  releaseLibraryMotion();
  const preview = { openControl, opener };
  libraryMotion = preview;
  const current = () => libraryMotion === preview && dialog.open && library.open && !document.hidden;
  const canvas = byId('libraryMotionCanvas');
  const status = byId('libraryMotionStatus');
  const hint = byId('libraryMotionHint');
  const pause = byId('libraryMotionPause');
  const open = byId('libraryMotionOpen');
  byId('libraryMotionTitle').textContent = title;
  byId('libraryCatReference').hidden = true;
  hint.hidden = true;
  canvas.removeAttribute('tabindex');
  canvas.removeAttribute('aria-describedby');
  canvas.setAttribute('aria-hidden', 'true');
  pause.textContent = 'Pause';
  pause.disabled = open.disabled = true;
  status.textContent = 'Loading preview…';
  status.hidden = false;
  playroom?.close();
  openDialog('libraryMotionDialog');
  libraryThumbnails?.suspend(true);
  try {
    const scene = await load();
    if (!current()) return;
    const interactive = scene.vegetationWind === 'pointer' || scene.kind === 'field' && scene.interaction === 'pointer';
    byId('libraryCatReference').hidden = scene.artMotion !== 'courtyard-cat';
    const player = studioPreview(canvas, scene, {
      interactive, previewFilm: true, photoPlatesOnly: true, framesPerSecond: 24, maxPixels: 900_000,
    });
    preview.player = player;
    const ready = await player.ready;
    if (!current()) return;
    if (!ready) throw Error('Could not load this motion preview.');
    if (interactive) {
      canvas.tabIndex = 0;
      canvas.removeAttribute('aria-hidden');
      canvas.setAttribute('aria-label', title);
      canvas.setAttribute('aria-describedby', 'libraryMotionHint');
      hint.textContent = scene.vegetationWind ? 'Move the pointer across the grass to stir it.' : 'Move, click or press Enter to disturb the scene.';
      hint.hidden = false;
    } else if (scene.kind === 'field' && scene.interaction === 'music') {
      hint.textContent = 'Choose a music source in Studio.';
      hint.hidden = false;
    }
    player.start();
    status.hidden = true;
    pause.disabled = open.disabled = false;
  } catch {
    if (current()) {
      preview.player?.dispose();
      preview.player = undefined;
      status.textContent = 'Could not load this motion preview.';
    }
  }
}

function openSavedRename(item) {
  if (collectionPending) return;
  state.revision += 1;
  renameTarget = item;
  const name = byId('renameName');
  name.value = item.scene.title;
  name.setCustomValidity('');
  openDialog('renameDialog');
  name.focus();
  name.select();
}

function finishSavedRename(item, scene) {
  const updated = { ...item, scene };
  state.collection = state.collection.map(record => record.id === item.id ? updated : record);
  for (const [index, source] of state.savedVersions.entries()) {
    if (source?.id !== item.id || !sameScene(source.scene, item.scene) || source.prompt !== item.prompt) continue;
    state.savedVersions[index] = updated;
    const draft = state.variants[index];
    if (draft?.title !== item.scene.title) continue;
    const renamed = { ...draft, title: scene.title };
    state.variants[index] = renamed;
    state.treatmentDefaults[index] = { ...state.treatmentDefaults[index], title: scene.title };
    if (!artworkComparison) {
      const button = byId('variations').children[index];
      button.setAttribute('aria-label', renamed.title);
      button.querySelector('.variant-label').textContent = renamed.title;
    }
    if (index === state.selected) {
      state.scene = renamed;
      byId('sceneTitle').textContent = renamed.title;
      if (state.photo?.name === draft.title && state.photo.data === renamed.image) {
        setPhoto({ ...state.photo, name: renamed.title });
      }
    }
  }
  scheduleStudioDraft();
}

async function renameSavedScene(event) {
  event.preventDefault();
  const item = renameTarget;
  if (collectionPending || !item) return;
  const name = byId('renameName');
  const title = name.value.trim();
  if (!title) {
    name.setCustomValidity('Enter a wallpaper name.');
    name.reportValidity();
    return;
  }
  const dialog = byId('renameDialog');
  const scene = validateScene({ ...item.scene, title });
  if (scene.title === item.scene.title) {
    dialog.close();
    return;
  }
  collectionPending = true;
  byId('renameApply').disabled = true;
  updateSaveControl();
  try {
    if (!collectionStore) throw Error('Saved scenes are unavailable.');
    const result = await collectionStore.update(item, { ...item, scene });
    if (result === 'duplicate') {
      notify('A matching wallpaper already has that name.', { error: true });
      return;
    }
    if (result === 'updated') finishSavedRename(item, scene);
    else await refreshSavedScenes();
    updateCollectionCount();
    if (byId('libraryDialog').open && libraryTab === 'saved') renderCollection();
    if (dialog.open) dialog.close();
    const message = {
      updated: 'Renamed wallpaper.',
      missing: 'This wallpaper was removed.',
      changed: 'This wallpaper changed in another window. Open Rename again to try a new name.',
    }[result];
    notify(message, { error: result !== 'updated' });
  } catch (error) {
    reportError(error, 'Could not rename this wallpaper.');
  } finally {
    collectionPending = false;
    byId('renameApply').disabled = false;
    updateSaveControl();
  }
}

function normalizeSavedSearch(value) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

function filterSavedScenes() {
  const value = byId('savedQuery').value;
  const query = normalizeSavedSearch(value);
  const terms = query ? query.split(/\s+/) : [];
  let matches = 0;
  for (const card of byId('collectionGrid').children) {
    const hidden = !terms.every(term => card.dataset.search.includes(term));
    if (card.hidden !== hidden) card.hidden = hidden;
    if (!hidden) matches++;
  }
  byId('clearSavedSearch').hidden = !value;
  byId('noSavedMatches').hidden = !query || matches > 0 || !state.collection.length;
  const status = byId('savedSearchStatus');
  const message = query ? `${matches} matching ${matches === 1 ? 'wallpaper' : 'wallpapers'}` : '';
  if (status.textContent !== message) status.textContent = message;
}

function clearSavedSearch() {
  const input = byId('savedQuery');
  input.value = '';
  filterSavedScenes();
  input.focus();
}

function renderCollection() {
  syncLibraryPreviews();
  startLibraryThumbnails();
  byId('collectionGrid').replaceChildren();
  byId('emptyCollection').hidden = state.collection.length > 0;
  byId('savedSearch').hidden = state.collection.length === 0;

  for (const item of state.collection) {
    const card = element('article', { className: 'saved-item' });
    card.dataset.savedId = item.id;
    const { title: name, kind, fieldStyle, renderMode, palette, charset } = item.scene;
    const form = kind === 'field' ? (fieldStyle === 'knot' ? 'knot trefoil' : fieldStyle) : kind;
    const treatment = renderMode === 'creature' ? `creature ${charset}` : renderMode;
    const credit = item.scene.creatorCredit;
    card.dataset.search = normalizeSavedSearch([name, form, treatment, palette, credit?.name].filter(Boolean).join(' '));
    const canvas = element('canvas', { attributes: { 'aria-hidden': true } });
    const meta = element('div', { className: 'saved-meta' });
    const title = element('strong', { text: item.scene.title });
    const open = button('Open', 'secondary', async (event) => {
      const control = event.currentTarget;
      if (control.getAttribute('aria-busy') === 'true') return;
      control.setAttribute('aria-busy', 'true');
      try {
        await openSavedScene(item.scene, { dialog: byId('libraryDialog'), savedRecord: item });
      } finally {
        control.removeAttribute('aria-busy');
      }
    }, {
      'aria-label': credit ? `Open ${item.scene.title} by ${credit.name}` : `Open ${item.scene.title}`,
      'data-action': 'open-saved-scene',
    });
    const remove = button('Remove', 'quiet', () => removeSavedScene(item), {
      'aria-label': `Remove ${item.scene.title}`,
      'data-action': 'remove-saved-scene',
    });
    const rename = button('Rename', 'quiet', () => openSavedRename(item), {
      'aria-label': `Rename ${item.scene.title}`,
      'data-action': 'rename-saved-scene',
      'data-saved-id': item.id,
    });
    const actions = element('div', { className: 'saved-actions' });
    actions.append(open, rename, remove);
    meta.append(title);
    if (credit) meta.append(element('span', { className: 'creator-credit', text: 'By ' + credit.name }));
    meta.append(actions);
    card.append(canvas, meta);
    if (!isStillScene(item.scene)) card.append(libraryMotionButton(name, () => item.scene, open));
    byId('collectionGrid').append(card);
    watchLibraryCard(card, canvas, () => item.scene);
  }
  filterSavedScenes();
}

async function addLibraryScene(item) {
  const [saved] = await collectionStore.add(item, MAX_SAVED_SCENES);
  if (saved) state.collection.unshift(item);
  else await refreshSavedScenes();
  return saved;
}

async function offerLiveStudy(live) {
  await import('./playroom-review.js');
  const study = globalThis.PlayroomReview.readStudy(live.study);
  const supported = { kind: 'playroom', study: live.study, title: study.title, animation: 'drift', speed: study.pace, interaction: 'pointer' };
  if (!sameScene({ ...supported, ...live }, supported)) throw Error('This Playroom wallpaper uses settings this version cannot export.');
  if (!byId('libraryDialog').open || libraryTab !== 'saved') return;
  const dialog = byId('liveStudyDialog');
  byId('liveStudyName').textContent = `“${study.title}” opens in Playroom as a study file.`;
  dialog.returnValue = '';
  dialog.addEventListener('close', () => {
    if (dialog.returnValue !== 'export') return;
    const name = study.title.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '') || 'playroom';
    download(new Blob([JSON.stringify(live.study, null, 2) + '\n'], { type: 'application/json' }), `${name}.study.json`);
  }, { once: true });
  openDialog('liveStudyDialog');
}

async function saveLiveWallpaper() {
  if (!invoke || collectionPending) return;
  collectionPending = true;
  updateSaveControl();
  try {
    const live = await invoke('get_wallpaper_scene');
    if (!live) throw Error('Live playback has stopped.');
    if (live.kind === 'playroom') return await offerLiveStudy(live);
    const scene = validateScene(live);
    const supported = live.kind === 'image' && live.framing && !scene.framing
      ? { ...scene, framing: CENTERED_FRAMING } : scene;
    // Older scenes may omit defaults. Newer features must survive a round trip.
    if (!sameScene({ ...supported, ...live }, supported)) throw Error('This live wallpaper uses settings this version cannot save.');
    if (!collectionStore) throw Error('Saved-scene storage is unavailable.');
    const existing = state.collection.find(item => sameScene({ ...scene, title: item.scene.title }, item.scene));
    if (existing) { notify(`Already saved as “${existing.scene.title}”.`); return; }
    const index = state.variants.findIndex(variant => sameScene(variant, scene));
    const saved = await addLibraryScene({ id: crypto.randomUUID(), scene, prompt: storedSourcePrompt(state.prompts[index]) });
    updateCollectionCount();
    if (byId('libraryDialog').open && libraryTab === 'saved') {
      if (saved) byId('savedQuery').value = '';
      renderCollection();
    }
    notify(saved ? `Saved “${scene.title}”.` : 'Already saved.');
  } catch (error) { reportError(error, 'Could not save the live wallpaper.'); }
  finally { collectionPending = false; updateSaveControl(); }
}

async function saveScene(update = false) {
  const scene = state.scene;
  const prompt = storedSourcePrompt(state.prompts[state.selected]);
  const source = selectedSavedVersion();
  if (collectionPending) return;
  if (update ? !source || (sameScene(source.scene, scene) && source.prompt === prompt)
    : state.collection.some(item => sameScene(item.scene, scene))) return;
  const { selected, savedVersions } = state;
  const focusedUpdate = document.activeElement === byId('updateSaved');
  collectionPending = true;
  updateSaveControl();
  try {
    if (!collectionStore) throw Error('Storage unavailable. Export the scene to keep it.');
    const item = { id: update ? source.id : crypto.randomUUID(), scene, prompt };
    let saved, message;
    if (update) {
      const result = await collectionStore.update(source, item);
      if (result === 'updated') {
        saved = item;
        state.collection = state.collection.map(record => record.id === item.id ? item : record);
        message = 'Updated saved wallpaper.';
      } else {
        if (result !== 'duplicate') savedVersions[selected] = undefined;
        await refreshSavedScenes();
        message = {
          duplicate: 'This version is already saved.',
          missing: 'This wallpaper was removed. Use Save to keep your edits.',
          changed: 'This wallpaper changed in another window. Use Save to keep your edits separately.',
        }[result];
      }
    } else {
      saved = await addLibraryScene(item);
      message = saved ? 'Saved.' : 'Already saved.';
    }
    if (saved) savedVersions[selected] = item;
    scheduleStudioDraft();
    updateCollectionCount();
    if (byId('libraryDialog').open && libraryTab === 'saved') renderCollection();
    notify(message, { error: update && !saved });
  } catch (error) {
    reportError(error, 'Storage unavailable. Export the scene to keep it.');
  } finally {
    collectionPending = false;
    updateSaveControl();
    if (focusedUpdate && byId('updateSaved').hidden && document.activeElement === document.body) byId('save').focus();
  }
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = element('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function filename() {
  return state.scene.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'scene';
}

async function uploadPhoto(file, expressionIndex) {
  const dialog = byId('createDialog');
  if (!file || !dialog.open || state.mode !== 'photo' || state.busy) return;
  const photo = state.photo;
  const expression = expressionIndex !== undefined;
  if (expression && !photo) return;
  const revision = ++state.revision;
  photoImportRevision = revision;
  const current = () => photoImportRevision === revision && state.revision === revision && dialog.open;
  updateEngineControls();
  const type = photoSourceType(file);
  const heif = type === 'image/heic' || type === 'image/heif';
  let url;
  try {
    if (!type) {
      notify('Choose a JPG, PNG, WebP, HEIC or HEIF photo.', { error: true });
      return;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      notify('Choose a photo smaller than 12 MB.', { error: true });
      return;
    }
    let byteBudget;
    if (expression) {
      const available = MAX_SCENE_ART_LENGTH - photo.data.length;
      const other = photo.frames?.[1 - expressionIndex];
      const allowance = other ? available - other.length : Math.floor(available / 2);
      byteBudget = Math.floor((allowance - 'data:image/webp;base64,'.length) / 4) * 3;
      if (byteBudget < 1) throw Error('There’s no room for another expression. Choose a smaller source photo.');
    }
    let original;
    try {
      original = await AsciiRenderer.checkPhotoFile(file, type);
    } catch (error) {
      if (current()) reportError(error, 'Could not open this image.');
      return;
    }
    if (!current()) return;
    let blob;
    const dimensions = original?.dimensions;
    const needsResize = dimensions && photoDimensions(...dimensions).some((size, axis) => size < dimensions[axis]);
    const jpeg = type === 'image/jpeg';
    const fitsExpression = byteBudget === undefined || file.size <= byteBudget;
    if (invoke && (heif || needsResize || (jpeg && fitsExpression))) {
      const source = original?.bytes ?? new Uint8Array(await file.arrayBuffer());
      if (!current()) return;
      const result = await invoke('resize_camera_photo', source).catch(error => {
        if (heif || (jpeg && needsResize)) throw error;
        // The browser path can still read animated images or formats ImageIO cannot convert.
      });
      if (!current()) return;
      const bytes = new Uint8Array(result);
      if (bytes.byteLength) blob = new Blob([bytes], { type: bytes[0] === 0x89 ? 'image/png' : 'image/jpeg' });
    }
    original = null;
    if (!blob || (byteBudget !== undefined && blob.size > byteBudget)) {
      const source = blob ?? (type === file.type ? file : file.slice(0, file.size, type));
      url = URL.createObjectURL(source);
      const image = new Image();
      image.src = url;
      await image.decode();
      if (!current()) return;
      blob = await encodePhoto(image, source.type, undefined, byteBudget);
    }
    if (!current()) return;
    const data = await imageDataURL(blob);
    if (!current()) return;
    if (expression) {
      const frames = [photo.frames?.[0] ?? null, photo.frames?.[1] ?? null];
      frames[expressionIndex] = data;
      setPhoto({ ...photo, frames });
      byId(`choose${expressionNames[expressionIndex]}`).focus();
    } else {
      setPhoto({ data, name: file.name.replace(/\.[^.]+$/, '').slice(0, 65), frames: [] });
      byId('expressionPhotos').open = false;
      byId('prompt').focus();
    }
  } catch (error) {
    if (current()) {
      const message = heif
        ? 'Could not import this HEIC or HEIF photo. Try a JPG or PNG copy.'
        : 'Could not open this image.';
      notify(typeof error === 'string' ? error : expression && !heif ? error?.message || message : message, { error: true });
    }
  } finally {
    if (url) URL.revokeObjectURL(url);
    if (photoImportRevision === revision) {
      photoImportRevision = undefined;
      updateEngineControls();
    }
  }
}

const artworkCache = new Map();

async function loadEmbeddedArtwork(asset) {
  const response = await fetch(asset);
  if (!response.ok) throw Error('Could not load artwork.');
  const blob = await response.blob();
  if (blob.size > 3_000_000) throw Error('Artwork is too large for a portable scene.');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(Error('Could not read artwork.'));
    reader.readAsDataURL(blob);
  });
}

async function loadArtwork(artwork, { thumbnail = false } = {}) {
  const asset = thumbnail ? artwork.asset.replace(/\.webp$/, '-thumb.webp') : artwork.asset;
  if (!artworkCache.has(asset)) {
    const pending = (async () => {
      const sources = thumbnail ? [asset] : [asset, ...(artwork.frameAssets || [])];
      const [image, ...frames] = await Promise.all(sources.map(loadEmbeddedArtwork));
      return validateScene({
        ...DEFAULT_SCENE,
        kind: 'image',
        image,
        frames,
        title: artwork.title,
        creatorCredit: artwork.creatorCredit,
        eyePoints: artwork.eyePoints,
        wingRig: artwork.wingRig,
        artMotion: artwork.artMotion,
        framing: artwork.framing,
        palette: 'original',
        renderMode: artwork.renderMode ?? 'creature',
        density: 220,
        grain: artwork.grain ?? .3,
        glow: artwork.glow ?? DEFAULT_SCENE.glow,
        animation: artwork.animation ?? (frames.length === 2 ? 'growl' : 'breathe'),
        atmosphere: artwork.atmosphere ?? 'none',
        speed: artwork.speed ?? 1,
        preserveAccent: true,
      });
    })();
    artworkCache.set(asset, pending);
    // Thumbnails are reused across library visits. The active scene owns its full-size images.
    const release = () => artworkCache.delete(asset);
    if (thumbnail) pending.catch(release);
    else pending.then(release, release);
  }
  return artworkCache.get(asset);
}

function openStarter(scene, treatments, options) {
  const variants = treatments ? [scene, ...treatments.map(treatment => ({ ...scene, ...treatment }))]
    : scene.frames?.length === 2 ? [
    { ...scene },
    { ...scene, palette: 'ice', animation: 'breathe', atmosphere: 'snow', title: 'Blue wolf · Snow' },
    { ...scene, palette: 'amber', atmosphere: 'embers', title: 'Blue wolf · Embers' },
  ] : [
    { ...scene },
    { ...scene, seed: scene.seed + 31, palette: 'mono', title: `${scene.title} · Mono` },
    { ...scene, seed: scene.seed + 72, palette: 'amber', title: `${scene.title} · Amber` },
  ];
  return openLibraryScene(scene, variants, options);
}

function renderStarters() {
  startLibraryThumbnails();
  const featured = ['last-service', 'hollow-current', 'ripple'].map(key =>
    STARTERS.find(starter => (starter.artMotion || starter.fieldStyle) === key));
  const remaining = STARTERS.filter(starter => !featured.includes(starter));
  const sections = [
    ['featuredRows', featured],
    ['liveRows', remaining.filter(starter => starter.asset)],
    ['musicRows', remaining.filter(starter => starter.kind === 'field')],
  ];
  for (const [id, starters] of sections) {
    const list = byId(id);
    list.replaceChildren(...starters.map(starter => libraryPresetCard(starter)));
  }
  watchPlayroomThumbnails();
  syncLibraryPreviews();
}

function libraryPresetCard(starter) {
  const load = () => starter.asset ? loadArtwork(starter)
    : { ...starter, interaction: starter.fieldStyle === 'ripple' ? 'pointer' : 'music' };
  const control = button('', 'starter', async () => {
    const revision = ++state.revision;
    const dialog = byId('libraryDialog');
    control.setAttribute('aria-busy', 'true');
    try {
      const scene = await load();
      await openStarter(scene, starter.treatments, { revision, dialog });
    } catch (error) {
      if (revision === state.revision && dialog.open) reportError(error, 'Could not load this preset.');
    } finally {
      control.setAttribute('aria-busy', 'false');
    }
  }, {
    'aria-label': starter.title,
    'data-action': 'open-preset',
    'data-preset': starter.asset || starter.fieldStyle || starter.kind,
  });
  const meta = element('span', { className: 'starter-meta' });
  const descriptionId = 'preset-note-' + (starter.artMotion || starter.fieldStyle || starter.title.replace(/ /g, '-'));
  meta.append(element('strong', { text: starter.title }),
    element('small', { text: starter.libraryDetail, attributes: { id: descriptionId } }));
  control.setAttribute('aria-describedby', descriptionId);
  const film = starter.asset && AsciiRenderer.landscapeAsset({ kind: 'image', artMotion: starter.artMotion });
  const media = film
    ? element('img', { attributes: { alt: '', loading: 'lazy', src: starter.asset.replace(/\.webp$/, '-thumb.webp') } })
    : element('canvas', { attributes: { 'aria-hidden': true } });
  control.append(desktopThumbnail(media), meta);
  const card = element('div', { className: 'starter-card library-row' });
  card.append(control, libraryMotionButton(starter.title, load, control));
  const preview = film ? () => ({ previewClip: film.replace(/\.mp4$/, '-thumb.mp4') })
    : starter.asset ? () => loadArtwork(starter, { thumbnail: true }) : load;
  watchLibraryCard(card, media, preview, true);
  return card;
}

function updateProviderFields() {
  const provider = byId('provider').value;
  const service = providerService(provider);
  if (service !== settingsKeyService) byId('apiKey').value = '';
  settingsKeyService = service;
  byId('providerFields').hidden = provider === 'local';
  byId('keyField').hidden = !service;
  byId('modelField').hidden = provider === 'openai-image';
  byId('imageModelCatalog').hidden = provider !== 'openrouter-image' || !invoke;
  byId('ollamaCatalog').hidden = provider !== 'ollama' || !invoke;
  byId('model').placeholder = {
    ollama: 'qwen3:8b', 'openrouter-image': 'Image model ID',
  }[provider] || 'Provider/model';
  const note = byId('providerNote');
  if (note) {
    note.textContent = provider === 'ollama'
      ? !invoke ? 'Ollama connects from the Mac app.' : 'Choose an installed model or enter its ID. Models with vision can also plan photo treatments.'
      : provider === 'openrouter-image'
        ? 'Browse models without a key. Generation sends your prompt and any selected reference to OpenRouter. Charges may apply.'
        : service ? `Your key stays in this session. ${service} bills usage to your API account.` : '';
    note.hidden = provider === 'local';
  }
}

function resetOllamaCheck() {
  ++ollamaCheckRequest;
  byId('ollamaCheckStatus').hidden = true;
  byId('ollamaCheckStatus').textContent = '';
  byId('saveSettings').disabled = false;
  byId('saveSettings').textContent = byId('provider').value === 'ollama' ? 'Connect' : 'Use engine';
}

function syncOllamaChoice() {
  const choices = byId('ollamaModels');
  choices.value = byId('model').value.trim();
  if (choices.selectedIndex < 0) choices.selectedIndex = 0;
}

function ollamaFailure(error, fallback) {
  // Native errors shown here are fixed instructions; never echo arbitrary service replies.
  const message = typeof error === 'string' ? error : '';
  if (message.startsWith('Could not reach Ollama')) return 'Start Ollama on this Mac and try again.';
  if (message.includes('timed out')) return 'Ollama took too long to reply. Try again.';
  if (message.startsWith('Ollama could not find')) return 'This model is not installed. Refresh the list or enter an installed model ID.';
  if (message.startsWith('Choose an Ollama model that runs locally')) return 'Choose a model that runs on this Mac.';
  if (message.startsWith('Choose an installed Ollama model that supports chat')) return 'Choose a model that supports chat for scene planning.';
  if (message.startsWith('Ollama could not confirm the capabilities')) return 'Update Ollama or choose another installed model.';
  return fallback;
}

async function loadOllamaModels() {
  if (!invoke || byId('provider').value !== 'ollama') return;
  const request = ++ollamaListRequest, beforeEdit = ollamaCheckRequest;
  const current = () => request === ollamaListRequest && byId('settingsDialog').open && byId('provider').value === 'ollama';
  const refresh = byId('refreshOllama'), status = byId('ollamaListStatus');
  refresh.disabled = true;
  status.textContent = 'Looking for installed models…';
  try {
    const models = await invoke('list_ollama_models');
    if (!current()) return;
    const choices = byId('ollamaModels');
    choices.replaceChildren(new Option('Enter a model ID manually', ''), ...models.map(id => new Option(id, id)));
    byId('ollamaChoice').hidden = !models.length;
    const recommended = ['qwen2.5vl:7b', 'qwen3-vl:8b', 'qwen3:8b'].find(model => models.includes(model));
    if (!byId('model').value.trim() && beforeEdit === ollamaCheckRequest) {
      byId('model').value = recommended || (models.length === 1 ? models[0] : '');
    }
    syncOllamaChoice();
    status.textContent = models.length ? '' : 'No models installed. Install one in Ollama, then refresh.';
  } catch (error) {
    if (current()) {
      byId('ollamaChoice').hidden = true;
      status.textContent = ollamaFailure(error, 'Could not list models. Refresh or enter a model ID manually.');
    }
  } finally {
    if (current()) refresh.disabled = false;
  }
}

function configureSettingsProvider() {
  const provider = byId('provider').value;
  ++ollamaListRequest;
  resetOllamaCheck();
  clearImageModels();
  byId('ollamaChoice').hidden = true;
  byId('ollamaListStatus').textContent = '';
  const needsVisionModel = referenceSettings && provider === 'ollama' && !state.engine.vision;
  byId('model').value = provider === state.engine.provider && !needsVisionModel ? state.engine.model : '';
  updateProviderFields();
  if (provider === 'ollama' && byId('model').value && typeof state.engine.vision === 'boolean') {
    byId('ollamaCheckStatus').textContent = state.engine.vision ? 'Connected for scene recipes and photo treatments.' : 'Connected for scene recipes.';
    byId('ollamaCheckStatus').hidden = false;
  }
  if (provider === 'ollama') loadOllamaModels();
}

function clearImageModels() {
  imageModelRequest += 1;
  const control = byId('loadImageModels');
  control.disabled = false;
  control.textContent = referenceSettings ? 'Browse reference models' : 'Browse image models';
  byId('imageModelChoice').hidden = true;
  byId('imageModels').replaceChildren();
  byId('imageModelStatus').textContent = '';
}

function selectCurrentImageModel() {
  const select = byId('imageModels');
  select.value = byId('model').value.trim();
  if (select.selectedIndex < 0) select.selectedIndex = 0;
}

async function loadImageModels() {
  if (!invoke || byId('provider').value !== 'openrouter-image') return;
  const control = byId('loadImageModels');
  const status = byId('imageModelStatus');
  const request = ++imageModelRequest;
  const current = () => request === imageModelRequest && byId('settingsDialog').open;
  control.disabled = true;
  control.textContent = referenceSettings ? 'Loading reference models…' : 'Loading image models…';
  status.textContent = '';
  try {
    const models = await invoke('list_image_models');
    if (!current()) return;
    imageModelDetails.clear();
    for (const model of models) imageModelDetails.set(model.id, model);
    updateEngineControls();
    const available = models.filter(model => referenceSettings ? model.supportsReference : !model.requiresReference)
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    if (!available.length) {
      status.textContent = referenceSettings ? 'No reference models are listed. You can enter a compatible model ID manually.'
        : 'No text-to-image models are listed. You can enter a compatible model ID manually.';
      return;
    }
    byId('imageModels').replaceChildren(new Option('Choose a model', ''), ...available.map(model => {
      const label = !referenceSettings && model.supportsReference ? `${model.name} · Photo reference` : model.name;
      return new Option(label, model.id);
    }));
    selectCurrentImageModel();
    byId('imageModelChoice').hidden = false;
  } catch (error) {
    if (current()) status.textContent = typeof error === 'string' ? error : 'Could not load image models. Enter a model ID manually.';
  } finally {
    if (current()) {
      control.disabled = false;
      const models = referenceSettings ? 'reference models' : 'image models';
      control.textContent = `${byId('imageModelChoice').hidden ? 'Browse' : 'Refresh'} ${models}`;
    }
  }
}

function openSettings(preferredProvider = state.engine.provider, { reference = false } = {}) {
  referenceSettings = reference;
  byId('provider').value = preferredProvider;
  openDialog('settingsDialog');
  configureSettingsProvider();
  if (reference && preferredProvider === 'openrouter-image' && !referenceArtworkReady()) byId('model').value = '';
  byId('apiKey').value = settingsKeyService && settingsKeyService === providerService(state.engine.provider) ? state.engine.apiKey : '';
  refreshPromptSuggestions();
  if (reference) loadImageModels();
}

async function saveSettings() {
  const provider = byId('provider').value;
  const service = providerService(provider);
  const model = provider === 'openai-image' ? '' : byId('model').value.trim();
  const apiKey = byId('apiKey').value.trim();
  if (provider !== 'local' && provider !== 'openai-image' && !model) {
    notify('Enter a model ID.', { error: true });
    byId('model').focus();
    return;
  }
  if (provider === 'openrouter-image' && referenceSettings && imageModelDetails.get(model)?.supportsReference === false) {
    notify('This model takes text prompts only. Choose a model that accepts photos.', { error: true });
    byId('imageModels').focus();
    return;
  }
  if (provider === 'openrouter-image' && !referenceSettings && imageModelDetails.get(model)?.requiresReference) {
    notify('This model requires a photo. Choose a model that accepts a text prompt alone.', { error: true });
    byId('imageModels').focus();
    return;
  }
  if (service && !apiKey) {
    notify(`Enter your ${service} API key.`, { error: true });
    byId('apiKey').focus();
    return;
  }
  if ((provider === 'ollama' || isArtworkProvider(provider)) && !native) {
    notify('This engine requires the Mac app.', { error: true });
    return;
  }
  let capabilities;
  if (provider === 'ollama') {
    const request = ++ollamaCheckRequest;
    const current = () => request === ollamaCheckRequest && byId('settingsDialog').open && byId('provider').value === provider && byId('model').value.trim() === model;
    const button = byId('saveSettings'), status = byId('ollamaCheckStatus');
    button.disabled = true;
    button.textContent = 'Checking model…';
    status.hidden = true;
    try {
      capabilities = await invoke('check_ollama_model', { model });
      if (!current()) return;
      if (typeof capabilities?.vision !== 'boolean') throw Error();
      if (referenceSettings && !capabilities.vision) {
        status.textContent = 'This model plans scenes. Choose a model with vision for photo treatments.';
        status.hidden = false;
        return;
      }
    } catch (error) {
      if (current()) {
        status.textContent = ollamaFailure(error, 'Could not verify this model. Check the ID and try again.');
        status.hidden = false;
      }
      return;
    } finally {
      if (current()) { button.disabled = false; button.textContent = 'Connect'; }
    }
  }
  state.engine = { provider, model, apiKey: service ? apiKey : '', ...(capabilities && { vision: capabilities.vision }) };
  byId('settingsDialog').close();
  byId('apiKey').value = '';
  updateEngineControls();
  if (capabilities) notify(capabilities.vision ? 'Ollama connected for scene recipes and photo treatments.' : 'Ollama connected for scene recipes.');
}

function updatePauseControl() {
  const control = byId('pause');
  const field = state.scene.kind === 'field';
  const stopped = state.paused || isStillScene(state.scene);
  const mode = state.scene.vegetationWind === 'pointer' ? 'pointer' : field && state.scene.interaction;
  const resume = byId('resumeReaction');
  resume.hidden = !stopped || !['pointer', 'music'].includes(mode);
  if (!resume.hidden) resume.textContent = mode === 'pointer' ? 'Play to enable Pointer' : 'Play to enable Music';
  byId('mainCanvas').setAttribute('aria-label', mode === 'pointer' && !stopped
    ? state.scene.vegetationWind ? 'Wallpaper preview. Move the pointer across the grass to stir it.' : 'Wallpaper preview. Move, click or press Enter to disturb the scene.' : 'Wallpaper preview.');
  byId('disturb').disabled = stopped || mode !== 'pointer';
  refreshAudioButtons();
  const label = stopped ? 'Play animation' : 'Pause animation';
  if (control.getAttribute('aria-label') === label) return;
  control.setAttribute('aria-label', label);
  control.setAttribute('title', label);
  control.setAttribute('aria-pressed', String(stopped));
  // SVG is static app-owned markup; scene/provider strings never become HTML.
  control.innerHTML = stopped
    ? '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m8 5 11 7-11 7Z"/></svg>'
    : '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M8 5v14M16 5v14"/></svg>';
}

function togglePause() {
  if (isStillScene(state.scene)) {
    const scene = state.scene;
    const original = state.treatmentDefaults[state.selected];
    let animation = scene.animation;
    if (animation === 'still') {
      if (original?.animation && original.animation !== 'still') animation = original.animation;
      else if (scene.wingRig === 'luna') animation = 'wingbeat';
      else animation = scene.kind === 'image' ? 'breathe' : 'drift';
    }
    state.paused = false;
    updateScene({ ...scene, animation, speed: scene.speed || original?.speed || DEFAULT_SCENE.speed });
    renderVariants();
  } else {
    state.paused = !state.paused;
  }
  if (state.paused) renderer.stop();
  else renderer.start();
  updatePauseControl();
  scheduleStudioDraft();
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await byId('previewStage').requestFullscreen();
  } catch {
    notify('Fullscreen is unavailable in this browser.', { error: true });
  }
}

function exportScene() {
  download(new Blob([JSON.stringify({ version: 1, scene: state.scene }, null, 2)], {
    type: 'application/json',
  }), `${filename()}.typescape.json`);
}

function exportScenePack() {
  try {
    const pack = createScenePack(state.variants, state.scene.title);
    const blob = new Blob([JSON.stringify(pack)], { type: 'application/octet-stream' });
    if (blob.size > MAX_SCENE_PACK_BYTES) throw Error('This pack exceeds 12 MB. Export the scenes individually.');
    download(blob, `${filename()}${SCENE_PACK_EXTENSION}`);
  } catch (error) {
    reportError(error, 'Could not export these variations.');
  }
}

function exportLibraryBackup() {
  if (!state.collection.length || collectionPending) return;
  try {
    const backup = createLibraryBackup(state.collection.map(record => record.scene), state.collection.map(record => record.prompt));
    const date = new Date().toISOString().slice(0, 10);
    download(backup, `typescape-saved-${date}${LIBRARY_BACKUP_EXTENSION}`);
    notify('Library backup ready.');
  } catch (error) {
    reportError(error, 'Could not back up the Library.');
  }
}

async function exportPng() {
  const control = byId('exportPng');
  if (control.disabled) return;
  const scene = state.scene;
  const name = `${filename()}.png`;
  const { time, phaseOffset, growlOffset } = renderer;
  const source = byId('mainCanvas');
  control.disabled = true;
  let canvas, capture;
  try {
    if (!renderer.size || renderer.imageLoading) throw Error('Wait for the preview to finish loading.');
    const reactive = scene.vegetationWind === 'pointer' || scene.kind === 'field' && scene.interaction !== 'ambient';
    const desktop = byId('desktopToggle').getAttribute('aria-pressed') === 'true';
    const useMacDisplay = !reactive && desktop && Boolean(invoke);
    const artwork = !desktop && !document.fullscreenElement && previewArtworkSize(scene);
    const [frameWidth, frameHeight] = artwork || [source.width, source.height];
    const edge = Math.max(1920, frameWidth, frameHeight, source.width, source.height);
    const scale = edge / Math.max(frameWidth, frameHeight);
    let width = Math.max(1, Math.round(frameWidth * scale));
    let height = Math.max(1, Math.round(frameHeight * scale));
    if (useMacDisplay) {
      [width, height] = await invoke('get_still_wallpaper_size');
      if (![width, height].every(side => Number.isSafeInteger(side) && side > 0 && side <= 7680)
          || width * height > 24_000_000) throw Error('The display size is unavailable.');
    }
    // A reactive frame includes the current pointer wake or music signal.
    if (!reactive && (renderer.presentingFilm || useMacDisplay || source.width !== width || source.height !== height)) {
      canvas = element('canvas');
      canvas.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:${height}px`;
      document.body.append(canvas);
      capture = new AsciiRenderer(canvas, scene, {
        pixelRatio: 1, managedPhotoBitmaps: true, photoPlatesOnly: scene.kind === 'image',
        fullSizePaintedPlates: true, detailedGlyphs: true,
      });
      if (!await capture.ready) throw Error('The scene artwork could not load.');
      capture.phaseOffset = phaseOffset;
      capture.growlOffset = growlOffset;
      await capture.renderAt(time);
    }
    const output = canvas ?? source;
    const blob = await new Promise(resolve => output.toBlob(resolve, 'image/png'));
    if (!blob) throw Error('Could not encode this image.');
    download(blob, name);
  } catch (error) {
    reportError(error, 'Could not export this image.');
  } finally {
    capture?.dispose();
    canvas?.remove();
    control.disabled = false;
  }
}

function isStillScene(scene) {
  return !scene.vegetationWind && !scene.butterflyPass && (scene.animation === 'still' || scene.speed === 0);
}

function updateWallpaperActionLabel() {
  if (!invoke || wallpaperInstall) return;
  byId('applyNative').textContent = isStillScene(state.scene) ? 'Set macOS still wallpaper' : 'Set live wallpaper';
}

function setWallpaperInstall(install) {
  wallpaperInstall = install;
  byId('applyNative').disabled = Boolean(install);
  byId('setStillWallpaper').disabled = Boolean(install);
  byId('matchMenuBar').disabled = Boolean(install);
  updateWallpaperActionLabel();
}

async function installStillFrame({ scene, clock, matchLive, automatic = false, canceled, onSubmit }) {
  const { time, phaseOffset, growlOffset } = matchLive ? { time: 0, phaseOffset: 0, growlOffset: 0 } : clock;
  let canvas, capture, preparedId, expectedLiveId, automaticId;
  try {
    if (matchLive) {
      const live = await invoke('begin_matching_wallpaper', automatic ? { automatic: true } : undefined);
      if (canceled()) return false;
      if (!Number.isSafeInteger(live?.id) || live.id < 0 || !live.scene) {
        throw Error('The live wallpaper is unavailable.');
      }
      if (automatic && (!Number.isSafeInteger(live.automaticId) || live.automaticId < 0)) {
        throw Error('Automatic menu bar matching is unavailable.');
      }
      automaticId = live.automaticId;
      expectedLiveId = live.id;
      scene = live.scene;
    }
    const geometry = await invoke('get_still_wallpaper_size', matchLive ? { includePointSize: true } : undefined);
    const [width, height] = Array.isArray(geometry) ? geometry : geometry?.pixels || [];
    const points = matchLive && geometry?.points;
    if (canceled()) return false;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
        || Math.max(width, height) > 7680 || width * height > 24_000_000) {
      throw Error('The display size is unavailable.');
    }
    if (points && (!Array.isArray(points) || points.length !== 2 || !points.every(side => Number.isFinite(side) && side > 0))) {
      throw Error('The display size is unavailable.');
    }
    let bytes;
    if (scene.kind === 'field' || (scene.kind === 'image' && !(matchLive && AsciiRenderer.landscapeAsset(scene)))) {
      const phase = isStillScene(scene) ? 0 : time * scene.speed + phaseOffset;
      const result = await invoke('prepare_still_scene', {
        scene, size: [width, height], phase, growlOffset, ...(matchLive ? { matchLive: true } : {}),
      }).catch(() => undefined);
      if (Number.isInteger(result)) preparedId = result;
      if (canceled()) return false;
    }
    if (preparedId === undefined) {
      if (scene.kind === 'playroom') {
        const { playroomStillCanvas } = await import('./playroom-wallpaper.js');
        canvas = await playroomStillCanvas(scene.study, width, height);
      } else {
        canvas = element('canvas');
        const [layoutWidth, layoutHeight] = points || [width, height];
        canvas.style.cssText = `position:fixed;left:-10000px;top:0;width:${layoutWidth}px;height:${layoutHeight}px`;
        document.body.append(canvas);
        capture = new AsciiRenderer(canvas, scene, points ? {
          ...AsciiRenderer.desktopOptions, pixelRatio: width / layoutWidth,
        } : {
          maxPixels: width * height, detailedGlyphs: true, managedPhotoBitmaps: true,
        });
        if (!await capture.ready) throw Error('The scene artwork could not load.');
        if (canceled()) return false;
        capture.phaseOffset = phaseOffset;
        capture.growlOffset = growlOffset;
        await capture.renderAt(time);
        if (points && capture.size && (canvas.width !== width || canvas.height !== height)) {
          // The desktop compositor scales the live render to fill a display above the 4K drawing budget.
          const picture = element('canvas');
          picture.width = width;
          picture.height = height;
          picture.getContext('2d', { alpha: false }).drawImage(canvas, 0, 0, width, height);
          capture.dispose();
          capture = null;
          canvas.remove();
          canvas = picture;
        }
      }
      if (canceled()) return false;
      if (canvas.width !== width || canvas.height !== height) throw Error('Could not render at the display size.');
      const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!png) throw Error('Could not encode the still wallpaper.');
      capture?.dispose();
      capture = null;
      canvas.remove();
      canvas = null;
      if (canceled()) return false;
      bytes = await png.arrayBuffer();
    }
    if (canceled()) return false;
    onSubmit?.();
    if (preparedId === undefined) {
      if (matchLive) {
        await invoke('set_matching_wallpaper', new Uint8Array(bytes), {
          headers: {
            'x-typescape-live-id': String(expectedLiveId),
            ...(automatic ? { 'x-typescape-automatic-id': String(automaticId) } : {}),
          },
        });
      } else {
        await invoke('set_still_wallpaper', bytes);
      }
    } else {
      const args = { id: preparedId, apply: true };
      if (matchLive) args.expectedLiveId = expectedLiveId;
      if (automatic) args.automaticId = automaticId;
      await invoke('finish_still_scene', args);
      preparedId = undefined;
    }
    return true;
  } finally {
    capture?.dispose();
    canvas?.remove();
    if (preparedId !== undefined) {
      await invoke('finish_still_scene', { id: preparedId, apply: false }).catch(() => {});
    }
  }
}

let pendingMenuBarMatch;

function cancelMenuBarMatch() {
  pendingMenuBarMatch?.controller.abort();
  return pendingMenuBarMatch?.task;
}

function followAppliedWallpaper() {
  const previous = cancelMenuBarMatch();
  const controller = new AbortController();
  const current = { controller };
  pendingMenuBarMatch = current;
  current.task = (async () => {
    if (previous) await previous.catch(() => {});
    const canceled = () => controller.signal.aborted;
    if (!canceled()) await installStillFrame({ matchLive: true, automatic: true, canceled });
  })().catch(error => {
    if (!controller.signal.aborted) throw Error(`Live wallpaper is running. Menu bar matching failed. ${error?.message || error}`);
  }).finally(() => {
    if (pendingMenuBarMatch === current) pendingMenuBarMatch = undefined;
  });
  return current.task;
}

async function setStillWallpaper(control, dialog, matchLive = false) {
  if (!invoke || wallpaperInstall || dialog?.open === false) return;
  const controller = new AbortController();
  const canceled = () => controller.signal.aborted || dialog?.open === false;
  const label = control.textContent;
  const scene = state.scene;
  const { time, phaseOffset, growlOffset } = renderer;
  setWallpaperInstall({ controller, dialog });
  control.textContent = 'Preparing still wallpaper…';
  let submitted = false;
  try {
    const pending = cancelMenuBarMatch();
    if (pending) await pending;
    if (canceled()) return;
    const installed = await installStillFrame({
      scene, clock: { time, phaseOffset, growlOffset }, matchLive, canceled,
      onSubmit() { submitted = true; control.textContent = 'Setting still wallpaper…'; },
    });
    if (!installed) return;
    if (!controller.signal.aborted && dialog?.open) dialog.close();
    if (matchLive) {
      notify('macOS wallpaper matched to the live scene.');
    } else {
      notify('macOS still wallpaper set.');
      await stopMusic();
    }
  } catch (error) {
    if (submitted || !canceled()) reportError(error, 'Could not set the still wallpaper.');
  } finally {
    control.textContent = label;
    setWallpaperInstall(undefined);
  }
}

async function exportHtml() {
  const control = byId('exportHtml');
  if (control.disabled) return;
  const name = `${filename()}.html`;
  control.disabled = true;
  try {
    const sourceScene = state.scene;
    const data = JSON.stringify(sourceScene).replaceAll('<', '\\u003c');
    const [response, noticesResponse] = await Promise.all([fetch('./renderer.js'), fetch('./licenses/THIRD_PARTY.txt')]);
    if (!response.ok || !noticesResponse.ok) throw Error('Could not load the renderer and its license notices.');
    let embeddedFilm = '';
    const landscape = sourceScene.artMotion && AsciiRenderer.landscapeAsset(sourceScene);
    if (landscape) {
      const film = await fetch(landscape);
      if (!film.ok) throw Error('Could not include the landscape film.');
      const blob = await film.blob();
      embeddedFilm = await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result.split(',')[1]);
        reader.onerror=()=>reject(Error('Could not embed the landscape film.'));
        reader.readAsDataURL(blob);
      });
    }
    const source = (await response.text()).replace('export class AsciiRenderer', 'class AsciiRenderer');
    const notices = (await noticesResponse.text()).replaceAll('*/', '* /').replaceAll('<', '\\u003c');
    const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Typescape</title>
<style>html,body{margin:0;background:#080b10;overflow:hidden}canvas{display:block;width:100vw;height:100vh}</style>
<canvas tabindex="0" aria-label="Animated ASCII wallpaper. Move the pointer or tap to disturb reactive scenes; Enter adds an impulse."></canvas>
<script>/* ${notices} */
${source}
const scene=${data};
const player=new AsciiRenderer(document.querySelector('canvas'),scene,{
  ${embeddedFilm ? `landscapeSource:()=>new Blob([Uint8Array.from(atob('${embeddedFilm}'),c=>c.charCodeAt(0))],{type:'video/mp4'}),` : ''}
  interactive:true,managedPhotoBitmaps:true,photoPlatesOnly:scene.kind==='image',fullSizePaintedPlates:true,
});
if(!matchMedia('(prefers-reduced-motion: reduce)').matches)player.start();
document.addEventListener('keydown',event=>{
  if(event.code==='Space'){
    event.preventDefault();
    player.running?player.stop():player.start();
  }
});
<\/script></html>`;
    download(new Blob([html], { type: 'text/html' }), name);
  } catch (error) {
    reportError(error, 'Could not export this wallpaper.');
  } finally {
    control.disabled = false;
  }
}

function videoExportFrame() {
  const { width, height } = byId('mainCanvas');
  const desktop = byId('desktopToggle').getAttribute('aria-pressed') === 'true';
  const artwork = !desktop && !document.fullscreenElement && previewArtworkSize(state.scene);
  return artwork || [width, height];
}

function updateLoopExportControl() {
  if (motionExportAbort) return;
  const button = byId('exportLoopVideo');
  const plan = videoLoopPlan(state.scene, videoExportFrame());
  button.hidden = !plan;
  if (!plan) return;
  button.textContent = `Full cycle · ${Number(plan.duration.toFixed(1))} seconds`;
  button.disabled = !plan.asset && !canExportVideo();
  button.title = button.disabled ? 'Video recording is unavailable in this browser.' : '';
}

async function exportMotion(kind) {
  if (motionExportAbort) return;
  const controller = new AbortController();
  motionExportAbort = controller;
  const video = byId('exportVideo'), loop = byId('exportLoopVideo'), gif = byId('exportGif'), cancel = byId('cancelVideo');
  const fullCycle = kind === 'loop';
  const control = fullCycle ? loop : video;
  const label = control.textContent;
  video.disabled = loop.disabled = gif.disabled = true;
  cancel.hidden = false;
  try {
    if (!renderer.size || renderer.imageLoading) throw Error('Wait for the preview to finish loading.');
    const snapshot = validateScene(state.scene);
    const name = filename();
    const result = await exportVideo(snapshot, {
      size: videoExportFrame(),
      fullCycle,
      signal: controller.signal,
      onProgress: progress => { control.textContent = `Recording · ${Math.round(progress * 100)}%`; },
    });
    if (controller.signal.aborted) return;
    download(result.blob, `${name}${fullCycle ? '-loop' : ''}.${result.extension}`);
    notify('Video exported.');
  } catch (error) {
    if (error?.name !== 'AbortError') reportError(error, 'Could not export the video.');
  } finally {
    const restoreFocus = document.activeElement === cancel && byId('exportDialog').open;
    control.textContent = label;
    video.disabled = !canExportVideo();
    gif.disabled = false;
    cancel.hidden = true;
    motionExportAbort = undefined;
    updateLoopExportControl();
    if (restoreFocus) control.focus({ preventScroll: true });
  }
}

function bindGifMaker() {
  const dialog = byId('gifDialog'), cover = byId('gifCover'), result = byId('gifResult');
  const size = byId('gifSize'), length = byId('gifLength'), play = byId('gifPlayback');
  const make = byId('gifMake'), save = byId('gifSave'), cancel = byId('gifCancel');
  const progress = byId('gifProgress'), status = byId('gifStatus'), caption = byId('gifPreviewLabel');
  let session;

  function showCover() {
    const source = byId('mainCanvas'), [w, h] = session.frame;
    const scale = 520 / Math.max(w, h);
    cover.width = Math.max(1, Math.round(w * scale));
    cover.height = Math.max(1, Math.round(h * scale));
    const ctx = cover.getContext('2d');
    if (renderer.presentingFilm) renderer.imageCrop(ctx, renderer.landscape.video, cover.width, cover.height);
    else ctx.drawImage(source, 0, 0, cover.width, cover.height);
    cover.hidden = false;
    caption.textContent = `${session.scene.title} · Studio frame`;
    cover.setAttribute('aria-label', caption.textContent);
  }

  function clearResult() {
    result.hidden = play.hidden = save.hidden = true;
    result.removeAttribute('src');
    save.removeAttribute('href');
    if (session?.url) URL.revokeObjectURL(session.url);
    if (session) session.url = undefined;
  }

  function settings() {
    return { maxEdge: Number(size.value), seconds: ['full', 'still'].includes(length.value) ? undefined : Number(length.value) };
  }

  function refresh() {
    if (!session?.api) return;
    clearResult();
    showCover();
    const { maxEdge, seconds } = settings();
    const plan = session.api.gifPlan(session.scene, session.frame, maxEdge, seconds);
    const timing = plan.frames === 1 ? 'Single frame' : `${Number(plan.duration.toFixed(1))} seconds`;
    byId('gifDetails').textContent = `${plan.width} × ${plan.height} px · ${timing}`
      + (plan.duration < plan.sceneSeconds ? ` · ${Number(plan.sceneSeconds.toFixed(1))}-second cycle sped up` : '');
    status.textContent = '';
    make.hidden = false;
    make.disabled = false;
  }

  byId('exportGif').addEventListener('click', async () => {
    if (dialog.open || !renderer.size || renderer.imageLoading) {
      if (!dialog.open) notify('Wait for the preview to finish loading.', { error: true });
      return;
    }
    const current = session = { scene: validateScene(state.scene), frame: videoExportFrame(), name: filename() };
    const single = isStillScene(current.scene);
    length.disabled = single;
    byId('gifStatic').hidden = !single;
    byId('gifFull').hidden = single || !AsciiRenderer.authoredPeriod(current.scene);
    length.value = single ? 'still' : '4';
    size.disabled = false;
    make.hidden = false;
    make.disabled = true;
    status.textContent = '';
    byId('gifDetails').textContent = '';
    openDialog('gifDialog');
    showCover();
    try {
      current.api = await import('./export-gif.js');
      if (session === current) refresh();
    } catch (error) {
      if (session === current) status.textContent = error.message || 'Could not open the GIF maker.';
    }
  });
  size.addEventListener('change', refresh);
  length.addEventListener('change', refresh);

  function showEncoded(playing) {
    result.hidden = !playing;
    cover.hidden = playing;
    play.textContent = playing ? 'Pause preview' : 'Play preview';
    caption.textContent = playing ? 'Encoded GIF' : 'Encoded GIF · still frame';
    if (!playing) {
      cover.getContext('2d').drawImage(result, 0, 0, cover.width, cover.height);
      cover.setAttribute('aria-label', 'Still frame from the encoded GIF');
    }
  }
  play.addEventListener('click', () => showEncoded(result.hidden));
  cancel.addEventListener('click', () => session?.controller?.abort());
  make.addEventListener('click', async () => {
    const current = session;
    if (!current?.api || current.controller) return;
    const controller = current.controller = new AbortController();
    size.disabled = length.disabled = make.disabled = true;
    cancel.hidden = progress.hidden = false;
    progress.value = 0;
    status.textContent = 'Making GIF…';
    cancel.focus();
    try {
      const { blob } = await current.api.exportGif(current.scene, {
        size: current.frame, ...settings(), signal: controller.signal,
        onProgress: value => { if (session === current) progress.value = value; },
      });
      if (session !== current) return;
      controller.signal.throwIfAborted();
      current.url = URL.createObjectURL(blob);
      result.src = current.url;
      await result.decode();
      if (session !== current) return;
      controller.signal.throwIfAborted();
      save.href = current.url;
      save.download = current.name + '.gif';
      save.hidden = false;
      make.hidden = true;
      play.hidden = length.value === 'still';
      showEncoded(!play.hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches);
      status.textContent = `Ready to download · ${new Intl.NumberFormat(undefined, { style: 'unit', unit: 'kilobyte', maximumFractionDigits: 0 }).format(blob.size / 1000)}`;
      save.focus();
    } catch (error) {
      if (session === current) {
        clearResult();
        status.textContent = controller.signal.aborted ? 'GIF canceled.' : (error.message || 'Could not make this GIF.');
      }
    } finally {
      if (session === current) {
        const restoreFocus = document.activeElement === cancel;
        current.controller = undefined;
        cancel.hidden = progress.hidden = true;
        size.disabled = make.disabled = false;
        length.disabled = length.value === 'still';
        if (!make.hidden && restoreFocus) make.focus();
      }
    }
  });
  dialog.addEventListener('close', () => {
    session?.controller?.abort();
    clearResult();
    session = undefined;
    cover.width = cover.height = 1;
    cancel.hidden = progress.hidden = true;
  });
}

async function importScenePack(readPack, isCurrent, revealLibrary = false) {
  if (!isCurrent()) return;
  if (!collectionStore) throw Error('Saved-scene storage is unavailable.');
  if (collectionPending) throw Error('Saved scenes are updating. Try again in a moment.');
  collectionPending = true;
  updateSaveControl();
  try {
    const pack = await readPack();
    if (!pack || !isCurrent()) return;
    // Check each referenced image once. Keep only one pack image under
    // inspection at a time, so large packs do not decode into memory together.
    for (const source of new Set(pack.scenes.flatMap(sceneArtwork))) {
      const photo = AsciiRenderer.retainPhoto(source);
      try {
        const ready = await photo.ready;
        if (!isCurrent()) return;
        if (!ready) {
          const detail = photo.error?.message;
          const summary = 'The scene pack contains artwork that could not load.';
          throw Error(detail ? `${summary} ${detail}` : summary);
        }
      } finally {
        photo.release();
      }
    }
    const records = pack.scenes.map((scene, index) => ({
      id: crypto.randomUUID(), scene, prompt: storedSourcePrompt(pack.prompts?.[index]),
    }));
    const added = await collectionStore.addMany(records, MAX_SAVED_SCENES);
    await refreshSavedScenes();
    updateCollectionCount();
    libraryTab = 'saved';
    if (byId('libraryDialog').open || (revealLibrary && !document.querySelector('dialog[open]'))) {
      if (added.length) byId('savedQuery').value = '';
      openLibrary('saved');
      byId('collectionTab').focus();
    }
    notify(added.length === 0 ? 'These scenes are already in Saved.'
      : added.length === 1 ? 'Imported 1 scene.' : `Imported ${added.length} scenes.`);
  } finally {
    collectionPending = false;
    updateSaveControl();
  }
}

function bindOpenedScenePacks() {
  if (!invoke) return;
  let requested = false;
  let reading = false;

  async function drain() {
    reading = true;
    try {
      while (requested && !collectionPending) {
        requested = false;
        let next;
        try {
          await importScenePack(async () => {
            next = await invoke('take_opened_pack');
            if (!next) return;
            if (next.error) throw Error(next.error);
            return readScenePack(JSON.parse(next.contents.replace(/^\uFEFF/, '')));
          }, () => true, true);
        } catch (error) {
          if (next) reportError(error, 'Could not read this scene pack.');
          else console.error('Could not check for opened scene packs.', error);
        }
        // An unreadable item can still be followed by more files.
        requested ||= !!next;
      }
    } finally {
      reading = false;
    }
  }

  resumeOpenedPackImport = () => {
    if (requested && !reading && !collectionPending) drain();
  };
  function checkInbox() {
    requested = true;
    resumeOpenedPackImport();
  }
  // Subscribe before checking for the launch document or an early Finder open.
  native.event.listen('scene-pack-opened', checkInbox).then(checkInbox)
    .catch(error => console.error('Could not listen for opened scene packs.', error));
}

async function importScene(file) {
  if (!file) return;
  const revision = ++state.revision;
  const dialog = byId('libraryDialog').open ? byId('libraryDialog') : undefined;
  const isCurrent = () => revision === state.revision && (!dialog || dialog.open);
  try {
    if (file.name.toLowerCase().endsWith(LIBRARY_BACKUP_EXTENSION)) {
      notify('Reading Library backup…');
      const backup = await readLibraryBackup(file, isCurrent);
      if (backup) await importScenePack(() => backup, isCurrent);
      return;
    }
    if (file.size > MAX_SCENE_PACK_BYTES) throw Error('Choose a scene pack smaller than 12 MB.');
    const data = JSON.parse(await file.text());
    if (!isCurrent()) return;
    if (data?.format === SCENE_PACK_FORMAT) {
      await importScenePack(() => readScenePack(data), isCurrent);
    } else {
      if (file.size > MAX_SCENE_BYTES) throw Error('Choose a scene smaller than 4.5 MB.');
      if (await openSavedScene(validateScene(data?.scene || data), { revision, dialog })) {
        byId('exportDialog').close();
        notify('Imported.');
      }
    }
  } catch (error) {
    if (isCurrent()) reportError(error, 'Could not read this scene file.');
  } finally {
    byId('sceneFile').value = '';
  }
}

function bindTabs() {
  const tabs = [byId('imagineTab'), byId('photoTab')];
  tabs.forEach((tab, index) => {
    const activate = () => setMode(index === 0 ? 'imagine' : 'photo');
    tab.addEventListener('click', activate);
    tab.addEventListener('keydown', (event) => {
      let next;
      if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = tabs.length - 1;
      else return;
      event.preventDefault();
      setMode(next === 0 ? 'imagine' : 'photo');
      tabs[next].focus();
    });
  });
  setMode(state.mode);
}

function bindDesktopPreview() {
  const control = byId('desktopToggle');
  const stage = byId('previewStage');
  const overlay = byId('desktopOverlay');
  let request = 0, closed = false, unsubscribe;

  async function refreshDisplay() {
    if (!invoke || closed || overlay.hidden) return;
    const revision = ++request;
    try {
      const size = await invoke('get_wallpaper_preview_size');
      if (revision !== request || !Array.isArray(size) || size.length !== 2 ||
          !size.every(side => Number.isSafeInteger(side) && side > 0)) return;
      stage.style.setProperty('--desktop-aspect', String(size[0] / size[1]));
    } catch {
      // The preview keeps its last known ratio, or uses 16:10.
    }
  }

  control.addEventListener('click', () => {
    const active = overlay.hidden;
    overlay.hidden = !active;
    stage.dataset.desktopPreview = String(active);
    control.setAttribute('aria-pressed', String(active));
    if (active) refreshDisplay();
    else ++request;
  });

  native?.event?.listen?.('studio-display-changed', refreshDisplay).then(remove => {
    if (closed) remove();
    else unsubscribe = remove;
  }).catch(() => {});
  window.addEventListener('pagehide', () => {
    closed = true;
    ++request;
    unsubscribe?.();
  }, { once: true });
}

function bindStudioVisibility() {
  if (!invoke) return;
  let receivedEvent = false, closed = false, unsubscribe;
  const update = value => {
    if (typeof value !== 'boolean' || studioOccluded === !value) return;
    studioOccluded = !value;
    playroom?.setOccluded(studioOccluded);
    renderer.setOccluded(studioOccluded);
    for (const preview of variantRenderers) preview.setOccluded(studioOccluded);
    libraryMotion?.player?.setOccluded(studioOccluded);
    libraryThumbnails?.setOccluded(studioOccluded);
  };
  native.event.listen('studio-visibility', ({ payload }) => {
    if (closed || typeof payload !== 'boolean') return;
    receivedEvent = true;
    update(payload);
  }).then(remove => {
    if (closed) return remove();
    unsubscribe = remove;
    return invoke('get_studio_visibility');
  }).then(visible => {
    if (!closed && !receivedEvent) update(visible);
  }).catch(() => {});
  window.addEventListener('pagehide', () => {
    closed = true;
    unsubscribe?.();
  }, { once: true });
}

function bindLibraryPlayroom() {
  const preferenceKey = 'typescape.library-previews-paused';
  try {
    const saved = localStorage.getItem(preferenceKey);
    if (saved !== null) libraryPreviewsPaused = saved === 'true';
  } catch { /* The preference can still be used for this session. */ }
  byId('libraryPreviews').addEventListener('click', () => {
    libraryPreviewsPaused = !(libraryPreviewsPaused ?? navigator.connection?.saveData);
    try { localStorage.setItem(preferenceKey, String(libraryPreviewsPaused)); } catch { /* Session only. */ }
    syncLibraryPreviews();
  });
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', syncLibraryPreviews);
  navigator.connection?.addEventListener?.('change', syncLibraryPreviews);

  const library = byId('libraryDialog');
  const host = byId('libraryPlayroomPreview');
  const cards = [...library.querySelectorAll('[data-play-preview]')];
  const applyButtons = [...library.querySelectorAll('[data-play-apply]')];
  let room, opener, template, generation = 0, inView = true;
  const syncVisibility = () => room?.setOccluded(studioOccluded || !inView);
  const observer = new IntersectionObserver(entries => {
    inView = entries.at(-1).isIntersecting;
    syncVisibility();
  });

  function close(focus = false) {
    ++generation;
    const previous = opener;
    opener = undefined;
    observer.disconnect();
    room?.dispose();
    room = undefined;
    host.replaceChildren();
    host.hidden = true;
    for (const button of cards) {
      button.setAttribute('aria-expanded', 'false');
      button.removeAttribute('aria-busy');
    }
    if (previous) {
      libraryThumbnails?.suspend(document.hidden);
      if (focus && library.open) previous.focus({ preventScroll: true });
    }
  }

  function apply(packet) {
    const { title, pace } = packet.study;
    return applyLiveScene({ kind: 'playroom', study: packet, title, animation: 'drift', speed: pace, interaction: 'pointer' });
  }

  async function loadTemplate() {
    const [response] = await Promise.all([fetch('playroom.html'), import('./playroom-engine.js'),
      import('./playroom-review.js'), import('./playroom.js')]);
    if (!response.ok) throw Error('Could not load Playroom.');
    const page = new DOMParser().parseFromString(await response.text(), 'text/html');
    const root = page.querySelector('[data-playroom]');
    if (!root) throw Error('Could not load the playfield.');
    return document.importNode(root, true);
  }

  for (const button of cards) button.addEventListener('click', async () => {
    if (opener === button) { close(true); return; }
    close();
    opener = button;
    const request = generation;
    button.setAttribute('aria-busy', 'true');
    try {
      template ??= loadTemplate().catch(error => { template = undefined; throw error; });
      const root = (await template).cloneNode(true);
      if (request !== generation || !library.open) return;
      const mode = button.dataset.playPreview;
      root.querySelector('[data-pr="close"]').textContent = 'Close preview';
      host.append(root);
      host.hidden = false;
      inView = true;
      room = globalThis.mountTypescapePlayroom(root, {
        initialMode: mode, close: () => close(true), occluded: studioOccluded, apply: native ? apply : undefined,
        onMode(selected) {
          for (const card of cards) card.setAttribute('aria-expanded', String(card.dataset.playPreview === selected));
          opener = cards.find(card => card.dataset.playPreview === selected);
          const selectedRow = opener?.closest('.playroom-card');
          if (selectedRow && selectedRow.nextElementSibling !== host) selectedRow.after(host);
          root.querySelector('#pr-heading').textContent = opener?.querySelector('strong').textContent || 'Playroom';
        },
      });
      libraryThumbnails?.suspend(true);
      observer.observe(root.querySelector('[data-pr="canvas"]'));
      host.scrollIntoView({ block: 'nearest' });
      root.querySelector('[data-pr="canvas"]').focus({ preventScroll: true });
    } catch (error) {
      if (request === generation) { close(true); reportError(error, 'Could not open the Playroom preview.'); }
    } finally {
      if (request === generation) button.removeAttribute('aria-busy');
    }
  });

  if (native) for (const button of applyButtons) {
    button.hidden = false;
    button.addEventListener('click', async () => {
      for (const other of applyButtons) other.disabled = true;
      try {
        await Promise.all([import('./playroom-review.js'), import('./playroom.js')]);
        if (!library.open || byId('starterSection').hidden) return;
        const mode = button.dataset.playApply;
        const packet = room ? room.packetForMode(mode) : globalThis.storedPlayroomPacket(mode);
        await apply(packet);
        notify('Live wallpaper set.');
      } catch (error) { reportError(error, 'Could not set this wallpaper.'); }
      finally { for (const other of applyButtons) other.disabled = false; }
    });
  }
  library.addEventListener('cancel', event => {
    if (opener) { event.preventDefault(); close(true); }
  });
  return { close, get active() { return Boolean(room); }, setOccluded: syncVisibility };
}

function bindControls() {
  bindPromptAssistant();
  byId('generate').addEventListener('click', () => {
    if (creatorSnapshot?.artworkRetry && state.mode !== 'photo' && !isArtworkProvider(state.engine.provider)) {
      openSettings(artworkSetupProvider());
    } else {
      generate({ reference: primaryPhotoPlanner() });
    }
  });
  byId('generateReference').addEventListener('click', () => {
    if (primaryPhotoPlanner()) generate();
    else if (state.engine.provider === 'ollama' && !creatorSnapshot?.artworkRetry && !state.engine.vision) openSettings('ollama', { reference: true });
    else if (referenceArtworkReady() || (state.engine.provider === 'ollama' && !creatorSnapshot?.artworkRetry)) generate({ reference: true });
    else openSettings(artworkSetupProvider(), { reference: true });
  });
  byId('newScene').addEventListener('click', () => openCreator(true));
  byId('tryAnotherArtwork').addEventListener('click', () => {
    if (artworkComparison) openCreator(false, artworkComparison);
  });
  byId('editSource').addEventListener('click', () => openCreator(false));
  byId('createDialog').addEventListener('close', closeCreator);
  byId('libraryButton').addEventListener('click', () => openLibrary());
  byId('presetTab').addEventListener('click', () => openLibrary('presets'));
  byId('collectionTab').addEventListener('click', () => showCollection(true));
  byId('emptyCreate').addEventListener('click', () => openLibrary('presets'));
  byId('savedQuery').addEventListener('input', filterSavedScenes);
  byId('savedQuery').addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !event.currentTarget.value) return;
    event.preventDefault();
    clearSavedSearch();
  });
  byId('clearSavedSearch').addEventListener('click', clearSavedSearch);
  const motionDialog = byId('libraryMotionDialog');
  playroom = bindLibraryPlayroom();
  for (const button of byId('starterSection').querySelectorAll('[data-library-jump]')) {
    button.addEventListener('click', () => {
      const heading = byId('library' + button.dataset.libraryJump);
      heading.style.scrollMarginTop = `${button.parentElement.offsetHeight + 8}px`;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: 'start' });
    });
  }
  byId('libraryDialog').addEventListener('close', () => {
    if (byId('libraryDialog').open) return;
    playroom.close();
    motionDialog.close();
    releaseLibraryMotion();
    libraryThumbnails?.clear();
    if (!state.paused) renderer.start();
  });
  motionDialog.addEventListener('close', () => {
    if (motionDialog.open) return;
    const preview = releaseLibraryMotion();
    libraryThumbnails?.suspend(document.hidden);
    if (byId('libraryDialog').open) preview?.opener.focus({ preventScroll: true });
  });
  byId('libraryMotionPause').addEventListener('click', (event) => {
    const player = libraryMotion?.player;
    if (!player) return;
    if (player.running) player.stop();
    else player.start();
    event.currentTarget.textContent = player.running ? 'Pause' : 'Play';
  });
  byId('libraryMotionOpen').addEventListener('click', () => {
    const open = libraryMotion?.openControl;
    libraryMotion?.player?.stop();
    motionDialog.close();
    if (open?.isConnected && byId('libraryDialog').open) open.click();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) motionDialog.close();
    libraryThumbnails?.suspend(document.hidden || motionDialog.open || playroom.active);
  });
  const libraryTabs = [byId('presetTab'), byId('collectionTab')];
  libraryTabs.forEach((tab, index) => tab.addEventListener('keydown', event => {
    let next;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') next = 1 - index;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = 1;
    else return;
    event.preventDefault();
    openLibrary(next ? 'saved' : 'presets');
    libraryTabs[next].focus();
  }));
  byId('tuneButton').addEventListener('click', () => {
    const open = byId('inspector').hidden;
    byId('inspector').hidden = !open;
    byId('tuneButton').setAttribute('aria-expanded', String(open));
    byId('studioPanel').classList.toggle('tuning', open);
    byId('studioPanel').dataset.tuning = String(open);
    if (open) {
      byId(state.scene.kind === 'field' ? 'fieldStyle' : 'renderMode').focus({ preventScroll: true });
      byId('inspector').scrollIntoView({ block: 'nearest' });
    } else byId('tuneButton').focus();
  });
  byId('closeInspector').addEventListener('click', () => {
    byId('inspector').hidden = true;
    byId('tuneButton').setAttribute('aria-expanded', 'false');
    byId('studioPanel').classList.remove('tuning');
    byId('studioPanel').dataset.tuning = 'false';
    byId('tuneButton').focus();
  });

  document.querySelectorAll('[data-prompt]').forEach((control) => {
    control.addEventListener('click', () => { byId('prompt').value = control.dataset.prompt; });
  });
  document.querySelectorAll('[data-palette]').forEach((control) => {
    control.addEventListener('click', () => {
      adjustTreatment({ palette: control.dataset.palette });
      renderVariants();
    });
  });
  byId('density').addEventListener('input', () => updateScene({ ...state.scene, density: +byId('density').value }, { deferDraft: true }));
  byId('density').addEventListener('change', renderVariants);
  byId('speed').addEventListener('input', () => updateScene({ ...state.scene, speed: +byId('speed').value }, { deferDraft: true }));
  for (const id of ['density', 'speed', 'grain']) byId(id).addEventListener('change', flushStudioDraft);
  byId('fieldStyle').addEventListener('change', () => {
    const fieldStyle = byId('fieldStyle').value;
    const scene = { ...state.scene, fieldStyle };
    updateScene({ ...scene, title: titleForFormChange(state.scene, scene) });
    renderVariants();
  });
  byId('reaction').addEventListener('change', () => updateScene({ ...state.scene, interaction: byId('reaction').value }));
  document.querySelectorAll('[data-reaction]').forEach(control => control.addEventListener('click', () => {
    updateScene({ ...state.scene, interaction: control.dataset.reaction });
  }));
  byId('disturb').addEventListener('click', () => renderer.impulse());
  for (const id of ['charset', 'animation', 'atmosphere', 'vegetationWind']) {
    byId(id).addEventListener('change', () => {
      adjustTreatment({ [id]: byId(id).value });
      renderVariants();
    });
  }
  for (const id of ['butterflyPass','blackAndWhite']) {
    byId(id).addEventListener('change', () => {
      adjustTreatment({ [id]:byId(id).checked });
      renderVariants();
    });
  }
  byId('glow').addEventListener('change', () => {
    adjustTreatment({ glow: byId('glow').checked ? 0.35 : 0 });
    renderVariants();
  });
  byId('renderMode').addEventListener('change', () => {
    const renderMode = byId('renderMode').value;
    const changes = { renderMode };
    if (state.scene.kind !== 'field') {
      changes.density = ['creature', 'dither'].includes(renderMode) ? Math.max(180, state.scene.density) : Math.min(densityLimit(state.scene.kind, renderMode), state.scene.density);
    }
    adjustTreatment(changes);
    renderVariants();
  });
  byId('grain').addEventListener('input', () => adjustTreatment({ grain: +byId('grain').value }, { deferDraft: true }));
  byId('grain').addEventListener('change', renderVariants);
  let framingPreview = false;
  const applyFraming = (previewDensity, deferDraft = false) => {
    if (state.scene.kind !== 'image') return;
    const framing = FRAME_CONTROLS.map(control => Number(byId(control).value));
    updateScene({ ...state.scene, framing }, { previewDensity, deferDraft });
  };
  const finishFraming = () => {
    framingPreview = false;
    applyFraming();
    renderVariants();
  };
  for (const id of FRAME_CONTROLS) {
    const control = byId(id);
    control.addEventListener('input', () => {
      // Mixed glyph matching is the expensive part of an interactive crop.
      // Keep the selected density in the scene and render it on release.
      framingPreview = state.scene.renderMode === 'creature' && state.scene.charset === 'mixed' && state.scene.density > 112;
      applyFraming(framingPreview ? 112 : undefined, true);
    });
    control.addEventListener('change', finishFraming);
    control.addEventListener('blur', () => {
      if (framingPreview) finishFraming();
    });
  }
  byId('resetControls').addEventListener('click', () => {
    updateScene({ ...state.scene, ...state.treatmentDefaults[state.selected] });
    renderVariants();
  });
  byId('pause').addEventListener('click', togglePause);
  byId('resumeReaction').addEventListener('click', () => {
    togglePause();
    byId(state.scene.interaction === 'pointer' || state.scene.vegetationWind === 'pointer' ? 'mainCanvas' : 'openAudio').focus();
  });
  byId('growl').addEventListener('click', async () => {
    updateScene({ ...state.scene, animation: 'growl', speed: state.scene.speed || 1 });
    const revision = state.revision;
    if (!await renderer.ready) { notify('The expression frames could not load.', { error: true }); return; }
    if (state.revision !== revision) return;
    if (renderer.triggerGrowl()) {
      state.paused = false;
      renderer.start();
      updatePauseControl();
      scheduleStudioDraft();
    }
  });
  bindDesktopPreview();
  byId('fullscreen').addEventListener('click', toggleFullscreen);
  byId('save').addEventListener('click', () => saveScene());
  byId('updateSaved').addEventListener('click', () => saveScene(true));
}

function bindSettingsAndDialogs() {
  for (const id of ['studioCatReference', 'libraryCatReference']) {
    byId(id).addEventListener('click', () => {
      byId('catReferenceImage').src = 'art/courtyard-reference.jpg';
      openDialog('catReferenceDialog');
    });
  }
  byId('renameForm').addEventListener('submit', renameSavedScene);
  byId('renameName').addEventListener('input', (event) => event.currentTarget.setCustomValidity(''));
  byId('renameDialog').addEventListener('close', () => {
    if (byId('renameDialog').open) return;
    const item = renameTarget;
    renameTarget = undefined;
    if (!byId('libraryDialog').open) return;
    const actions = [...byId('collectionGrid').querySelectorAll('.saved-item:not([hidden]) [data-action="rename-saved-scene"]')];
    (actions.find(action => action.dataset.savedId === item?.id)
      || byId(state.collection.length ? 'savedQuery' : 'collectionTab')).focus();
  });
  const ollamaOption = byId('provider').querySelector('option[value="ollama"]');
  if (!native && ollamaOption) {
    ollamaOption.disabled = true;
    ollamaOption.textContent = 'Ollama (Mac app)';
  }
  if (!native) {
    for (const artworkOption of Array.from(byId('provider').options).filter(option => isArtworkProvider(option.value))) {
      artworkOption.disabled = true;
      artworkOption.textContent += ' (Mac app)';
    }
  }
  byId('settingsButton').addEventListener('click', () => openSettings());
  byId('aiSettingsButton').addEventListener('click', () => openSettings());
  byId('provider').addEventListener('change', configureSettingsProvider);
  byId('refreshOllama').addEventListener('click', loadOllamaModels);
  byId('ollamaModels').addEventListener('change', event => {
    byId('model').value = event.target.value;
    resetOllamaCheck();
    if (!event.target.value) byId('model').focus();
  });
  byId('loadImageModels').addEventListener('click', loadImageModels);
  byId('imageModels').addEventListener('change', (event) => {
    if (event.target.value) byId('model').value = event.target.value;
  });
  byId('model').addEventListener('input', () => {
    if (byId('provider').value === 'ollama') { resetOllamaCheck(); syncOllamaChoice(); }
    else selectCurrentImageModel();
  });
  byId('saveSettings').addEventListener('click', saveSettings);
  byId('settingsDialog').addEventListener('close', () => {
    if (byId('settingsDialog').open) return;
    byId('apiKey').value = '';
    ++ollamaListRequest;
    resetOllamaCheck();
    clearImageModels();
    refreshPromptSuggestions();
  });
  document.querySelectorAll('.close').forEach((control) => {
    control.addEventListener('click', () => control.closest('dialog').close());
  });
  document.querySelectorAll('dialog').forEach((dialog) => {
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const outside = event.clientX < rect.left || event.clientX > rect.right
        || event.clientY < rect.top || event.clientY > rect.bottom;
      if (outside) dialog.close();
    });
  });
  document.querySelectorAll('.aboutButton').forEach((control) => {
    control.addEventListener('click', () => {
      openDialog('aboutDialog');
      native?.app?.getVersion?.().then(version => {
        byId('aboutTitle').textContent = `Typescape ${version}`;
      }).catch(error => console.error('Could not read the installed version.', error));
    });
  });
}

function bindFileControls() {
  const choosePhoto = () => byId('photoFile').click();
  byId('attachPhoto').addEventListener('click', () => {
    setMode('photo');
    choosePhoto();
  });
  byId('prompt').addEventListener('paste', event => {
    if (state.busy) return;
    const file = Array.from(event.clipboardData?.files || []).find(photoSourceType);
    if (!file) return;
    event.preventDefault();
    setMode('photo');
    uploadPhoto(file);
  });
  byId('uploadButton').addEventListener('click', choosePhoto);
  byId('replacePhoto').addEventListener('click', choosePhoto);
  byId('removePhoto').addEventListener('click', () => {
    state.revision += 1;
    photoImportRevision = undefined;
    setPhoto(null);
    byId('uploadButton').focus();
  });
  byId('photoFile').addEventListener('change', (event) => {
    const [file] = event.target.files;
    event.target.value = '';
    uploadPhoto(file);
  });
  const expressionFile = byId('expressionFile');
  let expressionIndex;
  expressionNames.forEach((name, index) => {
    byId(`choose${name}`).addEventListener('click', () => {
      expressionIndex = index;
      expressionFile.click();
    });
    byId(`remove${name}`).addEventListener('click', () => {
      const frames = [...state.photo.frames];
      frames[index] = null;
      setPhoto({ ...state.photo, frames });
      byId(`choose${name}`).focus();
    });
  });
  expressionFile.addEventListener('change', (event) => {
    const [file] = event.target.files;
    expressionFile.value = '';
    if (expressionIndex !== undefined) uploadPhoto(file, expressionIndex);
  });
  byId('expressionPhotos').addEventListener('toggle', updatePhotoThumbnail);
  for (const id of ['uploadButton', 'photoLoaded']) {
    const target = byId(id);
    target.addEventListener('dragover', (event) => {
      if (!Array.from(event.dataTransfer.types).includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = state.busy ? 'none' : 'copy';
      target.classList.toggle('dragging', !state.busy);
    });
    target.addEventListener('dragleave', (event) => {
      if (!target.contains(event.relatedTarget)) target.classList.remove('dragging');
    });
    target.addEventListener('drop', (event) => {
      target.classList.remove('dragging');
      const [file] = event.dataTransfer.files;
      if (!file) return;
      event.preventDefault();
      uploadPhoto(file);
    });
  }
  byId('exportButton').addEventListener('click', () => {
    updateLoopExportControl();
    openDialog('exportDialog');
  });
  new ResizeObserver(() => {
    if (byId('exportDialog').open) updateLoopExportControl();
  }).observe(byId('mainCanvas'));
  byId('exportScene').addEventListener('click', exportScene);
  byId('exportScenePack').addEventListener('click', exportScenePack);
  byId('exportPng').addEventListener('click', exportPng);
  byId('exportHtml').addEventListener('click', exportHtml);
  byId('exportVideo').disabled = !canExportVideo();
  if (!canExportVideo()) byId('exportVideo').title = 'Video recording is unavailable in this browser.';
  byId('exportVideo').addEventListener('click', () => exportMotion('video'));
  byId('exportLoopVideo').addEventListener('click', () => exportMotion('loop'));
  bindGifMaker();
  byId('cancelVideo').addEventListener('click', () => motionExportAbort?.abort());
  byId('exportDialog').addEventListener('close', () => {
    motionExportAbort?.abort();
    if (wallpaperInstall?.dialog === byId('exportDialog')) wallpaperInstall.controller.abort();
  });
  byId('importScene').addEventListener('click', () => byId('sceneFile').click());
  byId('backupLibrary').addEventListener('click', exportLibraryBackup);
  byId('sceneFile').addEventListener('change', (event) => importScene(event.target.files[0]));
}

function bindNativeControls() {
  byId('exportButton').textContent = 'Export';
  byId('exportButton').classList.toggle('primary', !native);
  byId('exportButton').classList.toggle('secondary', !!native);
  if (!native) return;
  byId('sourceDownload').hidden = true;
  const saveLive = byId('saveLiveWallpaper');
  saveLive.addEventListener('click', () => saveLiveWallpaper());
  const still = byId('setStillWallpaper');
  still.hidden = false;
  still.addEventListener('click', () => setStillWallpaper(still, byId('exportDialog')));
  const match = byId('matchMenuBar');
  match.addEventListener('click', () => setStillWallpaper(match, byId('exportDialog'), true));
  const follow = byId('followMenuBar');
  byId('followMenuBarSetting').hidden = false;
  byId('matchMenuBarNote').hidden = false;
  let followRevision = 0, preferenceReady;
  function cancelFollow() {
    ++followRevision;
    cancelMenuBarMatch();
  }
  const preferenceKey = 'typescape.followMenuBar.v1';
  async function syncFollow(enabled, persist) {
    follow.disabled = true;
    try {
      await invoke('set_automatic_matching', { enabled });
    } catch (error) {
      follow.checked = false;
      reportError(error, 'Could not update menu bar matching.');
    } finally {
      if (persist) {
        try { localStorage.setItem(preferenceKey, String(follow.checked)); }
        catch { notify('The menu bar preference could not be saved on this device.', { error: true }); }
      }
      follow.disabled = false;
    }
  }
  follow.addEventListener('change', () => {
    cancelFollow();
    preferenceReady = syncFollow(follow.checked, true);
    return preferenceReady;
  });
  // macOS samples its desktop picture under the menu bar, including the strips beside the camera.
  try { follow.checked = localStorage.getItem(preferenceKey) !== 'false'; }
  catch { follow.checked = true; }
  if (follow.checked) preferenceReady = syncFollow(true, false);
  updateWallpaperActionLabel();
  byId('applyNative').hidden = false;
  const stop = byId('stopNative');
  const display = byId('wallpaperDisplay');
  async function refreshTarget(builtin) {
    const info = await invoke('wallpaper_display', builtin === undefined ? {} : { builtin });
    display.value = info.builtin ? 'builtin' : 'main';
    byId('wallpaperDisplayField').hidden = !info.available;
  }
  refreshTarget().catch(error => console.error('Could not read the wallpaper display.', error));
  display.addEventListener('change', async () => {
    display.disabled = true;
    try { await refreshTarget(display.value === 'builtin'); }
    catch (error) { reportError(error, 'Could not change the wallpaper display.'); await refreshTarget(); }
    finally { display.disabled = !stop.hidden; }
  });
  let displayMatchTimer;
  native.event.listen('studio-display-changed', () => {
    clearTimeout(displayMatchTimer);
    refreshTarget().catch(error => console.error('Could not read the wallpaper display.', error));
    if (follow.checked && !stop.hidden) {
      displayMatchTimer = setTimeout(async () => {
        if (!follow.checked || stop.hidden || wallpaperInstall) return;
        try { await followAppliedWallpaper(); }
        catch (error) { reportError(error, 'Could not match the menu bar after the display changed.'); }
      }, 450);
    }
  }).catch(error => console.error('Could not listen for display changes.', error));
  let receivedStatus = false;
  const showPlaybackStatus = active => {
    if (typeof active !== 'boolean') return;
    const restoreFocus = !active && document.activeElement === stop;
    if (!active && document.activeElement === match) still.focus();
    stop.hidden = !active;
    if (!active && document.activeElement === saveLive) byId('collectionTab').focus();
    saveLive.hidden = !active;
    display.disabled = active;
    byId('wallpaperDisplayHint').hidden = !active;
    match.hidden = !active;
    if (restoreFocus) byId('applyNative').focus();
  };
  native.event.listen('live-wallpaper-status', ({ payload }) => {
    if (typeof payload !== 'boolean') return;
    receivedStatus = true;
    if (!payload) cancelFollow();
    showPlaybackStatus(payload);
  }).then(() => invoke('get_live_wallpaper_status')).then(active => {
    if (!receivedStatus) showPlaybackStatus(active);
  }).catch(error => console.error('Could not read live wallpaper status.', error));
  native.event.listen('playback-stop-requested', () => {
    musicRequest++;
    audioInput?.stop();
    renderer?.clearAudio();
  }).catch(error => console.error('Could not listen for playback stop.', error));
  let pendingPlaybackError;
  const showPlaybackError = () => {
    if (document.hidden || pendingPlaybackError === undefined) return;
    reportError(pendingPlaybackError, 'Could not update live wallpaper.');
    pendingPlaybackError = undefined;
  };
  document.addEventListener('visibilitychange', showPlaybackError);
  native.event.listen('playback-error', ({ payload }) => {
    pendingPlaybackError = payload;
    showPlaybackError();
  }).catch(error => console.error('Could not listen for playback errors.', error));
  applyLiveScene = async scene => {
    if (wallpaperInstall) throw Error('Another wallpaper is being set.');
    const control = byId('applyNative');
    cancelFollow();
    const revision = followRevision;
    const optedIn = follow.checked;
    let matchAfterApply = false;
    setWallpaperInstall({});
    control.textContent = 'Setting live wallpaper…';
    try {
      await invoke('apply_wallpaper', { scene });
      if (optedIn) {
        await preferenceReady;
        matchAfterApply = follow.checked && revision === followRevision;
      }
    } finally {
      setWallpaperInstall(undefined);
    }
    if (matchAfterApply) await followAppliedWallpaper();
  };
  byId('applyNative').addEventListener('click', async () => {
    if (wallpaperInstall) return;
    if (isStillScene(state.scene)) return setStillWallpaper(byId('applyNative'));
    try {
      await applyLiveScene(state.scene);
      notify('Live wallpaper set.');
    } catch (error) { reportError(error, 'Could not set the live wallpaper.'); }
  });
  stop.addEventListener('click', async () => {
    cancelFollow();
    try {
      await invoke('stop_wallpaper');
      if (await stopMusic()) notify('Wallpaper stopped.');
    } catch (error) {
      reportError(error, 'Could not stop wallpaper.');
    }
  });
}

function audioFeatures(value) {
  return Object.fromEntries(Object.keys(QUIET_AUDIO).map(key => [key, Number.isFinite(value?.[key]) ? Math.max(0, Math.min(1, value[key])) : 0]));
}

function forwardLocalAudio(features) {
  queuedWallpaperAudio = features;
  audioForwarding ??= Promise.resolve().then(async () => {
    // A slow bridge only needs the latest levels, including a final silence.
    while (queuedWallpaperAudio) {
      const latest = queuedWallpaperAudio;
      queuedWallpaperAudio = undefined;
      try { await invoke('set_wallpaper_audio', { features: latest }); }
      catch { /* Let the next sample through even if this delivery failed. */ }
    }
    audioForwarding = undefined;
  });
  return audioForwarding;
}

function showAudioLevels(features) {
  byId('audioLevel').value = features.level;
  byId('audioBass').value = features.bass;
  byId('audioMid').value = features.mid;
  byId('audioHigh').value = features.high;
}

function deliverAudio(value) {
  if (state.scene.kind !== 'field' || state.scene.interaction !== 'music') return;
  const features = audioFeatures(value);
  renderer.setAudio(features);
  showAudioLevels(features);
  if (invoke && !nativeAudioActive && !nativeAudioPending && !nativeAudioStopping) {
    forwardLocalAudio(features);
  }
}

function refreshAudioButtons() {
  const loading = audioState.status === 'loading' || !audioInput || nativeAudioStopping || nativeStopFailed
    || (state.scene.kind === 'field' && isStillScene(state.scene));
  byId('systemAudio').disabled = loading || (!invoke && typeof navigator.mediaDevices?.getDisplayMedia !== 'function');
  byId('microphoneAudio').disabled = loading || typeof navigator.mediaDevices?.getUserMedia !== 'function';
  byId('openAudio').disabled = loading;
}

function showAudioState(value) {
  audioState = value;
  byId('musicControl').hidden = (state.scene.kind !== 'field' || state.scene.interaction !== 'music') && !nativeStopFailed && !nativeAudioActive && !nativeAudioPending && !nativeAudioStopping;
  byId('audioStatus').hidden = value.status === 'idle';
  byId('audioName').textContent = value.status === 'loading' ? value.name || 'Connecting…' : value.name || (value.source === 'microphone' ? 'Microphone' : 'System audio');
  byId('audioPlay').hidden = value.source !== 'file' || value.status === 'loading';
  byId('audioPlay').textContent = value.status === 'paused' ? 'Play' : 'Pause';
  byId('audioMeters').hidden = value.status !== 'playing';
  byId('micSensitivityControl').hidden = value.source !== 'microphone' || value.status !== 'playing';
  if (value.status !== 'playing') showAudioLevels(QUIET_AUDIO);
  refreshAudioButtons();
}

function ensureAudio() {
  if (audioInput) return Promise.resolve(audioInput);
  if (!audioLoading) audioLoading = import('./audio-input.js').then(({ AudioInput }) => {
    audioInput = new AudioInput({
      onFeatures: deliverAudio,
      onState: value => { if (!nativeAudioActive && !nativeAudioPending) showAudioState(value); },
      onError: error => reportError(error, 'Could not start audio.'),
    });
    refreshAudioButtons();
    return audioInput;
  }).catch(error => { audioLoading = null; throw error; });
  return audioLoading;
}

function showNativeStopFailure(error) {
  nativeAudioStopping = false; nativeAudioPending = false; nativeAudioActive = true; nativeStopFailed = true;
  renderer?.clearAudio();
  showAudioState({ status: 'error', source: 'system', name: 'Stop failed' });
  reportError(error, 'System audio could not stop.');
}

async function stopMusic({ invalidate = true, nativeRequested = false } = {}) {
  if (invalidate) musicRequest++;
  if (nativeStopPromise) return nativeStopPromise;
  if (audioState.status === 'idle' && !nativeAudioActive && !nativeAudioPending) {
    if (audioForwarding) await audioForwarding;
    return true;
  }
  const stopNative = nativeAudioActive || nativeAudioPending;
  if (!nativeRequested) audioInput?.stop();
  renderer?.clearAudio();
  if (stopNative && invoke) {
    nativeAudioStopping = true;
    nativeStopFailed = false;
    showAudioState({ status: 'loading', source: 'system', name: 'Stopping…' });
    nativeStopPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('System audio has not confirmed stopping. Try Stop again or quit Typescape.')), 10000);
      settleNativeStop = error => { clearTimeout(timer); error ? reject(Error(error)) : resolve(); };
      if (!nativeRequested) invoke('stop_system_audio').catch(error => settleNativeStop?.(String(error)));
    }).then(() => {
      nativeAudioActive = false; nativeAudioPending = false; nativeAudioStopping = false; nativeStopFailed = false;
      showAudioState({ status: 'idle', source: null, name: '' });
      return true;
    }).catch(error => {
      showNativeStopFailure(error);
      return false;
    }).finally(() => { nativeStopPromise = null; settleNativeStop = null; });
    return nativeStopPromise;
  }
  showAudioState({ status: 'idle', source: null, name: '' });
  if (invoke) await forwardLocalAudio(QUIET_AUDIO);
  return true;
}

async function prepareNativeAudio() {
  if (!native || nativeAudioListeners) return nativeAudioListeners;
  nativeAudioListeners = Promise.all([
    native.event.listen('system-audio', event => {
      if (nativeAudioActive && state.scene.interaction === 'music') deliverAudio(event.payload);
    }),
    native.event.listen('system-audio-state', event => {
      const value = event.payload;
      if (value?.status === 'stopping') {
        if (!nativeStopPromise) return stopMusic({ invalidate: false, nativeRequested: true });
        return;
      }
      if (nativeAudioStopping && ['idle', 'error', 'stop-error'].includes(value?.status)) {
        settleNativeStop?.(value.status === 'idle' ? null : value.message || 'System audio could not stop.');
        return;
      }
      if (value?.status === 'stop-error') {
        showNativeStopFailure(value.message || 'System audio could not stop.');
        return;
      }
      // A delayed stop result can arrive after our UI timeout. Only confirmed
      // idle releases the retry controls; an error still means capture may live.
      if (nativeStopFailed) {
        if (value?.status === 'idle') {
          nativeAudioActive = false; nativeAudioPending = false; nativeAudioStopping = false; nativeStopFailed = false;
          renderer.clearAudio();
          showAudioState({ status: 'idle', source: null, name: '' });
          byId('musicControl').hidden = state.scene.kind !== 'field' || state.scene.interaction !== 'music';
        } else if (value?.status === 'error') {
          showAudioState({ status: 'error', source: 'system', name: 'Stop failed' });
          reportError(value.message, 'System audio could not stop.');
        }
        return;
      }
      if (value?.status === 'playing' && !nativeAudioStopping) {
        if (nativeAudioPending && state.scene.kind === 'field' && state.scene.interaction === 'music') {
          nativeAudioPending = false;
          nativeAudioActive = true;
          showAudioState({ status: 'playing', source: 'system', name: 'System audio' });
        } else if (!nativeAudioActive) invoke('stop_system_audio').catch(() => {});
      } else if (value?.status === 'error' && (nativeAudioActive || nativeAudioPending)) {
        nativeAudioActive = false; nativeAudioPending = false;
        renderer.clearAudio();
        showAudioState({ status: 'idle', source: null, name: '' });
        reportError(value.message, 'System audio stopped.');
      } else if (value?.status === 'idle' && (nativeAudioActive || nativeAudioPending)) {
        nativeAudioActive = false; nativeAudioPending = false;
        renderer.clearAudio();
        showAudioState({ status: 'idle', source: null, name: '' });
      }
    }),
  ]).catch(error => { nativeAudioListeners = null; throw error; });
  return nativeAudioListeners;
}

async function chooseAudio(source, file) {
  if (isStillScene(state.scene)) return;
  const request = ++musicRequest;
  if (!await stopMusic({ invalidate: false })) return;
  if (request !== musicRequest || state.scene.interaction !== 'music') return;
  try {
    const input = await ensureAudio();
    if (request !== musicRequest || state.scene.interaction !== 'music') return;
    if (source === 'system' && invoke) {
      await prepareNativeAudio();
      if (request !== musicRequest) return;
      nativeAudioPending = true;
      showAudioState({ status: 'loading', source: 'system', name: 'System audio' });
      // The state event owns readiness, and stopMusic owns cancellation. A
      // delayed acknowledgement can arrive after another capture has begun.
      await invoke('start_system_audio');
    } else if (source === 'system') await input.startSystemAudio();
    else if (source === 'microphone') {
      input.setMicGainDb(Number(byId('micSensitivity').value));
      await input.startMicrophone();
    }
    else if (file) await input.loadFile(file);
  } catch (error) {
    if (request === musicRequest) {
      nativeAudioActive = false; nativeAudioPending = false;
      showAudioState({ status: 'idle', source: null, name: '' });
      reportError(error, 'Could not start audio.');
    }
  }
}

function bindAudioControls() {
  const micSensitivity = byId('micSensitivity');
  const gainKey = 'typescape.micGainDb';
  try {
    const saved = localStorage.getItem(gainKey);
    if (['6', '12'].includes(saved)) micSensitivity.value = saved;
  } catch { /* Storage can be unavailable in an offline browser. */ }
  micSensitivity.addEventListener('change', () => {
    audioInput?.setMicGainDb(Number(micSensitivity.value));
    try { localStorage.setItem(gainKey, micSensitivity.value); } catch { /* Session setting still applies. */ }
  });
  const systemAudio = byId('systemAudio');
  systemAudio.textContent = invoke ? 'System audio' : 'Share tab audio';
  if (invoke) {
    byId('systemAudioDisclosure').hidden = false;
    systemAudio.setAttribute('aria-describedby', 'systemAudioDisclosure');
  }
  refreshAudioButtons();
  systemAudio.addEventListener('click', () => chooseAudio('system'));
  byId('microphoneAudio').addEventListener('click', () => chooseAudio('microphone'));
  byId('openAudio').addEventListener('click', () => byId('audioFile').click());
  byId('audioFile').addEventListener('change', () => {
    const file = byId('audioFile').files?.[0];
    byId('audioFile').value = '';
    if (file) chooseAudio('file', file);
  });
  byId('audioPlay').addEventListener('click', () => audioState.status === 'playing' ? audioInput?.pause() : audioInput?.play().catch(error => reportError(error, 'Could not resume audio.')));
  byId('audioStop').addEventListener('click', stopMusic);
  window.addEventListener('pagehide', () => { stopMusic(); audioInput?.dispose(); });
}

async function refreshSavedScenes() {
  state.collection = (await collectionStore.list()).flatMap((record) => {
    try { return [{ id: record.id, scene: validateScene(record.scene), prompt: storedSourcePrompt(record.prompt) }]; }
    catch { return []; }
  });
}

function openStorefrontDraft(openInitialRoute) {
  if (native || !document.documentElement.hasAttribute('data-storefront')) return;
  const brand = document.querySelector('.brand');
  brand.href = '../';
  brand.setAttribute('aria-label', 'Typescape storefront');
  byId('sourceDownload').hidden = true;
  if (!openInitialRoute) return;
  if (location.hash === '#library') {
    openLibrary('presets');
    return;
  }
  if (location.hash.startsWith('#preset=')) {
    const id = new URLSearchParams(location.hash.slice(1)).get('preset');
    const starter = STARTERS.find(({ title }) => title.normalize('NFKD').replace(/\p{M}/gu, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') === id);
    history.replaceState(history.state, '', location.pathname + location.search);
    if (!starter) { openLibrary('presets'); return; }
    const revision = state.revision;
    Promise.resolve(starter.asset ? loadArtwork(starter) : starter).then(scene => {
      if (revision !== state.revision) return;
      if (starter.wingRig === 'luna') return openStarter({ ...scene, renderMode: 'painted' }, [
        { renderMode: 'creature', title: 'Moonlit moth · Creature' }, starter.treatments[0],
      ], { revision });
      return openStarter(scene, starter.treatments, { revision });
    }).catch(error => reportError(error, `Could not open ${starter.title}.`));
    return;
  }
  if (!location.hash.startsWith('#prompt=')) return;
  const prompt = boundedPrompt(new URLSearchParams(location.hash.slice(1)).get('prompt'));
  history.replaceState(history.state, '', location.pathname + location.search);
  if (!prompt.trim()) return;
  openCreator(true);
  byId('prompt').value = prompt;
  refreshPromptSuggestions();
}

async function initializeStudio() {
  try {
    collectionStore = await openCollection(readLegacyCollection());
    await refreshSavedScenes();
  } catch {
    // Keep creation and export available even if the browser blocks storage.
    collectionStore = undefined;
    state.collection = readLegacyCollection();
    notify('Saved-scene storage is unavailable. Export scenes to keep them.', { error: true });
  }
  try { await restoreStudioDraft(); }
  catch { /* A damaged recovery record leaves the default studio available. */ }
  renderer ??= studioPreview(byId('mainCanvas'), state.scene, { interactive: true });
  if (!state.paused) renderer.start();
  updateScene(state.scene, { persist: false });
  updatePauseControl();
  renderVariants();
  updateCollectionCount();
  bindTabs();
  bindControls();
  bindSettingsAndDialogs();
  bindFileControls();
  bindNativeControls();
  bindStudioVisibility();
  bindOpenedScenePacks();
  bindAudioControls();
  bindStudioRecovery();
  // A header click made during startup takes precedence over the initial URL.
  const openInitialRoute = document.dispatchEvent(new Event('typescape-startup-navigation', { cancelable: true }));
  openStorefrontDraft(openInitialRoute);
  if (native) document.addEventListener('visibilitychange', () => {
    for (const preview of [renderer, ...variantRenderers]) {
      preview.setSuspended(document.hidden);
    }
    updatePhotoThumbnail();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing && !event.shiftKey && byId('createDialog').open && !byId('settingsDialog').open
      && (event.metaKey || event.ctrlKey || event.target === byId('prompt') && primaryPhotoPlanner())) {
      event.preventDefault();
      byId(creatorSnapshot?.artworkRetry && state.mode === 'photo' ? 'generateReference' : 'generate').click();
    }
  });
}

initializeStudio().catch((error) => {
  console.error(error);
  notify('Could not start the studio. Reload to try again.', { error: true });
});
