import { boundedPrompt, CENTERED_FRAMING, MAX_SCENE_ART_LENGTH, storedSourcePrompt, validateScene } from './scene.js';
import { createScenePack, readScenePack } from './scene-pack.js';

const MAX_VARIATIONS = 3;
export const MAX_ARTWORK_OPTIONS = 3;

// Keep only editable settings and their display name. A reset never restores old artwork or a source prompt.
export function treatmentSettings(scene) {
  const { title, fieldStyle, renderMode, palette, charset, density, animation, speed, glow, grain,
    atmosphere, interaction, vegetationWind = 'off', butterflyPass = false, blackAndWhite = false, framing = CENTERED_FRAMING } = scene;
  return { title, fieldStyle, renderMode, palette, charset, density, animation, speed, glow, grain,
    atmosphere, interaction, vegetationWind, butterflyPass, blackAndWhite, framing,
    ...(typeof scene.preserveAccent === 'boolean' ? {preserveAccent:scene.preserveAccent} : {}) };
}

function packDraft({ variants, selected, prompts = [], savedVersions = [], treatmentDefaults }) {
  const scenes = [...variants];
  const links = variants.map((_, index) => {
    const saved = savedVersions[index];
    return saved ? { id: saved.id, index: scenes.push(saved.scene) - 1, prompt: storedSourcePrompt(saved.prompt) } : null;
  });
  return {
    pack: createScenePack(scenes, 'Studio draft'),
    variantCount: variants.length,
    selected,
    links,
    prompts: variants.map((_, index) => storedSourcePrompt(prompts[index])),
    ...(treatmentDefaults && { treatmentDefaults: treatmentDefaults.map(treatmentSettings) }),
  };
}

export function createStudioDraft({ paused, comparison, ...active }) {
  const draft = { version: 1, paused, ...packDraft(active) };
  if (comparison) {
    // Persist the wallpaper outputs and the generation prompt, leaving the original attachment in memory.
    const { selected, options } = comparison;
    draft.comparison = {
      selected,
      options: options.map((option, index) => ({
        prompt: boundedPrompt(option.prompt), usesReference: option.usesReference === true,
        ...(index === selected ? {} : { draft: packDraft(option) }),
      })),
    };
  }
  return draft;
}

function unpackDraft(draft) {
  const { pack, variantCount, selected, links, prompts } = draft || {};
  if (!Number.isInteger(variantCount) || variantCount < 1 || variantCount > MAX_VARIATIONS
      || !Number.isInteger(selected) || selected < 0 || selected >= variantCount
      || !Array.isArray(pack?.scenes) || pack.scenes.length < variantCount || pack.scenes.length > variantCount * 2
      || !Array.isArray(pack.assets) || pack.assets.length > pack.scenes.length * 3
      || pack.assets.reduce((bytes, image) => bytes + (typeof image === 'string' ? image.length : Infinity), 0)
         > pack.scenes.length * MAX_SCENE_ART_LENGTH
      || !Array.isArray(links) || links.length !== variantCount
      || !Array.isArray(prompts) || prompts.length !== variantCount) {
    throw Error('The studio draft is invalid.');
  }
  const { scenes } = readScenePack(pack);
  const savedVersions = links.map(link => {
    if (link === null) return undefined;
    if (typeof link?.id !== 'string' || !Number.isInteger(link.index)
        || link.index < variantCount || link.index >= scenes.length) {
      throw Error('The studio draft has an invalid saved version link.');
    }
    return { id: link.id, scene: scenes[link.index], prompt: storedSourcePrompt(link.prompt) };
  });
  const variants = scenes.slice(0, variantCount);
  const treatmentDefaults = variants.map((scene, index) => {
    const stored = draft.treatmentDefaults?.[index];
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
      return treatmentSettings(validateScene({ ...scene, ...treatmentSettings(stored) }));
    }
    // Older drafts only have a baseline for a variation linked to a saved scene.
    const saved = savedVersions[index]?.scene;
    return treatmentSettings(saved && saved.kind === scene.kind && saved.image === scene.image ? saved : scene);
  });
  return { variants, selected, savedVersions, treatmentDefaults, prompts: prompts.map(storedSourcePrompt) };
}

function unpackComparison(comparison, active) {
  const { selected, options } = comparison;
  if (!Array.isArray(options) || !options.length || options.length > MAX_ARTWORK_OPTIONS
      || !Number.isInteger(selected) || selected < 0 || selected >= options.length) {
    throw Error('The generated comparison is invalid.');
  }
  return { selected, options: options.map((option, index) => {
    const { prompt, usesReference, draft } = option;
    const edit = index === selected ? active : unpackDraft(draft);
    if (typeof usesReference !== 'boolean' || typeof prompt !== 'string' || edit.variants.some(scene => scene.kind !== 'image')) {
      throw Error('The generated image option is invalid.');
    }
    return { ...edit, prompt: boundedPrompt(prompt), usesReference };
  }) };
}

export function readStudioDraft(draft) {
  if (draft?.version !== 1 || typeof draft.paused !== 'boolean') throw Error('The studio draft is invalid.');
  const active = unpackDraft(draft);
  let comparison;
  if (draft.comparison) {
    try { comparison = unpackComparison(draft.comparison, active); }
    catch { /* Keep the active edit available if an alternate is damaged. */ }
  }
  return { ...active, paused: draft.paused, comparison };
}
