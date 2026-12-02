import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL(`../dist/${file}`, import.meta.url), 'utf8');

test('Adjust focuses the first available setting and returns focus when closed', () => {
  const app = read('app.js');
  const controls = app.slice(app.indexOf("  byId('tuneButton').addEventListener('click'"), app.indexOf("  document.querySelectorAll('[data-prompt]"));
  for (const [kind, firstSetting] of [['field', 'fieldStyle'], ['image', 'renderMode'], ['city', 'renderMode']]) {
    const elements = new Map();
    let focused = 'tuneButton';
    const byId = id => {
      if (!elements.has(id)) elements.set(id, Object.assign(new EventTarget(), {
        hidden: id === 'inspector', dataset: {}, classList: { toggle() {}, remove() {} },
        setAttribute() {}, focus() { focused = id; }, scrollIntoView() {},
      }));
      return elements.get(id);
    };
    runInNewContext(controls, { byId, state: { scene: { kind } } });
    byId('tuneButton').dispatchEvent(new Event('click'));
    assert.equal(byId('inspector').hidden, false);
    assert.equal(focused, firstSetting);
    byId('closeInspector').dispatchEvent(new Event('click'));
    assert.equal(byId('inspector').hidden, true);
    assert.equal(focused, 'tuneButton');
  }
});

function startup() {
  const document = new EventTarget();
  runInNewContext(read('startup-navigation.js'), { document });
  const calls = [];
  function earlyClick(name, buttonSelector) {
    const button = { focus: () => calls.push(`focus ${name}`), click: () => calls.push(`open ${name}`) };
    const target = { closest: selectors => selectors.split(/,\s*/).includes(buttonSelector) ? button : null };
    const event = new Event('click');
    Object.defineProperty(event, 'target', { value: target });
    document.dispatchEvent(event);
  }
  const ready = () => document.dispatchEvent(new Event('typescape-startup-navigation', { cancelable: true }));
  return { calls, earlyClick, ready };
}

for (const [name, selector] of [['New', '.header-actions button'], ['Edit source', '#editSource'], ['Adjust', '#tuneButton']]) {
  test(`${name} as the latest early action reaches its normal control exactly once`, () => {
    const { calls, earlyClick, ready } = startup();
    earlyClick('Library', '.header-actions button');
    earlyClick(name, selector);
    earlyClick('preview canvas', '#mainCanvas');
    assert.deepEqual(calls, []);
    assert.equal(ready(), false);
    assert.deepEqual(calls, [`focus ${name}`, `open ${name}`]);
    earlyClick('About', '.header-actions button');
    assert.equal(ready(), true);
    assert.deepEqual(calls, [`focus ${name}`, `open ${name}`]);
  });
}

test('startup without a navigation action leaves the initial deep link in control', () => {
  const document = new EventTarget();
  runInNewContext(read('startup-navigation.js'), { document });
  assert.equal(document.dispatchEvent(new Event('typescape-startup-navigation', { cancelable: true })), true);
  assert.match(read('index.html').split('<body>')[0], /<script src="startup-navigation\.js"><\/script>/);
});
