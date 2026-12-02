import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL(`../dist/${file}`, import.meta.url), 'utf8');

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
