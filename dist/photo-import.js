// Keep photo sources portable and limit their decoded bitmap size. Renderers can
// still choose a lower-resolution grid without baking that loss into the source.
const MAX_EDGE = 3200;
const MAX_PIXELS = 5_000_000;
const MAX_ENCODED_BYTES = 1_800_000;

const PHOTO_TYPES = new Map([
  ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['png', 'image/png'],
  ['webp', 'image/webp'], ['heic', 'image/heic'], ['heif', 'image/heif'],
]);
const SUPPORTED_PHOTO_TYPES = new Set(PHOTO_TYPES.values());

export function photoSourceType(file) {
  const type = file.type.toLowerCase();
  if (SUPPORTED_PHOTO_TYPES.has(type)) return type;
  if (type && type !== 'application/octet-stream') return null;
  const extension = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase();
  return PHOTO_TYPES.get(extension) ?? null;
}

export function photoDimensions(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw Error('Invalid image dimensions.');
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
  return [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale))];
}

export function closestPhotoAspect(advertised, displaySize) {
  if (!Array.isArray(advertised)) return undefined;
  const [width, height] = Array.isArray(displaySize) ? displaySize : [];
  const target = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? width / height : 16 / 10;
  let choice, distance = Infinity;
  for (const ratio of advertised) {
    if (typeof ratio !== 'string' || !/^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/.test(ratio)) continue;
    const [x, y] = ratio.split(':').map(Number);
    const value = x / y;
    if (!(value >= .1 && value <= 10)) continue;
    const error = Math.abs(Math.log(value / target));
    if (error < distance) {
      choice = ratio;
      distance = error;
    }
  }
  return choice;
}

function toBlob(canvas, type, quality) {
  return new Promise(resolve => canvas.toBlob(resolve, type, quality));
}

function hasOnlyOpaquePixels(context, width, height) {
  for (let y = 0; y < height; y += 32) {
    const { data } = context.getImageData(0, y, width, Math.min(32, height - y));
    for (let alpha = 3; alpha < data.length; alpha += 4) {
      if (data[alpha] !== 255) return false;
    }
  }
  return true;
}

export async function encodePhoto(image, sourceType, canvas = document.createElement('canvas'), byteBudget = MAX_ENCODED_BYTES) {
  let [width, height] = photoDimensions(image.naturalWidth, image.naturalHeight);
  const context = canvas.getContext('2d');
  if (!context) throw Error('Could not create a photo canvas.');
  const limit = Math.min(byteBudget, MAX_ENCODED_BYTES);
  const fits = (blob, type) => blob?.type === type && blob.size > 0 && blob.size <= limit;
  let webpAvailable = true;
  let opaque = sourceType === 'image/jpeg' ? true : undefined;
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      canvas.width = width;
      canvas.height = height;
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, 0, 0, width, height);
      if (sourceType !== 'image/jpeg') {
        const png = await toBlob(canvas, 'image/png');
        if (fits(png, 'image/png')) return png;
        if (webpAvailable) {
          const webp = await toBlob(canvas, 'image/webp', 0.92);
          if (fits(webp, 'image/webp')) return webp;
          webpAvailable = webp?.type === 'image/webp';
        }
        // Keep even a single translucent pixel detected on the first raster.
        opaque ??= hasOnlyOpaquePixels(context, width, height);
      }
      if (opaque) {
        for (const quality of [0.92, 0.82]) {
          const jpeg = await toBlob(canvas, 'image/jpeg', quality);
          if (fits(jpeg, 'image/jpeg')) return jpeg;
        }
      }
      width = Math.max(1, Math.floor(width * 0.76));
      height = Math.max(1, Math.floor(height * 0.76));
    }
    throw Error('Could not fit the photo into a portable scene.');
  } finally {
    canvas.width = canvas.height = 1;
  }
}

export function imageDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(Error('Could not read the resized photo.'));
    reader.readAsDataURL(blob);
  });
}
