import { boundedPrompt, embeddedImage, MAX_SCENE_ART_LENGTH, storedSourcePrompt, validateScene } from './scene.js';

export const SCENE_PACK_FORMAT = 'typescape-pack';
export const SCENE_PACK_EXTENSION = '.typescape-pack';
export const MAX_SCENE_PACK_BYTES = 12_000_000;
export const MAX_PACK_SCENES = 40;
export const LIBRARY_BACKUP_EXTENSION = '.typescape-library';
const BACKUP_MAGIC = 'TYPESCAPE LIBRARY\n';
const BACKUP_PREFIX_BYTES = BACKUP_MAGIC.length + 9;
const MAX_BACKUP_HEADER_BYTES = 512_000;
const MAX_BACKUP_BYTES = MAX_PACK_SCENES * MAX_SCENE_ART_LENGTH + MAX_BACKUP_HEADER_BYTES + BACKUP_PREFIX_BYTES;

function validateCount(scenes) {
  if (!Array.isArray(scenes) || scenes.length < 1 || scenes.length > MAX_PACK_SCENES) {
    throw Error('A scene pack must contain 1 to 40 scenes.');
  }
}

function packTitle(title) {
  return (typeof title === 'string' && title.trim().slice(0, 70)) || 'Scene pack';
}

export function createScenePack(scenes, title) {
  validateCount(scenes);
  const assets = [], index = new Map();
  const remember = image => {
    if (!index.has(image)) {
      index.set(image, assets.length);
      assets.push(image);
    }
    return index.get(image);
  };
  const packed = scenes.map(value => {
    const { image, frames, ...scene } = validateScene(value);
    return image ? { ...scene, image: remember(image), frames: frames.map(remember) } : scene;
  });
  return { format: SCENE_PACK_FORMAT, version: 1, title: packTitle(title), assets, scenes: packed };
}

export function readScenePack(pack) {
  if (pack?.format !== SCENE_PACK_FORMAT || pack.version !== 1) throw Error('This scene pack version is unsupported.');
  validateCount(pack.scenes);
  if (!Array.isArray(pack.assets) || pack.assets.length > MAX_PACK_SCENES * 3 || !pack.assets.every(embeddedImage)) {
    throw Error('Scene packs use embedded PNG, JPEG or WebP artwork.');
  }
  const asset = index => {
    if (!Number.isInteger(index) || index < 0 || index >= pack.assets.length) {
      throw Error('The scene pack has a missing artwork reference.');
    }
    return pack.assets[index];
  };
  const scenes = pack.scenes.map(value => {
    if (value?.kind !== 'image') return validateScene(value);
    const { image, frames = [], ...scene } = value;
    if (!Array.isArray(frames) || frames.length > 2) throw Error('A scene can have up to two expression frames.');
    return validateScene({ ...scene, image: asset(image), frames: frames.map(asset) });
  });
  return { title: packTitle(pack.title), scenes };
}

export function createLibraryBackup(scenes, prompts = []) {
  const { assets, ...pack } = createScenePack(scenes, 'Saved Library');
  const drafts = scenes.map((_, index) => storedSourcePrompt(prompts[index]));
  const emptyPrompts = drafts.flatMap((prompt, index) => prompt === null ? [index] : []);
  const metadata = { ...pack };
  // Keep the original string array readable by existing backup importers.
  if (drafts.some(prompt => prompt !== '')) metadata.prompts = drafts.map(prompt => prompt ?? '');
  if (emptyPrompts.length) metadata.emptyPrompts = emptyPrompts;
  const header = new TextEncoder().encode(JSON.stringify({ ...metadata, assetLengths: assets.map(asset => asset.length) }));
  if (header.length > MAX_BACKUP_HEADER_BYTES) throw Error('The Library backup header is too large.');
  // Embedded data URLs are ASCII, so string lengths equal byte lengths.
  const prefix = BACKUP_MAGIC + String(header.length).padStart(8, '0') + '\n';
  return new Blob([prefix, header, ...assets], { type: 'application/octet-stream' });
}

export async function readLibraryBackup(file, isCurrent = () => true) {
  if (file.size > MAX_BACKUP_BYTES) throw Error('This Library backup is too large.');
  if (!isCurrent()) return null;
  const prefix = await file.slice(0, BACKUP_PREFIX_BYTES).text();
  const length = prefix.slice(BACKUP_MAGIC.length);
  if (!prefix.startsWith(BACKUP_MAGIC) || !/^\d{8}\n$/.test(length)) throw Error('This file is not a Typescape Library backup.');
  const headerLength = Number(length);
  let offset = BACKUP_PREFIX_BYTES + headerLength;
  if (!headerLength || headerLength > MAX_BACKUP_HEADER_BYTES || offset > file.size) {
    throw Error('This Library backup has an invalid or incomplete header.');
  }
  const header = await file.slice(BACKUP_PREFIX_BYTES, offset).arrayBuffer();
  let contents;
  try {
    contents = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(header));
  } catch {
    throw Error('This Library backup has an unreadable header.');
  }
  if (!contents || typeof contents !== 'object') throw Error('This Library backup has an invalid header.');
  const { assetLengths, prompts, emptyPrompts, ...pack } = contents;
  if (pack.format !== SCENE_PACK_FORMAT || pack.version !== 1) throw Error('This Library backup version is unsupported.');
  validateCount(pack.scenes);
  if (prompts !== undefined && (!Array.isArray(prompts) || prompts.length !== pack.scenes.length
      || !prompts.every(prompt => typeof prompt === 'string'))) {
    throw Error('The Library backup has invalid source prompts.');
  }
  if (emptyPrompts !== undefined && (!Array.isArray(emptyPrompts) || !prompts || emptyPrompts.length > prompts.length
      || !emptyPrompts.every(index => Number.isInteger(index) && prompts[index] === ''))) {
    throw Error('The Library backup has invalid blank prompt markers.');
  }
  if (!Array.isArray(assetLengths) || assetLengths.length > pack.scenes.length * 3
      || !assetLengths.every(bytes => Number.isInteger(bytes) && bytes > 0 && bytes <= MAX_SCENE_ART_LENGTH)
      || offset + assetLengths.reduce((total, bytes) => total + bytes, 0) !== file.size) {
    throw Error('This Library backup has an incomplete or invalid file length.');
  }
  // A backup can contain the full Library. Read each encoded asset
  // separately instead of parsing it as part of a large JSON string.
  const assets = [];
  for (const bytes of assetLengths) {
    if (!isCurrent()) return null;
    assets.push(await file.slice(offset, offset + bytes).text());
    offset += bytes;
  }
  if (!isCurrent()) return null;
  const restored = readScenePack({ ...pack, assets });
  if (!prompts) return restored;
  const blank = new Set(emptyPrompts);
  return { ...restored, prompts: prompts.map((prompt, index) => blank.has(index) ? null : boundedPrompt(prompt)) };
}
