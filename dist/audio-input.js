// Optional local Web Audio input. Importing this module never requests media,
// allocates an AudioContext, starts a timer, or sends a network request.
const clamp01 = value => Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
const quiet = () => ({ bass: 0, mid: 0, high: 0, level: 0, beat: 0 });
const MAX_AUDIO_BYTES = 80 * 1024 * 1024;
const FILE_START_WAIT_MS = 2500;

export function createFeatureState() {
  return { ...quiet(), bassAverage: 0, previousBass: 0, cooldown: 0 };
}

/** Byte FFT and waveform arrays from an AnalyserNode; no browser objects needed. */
export function analyzeSamples(frequency, waveform, sampleRate, state = createFeatureState(), dt = 1 / 30) {
  dt = Math.max(1 / 240, Math.min(.2, Number.isFinite(dt) ? dt : 1 / 30));
  const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const binHz = rate / (Math.max(1, frequency?.length || 0) * 2);
  const band = (low, high) => {
    const first = Math.max(0, Math.floor(low / binHz));
    const end = Math.min(frequency?.length || 0, Math.ceil(high / binHz));
    let energy = 0;
    for (let i = first; i < end; i++) { const value = clamp01(frequency[i] / 255); energy += value * value; }
    return end > first ? Math.sqrt(energy / (end - first)) : 0;
  };
  let sum = 0;
  for (const sample of waveform || []) { const value = (sample - 128) / 128; sum += value * value; }
  const rms = waveform?.length ? Math.sqrt(sum / waveform.length) : 0;
  const raw = { bass: band(30, 220), mid: band(220, 2800), high: band(2800, 12000), level: clamp01((rms - .003) * 3.5) };
  // Gate FFT smoothing tails after silence; avoid responding to microphone noise.
  if (rms < .004) raw.bass = raw.mid = raw.high = 0;
  for (const key of ['bass', 'mid', 'high', 'level']) {
    const previous = clamp01(state[key]);
    const response = raw[key] > previous ? .045 : .24;
    state[key] = clamp01(previous + (raw[key] - previous) * (1 - Math.exp(-dt / response)));
  }
  const baseline = clamp01(state.bassAverage);
  state.cooldown = Math.max(0, (Number(state.cooldown) || 0) - dt);
  const onset = Math.max(0, raw.bass - baseline - .08);
  const hit = state.cooldown === 0 && raw.level > .04 && onset > .07 && raw.bass - clamp01(state.previousBass) > .045;
  state.beat = hit ? clamp01(onset * 2.7) : clamp01(state.beat) * Math.exp(-dt / .14);
  if (hit) state.cooldown = .16;
  state.bassAverage = clamp01(baseline + (raw.bass - baseline) * (1 - Math.exp(-dt / .32)));
  state.previousBass = raw.bass;
  return Object.fromEntries(['bass', 'mid', 'high', 'level', 'beat'].map(key => [key, clamp01(state[key])]));
}

export class AudioInput {
  constructor({ onFeatures = () => {}, onState = () => {}, onError = () => {} } = {}) {
    this.onFeatures = onFeatures; this.onState = onState; this.onError = onError;
    this.generation = 0; this.disposed = false; this.state = { status: 'idle', source: null, name: '' };
  }
  emitState(status, source = this.state.source, name = this.state.name) {
    this.state = { status, source, name }; this.onState({ ...this.state });
  }
  begin(source, name) {
    if (this.disposed) throw Error('Audio input is closed.');
    const token = ++this.generation;
    this.release(); this.onFeatures(quiet()); this.features = createFeatureState();
    this.emitState('loading', source, name);
    return token;
  }
  createContext() {
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Context) throw Error('Web Audio is unavailable in this browser.');
    const context = new Context();
    this.context = context;
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 1024; this.analyser.smoothingTimeConstant = .35;
    this.frequency = new Uint8Array(this.analyser.frequencyBinCount);
    this.waveform = new Uint8Array(this.analyser.fftSize);
    return context;
  }
  startSampling() {
    clearInterval(this.timer);
    this.lastSample = performance.now();
    this.timer = setInterval(() => {
      if (this.state.status !== 'playing' || !this.analyser) return;
      const now = performance.now(), dt = (now - this.lastSample) / 1000; this.lastSample = now;
      this.analyser.getByteFrequencyData(this.frequency);
      this.analyser.getByteTimeDomainData(this.waveform);
      this.onFeatures(analyzeSamples(this.frequency, this.waveform, this.context.sampleRate, this.features, dt));
    }, 1000 / 30);
  }
  fail(token, error) {
    if (token !== this.generation) return false;
    this.stop();
    const message = error?.name === 'NotAllowedError' || error?.name === 'PermissionDeniedError'
      ? 'Audio access was not granted.' : error?.message || 'Could not start audio.';
    throw Error(message);
  }
  async loadFile(file) {
    const extension = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|aif|aiff|webm)$/i;
    if (!file || !(file.type?.startsWith('audio/') || (!file.type && extension.test(file.name || '')))) throw Error('Choose an audio file.');
    if (!Number.isFinite(file.size) || file.size <= 0 || file.size > MAX_AUDIO_BYTES) throw Error('Choose an audio file smaller than 80 MB.');
    const token = this.begin('file', String(file.name || 'Audio file').slice(0, 120));
    try {
      const context = this.createContext();
      const audio = new Audio(); this.audio = audio;
      this.objectUrl = URL.createObjectURL(file); audio.preload = 'metadata'; audio.src = this.objectUrl;
      this.node = context.createMediaElementSource(audio);
      this.node.connect(this.analyser); this.analyser.connect(context.destination);
      audio.onended = () => { if (token === this.generation) { this.pause(); audio.currentTime = 0; } };
      audio.onerror = () => {
        if (token !== this.generation) return;
        this.stop(); this.onError(Error('This audio file could not be played.'));
      };
      return await this.startFilePlayback(token);
    } catch (error) { return this.fail(token, error); }
  }
  async startFilePlayback(token) {
    if (this.fileStart) return false;
    const { context, audio } = this;
    const attempt = new AbortController();
    this.fileStart = attempt;
    const interrupted = new Promise(resolve => attempt.signal.addEventListener('abort',
      () => resolve(attempt.signal.reason), { once: true }));
    const timeout = setTimeout(() => attempt.abort('deferred'), FILE_START_WAIT_MS);
    let result;
    try {
      // Request both starts before awaiting either. A rejected play must
      // surface even when WebKit leaves its context resume pending.
      const resumed = context.resume(), playing = audio.play();
      result = await Promise.race([Promise.all([resumed, playing]), interrupted]);
    } catch (error) {
      if (token !== this.generation || attempt.signal.reason === 'cancelled') return false;
      if (error?.name !== 'NotAllowedError') throw error;
      result = 'deferred';
    } finally {
      clearTimeout(timeout);
      if (this.fileStart === attempt) this.fileStart = null;
    }
    if (token !== this.generation || result === 'cancelled') return false;
    if (result === 'deferred' || context.state !== 'running') {
      this.pause();
      this.onError(Error('Press Play to start this track.'));
      return false;
    }
    this.emitState('playing'); this.startSampling(); return true;
  }
  cancelFileStart() {
    this.fileStart?.abort('cancelled');
    this.fileStart = null;
  }
  async capture(source) {
    const media = globalThis.navigator?.mediaDevices;
    const system = source === 'system';
    if (typeof media?.[system ? 'getDisplayMedia' : 'getUserMedia'] !== 'function') {
      throw Error(system ? 'Tab audio sharing is unavailable in this browser.' : 'Microphone input is unavailable in this browser.');
    }
    const token = this.begin(source, system ? 'Shared audio' : 'Microphone');
    let stream;
    try {
      // These APIs are called only from the explicit source button. No stream is
      // requested by constructor, import, mode selection, or file playback.
      const context = this.createContext();
      const resumed = context.resume();
      resumed.catch(() => {});
      stream = await (system
        ? media.getDisplayMedia({ video: true, audio: true, systemAudio: 'include', selfBrowserSurface: 'exclude' })
        : media.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false }));
      if (token !== this.generation) { stream.getTracks().forEach(track => track.stop()); return false; }
      this.stream = stream;
      if (!stream.getAudioTracks().length) throw Error(system ? 'Choose a tab with audio sharing enabled.' : 'No microphone audio was available.');
      // Display capture retains its video track for browser lifetime rules, but
      // never reads, draws, stores, encodes, or sends its video frames.
      this.node = context.createMediaStreamSource(stream); this.node.connect(this.analyser);
      for (const track of stream.getTracks()) track.addEventListener('ended', () => { if (token === this.generation) this.stop(); }, { once: true });
      await resumed;
      if (token !== this.generation) return false;
      if (context.state === 'suspended') await context.resume();
      if (token !== this.generation) return false;
      this.emitState('playing'); this.startSampling(); return true;
    } catch (error) {
      if (stream && stream !== this.stream) stream.getTracks().forEach(track => track.stop());
      return this.fail(token, error);
    }
  }
  startMicrophone() { return this.capture('microphone'); }
  startSystemAudio() { return this.capture('system'); }
  pause() {
    if (this.state.source !== 'file') { this.stop(); return; }
    this.cancelFileStart();
    this.audio?.pause(); clearInterval(this.timer); this.timer = null;
    this.context?.suspend().catch(() => {});
    this.onFeatures(quiet()); this.emitState('paused');
  }
  async play() {
    if (this.disposed || !this.audio || this.state.source !== 'file') throw Error('Open an audio file first.');
    const token = this.generation;
    try { return await this.startFilePlayback(token); }
    catch {
      if (token !== this.generation) return false;
      this.pause();
      throw Error('Could not resume this track. Press Play again.');
    }
  }
  release() {
    this.cancelFileStart();
    clearInterval(this.timer); this.timer = null;
    this.node?.disconnect(); this.analyser?.disconnect();
    if (this.audio) { this.audio.onended = null; this.audio.onerror = null; this.audio.pause(); this.audio.removeAttribute('src'); this.audio.load(); }
    this.stream?.getTracks().forEach(track => track.stop());
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.context?.close().catch(() => {});
    this.node = this.analyser = this.audio = this.stream = this.context = null;
    this.objectUrl = null; this.frequency = this.waveform = null;
  }
  stop() { ++this.generation; this.release(); this.onFeatures(quiet()); this.emitState('idle', null, ''); }
  dispose() { this.stop(); this.disposed = true; }
}
