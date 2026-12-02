import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('the Mac PCM analyzer preserves stereo energy and frequency bands in both layouts', { skip: process.platform !== 'darwin' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'typescape-stereo-'));
  try {
    const program = join(dir, 'check');
    const fixture = fileURLToPath(new URL('./fixtures/stereo-pcm.c', import.meta.url));
    execFileSync('/usr/bin/xcrun', ['clang', '-std=gnu11', '-Wall', '-Werror', '-O2', fixture, '-o', program]);
    execFileSync(program);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
