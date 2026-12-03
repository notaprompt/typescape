export const DEFAULT_SCENE = {kind:'coast',palette:'miami',density:100,speed:0.6,glow:0.35,seed:17,subject:'knight',title:'Midnight in Miami',renderMode:'ascii',grain:.25,preserveAccent:true};
export const KINDS=['coast','forest','city','space','mountains','image','field'];
export const PALETTES=['miami','mint','amber','ice','mono','original'];
export const SCULPTURE_STYLES=['donut','knot','mobius'];
export const FIELD_STYLES=[...SCULPTURE_STYLES,'ribbon','vortex','contour','ripple','wake'];
// Horizontal position, vertical position, and zoom within a full-bleed crop.
export const CENTERED_FRAMING = Object.freeze([0.5, 0.5, 1]);
export const MAX_SCENE_ART_LENGTH = 4_000_000;
export const boundedPrompt = value => typeof value === 'string' ? value.slice(0, 1500) : '';
// Older records use an empty string for an unrecorded prompt. Null records a deliberate clear.
export const storedSourcePrompt = value => value === null ? null : boundedPrompt(value);
const number = (value, fallback, min, max) => typeof value === 'number' && Number.isFinite(value)
  ? Math.min(max, Math.max(min, value)) : fallback;
export const embeddedImage = value => typeof value === 'string' && value.length <= MAX_SCENE_ART_LENGTH
  && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value);

function validatedCreatorCredit(value) {
  if (value === undefined) return undefined;
  const controls = /[\u0000-\u001f\u007f]/u;
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.name !== 'string' ||
      !value.name.trim() || value.name.length > 80 || controls.test(value.name)) {
    throw Error('A creator credit needs a name of 1–80 characters.');
  }
  const name = value.name.trim();
  if (value.url === undefined) return { name };
  const input = value.url;
  if (typeof input === 'string' && input.length <= 2048 && !controls.test(input) && /^https?:\/\//i.test(input.trim())) {
    let url;
    try { url = new URL(input.trim()); } catch { /* Report the same invalid-link error below. */ }
    if (url?.hostname && !url.username && !url.password && url.href.length <= 2048) return { name, url: url.href };
  }
  throw Error('A creator credit link must be a complete HTTP or HTTPS URL without login details.');
}

function sameSceneValue(left, right) {
  return left === right || Array.isArray(left) && Array.isArray(right) && left.length === right.length
    && left.every((value, index) => sameSceneValue(value, right[index]));
}

export function sameScene(left, right) {
  if (!left || !right) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && (
    key === 'creatorCredit' ? left[key]?.name === right[key]?.name && left[key]?.url === right[key]?.url
      : sameSceneValue(left[key], right[key])
  ));
}

export function densityLimit(kind, renderMode) {
  if (kind === 'field' || renderMode === 'creature' || renderMode === 'dither') return 320;
  return kind === 'image' && renderMode === 'ascii' ? 240 : 140;
}

export function validateScene(value, { allowImage = true } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('This file does not contain a scene.');
  if (!KINDS.includes(value.kind)) throw Error('Unsupported scene type. Choose a Typescape scene file.');
  const creatorCredit = validatedCreatorCredit(value.creatorCredit);
  let image;
  let frames = [];
  if (value.kind === 'image') {
    if (!allowImage) throw Error('AI can plan landscapes, not image assets.');
    if (!embeddedImage(value.image)) throw Error('The scene needs a valid embedded PNG, JPEG or WebP.');
    image = value.image;
    if (value.frames !== undefined) {
      if (!Array.isArray(value.frames) || value.frames.length > 2 || !value.frames.every(embeddedImage)) {
        throw Error('Animation frames must be embedded PNG, JPEG or WebP images.');
      }
      frames = [...value.frames];
    }
    if (image.length + frames.reduce((size, frame) => size + frame.length, 0) > MAX_SCENE_ART_LENGTH) {
      throw Error('The combined scene images must be smaller than 4 MB.');
    }
  }
  const fieldStyle = FIELD_STYLES.includes(value.fieldStyle) ? value.fieldStyle : 'ribbon';
  const canDither = value.kind === 'image' || value.kind === 'field' && SCULPTURE_STYLES.includes(fieldStyle);
  const renderMode = value.renderMode === 'dither' && canDither ? 'dither' : value.renderMode === 'creature' && value.kind !== 'field' ? 'creature'
    : value.kind === 'image' && value.renderMode === 'painted' ? 'painted' : 'ascii';
  const detailMax = densityLimit(value.kind, renderMode);
  const wingRig = image && value.wingRig === 'luna' ? value.wingRig : undefined;
  const artMotion = image && ['hollow-current', 'last-service', 'argent-reach', 'herbarium', 'delay-line', 'courtyard-cat', 'atlas-spiral', 'torii-flurry', 'lantern-light', 'reef-pulse', 'sky-stair', 'card-glint', 'vinyl-reflection', 'vinyl-collar'].includes(value.artMotion)
    ? value.artMotion : undefined;
  const requestedAnimation = ['still', 'drift', 'breathe', 'growl', 'wingbeat'].includes(value.animation) ? value.animation : 'drift';
  const unsupportedMotion = requestedAnimation === 'growl' && frames.length !== 2 || requestedAnimation === 'wingbeat' && !wingRig;
  const animation = unsupportedMotion ? 'breathe' : requestedAnimation;
  const framing = image && Array.isArray(value.framing) && value.framing.length === 3 && [...value.framing].every(Number.isFinite)
    ? value.framing.map((part, i) => i === 2 ? number(part, 1, 1, 2.5) : number(part, 0.5, 0, 1))
    : CENTERED_FRAMING;
  return {
    renderMode, animation, frames,
    fieldStyle,
    interaction: ['pointer', 'music'].includes(value.interaction) ? value.interaction : 'ambient',
    charset: ['braille', 'dots'].includes(value.charset) ? value.charset : 'mixed',
    atmosphere: value.kind !== 'field' && ['snow', 'embers', 'glitter'].includes(value.atmosphere) ? value.atmosphere : 'none',
    grain: number(value.grain, .25, 0, 1),
    preserveAccent: value.preserveAccent !== false,
    eyePoints: value.kind === 'image' && Array.isArray(value.eyePoints)
      ? value.eyePoints.slice(0, 12).filter(p => Array.isArray(p) && p.length === 2 && p.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1)).map(p => [...p]) : [],
    kind: value.kind,
    palette: PALETTES.includes(value.palette) ? value.palette : 'miami',
    density: number(value.density, detailMax === 320 ? 180 : detailMax === 240 ? 120 : 100, 40, detailMax),
    speed: number(value.speed, .6, 0, 2),
    glow: number(value.glow, .35, 0, 1),
    seed: Math.floor(number(value.seed, 17, 0, 999999)),
    subject: value.subject === 'knight' ? 'knight' : 'none',
    title: typeof value.title === 'string' ? value.title.trim().slice(0, 70) || 'Untitled world' : 'Untitled world',
    ...(creatorCredit ? { creatorCredit } : {}),
    ...(image ? { image } : {}),
    ...(image && value.blackAndWhite === true ? {blackAndWhite:true} : {}),
    ...(wingRig ? { wingRig } : {}),
    ...(artMotion ? { artMotion } : {}),
    ...(image && !artMotion && !wingRig && !frames.length && ['ambient','pointer'].includes(value.vegetationWind)
      ? {vegetationWind:value.vegetationWind} : {}),
    ...(image && !artMotion && !wingRig && !frames.length && value.butterflyPass === true ? {butterflyPass:true} : {}),
    ...(framing.some((part, i) => part !== CENTERED_FRAMING[i]) ? { framing } : {}),
  };
}
function readAiRecipe(text) {
 const clean=text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
 try{return JSON.parse(clean);}catch{throw Error('The model did not return a valid scene recipe. Try again or choose another model.');}
}
function aiRecipeList(data, key) {
 if (key === 'scenes' && data?.fit === 'needs_original_art') {
  throw Error('This prompt needs original artwork or independently moving objects. Try a built-in form like Ripple, or choose a film in Library to restyle.');
 }
 const values=Array.isArray(data)?data:data?.[key];
 if(!Array.isArray(values)||values.length!==3)throw Error('The model must return exactly three scene recipes.');
 return values;
}
export function parseAiScenes(text) {
  return aiRecipeList(readAiRecipe(text), 'scenes').map(recipe => {
    const scene = validateScene({ ...recipe, creatorCredit: undefined }, { allowImage: false });
    const form = scene.kind === 'field' ? scene.fieldStyle : scene.kind;
    const label = form === 'mobius' ? 'Möbius' : form === 'knot' ? 'Trefoil'
      : form[0].toUpperCase() + form.slice(1);
    if (typeof recipe.title !== 'string' || !recipe.title.trim()) return { ...scene, title: label };
    const existingPrefix = scene.title.split(' · ', 1)[0];
    if (existingPrefix.toLowerCase() === label.toLowerCase()) return scene;
    return { ...scene, title: `${label} · ${scene.title}`.slice(0, 70).trimEnd() };
  });
}
// Only directions about moving vegetation opt a photo into the green-pixel mask.
function grassWindDirection(text) {
 const foliage = /\b(?:grass|grass blades|foliage|greenery|reeds)\b/;
 if (!foliage.test(text)) return undefined;
 if (/\b(?:no|without|disable|stop|turn off)\s+(?:the |any |more )?(?:grass |foliage )?(?:wind|breeze|gusts?|motion|movement)\b|\b(?:grass|foliage|greenery|reeds)\s+(?:(?:perfectly|completely|is|stays?|remains?)\s+)*(?:static|still|motionless)\b|\b(?:grass |foliage )?wind off\b|\b(?:do not|don.t|never)\s+(?:(?:let|make)\s+(?:the )?(?:grass|foliage|greenery|reeds)\s+)?(?:move|animate|stir|ruffle|bend|sway)\b/.test(text)) return 'off';
 const weather = /\b(?:wind|breeze|gusts?)\b/;
 const subject = /\b(?:grass(?: blades)?|foliage|greenery|reeds)\s+(?:(?:to|gently|slowly|lightly|should|can|will|is|are)\s+)*(?:mov(?:e|ing)|sway|bend|ruffl|rustl|flutter|ripple|wave|react|respond)\w*\b/;
 const command = /\b(?:move|animate|stir|sway|bend|ruffle|rustle|ripple)\s+(?:(?:only|just|the|green|tall)\s+)*(?:grass|foliage|greenery|reeds)\b/;
 if (!weather.test(text) && !subject.test(text) && !command.test(text)) return undefined;
 return /\b(?:cursor|mouse|pointer)\b/.test(text) && !/\b(?:no|without) (?:the |my |a )?(?:cursor|mouse|pointer)\b/.test(text) ? 'pointer' : 'ambient';
}
const photoClauses = text => text.toLowerCase().split(/[.,;!?\n]|\b(?:and|but)\b/);
function requestedGrassWind(clauses) {
 let mode;
 for (const clause of clauses) {
  const direction = grassWindDirection(clause);
  if (direction) mode = direction;
  else if (mode && mode !== 'off' && grassCursorClause(clause)) mode = 'pointer';
 }
 return mode;
}
function grassCursorClause(clause) {
 return /\b(?:mouse|cursor|pointer)\b/.test(clause)
  && /^(?:(?:also|let|make|with|add|enable)\s+)*(?:(?:it|them)\s+)?(?:react\w*|respond\w*|(?:cursor|mouse|pointer)[- ]gusts?)\b/.test(clause.trim());
}
function requestedButterfly(text) {
 if (!/\bbutterfl(?:y|ies)\b/.test(text)) return undefined;
 if (/\b(?:no|without|remove|disable|exclude|omit)\s+(?:(?:the|a|any|small|occasional)\s+)*butterfl(?:y|ies)\b|\bbutterfly (?:pass )?off\b/.test(text)) return false;
 if (/\bbutterfl(?:y|ies)\s+(?:(?:occasionally|sometimes|gently|slowly|that|to|should|can)\s+)*(?:pass\w*|fl(?:y|ies|ying)|flutter\w*|drift\w*|cross\w*|appear\w*)\b|\b(?:add|include|occasional)\s+(?:(?:a|an|small|occasional|single)\s+)*butterfly\b/.test(text)) return true;
}
function photoColorDirection(text) {
 const monochrome = /\b(?:black[- ](?:and|&)[- ]white|monochrome|gr[ae]yscale)\b|\b(?:remove|strip|drop)\s+(?:all\s+)?(?:original\s+)?colou?rs?\b/.test(text);
 const original = /\b(?:keep|use|match|retain|preserve|restore)\s+(?:(?:the|its|original|source|natural|photo.s)\s+)*colou?rs?\b|\b(?:original|source|natural) colou?rs?\b/.test(text) && !monochrome;
 const noOriginal = /\b(?:remove|drop|strip|without|no)\s+(?:(?:all|any|the|boosted|synthetic|original|warm|orange|ginger|source)\s+)*(?:colou?rs?|accents?|ginger|orange)\b/.test(text);
 const keepAccent = /\b(?:keep|preserve|retain)\s+(?:(?:the|its|original|warm|orange|ginger|source|fur)\s+)*(?:accents?|orange|ginger|colou?r)\b/.test(text);
 const named = text.match(/\b(original|mono|ice|mint|amber|miami)\s+(?:palette|prints?|versions?|looks?|formats?|treatments?)\b/)?.[1];
 const palette = original ? 'original' : named;
 const restoreColor = /\b(?:disable|turn off|remove|without|no) (?:the )?(?:black[- ](?:and|&)[- ]white|monochrome|gr[ae]yscale)\b/.test(text);
 const blackAndWhite = restoreColor || original ? false : monochrome ? true : undefined;
 return {palette, blackAndWhite, preserveAccent:keepAccent ? true : noOriginal ? false : undefined};
}
function asciiPhotoRange(text) {
 if (/\b(?:low detail|coarse|chunky|large (?:characters|glyphs))\b/.test(text)) return [40,80];
 const detailed = /\b(?:high detail|detailed|intricate|fine (?:detail|ascii))\b/.test(text);
 return [detailed ? 220 : 120,240];
}
function photoPrintDensity(text, mode, modelDetail, fine) {
 const explicit = text.match(/\b(?:detail|density)\s*(?:of|=|:)?\s*(\d+)/);
 if (explicit) return Number(explicit[1]);
 if (mode === 'dither' && fine) return Math.max(220,number(modelDetail,220,40,320));
 if (mode === 'ascii') {
  const [min,max] = asciiPhotoRange(text);
  return number(modelDetail,min,min,max);
 }
 return modelDetail;
}
function orderedPhotoPrints(text) {
 const prints = [];
 const pattern = /\b(?:(original|mono|ice|mint|amber|miami)\s+)?(?:(fine|soft)\s+)?(ascii|dither(?:ed)?|braille|painted|creature|halftone dots|dots|stippl(?:e|ed|ing))\b/g;
 for (const match of text.matchAll(pattern)) {
  const [,palette,quality,name] = match;
  const clause = text.slice(0,match.index);
  if (/\b(?:no|without|avoid|not)\s+(?:(?:the|any|an?)\s+)?$/.test(clause)) continue;
  const process = name.startsWith('stippl') || name === 'halftone dots' ? 'dots' : name.replace('dithered','dither');
  if (prints.some(look=>look.process===process)) continue;
  const trailing = text.slice(match.index+match[0].length).match(/^\s+(original|mono|ice|mint|amber|miami)\b/);
  prints.push({process,palette:palette??trailing?.[1],fine:quality==='fine'});
 }
 return prints;
}
// A subject in a photograph can itself be a mouse, a speaker or a band.
// Look for directions addressed to the renderer before treating these as inputs.
function photoMotionRequest(prompt, recipe) {
 const direction = prompt.toLowerCase();
 const parts = photoClauses(direction);
 const evidence = typeof recipe?.vegetationWindQuote === 'string' ? recipe.vegetationWindQuote.trim().toLowerCase() : '';
 const vegetationWind = requestedGrassWind(parts) ?? (evidence && direction.includes(evidence) ? grassWindDirection(evidence) : undefined);
 const clauses = parts.filter(clause => !grassWindDirection(clause) && requestedButterfly(clause) === undefined && !(vegetationWind && grassCursorClause(clause)));
 const mentionsInput = /\b(?:mouse|pointer|cursor|music|audio|sound|beat)s?\b/;
 const response = /\b(?:react\w*|respond\w*|follow\w*|track\w*|chase\w*|sync\w*|puls\w*|interactive|interaction|input|mode|control\w*)\b/;
 const subjectCommand = /\b(?:animate|move)\s+(?:only|just)\s+(?!(?:(?:the|this|my|entire|whole|full)\s+)*(?:image|photo(?:graph)?|picture|frame|camera|print|wallpaper|scene)\b)|\b(?:make|let|have)\s+[^,;.!?]{1,65}?\s(?:flap|blink|wag|nod|walk|run|swim|fly|dance|wave|turn its head|open its|close its)\b/;
 const negative = /\b(?:never|without|do not|don't|don’t|no need to)\s*$/;
 const positiveSubject = clauses.some(clause => {
  const match = subjectCommand.exec(clause);
  return match && !negative.test(clause.slice(0, match.index));
 });
 const interaction = clauses.some(clause => mentionsInput.test(clause) && response.test(clause)
   && ['pointer','music'].includes(requestedInteraction(clause.replace(/\b(?:beats?|sound)\b/g,'music'), 'ambient')));
 const quoted = value => typeof value === 'string' && value.trim().length >= 3 && direction.includes(value.trim().toLowerCase());
 const subjectAction = /\b(?:flap|blink|wag|nod|move|wave|walk|open|close|turn|dance|swim|jump|fly|run)\w*\b|\b\w+ing\b/;
 const subjectQuote = recipe?.subjectMotionQuote;
 const subject = positiveSubject || (quoted(subjectQuote) && subjectAction.test(subjectQuote.toLowerCase())
  && clauses.some(clause => clause.includes(subjectQuote.trim().toLowerCase())));
 const locked = /\b(?:camera|background)\s+(?:(?:perfectly|completely|absolutely|stays?|remains?|must|be|is|should)\s+)*(?:still|static|fixed|locked|stationary)\b|\b(?:locked|fixed|stationary|static)\s+(?:camera|background)\b/.test(direction);
 const noParticles = /\b(?:no|without|disable)\s+(?:any\s+)?(?:particles?|particle (?:overlay|effects?)|atmospher(?:e|ic effects?))\b|\bparticles? off\b/.test(direction);
 const explicitCamera = clauses.find(clause => /\b(?:drift|breath(?:e|ing))\b/.test(clause)
   && !/\b(?:without|no|never|not)\b/.test(clause)
   && (/\b(?:whole[- ](?:image|photo|frame)|camera|entire (?:image|photo))\b/.test(clause)
    || /^\s*(?:(?:add|use|with|also|a|an|some|slow|subtle|gentle|slight)\s+)*(?:drift|breathing)\b/.test(clause)));
 const camera = explicitCamera || (quoted(recipe?.photoMotionQuote) ? recipe.photoMotionQuote : '');
 return {subject, interaction, locked, noParticles, vegetationWind, camera: promptSettings(camera).animation};
}
function sharedPhotoPrint(prompt) {
 const direction = prompt.toLowerCase();
 // Lists and per-option instructions belong to the model's three separate recipes.
 if (/\b(?:first|second|third|one of|another|other (?:two|looks?|prints?)|vary|different)\b/.test(direction)) return {};
 const prints = direction.match(/\b(?:ascii|dither(?:ed)?|braille|painted|creature|halftone dots)\b/g) ?? [];
 if (new Set(prints).size !== 1 || /\b(?:no|without|avoid|not)\s+(?:an?\s+)?(?:ascii|dither(?:ed)?|braille|painted|creature|halftone dots)\b/.test(direction)) return {};
 if (prints[0] === 'creature' && !/\bcreature (?:print|mode|look|treatment)\b/.test(direction)) return {};
 const process = prints[0].replace('dithered','dither').replace('halftone dots','dots');
 const palettes = new Set(Array.from(direction.matchAll(/\b(original|mono|ice|mint|amber|miami)\s+(?:ascii|dither(?:ed)?|braille|painted|creature|halftone dots)\b/g), match=>match[1]));
 const palette = palettes.size === 1 ? [...palettes][0] : undefined;
 return {process, palette};
}
export function parseAiPhotoPlan(text, photo, sourceScene, prompt = '') {
 if (!embeddedImage(photo?.data)) throw Error('Choose a photo before planning treatments.');
 const data = readAiRecipe(text);
 const source = sourceScene?.kind === 'image' && sourceScene.image === photo.data ? sourceScene : undefined;
 const authoredMotion = source?.artMotion || source?.wingRig || source?.frames?.length === 2;
 const motion = photoMotionRequest(prompt, data);
 const shared = sharedPhotoPrint(prompt);
 const direction = prompt.toLowerCase();
 const prints = orderedPhotoPrints(direction);
 const colors = photoColorDirection(direction);
 const butterflyPass = requestedButterfly(direction) ?? source?.butterflyPass;
 const vegetationWind = motion.vegetationWind ?? source?.vegetationWind;
 const lockCamera = motion.locked || butterflyPass || (vegetationWind && vegetationWind !== 'off')
  || ((motion.subject || motion.interaction) && !['drift','breathe'].includes(motion.camera));
 const requestedAtmosphere = motion.noParticles ? 'none' : lockCamera ? promptSettings(prompt).atmosphere ?? 'none' : undefined;
 const directions = [];
 if (motion.subject) directions.push(authoredMotion ? 'These looks preserve the source’s existing subject motion.' : 'Subject animation needs two more poses in Edit source → Expression photos.');
 if (motion.interaction) directions.push('For interaction, open Library → Ripple and choose Pointer or Music.');
 const motionNotice = directions.length ? `Photo looks applied. ${directions.join(' ')}` : '';
 const scenes = aiRecipeList(data,'treatments').map((treatment,index) => {
  const returned = treatment?.printProcess ?? treatment?.renderMode;
  if (!['ascii','dither','painted','braille','dots','creature'].includes(returned)) throw Error('The model returned an unsupported photo treatment.');
  const wanted = prints.length > 1 ? prints[index] : prints[0];
  const named = prints.length > 1 || wanted?.process === 'dots';
  const process = (named ? wanted?.process : shared.process) ?? treatment?.printProcess;
  const dotPrint = process === 'braille' || process === 'dots';
  const renderMode = dotPrint ? 'creature' : process ?? treatment?.renderMode;
  if (!['painted','ascii','dither','creature'].includes(renderMode)) {
   throw Error('The model returned an unsupported photo treatment.');
  }
  // Earlier recipe responses carry the renderer's mode and character set separately.
  const charset = dotPrint ? process : process === undefined ? treatment.charset : 'mixed';
  const {title, palette, density, animation, speed, glow, grain, atmosphere} = treatment;
  const label = prints.length > 1 ? photoTitle(photo.name,photoTreatmentName(renderMode,charset)) : motionNotice ? photo.name || 'Photo' : title;
  return validateScene({kind:'image', image:photo.data, creatorCredit:source?.creatorCredit ?? photo.creatorCredit, title:label, renderMode,
   palette:wanted?.palette ?? colors.palette ?? shared.palette ?? (colors.blackAndWhite ? source?.palette ?? 'original' : palette),
   blackAndWhite:colors.blackAndWhite??source?.blackAndWhite, density:photoPrintDensity(direction,renderMode,density,wanted?.fine), charset,
   artMotion:source?.artMotion, wingRig:source?.wingRig, frames:source?.frames, eyePoints:source?.eyePoints, framing:source?.framing, vegetationWind, butterflyPass,
   animation:authoredMotion ? source.animation : lockCamera ? 'still' : motion.camera ?? animation,
   speed:authoredMotion ? source.speed : lockCamera ? 0 : speed,
   glow, grain, atmosphere:requestedAtmosphere ?? atmosphere, subject:'none', interaction:source?.interaction ?? 'ambient', preserveAccent:colors.preserveAccent ?? source?.preserveAccent ?? true});
 });
 const names = scenes.map(scene => scene.title.toLowerCase());
 const reserved = new Set(names);
 const namedScenes = scenes.map((scene, index) => {
  const name = names[index];
  if (names.indexOf(name) === names.lastIndexOf(name)) return scene;
  const treatment = photoDisplayTreatment(scene);
  let title = photoTitle(scene.title, treatment);
  for (let number = 2; reserved.has(title.toLowerCase()); number++) {
   title = photoTitle(scene.title, treatment, ` ${number}`);
  }
  reserved.add(title.toLowerCase());
  return { ...scene, title };
 });
 return {scenes:namedScenes, motionNotice};
}
export function parseAiPhotoTreatments(text, photo, sourceScene) {
 return parseAiPhotoPlan(text, photo, sourceScene).scenes;
}
function requestedInteraction(prompt, current) {
  const mentions = /\b(mouse|pointer|cursor|music|audio|beat[- ]react\w*|sound[- ]react\w*)\b|\b(?:react(?:ion)? off|non[- ]reactive|no react(?:ion|ions|ivity)?\b(?!\s+to\b))/g;
  const negativePrefix = /\b(?:no|not|without|disable|ignore|stop|turn off|switch off|don['’]t|do not)\s+(?:(?:react(?:ing|ion)?|respond(?:ing)?|listen(?:ing)?)\s+to\s+|(?:follow(?:ing)?|track(?:ing)?|us(?:e|ing))\s+)?(?:(?:my|the|any|a)\s+)?$/;
  const negativeSuffix = /^\s+(?:(?:reaction|response|input|reactivity)\s+)?(?:off|disabled)\b/;
  let interaction, previousEnd = 0, previousNegative = false;
  for (const mention of prompt.matchAll(mentions)) {
    const between = prompt.slice(previousEnd, mention.index);
    previousEnd = mention.index + mention[0].length;
    if (!mention[1]) {
      interaction = 'ambient';
      previousNegative = false;
      continue;
    }
    const mode = ['mouse', 'pointer', 'cursor'].includes(mention[1]) ? 'pointer' : 'music';
    const negated = negativePrefix.test(between) || negativeSuffix.test(prompt.slice(previousEnd))
      || (previousNegative && /^\s+(?:or|nor)\s+(?:(?:my|the)\s+)?$/.test(between));
    // Disabling a source leaves an independently selected source in place.
    if (!negated) interaction = mode;
    else if ((interaction ?? current) === mode) interaction = 'ambient';
    previousNegative = negated;
  }
  return interaction;
}

// A small, predictable prompt vocabulary composes renderer capabilities. It never
// guesses image contents or executes provider code; AI and local paths share validation.
export function promptSettings(prompt, base = DEFAULT_SCENE) {
 const p = String(prompt).toLowerCase();
 const settings = {};
 const wind = requestedGrassWind(photoClauses(p));
 if (wind) settings.vegetationWind = wind;
 const butterfly = requestedButterfly(p);
 if (butterfly !== undefined) settings.butterflyPass = butterfly;
 if (/amber|gold|orange|warm|sepia/.test(p)) settings.palette='amber';
 if (/miami|neon|pink|purple|violet/.test(p)) settings.palette='miami';
 if (/blue|\bice|cold|silver/.test(p)) settings.palette='ice';
 if (/green|emerald|mint/.test(p)) settings.palette='mint';
 if (/mono|black and white|black[- ]and[- ]white|grayscale|chrome/.test(p)) settings.palette='mono';
 if (/original (?:color|colour|palette)|natural colou?r/.test(p)) settings.palette='original';
 const detail=p.match(/(?:detail|density)\s*(?:of|=|:)?\s*(\d+)/);
 if (detail) settings.density=Number(detail[1]);
 else if (/high detail|detailed|intricate|fine detail/.test(p)) settings.density=260;
 else if (/low detail|coarse|chunky|large characters/.test(p)) settings.density=80;
 const speed=p.match(/speed\s*(?:of|=|:)?\s*(\d+(?:\.\d+)?)/) || p.match(/(\d+(?:\.\d+)?)\s*[x×](?=\s|$|[,;.])/);
 if(speed) settings.speed=Number(speed[1]);
 else if(/slow|gentle|quiet/.test(p)) settings.speed=.35;
 else if(/fast|rapid/.test(p)) settings.speed=1.4;
 if(/\bstill\b|\bstatic\b|freeze|no animation/.test(p)) settings.animation='still';
 else if(base.wingRig==='luna'&&/\b(?:wingbeat|flap(?:ping)?|flutter)\b/.test(p)) settings.animation='wingbeat';
 else if(/growl|snarl/.test(p)) settings.animation='growl';
 else if(/breathe|breathing/.test(p)) settings.animation='breathe';
 else if(/loop|rotat(?:e|ing|ion)|spinning|drift|flow/.test(p)) settings.animation='drift';
 const dots=/\b(?:halftone dots|pointillist dots|dot matrix)\b/.test(p);
 if(dots){settings.renderMode='creature';settings.charset='dots';}
 else if(/dither|halftone/.test(p)) settings.renderMode='dither';
 else if(/\bascii\b/.test(p)) settings.renderMode='ascii';
 else if(/creature|braille/.test(p)) settings.renderMode='creature';
 else if(/painted|gouache|original image/.test(p)) settings.renderMode='painted';
 if(/braille/.test(p)) settings.charset='braille';
 if(/mixed (?:characters|glyphs)/.test(p)) settings.charset='mixed';
 if(/no atmosphere|atmosphere off|no (?:snow|embers)|\b(?:(?:no|without) (?:glitter|sparkles?)|glitter off)\b/.test(p)) settings.atmosphere='none';
 else if(/snow/.test(p)) settings.atmosphere='snow';
 else if(/embers/.test(p)) settings.atmosphere='embers';
 else if(/\b(?:glitter\w*|sparkles?)\b/.test(p)) settings.atmosphere='glitter';
 const grain=p.match(/grain\s*(?:=|:)?\s*(\d+(?:\.\d+)?)\s*(%)?/);
 if(grain) settings.grain=Number(grain[1])/(grain[2]?100:1);
 if(/no glow|glow off/.test(p)) settings.glow=0;
 else if(/\bglow\b/.test(p)) settings.glow=.35;
 const interaction=requestedInteraction(p,base.interaction);
 if(interaction!==undefined)settings.interaction=interaction;
 return settings;
}

export function scenePrompt(scene){
 const sculpture=scene.kind==='field'&&SCULPTURE_STYLES.includes(scene.fieldStyle);
 const form=scene.kind==='image'?'':scene.kind==='field'?`${sculpture?'3D ':''}${scene.fieldStyle}`:scene.kind;
 const motion=scene.animation==='still'?'still':sculpture?'loop':scene.kind==='field'?'flow':scene.animation;
 const parts=[form,scene.renderMode==='ascii'?'ASCII':scene.renderMode,`${scene.palette} palette`,motion,`speed ${scene.speed}`,`detail ${scene.density}`];
 if(scene.renderMode==='creature'&&scene.charset==='braille')parts.push('braille');
 if(scene.renderMode==='creature'&&scene.charset==='dots')parts.push('halftone dots');
 if(scene.renderMode==='painted')parts.push(`grain ${Math.round(scene.grain*100)}%`);
 if(scene.atmosphere&&scene.atmosphere!=='none')parts.push(scene.atmosphere);
 if(scene.kind==='field')parts.push(scene.interaction==='ambient'?'reaction off':scene.interaction);
 if(scene.subject==='knight'&&scene.kind!=='image'&&scene.kind!=='field')parts.push('knight');
 if(scene.renderMode!=='dither')parts.push(scene.glow?'glow':'glow off');
 return parts.filter(Boolean).join(', ');
}

function localSceneForm(prompt){
 const p=prompt.toLowerCase();
 const sculpture=/3[- ]?d|donut|doughnut|torus|tor[iu]s|trefoil|knot|m[oö]bius|sculpture/.test(p);
 const abstract=sculpture||/abstract|silk|ribbon|fold|undertow|vortex|black.?hole|event horizon|contour|strata|topograph|liquid|field|ripple|wake|water|\brain\b|pond|fluid/.test(p);
 if(abstract){
  const fieldStyle=sculpture?(/trefoil|knot/.test(p)?'knot':/m[oö]bius|twist/.test(p)?'mobius':'donut'):/wake|fluid|current|trail/.test(p)?'wake':/ripple|water|\brain\b|pond/.test(p)?'ripple':/vortex|black.?hole|event horizon|orbit/.test(p)?'vortex':/contour|strata|topograph/.test(p)?'contour':'ribbon';
  return {kind:'field',fieldStyle};
 }
 if(/forest|tree|firefl|wood|jungle/.test(p))return {kind:'forest'};
 if(/space|planet|cosmic|galaxy|orbit|saturn/.test(p))return {kind:'space'};
 if(/city|urban|tokyo|building|cyber/.test(p))return {kind:'city'};
 if(/mountain|ridge|alpine|peak/.test(p))return {kind:'mountains'};
 if(/\b(?:coast(?:al)?|shore|ocean|beach)\b/.test(p))return {kind:'coast'};
 return {};
}

const localTitles = {
  donut: ['Donut', 'Night ring', 'Chrome orbit'], knot: ['Trefoil', 'Over / under', 'Endless knot'],
  mobius: ['Möbius', 'Half twist', 'One surface'], ribbon: ['Undertow', 'Silk tide', 'Afterimage'],
  vortex: ['Event horizon', 'Tidal lock', 'Red shift'], contour: ['Strata', 'Fault line', 'Contours'],
  ripple: ['Ripple', 'Silver rain', 'Stillwater'], wake: ['Wake', 'Undercurrent', 'Slipstream'],
  coast: ['Midnight in Miami', 'The quiet coast', 'Somewhere after dark'],
  forest: ['Where fireflies go', 'Into the evergreens', 'A quieter clearing'],
  city: ['Neon after hours', 'Windows at midnight', 'The city exhales'],
  mountains: ['Beyond the blue', 'The moon stays a while', 'Quiet on the ridge'],
  space: ['A small orbit', 'Far from everything', 'Somewhere, Saturn'],
};

export function titleForFormChange(previous, next) {
  const before = previous.kind === 'field' ? previous.fieldStyle : previous.kind;
  const after = next.kind === 'field' ? next.fieldStyle : next.kind;
  if (before === after) return previous.title;
  const index = localTitles[before]?.indexOf(previous.title) ?? -1;
  return localTitles[after]?.[index] ?? previous.title;
}

export function localScenes(prompt,base=DEFAULT_SCENE){
 const defaults={...base,creatorCredit:undefined};
 const p=prompt.toLowerCase();
 const {kind='coast',fieldStyle:style}=localSceneForm(p);
 const settings=withMotionSpeed(base,promptSettings(prompt,base));
 if(kind==='field'){
  const sculpture=SCULPTURE_STYLES.includes(style);
  const palettes=sculpture?['mono','miami','amber']:['original','amber','ice'];
  const seed=Math.floor(Math.random()*90000);
  return [0,1,2].map(i=>validateScene({...defaults,kind:'field',fieldStyle:style,interaction:'ambient',palette:palettes[i],density:sculpture&&style==='donut'?180:220,speed:base.speed??.6,renderMode:'ascii',animation:'drift',atmosphere:'none',seed:seed+i*53,subject:'none',title:localTitles[style][i],...settings}));
 }
 const palette={forest:'mint',space:'ice',city:'miami',mountains:'ice'}[kind]??base.palette;
 const seed=Math.floor(Math.random()*90000);
 return [0,1,2].map((i)=>validateScene({...defaults,kind,palette:i===1?(palette==='miami'?'ice':palette):palette,renderMode:'ascii',animation:'drift',interaction:'ambient',seed:seed+i*53,title:localTitles[kind][i],subject:/knight|zelda|sword|hero/.test(p)?'knight':'none',...settings,interaction:'ambient'}));
}

export function photoTreatmentName(mode,charset){
 if(mode==='creature'&&charset==='braille')return 'Braille';
 if(mode==='creature'&&charset==='dots')return 'Dots';
 return mode==='ascii'?'ASCII':mode[0].toUpperCase()+mode.slice(1);
}

function photoTitle(name, treatment, number = '') {
 const suffix = ` · ${treatment}${number}`;
 const stem = typeof name === 'string' && name.trim() ? name.trim() : 'Photo';
 return `${stem.slice(0, 70 - suffix.length).trimEnd()}${suffix}`;
}

export function photoDisplayTreatment(scene) {
 if (scene.renderMode === 'painted' && scene.palette === 'original' && scene.grain === 0 && scene.glow === 0) return 'Original';
 return photoTreatmentName(scene.renderMode, scene.charset);
}

function workbenchPrintName(scene) {
 if (scene.renderMode === 'creature' && scene.charset === 'braille' && scene.palette === 'ice') return 'Ice Braille';
 if (scene.renderMode === 'dither' && scene.palette === 'amber') return 'Amber print';
}

function titledPhotoTreatment(scene) {
 if (scene.kind !== 'image') return;
 const parts = /^(.*) · (Original|Painted|ASCII|Creature|Braille|Dots|Dither|Ice Braille|Amber print)( [1-3])?$/u.exec(scene.title);
 if (!parts) return;
 const rendered = photoTreatmentName(scene.renderMode, scene.charset);
 if (parts[2] === rendered || (parts[2] === 'Original' && rendered === 'Painted')) return parts;
 if (!parts[3] && parts[2] === workbenchPrintName(scene)) return parts;
}

export function photoVariantCaption(scene) {
 const parts = titledPhotoTreatment(scene);
 return parts ? parts[2] + (parts[3] || '') : scene.title;
}

export function updatedPhotoTreatmentTitle(previous, next) {
 if (previous.image !== next.image) return next.title;
 const parts = titledPhotoTreatment(previous);
 if (!parts) return next.title;
 if (parts[2] === workbenchPrintName(previous)) {
  return photoTitle(parts[1], workbenchPrintName(next) || photoDisplayTreatment(next));
 }
 if (parts[2] === photoTreatmentName(next.renderMode, next.charset)) return next.title;
 return photoTitle(parts[1], photoDisplayTreatment(next), parts[3]);
}

export function withMotionSpeed(scene, changes, requestedSpeed = changes.speed) {
 if (scene.speed !== 0 || changes.speed !== undefined || !changes.animation || changes.animation === 'still') return changes;
 return { ...changes, speed: requestedSpeed ?? DEFAULT_SCENE.speed };
}

function changedPromptSettings(prompt,previousPrompt,scene,settingsFor){
 const before=previousPrompt.trim(),after=prompt.trim();
 const suffix=after.startsWith(before)?after.slice(before.length):'';
 // Later sentences can revise a treatment. Keep decimal speeds and grain values intact.
 const settingsInOrder=text=>Object.assign({},...text.split(/[.!?]+(?:\s+|$)/).map(settingsFor));
 if(/^(?:[,;\s]|[.!?](?=\s|$))/.test(suffix))return withMotionSpeed(scene,settingsInOrder(suffix));
 const beforeSettings=settingsInOrder(before), afterSettings=settingsInOrder(after);
 const changes=Object.fromEntries(Object.entries(afterSettings).filter(([key,value])=>value!==beforeSettings[key]));
 // An explicit speed in a rewritten recipe still applies when only its motion name changed.
 return withMotionSpeed(scene,changes,afterSettings.speed);
}

export function editLocalScene(prompt,previousPrompt,scene){
 const edits=changedPromptSettings(prompt,previousPrompt,scene,value=>{
  const form=localSceneForm(value);
  const settings=promptSettings(value,scene);
  if(/\b(?:no|without) (?:a )?knight\b/i.test(value))settings.subject='none';
  else if(/\b(?:knight|zelda|sword|hero)\b/i.test(value))settings.subject='knight';
  return {...form,...settings};
 });
 const updated={...scene,...edits};
 updated.title=titleForFormChange(scene,updated);
 if(updated.kind!=='field'&&(edits.kind||edits.interaction))updated.interaction='ambient';
 if(edits.kind==='field')updated.subject='none';
 return validateScene(updated);
}

export function editPhotoScene(prompt,previousPrompt,photo,scene){
 const edits=changedPromptSettings(prompt,previousPrompt,scene,value=>{
  const settings=promptSettings(value,scene);
  const text=value.toLowerCase(),colors=photoColorDirection(text),looks=orderedPhotoPrints(text);
  if(colors.palette)settings.palette=colors.palette;
  if(colors.preserveAccent!==undefined)settings.preserveAccent=colors.preserveAccent;
  if(colors.blackAndWhite!==undefined)settings.blackAndWhite=colors.blackAndWhite;
  if(looks.length===1&&looks[0].process==='dots')Object.assign(settings,{renderMode:'creature',charset:'dots'});
  return settings;
 });
 const sameSource=scene.image===photo.data;
 const frames=photo.frames?.filter(Boolean)??(sameSource?scene.frames:[])??[];
 const startingSequence=frames.length===2&&(!sameSource||scene.frames?.length!==2);
 const edited=validateScene({
  ...scene,...(startingSequence?withMotionSpeed(scene,{animation:'growl',...edits}):edits),
  image:photo.data,
  title:sameSource?scene.title:photoTitle(photo.name,photoTreatmentName(edits.renderMode??scene.renderMode,edits.charset??scene.charset)),
  frames,
  eyePoints:sameSource?scene.eyePoints:[],
  creatorCredit:sameSource?scene.creatorCredit:undefined,
  wingRig:sameSource?scene.wingRig:undefined,
  artMotion:sameSource?scene.artMotion:undefined,
  vegetationWind:edits.vegetationWind??(sameSource?scene.vegetationWind:undefined),
  butterflyPass:edits.butterflyPass??(sameSource?scene.butterflyPass:undefined),
  framing:sameSource?scene.framing:undefined,
  interaction:scene.interaction,
 });
 if(sameSource)edited.title=updatedPhotoTreatmentTitle(scene,edited);
 return edited;
}

export function localPhotoScenes(prompt,photo,base=DEFAULT_SCENE){
 const settings=withMotionSpeed(base,promptSettings(prompt,base));
 const direction=prompt.toLowerCase(), prints=orderedPhotoPrints(direction), colors=photoColorDirection(direction);
 const sameSource=base.kind==='image'&&base.image===photo.data;
 const frames=photo.frames?.filter(Boolean)??(sameSource?base.frames:[])??[];
 const modes=settings.renderMode?[settings.renderMode,settings.renderMode,settings.renderMode]:['ascii','creature','dither'];
 const palettes=settings.palette?[settings.palette,settings.palette,settings.palette]:settings.renderMode?['original','mono','amber']:['original','original','mono'];
 // Keep the requested settings in the first result. If treatment and palette are
 // fixed, sample real rendering parameters so the other results are useful too.
 const alternatives=(anchor,min,max,step)=>[...new Set([anchor,anchor-step,anchor+step,anchor-step*2,anchor+step*2,min,max].map(value=>Math.max(min,Math.min(max,value))))];
 return modes.map((fallbackMode,index)=>{
  const wanted = prints.length>1 ? prints[index] : prints[0];
  const process = wanted?.process;
  const printedCharset = process==='braille' || process==='dots' ? process : undefined;
  const renderMode = printedCharset ? 'creature' : process ?? fallbackMode;
  const numericDetail = /\b(?:detail|density)\s*(?:of|=|:)?\s*\d+/.test(direction);
  const [min,max] = renderMode==='ascii' && !numericDetail ? asciiPhotoRange(direction) : [40,densityLimit('image',renderMode)];
  const detail = number(settings.density,renderMode==='ascii'?min:220,min,max);
  const step = Math.min(Math.max(20,Math.round(detail*.28)),Math.floor((max-min)/2));
  const density = settings.renderMode ? alternatives(detail,min,max,step)[index] : detail;
  const grain=number(settings.grain,number(base.grain,.25,0,1),0,1);
  return validateScene({
   ...base,kind:'image',image:photo.data,frames,eyePoints:sameSource?base.eyePoints:[],
   creatorCredit:sameSource?base.creatorCredit:undefined,
   wingRig:sameSource?base.wingRig:undefined,
   artMotion:sameSource?base.artMotion:undefined,
   vegetationWind:sameSource?base.vegetationWind:undefined,
   butterflyPass:sameSource?base.butterflyPass:undefined,
   framing:sameSource?base.framing:undefined,
   animation:frames.length===2?'growl':'breathe',atmosphere:'none',interaction:'ambient',speed:base.speed??.6,
   title:photoTitle(photo.name,photoTreatmentName(renderMode,printedCharset??settings.charset??base.charset),settings.renderMode&&prints.length<2?' '+(index+1):''),
   seed:17+index*23,...settings,renderMode,charset:printedCharset??(prints.length>1?'mixed':settings.charset??base.charset),
   palette:wanted?.palette??colors.palette??(colors.blackAndWhite?(sameSource?base.palette:'original'):palettes[index]),
   blackAndWhite:colors.blackAndWhite??(sameSource?base.blackAndWhite:undefined),preserveAccent:colors.preserveAccent??base.preserveAccent,
   density:prints.length>1?photoPrintDensity(direction,renderMode,density,wanted?.fine):wanted?.fine&&renderMode==='dither'?Math.max(220,density):density,
   grain:renderMode==='painted'?alternatives(grain,0,1,.25)[index]:grain,
   interaction:'ambient',
  });
 });
}

export function generatedArtworkScenes(prompt, photo) {
  const {
    animation = 'breathe', speed = DEFAULT_SCENE.speed, atmosphere = 'none',
    renderMode, charset, density,
  } = promptSettings(prompt);
  // The prompt's subject, colors and texture are already part of the generated image.
  const base = {
    kind: 'image', image: photo.data, palette: 'original', subject: 'none',
    animation, speed, atmosphere, grain: 0, glow: 0,
  };
  const glyphs = renderMode === 'ascii'
    ? { renderMode: 'ascii', charset, density: density ?? 120 }
    : { renderMode: 'creature', charset: charset === 'dots' ? 'dots' : 'braille', density: density ?? 220 };
  const glyphName = photoTreatmentName(glyphs.renderMode, glyphs.charset);
  return [
    { renderMode: 'painted', title: `${photo.name} · Original` },
    { ...glyphs, title: `${photo.name} · ${glyphName}` },
    { renderMode: 'dither', density: density ?? 240, title: `${photo.name} · Dither` },
  ].map(treatment => validateScene({ ...base, ...treatment }));
}
