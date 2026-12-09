import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { loadTeam } from '../scripts/lib/definitions.ts';
import { render, capabilities, EnforcementError, agentName, rulesFor } from '../scripts/lib/adapters.ts';
import { parseYaml, splitFrontmatter } from '../scripts/lib/yaml.ts';
import { PLUGIN, copyPlugin, edit, cleanup } from './helpers.ts';

after(cleanup);
const team = loadTeam(PLUGIN);
const file = (files: { path: string; content: string }[], p: string) => {
  const f = files.find((x) => x.path === p);
  assert.ok(f, `missing ${p}; have ${files.map((x) => x.path).join(', ')}`);
  return f.content;
};
const fm = (content: string) => parseYaml(splitFrontmatter(content).yaml) as Record<string, any>;

test('rendered files carry no model ids unless configured', () => {
  for (const harness of ['opencode', 'claude', 'codex'] as const) {
    for (const f of render(team, { harness, variant: 'plugin', models: {} }).files) assert.doesNotMatch(f.content, /^model[:= ]/m, `${harness} ${f.path} has no model`);
  }
});

test('OpenCode: rules keep their order within an action, because the last match wins', () => {
  const { files } = render(team, { harness: 'opencode', variant: 'standalone', models: { reviewer: 'openai/gpt-x' } });
  const reviewer = fm(file(files, 'agents/reviewer.md'));
  assert.equal(reviewer.mode, 'subagent');
  assert.equal(reviewer.model, 'openai/gpt-x');
  assert.equal(reviewer.steps, 60);
  const perms = reviewer.permissions as { action: string; resource: string; effect: string }[];
  const rules = (action: string) => perms.filter((p) => p.action === action).map((p) => `${p.resource}:${p.effect}`);
  assert.deepEqual(rules('subagent'), ['*:deny']);
  assert.deepEqual(rules('question'), ['*:deny']);
  assert.deepEqual(rules('edit'), ['*:deny', '*work/tasks/*/verification.md:allow', '*.scratch/*:allow']);
  assert.deepEqual(rules('external_directory'), ['*:deny'], 'outside_project maps to external_directory');
  const shell = rules('shell');
  assert.ok(shell.includes('git push *:deny') && shell.indexOf('gh *:deny') < shell.indexOf('gh pr view *:allow'), shell.join('\n'));
  const exec = fm(file(files, 'agents/executive.md'));
  assert.equal(exec.mode, 'primary');
  const sub = (exec.permissions as any[]).filter((p) => p.action === 'subagent');
  assert.deepEqual(sub.map((p) => `${p.resource}:${p.effect}`), ['*:deny', 'architect:allow', 'worker:allow', 'reviewer:allow', 'explore:allow']);
  assert.ok(!(exec.permissions as any[]).some((p) => p.action === 'question'), 'the executive may ask the owner');
  const cmd = fm(file(files, 'commands/team-resume.md'));
  assert.equal(cmd.agent, 'executive');
  assert.match(file(files, 'commands/team-resume.md'), /!`scripts\/team-status 2>&1 \|\|/);
});

test('Claude Code plugin: namespaced delegation, native tool removal, guard hook', () => {
  const { files, report } = render(team, { harness: 'claude', variant: 'plugin', models: {} });
  const worker = fm(file(files, 'agents/worker.md'));
  assert.equal(worker.name, 'worker');
  assert.equal(worker.disallowedTools, 'Agent, AskUserQuestion');
  assert.equal(worker.maxTurns, 100);
  assert.equal(worker.hooks, undefined, 'plugin agents ignore frontmatter hooks, so none are emitted');
  const exec = file(files, 'agents/executive.md');
  assert.match(exec, /`engineering-team:worker`/);
  assert.equal(fm(exec).disallowedTools, undefined);
  const hooks = JSON.parse(file(files, 'hooks/hooks.json'));
  const h = hooks.hooks.PreToolUse[0].hooks[0];
  assert.equal(h.onFailure, 'block', 'a failing guard blocks the call (fail closed)');
  assert.match(hooks.hooks.PreToolUse[0].matcher, /\bEdit\b.*\bBash\b.*\bAgent\b/);
  const policy = JSON.parse(file(files, 'hooks/policies.json'));
  assert.deepEqual(policy.agents.executive.delegates, ['architect', 'worker', 'reviewer', 'Explore']);
  assert.equal(policy.agents.reviewer.ask_user, false);
  assert.ok(report.every((r) => r.status !== 'prompt-only'), 'Claude Code enforces every rule (natively or through the guard)');
  assert.match(file(files, 'commands/resume.md'), /claude --agent engineering-team:executive/);
});

test('Claude Code standalone: agents carry the guard as a frontmatter hook', () => {
  const { files } = render(team, { harness: 'claude', variant: 'standalone', models: { worker: 'sonnet' }, guardDir: '/g' });
  const worker = fm(file(files, 'agents/worker.md'));
  assert.equal(worker.model, 'sonnet');
  const hook = worker.hooks.PreToolUse[0].hooks[0];
  assert.deepEqual([hook.command, ...hook.args], ['bash', '/g/guard.sh', '--policy', '/g/policies.json', '--agent', 'worker']);
  assert.equal(hook.onFailure, 'block');
  assert.ok(files.some((f) => f.path === 'engineering-team/policies.json'));
  assert.throws(() => render(team, { harness: 'claude', variant: 'standalone', models: {} }), /guardDir/);
});

test('Codex: prefixed names, subagents as agents, every agent as a profile, explicit prompt-only', () => {
  const { files, report } = render(team, { harness: 'codex', variant: 'standalone', models: { reviewer: 'gpt-x' } });
  assert.deepEqual(files.filter((f) => f.component === 'agent').map((f) => f.path).sort(), ['agents/team-architect.toml', 'agents/team-reviewer.toml', 'agents/team-worker.toml']);
  assert.deepEqual(files.filter((f) => f.component === 'profile').map((f) => f.path).sort(), ['team-architect.config.toml', 'team-executive.config.toml', 'team-reviewer.config.toml', 'team-worker.config.toml']);
  const rev = file(files, 'agents/team-reviewer.toml');
  assert.match(rev, /^name = "team-reviewer"$/m);
  assert.match(rev, /^model = "gpt-x"$/m);
  assert.match(file(files, 'team-reviewer.config.toml'), /^sandbox_mode = "workspace-write"$/m);
  assert.match(file(files, 'team-executive.config.toml'), /`team-worker`/);
  assert.equal(agentName(team, 'worker', 'codex'), 'team-worker', "never replaces Codex's built-in worker");
  assert.ok(report.some((r) => r.status === 'prompt-only'));
  assert.match(rev, /Codex cannot enforce these rules for an individual agent/);
});

test('fail closed: a guardrail a harness cannot enforce needs explicit acceptance', () => {
  const dir = copyPlugin();
  edit(join(dir, 'definitions', 'worker.md'), (s) => s.replace(/  codex:\n    accept_prompt_only:\n      reason: [^\n]*\n/, ''));
  const t = loadTeam(dir);
  assert.throws(() => render(t, { harness: 'codex', variant: 'standalone', models: {} }), (e: Error) =>
    e instanceof EnforcementError && /worker\.md: .* cannot be enforced by Codex .* add harness\.codex\.accept_prompt_only/.test(e.message));
  // Other harnesses and other agents are unaffected.
  assert.doesNotThrow(() => render(t, { harness: 'opencode', variant: 'standalone', models: {} }));
  assert.doesNotThrow(() => render(t, { harness: 'codex', variant: 'standalone', models: {}, only: ['reviewer'] }));
});

test('fail closed: a required rule is never downgraded, even with acceptance', () => {
  const dir = copyPlugin();
  edit(join(dir, 'definitions', 'reviewer.md'), (s) => s.replace('    resource: "{{git}} push *"\n    effect: deny', '    resource: "{{git}} push *"\n    effect: deny\n    level: required'));
  const t = loadTeam(dir);
  assert.throws(() => render(t, { harness: 'codex', variant: 'standalone', models: {} }), /required rule "shell `\{\{git\}\} push \*` → deny" cannot be enforced by Codex/);
  assert.doesNotThrow(() => render(t, { harness: 'claude', variant: 'plugin', models: {} }), 'Claude enforces it through the guard');
  assert.doesNotThrow(() => render(t, { harness: 'opencode', variant: 'standalone', models: {} }));
});

test('capabilities distinguish native, adapted and prompt-only', () => {
  const reviewer = team.agents.find((a) => a.id === 'reviewer')!;
  const statuses = (h: 'opencode' | 'claude' | 'codex') => new Set(capabilities(team, reviewer, h).filter((c) => c.capability.startsWith('edit')).map((c) => c.status));
  assert.deepEqual(statuses('opencode'), new Set(['native']));
  assert.deepEqual(statuses('claude'), new Set(['adapted']));
  assert.deepEqual(statuses('codex'), new Set(['prompt-only']));
});

test('every rule is stated in the instructions, whatever the harness enforces', () => {
  for (const harness of ['opencode', 'claude', 'codex'] as const) {
    const { files } = render(team, { harness, variant: 'plugin', models: {} });
    const reviewer = files.find((f) => f.component === 'agent' && f.id === 'reviewer') ?? files.find((f) => f.component === 'profile' && f.id === 'reviewer')!;
    for (const r of rulesFor(team, team.agents.find((a) => a.id === 'reviewer')!, harness)) {
      assert.ok(reviewer.content.includes(`${r.action} \`${r.resource}\`: ${r.effect}`), `${harness}: ${r.resource}`);
    }
  }
});

test('the guard policy covers every agent of the team, whichever are selected', () => {
  const { files } = render(team, { harness: 'claude', variant: 'standalone', models: {}, guardDir: '/g', only: ['worker'] });
  const policy = JSON.parse(file(files, 'engineering-team/policies.json'));
  assert.deepEqual(Object.keys(policy.agents).sort(), ['architect', 'executive', 'reviewer', 'worker']);
});
