import './playroom-engine.js';
import './playroom-review.js';

// The CSS player uses object-fit: contain with a centered pixel field. Apply the
// same fit in screen coordinates for passive input and in pixels for stills.
function fitField(canvas, width, height) {
  const scale = Math.min(width / canvas.width, height / canvas.height);
  const w = canvas.width * scale, h = canvas.height * scale;
  return { x: (width - w) / 2, y: (height - h) / 2, w, h };
}

function makeField(canvas, packet) {
  const study = globalThis.PlayroomReview.readStudy(packet);
  const engine = new globalThis.PlayroomEngine(canvas);
  try {
    engine.setPaused(true);
    engine.configure(study);
    const [r, g, b] = engine.ctx.getImageData(0, 0, 1, 1).data;
    return { engine, study, edge: `rgb(${r}, ${g}, ${b})` };
  } catch (error) {
    engine.dispose();
    throw error;
  }
}

export function createPlayroomWallpaper(canvas, scene) {
  const { engine, study, edge } = makeField(canvas, scene.study);
  canvas.tabIndex = -1;
  Object.assign(canvas.style, {
    backgroundColor: edge, objectFit: 'contain', objectPosition: 'center', pointerEvents: 'none',
  });
  let lastPoint;
  function position(x, y) {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return engine.clearPointer();
    const field = fitField(canvas, width, height);
    engine.setPointer((x * width - field.x) / field.w, (y * height - field.y) / field.h);
  }
  const observer = new ResizeObserver(() => {
    engine.clearPointer();
    if (lastPoint && !engine.paused) position(...lastPoint);
  });
  observer.observe(canvas);
  return {
    scene: { animation: scene.animation, speed: scene.speed === 0 ? 0 : study.pace },
    ready: true,
    get running() { return !engine.paused; },
    start() { engine.setPaused(false); },
    stop() { lastPoint = undefined; engine.setPaused(true); },
    canReact(input) { return input === 'pointer' && !engine.paused; },
    setPointer(x, y) { lastPoint = [x, y]; position(x, y); },
    confirmPointer() { engine.confirmPointer(); },
    clearPointer() { lastPoint = undefined; engine.clearPointer(); },
    dispose() { observer.disconnect(); engine.dispose(); },
  };
}

export async function playroomStillCanvas(packet, width, height) {
  const field = document.createElement('canvas');
  const { engine, edge } = makeField(field, packet);
  try {
    const output = document.createElement('canvas');
    output.width = width;
    output.height = height;
    const ctx = output.getContext('2d', { alpha: false });
    if (!ctx) throw Error('Could not draw the Playroom still.');
    const fit = fitField(field, width, height);
    ctx.fillStyle = edge;
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(field, fit.x, fit.y, fit.w, fit.h);
    return output;
  } finally {
    engine.dispose();
    field.width = field.height = 1;
  }
}
