import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('locking the Mac suspends Studio even when AppKit still reports its window visible', { skip: process.platform !== 'darwin' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'typescape-lock-'));
  try {
    const program = join(dir, 'check');
    const source = fileURLToPath(new URL('./fixtures/studio-lock.m', import.meta.url));
    const window = fileURLToPath(new URL('../src-tauri/native/wallpaper_window.m', import.meta.url));
    execFileSync('/usr/bin/xcrun', ['clang', '-fobjc-arc', '-Wall', '-Werror', '-framework', 'AppKit', '-framework', 'CoreGraphics', source, window, '-o', program]);
    execFileSync(program);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
