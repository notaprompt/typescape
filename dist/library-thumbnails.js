// Filter work by the library's scroll viewport and discard late results from
// cards that leave it. The stored scenes are independent of preview surfaces.
export function observeThumbnails(
  root,
  paint,
  createObserver = globalThis.IntersectionObserver
    ? (callback, options) => new IntersectionObserver(callback, options)
    : null,
) {
  const cards = new Map();
  const maxConcurrent = 2;
  let suspended = false, occluded = false;
  let active = 0;
  let requested = null, playing = null, rotation, motionEnabled = true;

  function choose(advance = false) {
    clearTimeout(rotation);
    if (suspended || occluded) return;
    const visible = [...cards].filter(([, card]) => card.visible && card.ready);
    const automatic = visible.filter(([, card]) => card.automatic && card.ratio >= .35).map(([surface]) => surface);
    const explicit = visible.some(([surface]) => surface === requested) ? requested : null;
    const last = automatic.indexOf(playing);
    const next = motionEnabled ? explicit || automatic[last < 0 ? 0 : (last + Number(advance)) % automatic.length] : null;
    if (next !== playing) {
      cards.get(playing)?.preview?.stop?.();
      playing = next || null;
      cards.get(playing)?.preview?.start?.();
    }
    if (motionEnabled && !explicit && !requested && automatic.length > 1) rotation = setTimeout(() => choose(true), 3400);
  }

  function pause(canvas) {
    if (requested !== canvas) return;
    requested = null;
    choose();
  }

  function release(canvas, card) {
    if (requested === canvas) requested = null;
    if (playing === canvas) { card.preview?.stop?.(); playing = null; }
    card.generation++;
    card.attempted = false;
    card.ready = false;
    card.preview?.dispose();
    card.preview = null;
    if (canvas.tagName !== 'IMG') canvas.width = canvas.height = 1;
  }

  async function render(canvas, card) {
    const generation = ++card.generation;
    card.pending = true;
    card.attempted = true;
    active++;
    try {
      const scene = await card.load();
      if (card.generation === generation) {
        card.preview = paint(canvas, scene, card.automatic);
        const ready = await card.preview.ready;
        if (card.generation === generation && ready !== false) {
          card.ready = true;
          choose();
        }
      }
    } catch {
      // A preview failure leaves the card's Open action usable for retry.
    } finally {
      active--;
      card.pending = false;
      pump();
    }
  }

  function pump() {
    if (suspended || occluded) return;
    for (const [canvas, card] of cards) {
      if (active >= maxConcurrent) return;
      if (card.visible && !card.attempted && !card.pending) render(canvas, card);
    }
  }

  const observer = createObserver?.((entries) => {
    for (const entry of entries) {
      const card = cards.get(entry.target);
      if (!card) continue;
      card.ratio = entry.intersectionRatio ?? Number(entry.isIntersecting);
      if (card.visible === entry.isIntersecting) continue;
      card.visible = entry.isIntersecting;
      if (!card.visible) release(entry.target, card);
    }
    pump();
    choose();
  }, { root, threshold: [0, .35, .8] });

  return {
    watch(canvas, load, automatic = false) {
      const card = { load, automatic, ratio: observer ? 0 : 1, visible: !observer, pending: false, attempted: false, generation: 0, preview: null };
      if (canvas.tagName !== 'IMG') canvas.width = canvas.height = 1;
      cards.set(canvas, card);
      if (observer) observer.observe(canvas);
      else pump();
    },
    play(canvas) {
      const card = cards.get(canvas);
      if (suspended || !card || requested === canvas) return;
      requested = canvas;
      choose();
    },
    pause,
    setMotionEnabled(enabled) {
      motionEnabled = enabled;
      choose();
    },
    suspend(hidden) {
      clearTimeout(rotation);
      suspended = hidden;
      if (hidden) for (const [canvas, card] of cards) release(canvas, card);
      else pump();
    },
    setOccluded(covered) {
      if (occluded === covered) return;
      clearTimeout(rotation);
      occluded = covered;
      for (const card of cards.values()) card.preview?.setOccluded(covered);
      pump();
      choose();
    },
    clear() {
      clearTimeout(rotation);
      observer?.disconnect();
      for (const [canvas, card] of cards) release(canvas, card);
      // In-flight work still holds its slot until the read or decode settles.
      cards.clear();
    },
  };
}
