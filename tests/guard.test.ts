import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { wildcard, evaluate, agentFor, decide } from '../plugins/engineering-team/hooks/guard.mjs';
import { PLUGIN, tmp, cleanup } from './helpers.ts';

after(cleanup);

const policyFile = join(PLUGIN, 'hooks', 'policies.json');
const policies = JSON.parse(readFileSync(policyFile, 'utf8'));
const env = { CLAUDE_PROJECT_DIR: '/repo' };
const call = (agent: string, tool_name: string, tool_input: object, cwd = '/repo') =>
  evaluate(policies.agents[agent], { tool_name, tool_input, cwd }, env, policies.plugin_prefix);

test('wildcards match OpenCode semantics', () => {
  assert.ok(wildcard('*', 'a/b/c'));
  assert.ok(wildcard('*work/tasks/*/verification.md', '/repo/.worktrees/T-0001/work/tasks/T-0001-x/verification.md'));
  assert.ok(!wildcard('*work/tasks/*/verification.md', '/repo/work/tasks/T-0001-x/result.md'));
  assert.ok(wildcard('git push *', 'git push'), "a trailing ' *' also matches the bare command");
  assert.ok(wildcard('git push *', 'git push origin main'));
  assert.ok(!wildcard('git push *', 'git pushx'));
  assert.ok(wildcard('a?c', 'abc') && !wildcard('a?c', 'abbc'));
  assert.ok(wildcard('x.y+(z)', 'x.y+(z)') && !wildcard('x.y', 'xzy'), 'regex characters are literal');
  assert.equal(decide([{ action: 'edit', resource: '*', effect: 'deny' }, { action: 'edit', resource: '*.md', effect: 'allow' }], 'edit', 'a.md'), 'allow', 'last match wins');
});

test('every command in a line is checked; text is not; what cannot be analysed is refused', () => {
  for (const c of ['cd x && git push', 'git status; git push origin t-1 | cat', 'FOO=1 BAR="a b" env git push', '(git push)', 'echo $(git push)', 'echo `git push`', 'eval "git push"', 'bash -c "git push"', 'sh -lc x', 'diff <(a) <(b)', 'echo "unterminated', 'xargs git push']) {
    assert.equal(call('reviewer', 'Bash', { command: c }).effect, 'deny', c);
  }
  for (const c of ["echo 'a && git push' \"c; git push\"", "echo '$(git push)'", 'make 2>&1 >log']) assert.equal(call('reviewer', 'Bash', { command: c }).effect, 'allow', c);
});

test('reviewer: may write only verification.md and scratch; may not commit, push or merge', () => {
  assert.equal(call('reviewer', 'Write', { file_path: '/repo/src/app.ts' }).effect, 'deny');
  assert.equal(call('reviewer', 'Edit', { file_path: 'work/tasks/T-0001-x/verification.md' }).effect, 'allow');
  assert.equal(call('reviewer', 'Edit', { file_path: '/repo/.worktrees/T-0001/work/tasks/T-0001-x/verification.md' }).effect, 'allow');
  assert.equal(call('reviewer', 'Write', { file_path: '/repo/.scratch/T-0001/review/x' }).effect, 'allow');
  assert.equal(call('reviewer', 'Write', { file_path: '/tmp/elsewhere' }).effect, 'deny', 'outside the project');
  assert.equal(call('reviewer', 'Write', { file_path: '/repo/../etc/x' }).effect, 'deny', 'path traversal resolves outside');
  assert.equal(call('reviewer', 'Bash', { command: 'git diff origin/main && npm test' }).effect, 'allow');
  for (const c of ['git push origin x', 'git commit -m x', 'npm test && git push', 'gh pr merge 3', '/usr/bin/git push', 'scripts/agent-git push -u origin x', 'gh pr review --approve 3']) {
    const r = call('reviewer', 'Bash', { command: c });
    assert.equal(r.effect, 'deny', c);
    assert.match(r.reason, /denied/);
  }
  for (const c of ['gh pr view 3', 'gh pr diff 3', 'gh pr checks 3', 'gh pr comment 3 --body x', 'scripts/agent-gh pr comment 3 --body x']) {
    assert.equal(call('reviewer', 'Bash', { command: c }).effect, 'allow', c);
  }
  assert.equal(call('reviewer', 'Bash', { command: 'echo $(git push)' }).effect, 'deny', 'cannot be analysed and the reviewer has shell rules');
  assert.equal(call('reviewer', 'AskUserQuestion', {}).effect, 'deny');
  assert.equal(call('reviewer', 'Agent', { subagent_type: 'Explore' }).effect, 'deny');
});

test('shell rules see through ordinary ways of writing the same command', () => {
  for (const c of [
    'git -C /repo/.worktrees/T-1 push', "git -C 'a dir' push origin x", 'git -c user.name=x commit -m y', 'git --no-pager -C . push', '/usr/bin/git -C . push',
    'if true; then git push; fi', '{ git push; }', '! git push', 'while true; do git push; done', 'env -i git push', 'env --ignore-environment git push', 'exec -c git push', 'command time -v git push', 'timeout 30 git push', 'timeout -k 5 30 git push', "git -c user.name='Jane Doe' commit -m x", 'env -Sscripts/agent-git push origin x', 'echo a\ngit push',
  ]) assert.equal(call('reviewer', 'Bash', { command: c }).effect, 'deny', c);
  for (const c of ['git -C /repo/.worktrees/T-1 diff', 'if git diff --quiet; then echo same; fi', 'timeout 30 npm test', "rg 'git push' docs"]) assert.equal(call('reviewer', 'Bash', { command: c }).effect, 'allow', c);
});

test('an agent limited to listed commands cannot hide another one behind a wrapper', () => {
  const policy = { rules: [{ action: 'shell', resource: '*', effect: 'deny' }, { action: 'shell', resource: 'git diff *', effect: 'allow' }] };
  const effect = (command: string) => evaluate(policy, { tool_name: 'Bash', tool_input: { command }, cwd: '/repo' }, env, 'x:').effect;
  assert.equal(effect('git diff main'), 'allow');
  for (const c of ['env -Srm git diff', 'command time -osrc/a.ts git diff', 'GIT_EXTERNAL_DIFF=./run git diff', 'X=1>src/a.ts', 'git -c diff.external=./run diff']) assert.equal(effect(c), 'deny', c);
});

test('edits are checked for every edit tool, and refused without a path', () => {
  assert.equal(call('worker', 'Write', { file_path: '/elsewhere/x' }).effect, 'deny', 'outside the project');
  assert.equal(call('worker', 'NotebookEdit', { notebook_path: '/repo/docs/decisions/x.ipynb' }).effect, 'deny');
  assert.equal(call('worker', 'NotebookEdit', { notebook_path: '/repo/notes.ipynb' }).effect, 'allow');
  assert.equal(call('worker', 'Write', {}).effect, 'deny');
});

test('Claude Code sends the guard every tool that it decides on', () => {
  const { matcher } = JSON.parse(readFileSync(join(PLUGIN, 'hooks', 'hooks.json'), 'utf8')).hooks.PreToolUse[0];
  for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'Read', 'Glob', 'Grep', 'Agent', 'Task', 'AskUserQuestion']) assert.match(tool, new RegExp(`^(${matcher})$`));
});

test('worker: governance files are off limits; product code is not', () => {
  for (const p of ['/repo/AGENTS.md', '/repo/.worktrees/T-0002/AGENTS.md', '/repo/docs/decisions/D-0001-x.md', '/repo/docs/adr/0001-x.md', '/repo/adr/0001-x.md', 'adr/0001-x.md', '/repo/docs/architecture/decisions/0001-x.md', '/repo/.engineering-team/config', '/repo/.claude/settings.json', '/repo/work/tasks/T-0002-x/verification.md']) {
    assert.equal(call('worker', 'Edit', { file_path: p }).effect, 'deny', p);
  }
  for (const p of ['/repo/.worktrees/T-0002/src/feature.ts', '/repo/src/quadr/x.ts']) assert.equal(call('worker', 'Write', { file_path: p }).effect, 'allow', p);
  assert.equal(call('worker', 'Bash', { command: 'git push -u origin t-0002-x' }).effect, 'allow');
  assert.equal(call('worker', 'Bash', { command: 'git push --force origin t-0002-x' }).effect, 'deny');
  assert.equal(call('worker', 'Bash', { command: 'git push origin t-0002-x --force' }).effect, 'deny');
  assert.equal(call('worker', 'Bash', { command: 'git push -f origin x' }).effect, 'deny');
  assert.equal(call('worker', 'Bash', { command: 'gh pr merge 4 --squash --admin' }).effect, 'deny');
  assert.equal(call('worker', 'Read', { file_path: '/Users/someone/.ssh/id_rsa' }).effect, 'deny', 'reads outside the project');
});

test('architect: writes research, experiments and its own records; never the tooling that checks the work', () => {
  for (const p of ['/repo/scripts/work-check', '/repo/scripts/agent-gh', '/repo/.worktrees/T-0003/scripts/team-status', '/repo/tools/scripts/x.sh', '/repo/src/app.ts', '/repo/work/tasks/T-0003-x/verification.md', '/repo/.engineering-team/config']) {
    assert.equal(call('architect', 'Edit', { file_path: p }).effect, 'deny', p);
  }
  for (const p of ['/repo/experiments/T-0003/run.sh', '/repo/.worktrees/T-0003/experiments/T-0003/scripts/bench.sh', '/repo/docs/research/R-0001.md', '/repo/.scratch/T-0003/x', '/repo/work/tasks/T-0003-x/result.md']) {
    assert.equal(call('architect', 'Write', { file_path: p }).effect, 'allow', p);
  }
  assert.equal(call('architect', 'Bash', { command: 'scripts/work-check lint' }).effect, 'allow', 'it may still run the scripts');
});

test('no agent that pushes can force-push or bypass branch protection, however it is written', () => {
  for (const agent of ['executive', 'architect', 'worker']) {
    for (const c of ['git push -f', 'git push origin x -f', 'git push --force', 'git push origin x --force-with-lease', 'git push origin +x', 'gh pr merge 4 --admin', 'gh pr merge --admin 4', 'scripts/agent-gh pr merge --admin 4']) {
      assert.equal(call(agent, 'Bash', { command: c }).effect, 'deny', `${agent}: ${c}`);
    }
    for (const c of ['git push', 'git push -u origin t-0001-fix', 'git push origin t-0001-force-field', 'gh pr merge 4 --squash --delete-branch']) {
      assert.equal(call(agent, 'Bash', { command: c }).effect, 'allow', `${agent}: ${c}`);
    }
  }
});

test('executive: delegation allowlist, plugin-scoped names accepted', () => {
  assert.equal(call('executive', 'Agent', { subagent_type: 'engineering-team:worker' }).effect, 'allow');
  assert.equal(call('executive', 'Agent', { subagent_type: 'reviewer' }).effect, 'allow');
  assert.equal(call('executive', 'Task', { subagent_type: 'Explore' }).effect, 'allow');
  assert.equal(call('executive', 'Agent', { subagent_type: 'general-purpose' }).effect, 'deny');
  assert.equal(call('executive', 'Agent', {}).effect, 'deny', 'the default agent is not on the list');
  assert.equal(call('executive', 'AskUserQuestion', {}).effect, 'allow');
  assert.equal(call('executive', 'Write', { file_path: '/repo/work/LOG.md' }).effect, 'allow');
});

test('only engineering-team agents are governed', () => {
  assert.equal(agentFor(policies, { agent_type: 'engineering-team:worker' }), 'worker');
  assert.equal(agentFor(policies, { agent_type: 'worker' }), null, 'a bare name may be an unrelated agent');
  assert.equal(agentFor(policies, { agent_type: 'other-plugin:worker' }), null);
  assert.equal(agentFor(policies, {}), null);
  assert.equal(agentFor(policies, { agent_type: 'anything' }, 'reviewer'), 'reviewer', 'standalone installs name the agent');
});

const guardSh = join(PLUGIN, 'hooks', 'guard.sh');
const BASH = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim();
function runGuard(input: object, args: string[] = [], pathEnv = process.env.PATH!) {
  return spawnSync(BASH, [guardSh, '--policy', policyFile, ...args], {
    input: JSON.stringify(input), encoding: 'utf8', env: { PATH: pathEnv, CLAUDE_PROJECT_DIR: '/repo' },
  });
}

test('guard.sh: denies with a hook decision, stays silent otherwise', () => {
  const deny = runGuard({ agent_type: 'engineering-team:reviewer', tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: '/repo' });
  assert.equal(deny.status, 0);
  const out = JSON.parse(deny.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /engineering-team \(reviewer\)/);
  const allow = runGuard({ agent_type: 'engineering-team:reviewer', tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: '/repo' });
  assert.equal(allow.status, 0);
  assert.equal(allow.stdout, '', 'no output: no objection, normal permissions apply');
  const other = runGuard({ agent_type: 'someone-else', tool_name: 'Bash', tool_input: { command: 'git push' } });
  assert.equal(other.status, 0);
  assert.equal(other.stdout, '');
  const standalone = runGuard({ tool_name: 'Write', tool_input: { file_path: '/repo/src/x' }, cwd: '/repo' }, ['--agent', 'reviewer']);
  assert.equal(JSON.parse(standalone.stdout).hookSpecificOutput.permissionDecision, 'deny');
});

test('guard.sh: fails closed for team agents when node is missing, and only for them', () => {
  // A PATH with only what guard.sh needs, and no node.
  const noNode = tmp('et-nonode-');
  for (const tool of ['cat', 'dirname']) {
    const real = spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    symlinkSync(real, join(noNode, tool));
  }
  assert.notEqual(spawnSync(BASH, ['-c', 'command -v node'], { env: { PATH: noNode } }).status, 0, 'precondition: no node on this PATH');
  const team = runGuard({ agent_type: 'engineering-team:worker', tool_name: 'Edit', tool_input: { file_path: '/repo/x' } }, [], noNode);
  assert.equal(team.status, 2, 'exit 2 blocks the call');
  assert.match(team.stderr, /node is not on PATH/);
  const other = runGuard({ agent_type: 'my-agent', tool_name: 'Edit', tool_input: { file_path: '/repo/x' } }, [], noNode);
  assert.equal(other.status, 0, 'other agents are unaffected');
  const main = runGuard({ tool_name: 'Edit', tool_input: { file_path: '/repo/x' } }, [], noNode);
  assert.equal(main.status, 0, 'the main session is unaffected');
});

test('guard.mjs: bad policy or input blocks rather than allows', () => {
  const r = spawnSync('node', [join(PLUGIN, 'hooks', 'guard.mjs'), '--policy', '/nonexistent.json'], { input: '{}', encoding: 'utf8' });
  assert.equal(r.status, 2);
  const bad = spawnSync('node', [join(PLUGIN, 'hooks', 'guard.mjs'), '--policy', policyFile], { input: 'not json', encoding: 'utf8' });
  assert.equal(bad.status, 2);
  const unreadable = join(tmp('et-policy-'), 'policies.json');
  for (const [text, what] of [[null, 'missing'], ['{', 'truncated'], ['{"version":1,"agents":{}}', 'without a plugin prefix']] as const) {
    if (text !== null) writeFileSync(unreadable, text);
    const p = spawnSync(BASH, [guardSh, '--policy', unreadable], { input: JSON.stringify({ agent_type: 'engineering-team:worker', tool_name: 'Read', tool_input: {} }), encoding: 'utf8' });
    assert.equal(p.status, 2, `plugin mode, policy ${what}`);
  }
  const unknown = spawnSync('node', [join(PLUGIN, 'hooks', 'guard.mjs'), '--policy', policyFile, '--agent', 'ghost'], { input: '{}', encoding: 'utf8' });
  assert.equal(unknown.status, 2);
});
