import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { check } from '../scripts/generate-agents.ts';
import { run } from '../scripts/install-agents.ts';
import { ROOT, tmp, cleanup } from './helpers.ts';
// @ts-ignore: plain JavaScript shipped with the plugin
import { evaluate } from '../plugins/engineering-principles/hooks/guard.mjs';

after(cleanup);
const PRINCIPLES = join(ROOT, 'plugins', 'engineering-principles');
const SKILLS = readdirSync(join(PRINCIPLES, 'skills')).sort();

function home() {
  const h = join(tmp('principles-home-'), 'home dir');
  mkdirSync(h, { recursive: true });
  return h;
}
const inst = (h: string, args: string[]) => run([...args, '--plugin', 'engineering-principles'], { HOME: h, PATH: '/usr/bin:/bin' }, h);
const instTeam = (h: string, args: string[]) => run(args, { HOME: h, PATH: '/usr/bin:/bin' }, h);

test('generated files are up to date', () => {
  assert.deepEqual(check(PRINCIPLES), []);
});

test('each skill works alone: one file, plus the upstream license that must travel with copies', () => {
  const license = readFileSync(join(PRINCIPLES, 'LICENSE'), 'utf8');
  assert.match(license, /^MIT License\n\nCopyright \(c\) 2026 Lauren Tan\n/);
  for (const s of SKILLS) {
    // The team's worker, architect and reviewer may not read outside the project, so a globally
    // installed skill can give them its SKILL.md (through the skill tool) and nothing else.
    assert.deepEqual(readdirSync(join(PRINCIPLES, 'skills', s)).sort(), ['LICENSE', 'SKILL.md'], s);
    assert.equal(readFileSync(join(PRINCIPLES, 'skills', s, 'LICENSE'), 'utf8'), license, `${s}/LICENSE`);
  }
});

test('Comment Sicko can read and search history, and cannot change anything', () => {
  const policies = JSON.parse(readFileSync(join(PRINCIPLES, 'hooks', 'policies.json'), 'utf8'));
  const call = (tool_name: string, tool_input: object) =>
    evaluate(policies.agents['comment-sicko'], { tool_name, tool_input, cwd: '/repo' }, { CLAUDE_PROJECT_DIR: '/repo' }, policies.plugin_prefix).effect;
  assert.equal(call('Read', { file_path: '/repo/src/a.ts' }), 'allow');
  assert.equal(call('Read', { file_path: '/elsewhere/a.ts' }), 'deny');
  for (const c of ['git diff main...HEAD', 'git log -S retry -- src/a.ts', 'git blame src/a.ts', 'git status', 'cd sub && git diff', 'rg --pretty TODO src', 'cat src/a.ts | rg eslint-disable']) {
    assert.equal(call('Bash', { command: c }), 'allow', c);
  }
  for (const c of ['git commit -am x', 'git checkout -- .', 'git diff > src/a.ts', 'git diff --output=src/a.ts', 'rg --pre ./run TODO', 'rg --pre=./run TODO', 'rg --hostname-bin=./run TODO', 'sed -i s/a/b/ src/a.ts', 'cat a | tee src/a.ts', 'rm src/a.ts', 'npm run lint -- --fix', 'cat $(git ls-files)']) {
    assert.equal(call('Bash', { command: c }), 'deny', c);
  }
  for (const tool of ['Edit', 'Write']) assert.equal(call(tool, { file_path: '/repo/src/a.ts' }), 'deny', tool);
  assert.equal(call('Agent', { subagent_type: 'Explore' }), 'deny');
  assert.equal(call('AskUserQuestion', {}), 'deny');
});

test('installs, repeats and uninstalls on its own, without the engineering team', () => {
  const h = home();
  const r = inst(h, ['install', '--harness', 'all']);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.ok(!r.out.some((l) => l.startsWith('warning')), r.out.join('\n'));
  for (const p of ['.config/opencode/agents/comment-sicko.md', '.claude/agents/comment-sicko.md', '.claude/engineering-principles/guard.sh', '.codex/agents/comment-sicko.toml']) assert.ok(existsSync(join(h, p)), p);
  for (const root of ['.config/opencode/skills', '.claude/skills', '.agents/skills']) assert.deepEqual(readdirSync(join(h, root)).sort(), SKILLS, root);
  assert.match(readFileSync(join(h, '.codex/comment-sicko.config.toml'), 'utf8'), /^sandbox_mode = "read-only"$/m);
  assert.ok(!existsSync(join(h, '.config/engineering-team')));
  assert.match(inst(h, ['install', '--harness', 'all']).out.at(-1)!, /^0 change\(s\)/);
  assert.equal(inst(h, ['uninstall']).code, 0);
  assert.deepEqual(readdirSync(join(h, '.config/opencode/agents')), []);
  assert.deepEqual(readdirSync(join(h, '.agents/skills')), []);
});

test('the upstream license travels with the agent when only the agent is installed', () => {
  const h = home();
  assert.equal(inst(h, ['install', '--harness', 'all', '--components', 'agents,profiles,guard']).code, 0);
  const license = readFileSync(join(PRINCIPLES, 'LICENSE'), 'utf8').trim().split('\n').map((l) => `# ${l}`.trimEnd()).join('\n');
  for (const f of ['.config/opencode/agents/comment-sicko.md', '.claude/agents/comment-sicko.md', '.codex/agents/comment-sicko.toml', '.codex/comment-sicko.config.toml']) assert.ok(readFileSync(join(h, f), 'utf8').includes(license), f);
});

test('installs next to the engineering team; removing either leaves the other intact', () => {
  for (const [first, second] of [[inst, instTeam], [instTeam, inst]]) {
    const h = home();
    assert.equal(inst(h, ['install', '--harness', 'all']).code, 0);
    assert.equal(instTeam(h, ['install', '--harness', 'all']).code, 0);
    assert.equal(first(h, ['uninstall']).code, 0);
    const left = second(h, ['list']).out;
    assert.ok(left.length > 10 && left.every((l) => l.startsWith('ok ')), left.join('\n'));
  }
});
