import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { run } from '../scripts/install-agents.ts';
import { evaluate } from '../plugins/engineering-team/hooks/guard.mjs';
import { parseYaml, splitFrontmatter } from '../scripts/lib/yaml.ts';
import { tmp, cleanup } from './helpers.ts';

after(cleanup);

const REVIEWER_LAYER = `---
model:
  opencode: example/reviewer-model
  claude: opus
  codex: example-codex-model
permissions:
  - action: shell
    resource: "{{gh}} pr comment *"
    effect: deny
  - action: shell
    resource: "gh auth status"
    effect: allow
opencode_permissions:
  - action: notion_*
    resource: "*"
    effect: deny
---

Post the verdict as a review summary in \`verification.md\` only; this project reads PR comments as noise.

### Extra checks
- Run \`make audit\`.
`;

function setup(layers: Record<string, string> = { reviewer: REVIEWER_LAYER }) {
  const home = tmp('et-home-');
  const p = join(tmp('et-proj-'), 'proj');
  mkdirSync(join(p, '.engineering-team', 'agents'), { recursive: true });
  execFileSync('git', ['init', '-q', p]);
  writeFileSync(join(p, '.engineering-team', 'config'), 'gh_cmd=scripts/agent-gh\ngit_cmd=scripts/agent-git\n');
  for (const [id, text] of Object.entries(layers)) writeFileSync(join(p, '.engineering-team', 'agents', `${id}.md`), text);
  const inst = (...args: string[]) => run([...args, '--scope', 'project'], { HOME: home, PATH: '/usr/bin:/bin' }, p);
  return { home, p, inst };
}
const fm = (text: string) => parseYaml(splitFrontmatter(text).yaml) as Record<string, any>;
const snapshot = (dir: string) => readdirSync(dir).map((f) => `${f}:${readFileSync(join(dir, f), 'utf8')}:${statSync(join(dir, f)).mtimeMs}`).join('|');

test('OpenCode: one agent file, project rules after the shared ones, its model and its section', () => {
  const { p, inst } = setup();
  const models = join(p, 'models.json');
  writeFileSync(models, JSON.stringify({ models: { opencode: { reviewer: 'other/model' } } }));
  const r = inst('install', '--harness', 'opencode', '--config', models);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.ok(r.out.includes('layer: .engineering-team/agents/reviewer.md: 2 rule(s), applied last; 1 OpenCode-only rule(s); model for opencode, claude, codex; a "This project" section'), r.out.join('\n'));
  const text = readFileSync(join(p, '.opencode/agents/reviewer.md'), 'utf8');
  const meta = fm(text);
  assert.equal(meta.model, 'example/reviewer-model', "the project's layer wins over the installation's models");
  const rules = (meta.permissions as { action: string; resource: string; effect: string }[]).map((x) => `${x.effect} ${x.action} ${x.resource}`);
  assert.deepEqual(rules.slice(-14), [
    'allow shell agent-gh run list *',
    'deny shell gh *', 'deny shell git commit *', 'deny shell git push *', 'deny shell git pull *', 'deny shell git merge *',
    'deny shell git rebase *', 'deny shell git cherry-pick *', 'deny shell git revert *', 'deny shell git tag *',
    'deny shell gh pr comment *', 'deny shell *agent-gh pr comment *', 'allow shell gh auth status',
    'deny notion_* *',
  ], 'shared rules, then the owner-command denies, then the layer');
  assert.match(text, /# Generated from definitions\/reviewer\.md and this project's \.engineering-team\/agents\/reviewer\.md by scripts\/install-agents\.ts/);
  const section = text.indexOf('\n## This project\n\nPost the verdict');
  assert.ok(section > 0 && section < text.indexOf('\n## Boundaries'), 'the section comes before the Boundaries');
  assert.match(text, /### Extra checks/);
  assert.match(text, /- Then this project's rules, from `\.engineering-team\/agents\/reviewer\.md`\. They come last, so they win:\n {2}- shell `gh pr comment \*`: deny\n {2}- shell `\*agent-gh pr comment \*`: deny\n {2}- shell `gh auth status`: allow\n {2}- notion_\* `\*`: deny\n/);
  assert.doesNotMatch(readFileSync(join(p, '.opencode/agents/worker.md'), 'utf8'), /This project/, 'agents without a layer are unchanged');
});

test('Claude Code: the guard applies the project rules last; OpenCode-only rules are named as not applied', () => {
  const { p, inst } = setup();
  assert.equal(inst('install', '--harness', 'claude').code, 0);
  const policy = JSON.parse(readFileSync(join(p, '.claude/engineering-team/policies.json'), 'utf8'));
  assert.deepEqual(policy.agents.reviewer.project_rules, [
    { action: 'shell', resource: '{{gh}} pr comment *', effect: 'deny' },
    { action: 'shell', resource: 'gh auth status', effect: 'allow' },
  ]);
  const decide = (command: string) => evaluate(policy.agents.reviewer, { tool_name: 'Bash', tool_input: { command }, cwd: p }, { CLAUDE_PROJECT_DIR: p }, policy.plugin_prefix, policy.identity_config).effect;
  assert.equal(decide('scripts/agent-gh pr comment 1 --body x'), 'deny', 'the layer narrows a shared allow');
  assert.equal(decide('gh auth status'), 'allow', 'the layer wins over the owner-command denies');
  assert.equal(decide('gh pr view 1'), 'deny');
  assert.equal(decide('scripts/agent-gh pr view 1'), 'allow');
  const text = readFileSync(join(p, '.claude/agents/reviewer.md'), 'utf8');
  assert.equal(fm(text).model, 'opus');
  assert.match(text, /## This project\n\nPost the verdict/);
  assert.match(text, /`\.engineering-team\/agents\/reviewer\.md` also has rules for OpenCode only \(`opencode_permissions`\); Claude Code does not apply them\./);
});

test('Codex: the section and model; the rules are instructions', () => {
  const { p, inst } = setup();
  assert.equal(inst('install', '--harness', 'codex').code, 0);
  const text = readFileSync(join(p, '.codex/agents/team-reviewer.toml'), 'utf8');
  assert.match(text, /^model = "example-codex-model"$/m);
  assert.match(text, /## This project\n\nPost the verdict/);
  assert.match(text, /shell `gh auth status`: allow/);
});

test('install, update and uninstall never write or delete the layer; list shows what it made stale', () => {
  const { p, inst } = setup({ reviewer: REVIEWER_LAYER, worker: 'Run `make check` before `status: in-review`.\n' });
  const layers = join(p, '.engineering-team', 'agents');
  const before = snapshot(layers);
  assert.equal(inst('install', '--harness', 'opencode').code, 0);
  assert.match(readFileSync(join(p, '.opencode/agents/worker.md'), 'utf8'), /## This project\n\nRun `make check`/, 'a layer may be only text');
  assert.ok(inst('list').out.every((l) => !l.startsWith('stale')));
  writeFileSync(join(layers, 'worker.md'), 'Run `make test` instead.\n');
  const after1 = snapshot(layers);
  const list = inst('list');
  assert.ok(list.out.some((l) => /^stale .*\.opencode\/agents\/worker\.md$/.test(l)), list.out.join('\n'));
  assert.ok(!list.out.some((l) => /^stale .*reviewer\.md$/.test(l)));
  assert.ok(list.out.some((l) => l.includes('run update --scope project')));
  assert.equal(inst('update').code, 0);
  assert.match(readFileSync(join(p, '.opencode/agents/worker.md'), 'utf8'), /make test/);
  assert.ok(inst('list').out.every((l) => !l.startsWith('stale')));
  assert.equal(inst('uninstall').code, 0);
  assert.ok(!existsSync(join(p, '.opencode/agents/worker.md')));
  assert.equal(snapshot(layers), after1, 'the layer files are untouched');
  assert.notEqual(before, after1);
});

test('a hand edit to a generated agent is still a conflict, not overwritten by a layer change', () => {
  const { p, inst } = setup();
  assert.equal(inst('install', '--harness', 'opencode').code, 0);
  const file = join(p, '.opencode/agents/reviewer.md');
  writeFileSync(file, readFileSync(file, 'utf8') + '\nmine\n');
  writeFileSync(join(p, '.engineering-team/agents/reviewer.md'), 'New text.\n');
  const r = inst('update');
  assert.equal(r.code, 1);
  assert.match(readFileSync(file, 'utf8'), /mine/);
  assert.ok(inst('list').out.some((l) => /^modified .*reviewer\.md$/.test(l)));
});

test('invalid layers stop the install and write nothing', () => {
  const cases: [Record<string, string>, RegExp][] = [
    [{ reviwer: 'x\n' }, /reviwer\.md: no agent 'reviwer' in engineering-team/],
    [{ 'notes.txt': 'x' } as Record<string, string>, /notes\.txt: not a layer file/],
    [{ reviewer: '---\npermission:\n  - action: shell\n---\n' }, /unknown field 'permission'/],
    [{ reviewer: '---\nmodel:\n  opencode: "bad model"\n---\n' }, /model\.opencode: must be a model id/],
    [{ reviewer: '---\nmodel:\n  cursor: x\n---\n' }, /model: unknown field 'cursor'/],
    [{ reviewer: '---\npermissions:\n  - action: shell\n    resource: "x {{gh}}"\n    effect: deny\n---\n' }, /may only start a shell rule/],
    [{ reviewer: '---\nopencode_permissions:\n  - action: "a b"\n    resource: "*"\n    effect: deny\n---\n' }, /'action' must be an OpenCode permission name/],
    [{ reviewer: '## Mine\n' }, /use ### or deeper headings/],
  ];
  for (const [layers, re] of cases) {
    const { p, inst } = setup({});
    for (const [id, text] of Object.entries(layers)) writeFileSync(join(p, '.engineering-team', 'agents', id.includes('.') ? id : `${id}.md`), text);
    const r = inst('install', '--harness', 'opencode');
    assert.equal(r.code, 1, JSON.stringify(layers));
    assert.match(r.out.join('\n'), re);
    assert.ok(!existsSync(join(p, '.opencode')), 'nothing written');
  }
});

test('a required project rule that Codex cannot enforce stops the Codex install only', () => {
  const { inst } = setup({ reviewer: '---\npermissions:\n  - action: shell\n    resource: "make deploy*"\n    effect: deny\n    level: required\n---\n' });
  const codex = inst('install', '--harness', 'codex');
  assert.equal(codex.code, 1);
  assert.match(codex.out.join('\n'), /required rule "shell `make deploy\*` → deny" cannot be enforced by Codex/);
  assert.equal(inst('install', '--harness', 'opencode,claude').code, 0);
});

test('a global install ignores project layers', () => {
  const { home, p } = setup();
  const r = run(['install', '--harness', 'opencode'], { HOME: home, PATH: '/usr/bin:/bin' }, p);
  assert.equal(r.code, 0);
  assert.doesNotMatch(readFileSync(join(home, '.config/opencode/agents/reviewer.md'), 'utf8'), /This project/);
  rmSync(home, { recursive: true });
});
