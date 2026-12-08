import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, writeFileSync, unlinkSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, write, plan, workTemplates } from '../scripts/generate-agents.ts';
import { PLUGIN, ROOT, copyPlugin, edit, cleanup, tmp } from './helpers.ts';

after(cleanup);

test('the committed generated files are up to date', () => {
  assert.deepEqual(check(PLUGIN), []);
});

test('--check reports stale, missing and stray generated files; write fixes them', () => {
  const dir = copyPlugin();
  edit(join(dir, 'agents', 'worker.md'), (s) => s + 'hand edit\n');
  unlinkSync(join(dir, 'generated', 'opencode', 'agents', 'reviewer.md'));
  for (const d of ['generated/opencode/agents', 'agents', 'commands']) writeFileSync(join(dir, d, 'stray.md'), 'x');
  edit(join(dir, 'definitions', 'architect.md'), (s) => s.replace('steps: 120', 'steps: 90').replace('max_steps: 120', 'max_steps: 90'));
  const problems = check(dir);
  assert.ok(problems.includes('stale: agents/worker.md'));
  assert.ok(problems.includes('missing: generated/opencode/agents/reviewer.md'));
  for (const d of ['generated/opencode/agents', 'agents', 'commands']) assert.ok(problems.includes(`not generated (remove it): ${d}/stray.md`), d);
  assert.ok(problems.includes('stale: generated/opencode/agents/architect.md'), 'a definition change makes its outputs stale');
  write(dir);
  assert.deepEqual(check(dir), []);
  assert.match(readFileSync(join(dir, 'generated', 'opencode', 'agents', 'architect.md'), 'utf8'), /^steps: 90$/m);
  assert.deepEqual(write(dir), [], 'a second write changes nothing');
});

test('two plugins that would install the same name stop the generator', () => {
  for (const [what, collide] of [
    ['skill unslop', (p: string) => cpSync(join(p, 'engineering-principles/skills/unslop'), join(p, 'github-agent-identity/skills/unslop'), { recursive: true })],
    ['opencode agents/worker.md', (p: string) => edit(join(p, 'animation-studio/definitions/editor.md'), (s) => s.replace('  opencode:\n', '  opencode:\n    name: worker\n'))],
  ] as const) {
    const root = tmp('et-collide-');
    for (const d of ['scripts', 'plugins']) cpSync(join(ROOT, d), join(root, d), { recursive: true });
    const generate = (...args: string[]) => spawnSync('node', [join(root, 'scripts/generate-agents.ts'), ...args], { encoding: 'utf8' });
    assert.equal(generate('--check').status, 0);
    collide(join(root, 'plugins'));
    for (const args of [[], ['--check']]) {
      const r = generate(...args);
      assert.equal(r.status, 1, what);
      assert.match(r.stderr, new RegExp(`${what}: claimed by both`));
    }
  }
});

test('project work templates are generated from the work-contract skill', () => {
  const t = workTemplates(PLUGIN);
  assert.equal(t.size, 4);
  assert.match([...t.values()][0], /^---\nid: T-NNNN\n/);
  const dir = copyPlugin();
  edit(join(dir, 'skills', 'work-contract', 'SKILL.md'), (s) => s.replace('## result.md template', '## result template'));
  assert.throws(() => plan(dir), /no ```markdown block under '## result.md template'/);
});
