import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, unlinkSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, write, plan, workTemplates } from '../scripts/generate-agents.ts';
import { PLUGIN, copyPlugin, edit, cleanup } from './helpers.ts';

after(cleanup);

test('the committed generated files are up to date', () => {
  assert.deepEqual(check(PLUGIN), []);
});

test('--check reports stale, missing and stray generated files; write fixes them', () => {
  const dir = copyPlugin();
  edit(join(dir, 'agents', 'worker.md'), (s) => s + 'hand edit\n');
  unlinkSync(join(dir, 'generated', 'opencode', 'agents', 'reviewer.md'));
  writeFileSync(join(dir, 'generated', 'opencode', 'agents', 'stray.md'), 'x');
  edit(join(dir, 'definitions', 'architect.md'), (s) => s.replace('steps: 120', 'steps: 90').replace('max_steps: 120', 'max_steps: 90'));
  const problems = check(dir);
  assert.ok(problems.includes('stale: agents/worker.md'));
  assert.ok(problems.includes('missing: generated/opencode/agents/reviewer.md'));
  assert.ok(problems.includes('not generated (remove it): generated/opencode/agents/stray.md'));
  assert.ok(problems.includes('stale: generated/opencode/agents/architect.md'), 'a definition change makes its outputs stale');
  write(dir);
  assert.deepEqual(check(dir), []);
  assert.match(readFileSync(join(dir, 'generated', 'opencode', 'agents', 'architect.md'), 'utf8'), /^steps: 90$/m);
  assert.deepEqual(write(dir), [], 'a second write changes nothing');
});

test('project work templates are generated from the work-contract skill', () => {
  const t = workTemplates(PLUGIN);
  assert.equal(t.size, 4);
  for (const [p, c] of t) assert.equal(readFileSync(join(PLUGIN, p), 'utf8'), c);
  assert.match([...t.values()][0], /^---\nid: T-NNNN\n/);
  const dir = copyPlugin();
  edit(join(dir, 'skills', 'work-contract', 'SKILL.md'), (s) => s.replace('## result.md template', '## result template'));
  assert.throws(() => plan(dir), /no ```markdown block under '## result.md template'/);
});
