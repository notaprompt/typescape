import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL(`../dist/${file}`, import.meta.url), 'utf8');

test('the header remembers only the latest early action and hands it to the normal control once', () => {
  const document = new EventTarget();
  runInNewContext(read('startup-navigation.js'), { document });
  const calls = [];
  const button = name => ({ focus: () => calls.push(`focus ${name}`), click: () => calls.push(`open ${name}`) });
  const earlyClick = control => {
    const event = new Event('click');
    Object.defineProperty(event, 'target', { value: { closest: () => control } });
    document.dispatchEvent(event);
  };
  earlyClick(button('Library'));
  earlyClick(null);
  earlyClick(button('New'));
  assert.deepEqual(calls, []);
  const ready = () => document.dispatchEvent(new Event('typescape-startup-navigation', { cancelable: true }));
  assert.equal(ready(), false);
  assert.deepEqual(calls, ['focus New', 'open New']);
  earlyClick(button('About'));
  assert.equal(ready(), true);
  assert.deepEqual(calls, ['focus New', 'open New']);
});

test('startup without a header action leaves the initial deep link in control', () => {
  const document = new EventTarget();
  runInNewContext(read('startup-navigation.js'), { document });
  assert.equal(document.dispatchEvent(new Event('typescape-startup-navigation', { cancelable: true })), true);
  assert.match(read('index.html').split('<body>')[0], /<script src="startup-navigation\.js"><\/script>/);
});
