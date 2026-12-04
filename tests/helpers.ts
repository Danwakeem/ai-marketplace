import { cpSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PLUGIN = join(ROOT, 'plugins', 'engineering-team');

const made: string[] = [];
export function tmp(prefix = 'et-'): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}
export function cleanup() {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
}

// copyPlugin: a throwaway copy of the plugin to mutate in a test.
export function copyPlugin(): string {
  const d = join(tmp('et-plugin-'), 'engineering-team');
  cpSync(PLUGIN, d, { recursive: true });
  return d;
}

export function edit(path: string, fn: (s: string) => string) {
  writeFileSync(path, fn(readFileSync(path, 'utf8')));
}
