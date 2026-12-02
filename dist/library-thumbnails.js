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
  let requested = null;

  function pause(canvas) {
    if (requested !== canvas) return;
    requested = null;
    const card = cards.get(canvas);
    if (card?.ready) card.preview.stop?.();
  }

  function release(canvas, card) {
    pause(canvas);
    card.generation++;
    card.attempted = false;
    card.ready = false;
    card.preview?.dispose();
    card.preview = null;
    canvas.width = canvas.height = 1;
  }

  async function render(canvas, card) {
    const generation = ++card.generation;
    card.pending = true;
    card.attempted = true;
    active++;
    try {
      const scene = await card.load();
      if (card.generation === generation) {
        card.preview = paint(canvas, scene);
        const ready = await card.preview.ready;
        if (card.generation === generation && ready !== false) {
          card.ready = true;
          if (requested === canvas) card.preview.start?.();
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
      if (!card || card.visible === entry.isIntersecting) continue;
      card.visible = entry.isIntersecting;
      if (!card.visible) release(entry.target, card);
    }
    pump();
  }, { root, rootMargin: '150px 0px' });

  return {
    watch(canvas, load) {
      const card = { load, visible: !observer, pending: false, attempted: false, generation: 0, preview: null };
      canvas.width = canvas.height = 1;
      cards.set(canvas, card);
      if (observer) observer.observe(canvas);
      else pump();
    },
    play(canvas) {
      const card = cards.get(canvas);
      if (suspended || !card || requested === canvas) return;
      pause(requested);
      requested = canvas;
      if (card.visible && card.ready) card.preview.start?.();
    },
    pause,
    suspend(hidden) {
      suspended = hidden;
      if (hidden) for (const [canvas, card] of cards) release(canvas, card);
      else pump();
    },
    setOccluded(covered) {
      if (occluded === covered) return;
      occluded = covered;
      for (const card of cards.values()) card.preview?.setOccluded(covered);
      pump();
    },
    clear() {
      observer?.disconnect();
      for (const [canvas, card] of cards) release(canvas, card);
      // In-flight work still holds its slot until the read or decode settles.
      cards.clear();
    },
  };
}
