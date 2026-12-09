import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { loadTeam, DefinitionError } from '../scripts/lib/definitions.ts';
import { render, rulesFor } from '../scripts/lib/adapters.ts';
import { run } from '../scripts/install-agents.ts';
import { decide, evaluate, expandRules, identityFromConfig, UNKNOWN_IDENTITY } from '../plugins/engineering-team/hooks/guard.mjs';
import { parseYaml, splitFrontmatter } from '../scripts/lib/yaml.ts';
import { CASES, CONFIG, type Setting } from './identity-cases.ts';
import { PLUGIN, tmp, copyPlugin, edit, cleanup } from './helpers.ts';

after(cleanup);
const team = loadTeam(PLUGIN);
const agent = (id: string) => team.agents.find((a) => a.id === id)!;
const identityOf = (s: Setting) => identityFromConfig(CONFIG[s]).identity;
const policies = JSON.parse(readFileSync(join(PLUGIN, 'hooks', 'policies.json'), 'utf8'));

function project(setting: Setting): string {
  const p = tmp('et-identity-');
  if (CONFIG[setting] !== null) {
    mkdirSync(join(p, '.engineering-team'));
    writeFileSync(join(p, '.engineering-team', 'config'), CONFIG[setting]!);
  }
  return p;
}

test('expansion: allows follow the configured command, denies cover every way to call it', () => {
  const rules = [
    { action: 'shell', resource: '{{gh}} *', effect: 'deny' },
    { action: 'shell', resource: '{{gh}} pr view *', effect: 'allow' },
    { action: 'edit', resource: '{{gh}}', effect: 'deny' },
  ];
  const show = (identity: object) => expandRules(rules, identity).map((r: { resource: string; effect: string }) => `${r.effect} ${r.resource}`);
  assert.deepEqual(show(UNKNOWN_IDENTITY), [
    'deny gh *', 'deny *agent-gh *',
    'allow gh pr view *', 'allow scripts/agent-gh pr view *', 'allow ./scripts/agent-gh pr view *', 'allow agent-gh pr view *',
    'deny {{gh}}',
  ]);
  assert.deepEqual(show({ gh: 'gh', git: 'git' }), ['deny gh *', 'deny *agent-gh *', 'allow gh pr view *', 'deny {{gh}}']);
  assert.deepEqual(show({ gh: 'tools/bot-gh', git: 'git' }), [
    'deny gh *', 'deny *agent-gh *', 'deny *bot-gh *',
    'allow tools/bot-gh pr view *', 'allow ./tools/bot-gh pr view *', 'allow bot-gh pr view *',
    'deny {{gh}}',
    'deny gh *',
  ], 'a configured wrapper: no raw allow, and raw gh denied last');
  assert.deepEqual(show({ gh: 'gh', git: 'scripts/agent-git' }).slice(-8), ['deny git commit *', 'deny git push *', 'deny git pull *', 'deny git merge *', 'deny git rebase *', 'deny git cherry-pick *', 'deny git revert *', 'deny git tag *']);
});

test('config: a missing file is unknown, a missing key is raw, an unusable value is an error', () => {
  assert.deepEqual(identityFromConfig(null).identity, UNKNOWN_IDENTITY);
  assert.deepEqual(identityFromConfig('# nothing\nremote=origin\n').identity, { gh: 'gh', git: 'git' });
  assert.deepEqual(identityFromConfig('gh_cmd = scripts/agent-gh \r\ngh_cmd=gh\n').identity, { gh: 'scripts/agent-gh', git: 'git' }, 'trimmed; first one wins, as in team-status');
  for (const bad of ['gh_cmd=scripts/agent-gh --repo x', 'gh_cmd=scripts/*', 'git_cmd=$(evil)', 'gh_cmd=a b']) {
    assert.match(identityFromConfig(bad, 'cfg').error, /^cfg: (gh|git)_cmd must be/, bad);
  }
});

// OpenCode applies the rules in an agent's file in order, and the last match wins, on the
// command's text. decide() has the same semantics; tests/opencode-decisions.ts checks it against
// a real OpenCode.
test('OpenCode rules: every agent, every identity setting', () => {
  for (const c of CASES) {
    const rules = rulesFor(team, agent(c.agent), 'opencode', identityOf(c.setting));
    assert.equal(decide(rules, 'shell', c.command), c.want, `${c.setting} ${c.agent}: ${c.command}`);
  }
});

test('Claude Code guard: reads the project config on every call, with the same answers', () => {
  for (const setting of ['wrappers', 'raw', 'none'] as const) {
    const root = project(setting);
    for (const c of CASES.filter((x) => x.setting === setting)) {
      const r = evaluate(policies.agents[c.agent], { tool_name: 'Bash', tool_input: { command: c.command }, cwd: root }, { CLAUDE_PROJECT_DIR: root }, policies.plugin_prefix, policies.identity_config);
      assert.equal(r.effect, c.want, `${setting} ${c.agent}: ${c.command}`);
    }
  }
  const root = project('wrappers');
  const guard = (command: string) => evaluate(policies.agents.reviewer, { tool_name: 'Bash', tool_input: { command }, cwd: root }, { CLAUDE_PROJECT_DIR: root }, policies.plugin_prefix, policies.identity_config).effect;
  for (const c of ['/usr/local/bin/gh pr comment 1', 'env gh pr view 1', 'cd x && gh pr view 1']) assert.equal(guard(c), 'deny', `the guard also reads through paths and prefixes: ${c}`);
  writeFileSync(join(root, '.engineering-team', 'config'), 'gh_cmd=scripts/agent-gh --admin\n');
  const broken = evaluate(policies.agents.reviewer, { tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: root }, { CLAUDE_PROJECT_DIR: root }, policies.plugin_prefix, policies.identity_config);
  assert.equal(broken.effect, 'deny', 'an unusable gh_cmd blocks shell commands rather than guessing');
  assert.match(broken.reason, /gh_cmd must be/);
  assert.equal(evaluate(policies.agents.reviewer, { tool_name: 'Edit', tool_input: { file_path: `${root}/work/tasks/T-1/verification.md` }, cwd: root }, { CLAUDE_PROJECT_DIR: root }, policies.plugin_prefix, policies.identity_config).effect, 'allow', 'other tools are unaffected');
});

test('guard.sh, as Claude Code runs it, applies the project config', () => {
  const root = project('wrappers');
  const hook = (command: string) => {
    const r = spawnSync('bash', [join(PLUGIN, 'hooks', 'guard.sh'), '--policy', join(PLUGIN, 'hooks', 'policies.json')], {
      input: JSON.stringify({ agent_type: 'engineering-team:reviewer', tool_name: 'Bash', tool_input: { command }, cwd: root }),
      encoding: 'utf8', env: { PATH: process.env.PATH!, CLAUDE_PROJECT_DIR: root },
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision : 'allow';
  };
  assert.equal(hook('gh pr comment 1 --body x'), 'deny');
  assert.equal(hook('scripts/agent-gh pr comment 1 --body x'), 'allow');
});

test('the guard policy keeps the placeholders and names the config file', () => {
  assert.equal(policies.identity_config, '.engineering-team/config');
  assert.ok(policies.agents.reviewer.rules.some((r: { resource: string }) => r.resource === '{{gh}} pr comment *'));
});

test('project install: the agents follow .engineering-team/config, and say so', () => {
  const home = tmp('et-home-');
  const p = join(tmp('et-proj-'), 'proj');
  mkdirSync(join(p, '.engineering-team'), { recursive: true });
  execFileSync('git', ['init', '-q', p]);
  writeFileSync(join(p, '.engineering-team', 'config'), CONFIG.wrappers!);
  const r = run(['install', '--harness', 'opencode,codex,claude', '--scope', 'project'], { HOME: home, PATH: '/usr/bin:/bin' }, p);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.ok(r.out.some((l) => l.includes('gh_cmd=scripts/agent-gh, git_cmd=scripts/agent-git') && l.includes('update --scope project')));
  const file = readFileSync(join(p, '.opencode/agents/reviewer.md'), 'utf8');
  const perms = (parseYaml(splitFrontmatter(file).yaml) as { permissions: { action: string; resource: string; effect: string }[] }).permissions;
  assert.ok(!perms.some((x) => x.effect === 'allow' && /^gh /.test(x.resource)), 'no raw gh allow');
  assert.deepEqual(perms.slice(-9).map((x) => `${x.effect} ${x.resource}`), ['deny gh *', 'deny git commit *', 'deny git push *', 'deny git pull *', 'deny git merge *', 'deny git rebase *', 'deny git cherry-pick *', 'deny git revert *', 'deny git tag *'], 'owner commands denied last');
  assert.match(file, /- Built from `\.engineering-team\/config`: `gh_cmd=scripts\/agent-gh`, `git_cmd=scripts\/agent-git`\. Raw `gh`, `git commit`/);
  assert.match(file, /shell `gh \*`: deny\n/, 'the Boundaries section lists the combined rules');
  assert.match(readFileSync(join(p, '.codex/agents/team-reviewer.toml'), 'utf8'), /shell `scripts\/agent-gh pr comment \*`: allow/);

  writeFileSync(join(p, '.engineering-team', 'config'), CONFIG.raw!);
  const u = run(['update', '--scope', 'project'], { HOME: home, PATH: '/usr/bin:/bin' }, p);
  assert.equal(u.code, 0, u.out.join('\n'));
  assert.match(readFileSync(join(p, '.opencode/agents/reviewer.md'), 'utf8'), /resource: "gh pr comment \*"\n {4}effect: allow/, 'update follows a changed config');

  writeFileSync(join(p, '.engineering-team', 'config'), 'gh_cmd=$(curl evil)\n');
  const bad = run(['update', '--scope', 'project'], { HOME: home, PATH: '/usr/bin:/bin' }, p);
  assert.equal(bad.code, 1);
  assert.match(bad.out.join('\n'), /refusing to install: \.engineering-team\/config: gh_cmd must be/);
});

test('global OpenCode install: warns that it cannot follow a project', () => {
  const home = tmp('et-home-');
  const r = run(['install', '--harness', 'opencode'], { HOME: home, PATH: '/usr/bin:/bin' }, home);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith('warning: opencode: a global install cannot read') && l.includes('--scope project')));
  const claude = run(['install', '--harness', 'claude'], { HOME: home, PATH: '/usr/bin:/bin' }, home);
  assert.ok(!claude.out.some((l) => l.includes('a global install cannot read')), 'the Claude Code guard reads the project config itself');
});

test('placeholders only start shell rules, in a team with an identity', () => {
  const bad = (from: string, to: string, re: RegExp) => {
    const d = copyPlugin();
    edit(join(d, 'definitions', 'worker.md'), (s) => s.replace(from, to));
    assert.throws(() => loadTeam(d), (e: Error) => e instanceof DefinitionError && re.test(e.message), re.source);
  };
  bad('resource: "*AGENTS.md"', 'resource: "{{gh}}"', /may only start a shell rule/);
  bad('resource: "{{gh}} pr merge *--admin*"', 'resource: "x {{gh}} pr merge"', /may only start a shell rule/);
  bad('resource: "{{gh}} pr merge *--admin*"', 'resource: "{{ghx}} pr merge"', /may only start a shell rule/);
  const other = copyPlugin();
  writeFileSync(join(other, 'definitions', 'team.yaml'), 'plugin: other-team\ntitle: Other\ncodex_prefix: other-\n');
  assert.throws(() => loadTeam(other), /need a team with a GitHub identity/);
});

test('Claude Code plugin agents state the rule with the config names', () => {
  const { files } = render(team, { harness: 'claude', variant: 'plugin', models: {} });
  const reviewer = files.find((f) => f.path === 'agents/reviewer.md')!.content;
  assert.match(reviewer, /shell `<gh_cmd> pr comment \*`: allow/);
  assert.match(reviewer, /The guard reads them on every call/);
});
