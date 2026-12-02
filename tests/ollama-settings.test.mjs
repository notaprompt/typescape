import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const settings = app.slice(app.indexOf('function updateProviderFields('), app.indexOf('function updatePauseControl('));
const services = app.slice(app.indexOf('function providerService('), app.indexOf('function sceneSourceEditPrompt('));

function fixture(initialEngine = { provider: 'local', model: '', apiKey: '' }) {
  const state = { engine: initialEngine }, controls = new Map(), requests = [], messages = [];
  function byId(id) {
    if (!controls.has(id)) controls.set(id, {
      value: '', open: false, options: [], focus() {}, close() { this.open = false; },
      replaceChildren(...options) { this.options = options; },
    });
    return controls.get(id);
  }
  const handlers = runInNewContext(`
    let settingsKeyService, referenceSettings = false, imageModelRequest = 0, ollamaListRequest = 0, ollamaCheckRequest = 0;
    const imageModelDetails = new Map();
    ${services}
    ${settings}
    ({openSettings, saveSettings, configureSettingsProvider, loadOllamaModels, resetOllamaCheck, syncOllamaChoice})
  `, {
    byId, state, native: true, openDialog: id => { byId(id).open = true; },
    invoke: (name, args) => new Promise((resolve, reject) => requests.push({ name, args, resolve, reject })),
    notify: message => messages.push(message), updateEngineControls() {}, refreshPromptSuggestions() {},
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
  });
  return { ...handlers, state, byId, requests, messages };
}

const nextTurn = () => new Promise(resolve => setImmediate(resolve));

test('installed vision model is suggested by ID and verified before the dialog commits it', async () => {
  const ui = fixture();
  ui.openSettings('ollama');
  assert.deepEqual(ui.requests.map(r => r.name), ['list_ollama_models']);
  ui.requests.shift().resolve(['qwen3:8b', 'qwen2.5vl:7b']);
  await nextTurn();
  assert.equal(ui.byId('model').value, 'qwen2.5vl:7b');
  assert.equal(ui.byId('ollamaChoice').hidden, false);
  const saving = ui.saveSettings();
  assert.equal(ui.byId('saveSettings').disabled, true);
  assert.equal(ui.byId('settingsDialog').open, true);
  assert.equal(ui.state.engine.provider, 'local');
  const check = ui.requests.shift();
  assert.equal(check.name, 'check_ollama_model');
  assert.deepEqual({ ...check.args }, { model: 'qwen2.5vl:7b' });
  check.resolve({ vision: true });
  await saving;
  assert.equal(ui.state.engine.vision, true);
  assert.equal(ui.byId('settingsDialog').open, false);
  assert.match(ui.messages.at(-1), /scene recipes and photo treatments/);
});

test('a slow discovery preserves manual input and an old verification cannot commit a newer model', async () => {
  const ui = fixture();
  ui.openSettings('ollama');
  ui.byId('model').value = 'manual';
  ui.resetOllamaCheck();
  ui.requests.shift().resolve(['qwen3:8b']);
  await nextTurn();
  assert.equal(ui.byId('model').value, 'manual');
  const old = ui.saveSettings(), oldRequest = ui.requests.shift();
  ui.byId('model').value = 'new';
  ui.resetOllamaCheck();
  const current = ui.saveSettings(), selectedRequest = ui.requests.shift();
  oldRequest.resolve({ vision: true });
  await old;
  assert.equal(ui.state.engine.provider, 'local');
  assert.equal(ui.byId('saveSettings').disabled, true);
  selectedRequest.reject('private-token-that-replies-must-never-repeat');
  await current;
  assert.equal(ui.byId('settingsDialog').open, true);
  assert.equal(ui.byId('model').value, 'new');
  assert.equal(ui.byId('saveSettings').disabled, false);
  assert.doesNotMatch(ui.byId('ollamaCheckStatus').textContent, /private-token/);
  const retry = ui.saveSettings(); ui.requests.shift().resolve({ vision: false }); await retry;
  assert.equal(ui.state.engine.vision, false);
  assert.doesNotMatch(ui.messages.at(-1), /photo treatments/);
});

test('changing provider or reopening the dialog discards stale replies and cross-provider credentials', async () => {
  const ui = fixture({ provider: 'openrouter', model: 'cloud/model', apiKey: 'test-provider-secret' });
  ui.openSettings('openrouter');
  assert.equal(ui.byId('apiKey').value, 'test-provider-secret');
  ui.byId('provider').value = 'ollama'; ui.configureSettingsProvider();
  assert.equal(ui.byId('apiKey').value, '');
  assert.equal(ui.byId('model').value, '');
  const firstList = ui.requests.shift();
  ui.byId('model').value = 'typed'; ui.resetOllamaCheck();
  const checking = ui.saveSettings(), oldCheck = ui.requests.shift();
  ui.byId('settingsDialog').close();
  ui.openSettings('ollama');
  const currentList = ui.requests.shift();
  currentList.resolve(['only-current']);
  await nextTurn();
  oldCheck.resolve({ vision: true }); firstList.resolve(['stale']);
  await checking; await nextTurn();
  assert.equal(ui.byId('model').value, 'only-current');
  assert.equal(ui.state.engine.provider, 'openrouter');
  ui.byId('provider').value = 'local'; ui.configureSettingsProvider(); await ui.saveSettings();
  assert.equal(ui.state.engine.apiKey, '');
  assert.equal(ui.state.engine.provider, 'local');
  assert.deepEqual(ui.messages, []);
});

test('unavailable daemon permits retry, empty lists permit manual entry, and reference setup requires vision', async () => {
  const ui = fixture({ provider: 'ollama', model: 'text-only', apiKey: '', vision: false });
  ui.openSettings('ollama', { reference: true });
  ui.requests.shift().reject('Could not reach Ollama. Start Ollama on this Mac.');
  await nextTurn();
  assert.match(ui.byId('ollamaListStatus').textContent, /Start Ollama/);
  assert.equal(ui.byId('refreshOllama').disabled, false);
  const retry = ui.loadOllamaModels(); ui.requests.shift().resolve([]); await retry;
  assert.match(ui.byId('ollamaListStatus').textContent, /No models installed/);
  ui.byId('model').value = 'manual-text-model'; ui.resetOllamaCheck();
  const checking = ui.saveSettings(); ui.requests.shift().resolve({ vision: false }); await checking;
  assert.equal(ui.byId('settingsDialog').open, true);
  assert.equal(ui.state.engine.model, 'text-only');
  assert.match(ui.byId('ollamaCheckStatus').textContent, /Choose a model with vision/);
  assert.equal(ui.messages.length, 0);
});
