const PROMPT_LIMIT = 1500;
const motion = /\b(?:animat\w*|still|static|loop|drift|flow|breathe|breathing|rotate|spinning|growl|snarl)\b/i;
const palette = /\b(?:amber|gold\w*|orange|warm|sepia|miami|neon|pink|violet|purple|blue|ice|cold|silver|green|mint|emerald|mono|chrome|grayscale|original colo[u]?rs?)\b/i;
const texture = /\b(?:ascii|dither\w*|halftone|braille|painted|gouache|creature)\b/i;
const atmosphere = /\b(?:snow\w*|embers?|glitter\w*|sparkles?|atmosphere)\b/i;
const subject = /\b(?:friend|portrait|face|person|family|myself|dog|cat|pet)\b/i;
const backdrop = /\b(?:wood\w*|forest\w*|studio|backdrop|background|mountain\w*|beach|city|garden)\b/i;
const composition = /\b(?:composition|center\w*|crop\w*|close[- ]?up|wide[- ]?angle|close framing)\b/i;
const lighting = /\b(?:light\w*|golden hour|sunset|sunrise|moonlit|backlit|shadow\w*)\b/i;
const glitter = /\b(?:glitter\w*|sparkle\w*|shimmer\w*|crystal\w*)\b/i;
const artworkLooks = [
  {
    label: 'Midnight stipple',
    match: /\b(?:midnight stipple|pixel[ -]stipp(?:le|led|ling))\b/i,
    subject: /\b(?:armou?r(?:ed)?|knight|watchkeeper|nocturnal|silhouette)\b/i,
    example: 'An armored watchkeeper in midnight stipple',
    brief: 'Make the pixel stipple part of the finished artwork. Define the subject with sparse, sharply resolved flecks across a near-black field. Cluster marks at focal edges and let deep shadows fall away. Use electric-blue and cobalt with a restrained warm accent unless the brief specifies another palette. Avoid bloom, gradients, and uniform noise.',
  },
  {
    label: 'Celestial atlas',
    match: /\bcelestial atlas\b/i,
    subject: /\b(?:nautilus|fossil|shell|specimen|orbit\w*|constellation\w*)\b/i,
    example: 'A luminous nautilus fossil in celestial atlas style',
    brief: 'Render the subject as a luminous stippled specimen on near-black. Use crisp point detail, generous negative space, a few hairline orbital arcs that follow its form, and sparse datum dots. Use cold cyan and silver unless the brief specifies another palette. Keep a clear silhouette and avoid labels, numbers, dense star fields, and interface chrome.',
  },
  {
    label: 'Two-ink print',
    match: /\btwo[ -]ink print\b/i,
    subject: /\b(?:courtyard\w*|colonnade\w*|cypress|plaza\w*|villa\w*|risograph|engraving)\b/i,
    example: 'A sunlit cypress courtyard in two-ink print',
    brief: 'Compose the image as a two-ink print on warm paper. Use grouped halftone dots and sparse hatching to describe the light and shadows. Keep large quiet areas and distinct ink values that read at desktop distance. Use warm ochre and deep olive unless the brief specifies another palette. Carry the artwork to the edges and avoid typography, framing borders, and smooth digital gradients.',
  },
];

export const requestedArtworkLook = prompt => artworkLooks.find(look => look.match.test(prompt));

export function artworkProviderPrompt(prompt, { hasReference = false, framing = 'in a landscape frame' } = {}) {
  const request = [prompt];
  if (hasReference) request.push('Use the attached photo as the subject reference and preserve recognizable features while applying the requested changes.');
  request.push(`Compose a single desktop wallpaper ${framing}. Keep important subjects inside the center of the composition and leave room at the edges for cropping. Use clear silhouettes and separation between light and dark areas. Do not add text, logos, or watermarks.`);
  const look = requestedArtworkLook(prompt);
  if (look) request.push(look.brief);
  return `${request[0]}\n${request.slice(1).join(' ')}`;
}

function normalized(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function containsDetail(prompt, detail) {
  return ` ${normalized(prompt)} `.includes(` ${normalized(detail)} `);
}

export function appendPromptDetail(prompt, detail) {
  const before = prompt.trimEnd();
  const addition = detail.trim();
  if (!addition || containsDetail(before, addition)) return prompt;
  const sentence = !before || /[.!?]$/u.test(before);
  const separator = !before ? '' : /[,.!?;:]$/u.test(before) ? ' ' : ', ';
  const phrase = sentence ? addition : addition.replace(/^\p{Lu}(?=\p{Ll})/u, char => char.toLowerCase());
  const next = before + separator + phrase;
  return next.length <= PROMPT_LIMIT ? next : prompt;
}

export function promptSuggestions(prompt, mode) {
  if (!prompt.trim() && mode === 'scene') return ['A chrome 3D knot', 'A misty forest', 'An icy ripple'];
  if (!prompt.trim() && mode === 'artwork') return [...artworkLooks.map(look => look.example), 'A portrait in a wooded setting'];

  const suggestedLook = mode === 'artwork' && !requestedArtworkLook(prompt)
    ? artworkLooks.find(look => look.subject.test(prompt)) : undefined;
  const groups = mode === 'artwork'
    ? [
        ...(suggestedLook ? [[suggestedLook.match, suggestedLook.label]] : []),
        subject.test(prompt) ? [backdrop, 'Wooded backdrop'] : [composition, 'Wide composition'],
        [lighting, 'Soft daylight'],
        [motion, 'Slow breathing'],
        [glitter, 'Subtle glitter'],
      ]
    : mode === 'photo'
      ? [[motion, 'Slow breathing'], [texture, 'Dither texture'], [palette, 'Original colors'], [atmosphere, 'Subtle glitter']]
      : [
          [motion, 'Slow loop'],
          [palette, /\b(?:forest|wooded|trees)\b/i.test(prompt) ? 'Muted green' : 'Amber palette'],
          [/\b(?:detail|density|fine|coarse|chunky)\b/i, 'Fine detail'],
          ...(/\b(?:donut|knot|ripple|wake|ribbon|vortex|contour|field)\b/i.test(prompt)
            ? [[/\b(?:pointer|cursor|mouse|music|audio|reaction)\b/i, 'Reacts to my pointer']] : []),
        ];
  return groups.filter(([pattern, option]) => !pattern.test(prompt) && appendPromptDetail(prompt, option) !== prompt)
    .map(([, option]) => option).slice(0, 4);
}

export function parsePromptSuggestions(content, prompt) {
  if (typeof content !== 'string' || content.length > 4096) throw Error('The model did not return usable suggestions.');
  const text = content.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  const values = JSON.parse(text)?.suggestions;
  if (!Array.isArray(values)) throw Error('The model did not return usable suggestions.');
  const suggestions = [];
  for (const value of values) {
    if (typeof value !== 'string' || /[<>\p{C}]/u.test(value)) continue;
    const phrase = value.trim().replace(/\s+/gu, ' ');
    if (!normalized(phrase) || phrase.length > 80 || appendPromptDetail(prompt, phrase) === prompt) continue;
    if (suggestions.some(existing => normalized(existing) === normalized(phrase))) continue;
    suggestions.push(phrase);
    if (suggestions.length === 3) break;
  }
  return suggestions;
}
