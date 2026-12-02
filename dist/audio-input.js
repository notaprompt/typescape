// Optional local Web Audio input. Importing this module never requests media,
// allocates an AudioContext, starts a timer, or sends a network request.
const clamp01 = value => Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
const pcmSample = sample => Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;
const quiet = () => ({ bass: 0, mid: 0, high: 0, level: 0, beat: 0 });
const MAX_AUDIO_BYTES = 80 * 1024 * 1024;
const FILE_START_WAIT_MS = 2500;

// A fixed dBFS scale keeps microphone, file and system input comparable.
// No gain tracking: a held note keeps its level even after a long silence.
function visualLevel(rms) {
  return rms > .001 ? clamp01((20 * Math.log10(rms) + 60) / 54) : 0;
}

export function createFeatureState() {
  const filter = () => ({ dc: undefined, low: 0, upper: 0 });
  return { ...quiet(), bassAverage: 0, previousBass: 0, previousMid: 0, previousHigh: 0, cooldown: 0, channels: [filter(), filter()] };
}

/** Analyze the newest PCM samples in the channel windows, retaining filter state between reads. */
export function analyzeWaveform(left, sampleRate, state = createFeatureState(), dt = 1 / 30, right, frameCount = left?.length ?? 0, gain = 1) {
  dt = Math.max(1 / 240, Math.min(.2, Number.isFinite(dt) ? dt : 1 / 30));
  const rate = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 48000;
  if (state.sampleRate !== rate) {
    state.sampleRate = rate;
    const coefficient = hz => 1 - Math.exp(-2 * Math.PI * hz / rate);
    state.dcCoefficient = coefficient(20);
    state.bassCoefficient = coefficient(180);
    state.upperCoefficient = coefficient(2200);
  }
  let bassEnergy = 0, midEnergy = 0, highEnergy = 0, totalEnergy = 0, count = 0;
  for (let channel = 0; channel < (right ? 2 : 1); channel++) {
    const data = channel ? right : left;
    if (!data?.length) continue;
    const filter = state.channels[channel];
    let { dc, low, upper } = filter;
    const first = Math.max(0, data.length - Math.max(0, Math.floor(frameCount)));
    if (dc === undefined && first < data.length) {
      let sum = 0;
      for (let i = first; i < data.length; i++) sum += pcmSample(data[i]);
      dc = sum / (data.length - first);
    }
    for (let i = first; i < data.length; i++) {
      const sample = pcmSample(data[i]);
      dc += state.dcCoefficient * (sample - dc);
      const value = sample - dc;
      low += state.bassCoefficient * (value - low);
      upper += state.upperCoefficient * (value - upper);
      const mid = upper - low, high = value - upper;
      bassEnergy += low * low;
      midEnergy += mid * mid;
      highEnergy += high * high;
      totalEnergy += value * value;
      count++;
    }
    filter.dc = dc; filter.low = low; filter.upper = upper;
  }
  const rms = energy => count ? gain * Math.sqrt(energy / count) : 0;
  const bassRms = rms(bassEnergy), midRms = rms(midEnergy), highRms = rms(highEnergy), totalRms = rms(totalEnergy);
  const raw = { bass: visualLevel(bassRms), mid: visualLevel(midRms), high: visualLevel(highRms), level: visualLevel(totalRms) };
  // Raising the mic trim on a sustained note must not manufacture a kick.
  if (state.gain !== undefined && gain !== state.gain) {
    state.bassAverage = state.previousBass = raw.bass;
    state.previousMid = raw.mid; state.previousHigh = raw.high;
  }
  state.gain = gain;
  for (const key of ['bass', 'mid', 'high', 'level']) {
    const previous = clamp01(state[key]);
    const response = raw[key] > previous ? .045 : .22;
    state[key] = clamp01(previous + (raw[key] - previous) * (1 - Math.exp(-dt / response)));
    if (raw[key] === 0 && state[key] < .001) state[key] = 0;
  }
  const baseline = clamp01(state.bassAverage);
  const excess = raw.bass - baseline, rise = raw.bass - clamp01(state.previousBass);
  state.cooldown = Math.max(0, state.cooldown - dt);
  const bassAttack = bassRms >= .65 * Math.max(midRms, highRms)
    || rise > Math.max(0, raw.mid - state.previousMid, raw.high - state.previousHigh) + .045;
  const onset = state.cooldown === 0 && raw.level > .12 && bassRms >= .25 * totalRms && bassAttack && excess > .055 && rise > .025;
  const hit = onset ? clamp01((excess - .035) * 3.6 + (rise - .025) * 1.2) : 0;
  state.beat = Math.max(hit, state.beat * Math.exp(-dt / .14));
  if (!hit && state.beat < .001) state.beat = 0;
  if (onset) state.cooldown = .16;
  state.bassAverage = baseline + (raw.bass - baseline) * (1 - Math.exp(-dt / .32));
  state.previousBass = raw.bass; state.previousMid = raw.mid; state.previousHigh = raw.high;
  return { bass: state.bass, mid: state.mid, high: state.high, level: state.level, beat: state.beat };
}

// Preserve the byte waveform entry point for existing callers. Studio reads float PCM directly.
export function analyzeSamples(_frequency, waveform, sampleRate, state, dt) {
  const pcm = Float32Array.from(waveform || [], value => (value - 128) / 128);
  return analyzeWaveform(pcm, sampleRate, state, dt);
}

export class AudioInput {
  constructor({ onFeatures = () => {}, onState = () => {}, onError = () => {} } = {}) {
    this.onFeatures = onFeatures; this.onState = onState; this.onError = onError;
    this.generation = 0; this.disposed = false; this.state = { status: 'idle', source: null, name: '' };
    this.micGain = 1;
  }
  setMicGainDb(value) {
    const db = Number(value);
    this.micGain = db === 6 || db === 12 ? 10 ** (db / 20) : 1;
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
    // Speaker upmix duplicates a mono mic. Splitting before analysis keeps opposite
    // phases from cancelling. The file's audible output uses its original channels.
    this.analysisInput = context.createGain();
    this.analysisInput.channelCount = 2;
    this.analysisInput.channelCountMode = 'explicit';
    this.splitter = context.createChannelSplitter(2);
    this.analysisInput.connect(this.splitter);
    const size = Math.min(32768, 2 ** Math.ceil(Math.log2(Math.max(1024, context.sampleRate * .05))));
    this.channels = [0, 1].map(channel => {
      const analyser = context.createAnalyser();
      analyser.fftSize = size;
      this.splitter.connect(analyser, channel);
      return { analyser, pcm: new Float32Array(size) };
    });
    return context;
  }
  startSampling() {
    clearInterval(this.timer);
    this.lastSample = performance.now();
    this.lastAudioTime = this.context.currentTime;
    this.timer = setInterval(() => {
      if (this.state.status !== 'playing' || !this.channels) return;
      const now = performance.now(), dt = (now - this.lastSample) / 1000;
      this.lastSample = now;
      const audioTime = this.context.currentTime, rate = this.context.sampleRate;
      const frames = Math.round((audioTime - this.lastAudioTime) * rate);
      this.lastAudioTime = audioTime;
      for (const { analyser, pcm } of this.channels) analyser.getFloatTimeDomainData(pcm);
      const gain = this.state.source === 'microphone' ? this.micGain : 1;
      this.onFeatures(analyzeWaveform(this.channels[0].pcm, rate, this.features, dt, this.channels[1].pcm, frames, gain));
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
      this.node.connect(this.analysisInput); this.node.connect(context.destination);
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
      this.node = context.createMediaStreamSource(stream); this.node.connect(this.analysisInput);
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
    this.features = createFeatureState();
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
    this.node?.disconnect(); this.analysisInput?.disconnect(); this.splitter?.disconnect();
    for (const { analyser } of this.channels || []) analyser.disconnect();
    if (this.audio) { this.audio.onended = null; this.audio.onerror = null; this.audio.pause(); this.audio.removeAttribute('src'); this.audio.load(); }
    this.stream?.getTracks().forEach(track => track.stop());
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.context?.close().catch(() => {});
    this.node = this.analysisInput = this.splitter = this.channels = null;
    this.audio = this.stream = this.context = this.objectUrl = null;
  }
  stop() { ++this.generation; this.release(); this.onFeatures(quiet()); this.emitState('idle', null, ''); }
  dispose() { this.stop(); this.disposed = true; }
}
