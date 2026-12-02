import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const packager = fileURLToPath(new URL('../scripts/package-macos.sh', import.meta.url));

test('Apple silicon release checks both actual executables before requesting signing credentials', { skip: process.platform !== 'darwin' }, t => {
  const temp = mkdtempSync(join(tmpdir(), 'typescape-package-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const app = join(temp, 'Typescape.app');
  const host = join(app, 'Contents', 'MacOS', 'typescape');
  const helper = join(app, 'Contents', 'Helpers', 'Typescape Metal Donut.app', 'Contents', 'MacOS', 'TypescapeMetalDonut');
  mkdirSync(dirname(host), { recursive: true });
  mkdirSync(dirname(helper), { recursive: true });
  writeFileSync(join(app, 'Contents', 'Info.plist'), JSON.stringify({ CFBundleIdentifier: 'studio.typescape.wallpaper' }));
  const program = join(temp, 'main.c');
  writeFileSync(program, 'int main(void) { return 0; }\n');
  for (const arch of ['arm64', 'x86_64']) {
    execFileSync('xcrun', ['clang', '-arch', arch, '-mmacosx-version-min=13.0', program, '-o', join(temp, arch)]);
  }
  const destination = join(temp, 'release.dmg');
  const run = () => spawnSync('/bin/bash', [packager, 'release', app, destination], {
    encoding: 'utf8',
    env: { ...process.env, TYPESCAPE_DEVELOPER_ID: '', TYPESCAPE_NOTARY_PROFILE: '' },
  });

  copyFileSync(join(temp, 'x86_64'), host);
  copyFileSync(join(temp, 'arm64'), helper);
  const wrongHost = run();
  assert.notEqual(wrongHost.status, 0);
  assert.match(wrongHost.stderr, /Typescape executable must include arm64/);
  assert.equal(existsSync(destination), false);

  copyFileSync(join(temp, 'arm64'), host);
  copyFileSync(join(temp, 'x86_64'), helper);
  const wrongHelper = run();
  assert.notEqual(wrongHelper.status, 0);
  assert.match(wrongHelper.stderr, /Typescape Metal helper must include arm64/);
  assert.equal(existsSync(destination), false);

  writeFileSync(destination, 'previous installer');
  const existing = run();
  assert.notEqual(existing.status, 0);
  assert.match(existing.stderr, /destination already exists/);
  assert.equal(readFileSync(destination, 'utf8'), 'previous installer');
});
