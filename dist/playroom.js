(() => {
  'use strict';
  const defaults = {
    football: { title: 'Sunday league', ink: '#f2ca66' },
    ink: { title: 'Wet ink', ink: '#ec936b' },
    rally: { title: 'After-hours rally', ink: '#abda90' },
  };
  const instructions = {
    football: 'Sweep the tip of your pointer through the ball. Clip its edge for an angled shot. With a keyboard, focus the field, guide the tip to the ball with the arrow keys, then press Space.',
    ink: 'Move across the sheet or drag a finger to draw. The marks stay until you clear the sheet. Focus the field and hold Space with the arrow keys to draw.',
    rally: 'Move up or down to return the ball with the left paddle. On a keyboard, focus the court and use ↑ and ↓.',
  };
  const storage = 'typescape-playroom-draft-v1';
  const protocol = () => globalThis.PlayroomReview;

  function readDraft() {
    try { return JSON.parse(localStorage.getItem(storage) || 'null'); }
    catch { return null; }
  }

  function studyForMode(mode, drafts) {
    if (!Object.hasOwn(defaults, mode)) throw Error('Unknown Playroom wallpaper.');
    return drafts.get(mode) || { ...defaults[mode], mode, pace: 1 };
  }

  function storedStudies(saved) {
    const drafts = new Map();
    for (const value of Array.isArray(saved?.drafts) ? saved.drafts.slice(0, 3) : []) {
      try {
        const draft = protocol().normalizeStudy(value);
        drafts.set(draft.mode, draft);
      } catch { /* Preserve the other modes when a draft is incomplete. */ }
    }
    return drafts;
  }

  function mount(root, { close, apply, initialMode, onMode, occluded = false } = {}) {
    const get = name => root.querySelector('[data-pr="' + name + '"]');
    const events = new AbortController();
    const listen = (element, event, fn) => element.addEventListener(event, fn, { signal: events.signal });
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    let paused = media.matches;
    let disposed = false;
    let serial = 0;
    let study = { ...defaults.football, mode: 'football', pace: 1 };
    const saved = readDraft();
    const drafts = storedStudies(saved), reviews = new Map();
    let reviewKey;
    const canvas = get('canvas');
    const engine = new globalThis.PlayroomEngine(canvas, status => { get('score').textContent = status; });
    const message = text => { get('message').textContent = text; };
    const key = value => JSON.stringify(protocol().normalizeStudy(value));
    const settings = (pace = study.pace) => protocol().normalizeStudy({
      title: get('title').value, mode: study.mode, ink: get('ink').value, pace,
    });
    const syncPause = () => {
      engine.setPaused(paused || document.hidden || occluded);
      get('pause').textContent = paused ? 'Play' : 'Pause';
    };
    function storeReview(id, feedback) {
      reviews.delete(id);
      reviews.set(id, feedback);
      if (reviews.size > 16) reviews.delete(reviews.keys().next().value);
    }
    function rememberReview() {
      const kind = get('kind').value, note = get('note').value;
      const previous = reviews.get(reviewKey);
      if (previous?.kind === kind && previous.note === note) return;
      if (!reviewKey || (!note && kind === 'design')) return reviews.delete(reviewKey);
      storeReview(reviewKey, { kind, note });
    }
    function persist() {
      try {
        localStorage.setItem(storage, JSON.stringify({ study, drafts: [...drafts.values()], reviews: [...reviews] }));
      } catch { /* Files also work when local storage is unavailable. */ }
    }
    function showReview() {
      reviewKey = key(study);
      const saved = reviews.get(reviewKey);
      get('kind').value = saved?.kind || 'design';
      get('note').value = saved?.note || '';
    }
    function select(value) {
      study = protocol().normalizeStudy(value);
      drafts.set(study.mode, study);
      for (const node of root.querySelectorAll('[data-mode]')) node.setAttribute('aria-pressed', String(node.dataset.mode === study.mode));
      get('title').value = study.title;
      get('title').setCustomValidity('');
      get('paceLabel').textContent = study.mode === 'ink' ? 'Nib width' : 'Pace';
      get('ink').value = study.ink;
      get('pace').value = study.pace;
      get('rate').textContent = Number(study.pace.toFixed(2)) + '×';
      get('instruction').textContent = instructions[study.mode];
      get('reset').textContent = study.mode === 'ink' ? 'Clear sheet' : study.mode === 'rally' ? 'Reset rally' : 'Reset field';
      canvas.setAttribute('aria-label', study.title + ' playfield');
      engine.configure(study);
      onMode?.(study.mode);
      showReview();
      syncPause();
    }
    try {
      if (saved) {
        for (const [id, feedback] of (saved.reviews || []).slice(0, 16)) {
          const original = feedback.original;
          const review = protocol().readReview(original || protocol().makeReview(JSON.parse(id), feedback));
          if (key(review.study) === id) reviews.set(id, original
            ? { kind: review.kind, note: review.note, original } : { kind: review.kind, note: review.note });
        }
        study = protocol().normalizeStudy(saved.study);
      }
    } catch { /* An interrupted local draft may be replaced by a new study. */ }
    select(initialMode ? studyForMode(initialMode, drafts) : study);
    function edit(event) {
      ++serial;
      rememberReview();
      try {
        const next = settings(event.target === get('pace') ? Number(get('pace').value) : study.pace);
        // Preserve the live simulation while editing the title.
        const visualChange = next.ink !== study.ink || next.pace !== study.pace;
        study = next;
        drafts.set(study.mode, study);
        if (visualChange) engine.configure(study);
        canvas.setAttribute('aria-label', study.title + ' playfield');
        get('rate').textContent = Number(study.pace.toFixed(2)) + '×';
        get('title').setCustomValidity('');
        message('');
        showReview();
        syncPause();
        persist();
      } catch (err) { get('title').setCustomValidity(err.message); }
    }
    function download(review) {
      try {
        if (!get('title').reportValidity()) return;
        const value = settings();
        const feedback = { kind: get('kind').value, note: get('note').value };
        const prior = reviews.get(key(value));
        const original = prior?.kind === feedback.kind && prior.note === feedback.note ? prior.original : null;
        const data = review ? original || protocol().makeReview(value, feedback) : protocol().makeStudy(value);
        const blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = (value.title.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '') || 'playroom') + (review ? '.review.json' : '.study.json');
        root.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        if (review && !original) {
          storeReview(key(value), { ...feedback, original: data });
          persist();
        }
        message(review ? 'Review exported with this study.' : 'Study exported. Open it in Playroom to play or review.');
      } catch (err) { message(err.message); }
    }
    listen(get('save'), 'click', () => download(false));
    listen(get('return'), 'click', () => download(true));
    listen(get('open'), 'click', () => get('file').click());
    listen(get('file'), 'change', async () => {
      const file = get('file').files[0], request = ++serial;
      get('file').value = '';
      if (!file) return;
      try {
        if (file.size > protocol().maxPacketBytes) throw Error('Choose a Playroom study or review under 16 KB.');
        const packet = JSON.parse(await file.text());
        if (disposed || request !== serial) return;
        const review = packet?.format === 'typescape-playroom-review' ? protocol().readReview(packet) : null;
        const imported = review ? review.study : protocol().readStudy(packet);
        rememberReview();
        const earlier = packet.engineRevision !== protocol().engineRevision;
        if (review) storeReview(key(imported), { kind: review.kind, note: review.note, original: packet });
        select(imported);
        engine.reset();
        get('title').setCustomValidity('');
        get('review').open = !!review;
        persist();
        if (earlier) message('Opened ' + (review ? 'feedback recorded on ' : 'a study from ') + packet.engineRevision + '. Playing with ' + protocol().engineRevision + '.');
        else message(review ? 'Opened the reviewer’s study and feedback.' : 'Study opened.');
      } catch (err) { if (!disposed && request === serial) message(err.message || 'Could not read this file.'); }
    });
    for (const node of root.querySelectorAll('[data-mode]')) listen(node, 'click', () => {
      if (node.dataset.mode === study.mode) return;
      ++serial;
      rememberReview();
      const mode = node.dataset.mode;
      select(studyForMode(mode, drafts));
      get('title').setCustomValidity('');
      message('');
      persist();
    });
    for (const field of ['title', 'pace', 'ink']) listen(get(field), 'input', edit);
    for (const field of ['kind', 'note']) listen(get(field), 'input', () => { rememberReview(); persist(); });
    listen(get('reset'), 'click', () => { engine.reset(); syncPause(); });
    listen(get('pause'), 'click', () => { paused = !paused; syncPause(); });
    listen(media, 'change', () => { if (media.matches) { paused = true; syncPause(); } });
    listen(document, 'visibilitychange', syncPause);
    if (apply) {
      const control = get('apply');
      control.hidden = false;
      control.disabled = false;
      listen(control, 'click', async () => {
        if (!get('title').reportValidity() || control.disabled) return;
        control.disabled = true;
        try {
          await apply(protocol().makeStudy(settings()));
          if (!disposed) message('Playing on your desktop. Use the Typescape menu to stop.');
        } catch (err) { if (!disposed) message(err?.message || String(err)); }
        finally { if (!disposed) control.disabled = false; }
      });
    }
    if (close) { get('close').hidden = false; listen(get('close'), 'click', close); }
    return {
      packetForMode(mode) {
        return protocol().makeStudy(mode === study.mode ? settings() : studyForMode(mode, drafts));
      },
      setOccluded(value) { occluded = value; syncPause(); },
      dispose() {
        disposed = true;
        rememberReview();
        persist();
        events.abort();
        engine.dispose();
      },
    };
  }
  globalThis.storedPlayroomPacket = mode => protocol().makeStudy(studyForMode(mode, storedStudies(readDraft())));
  globalThis.mountTypescapePlayroom = mount;
  if (document.body.classList.contains('playroom-page')) mount(document.querySelector('[data-playroom]'));
})();
