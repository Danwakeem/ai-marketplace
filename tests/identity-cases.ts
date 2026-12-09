// What each agent may run for each GitHub identity setting in .engineering-team/config.
// Shared by tests/identity.test.ts (the generator's rules and the Claude Code guard) and
// tests/opencode-decisions.ts (a real OpenCode server, opt-in). Commands are never run.

export type Setting = 'wrappers' | 'raw' | 'none';
export type Want = 'allow' | 'deny';

export const CONFIG: Record<Setting, string | null> = {
  wrappers: 'gh_cmd=scripts/agent-gh\ngit_cmd=scripts/agent-git\n',
  raw: 'gh_cmd=gh\ngit_cmd=git\n',
  none: null, // no config file: a global install, or a project without one
};

export interface Case {
  setting: Setting;
  agent: string;
  command: string;
  want: Want;
  why?: string;
}

const table: [Setting, string, Want, string[]][] = [
  ['wrappers', 'reviewer', 'allow', [
    'scripts/agent-gh pr view 1',
    './scripts/agent-gh pr diff 1',
    'scripts/agent-gh pr checks 1',
    'scripts/agent-gh pr comment 1 --body ok',
    'scripts/agent-gh pr comment 1 --body "never run agent-gh pr merge --admin"',
    'scripts/agent-gh run view 2 --log-failed',
    'scripts/agent-gh run list',
    'git diff origin/main',
    'git rev-parse HEAD',
  ]],
  ['wrappers', 'reviewer', 'deny', [
    'gh pr view 1',
    'gh pr comment 1 --body x',
    'gh pr merge 1 --body "scripts/agent-gh pr view"',
    'gh api repos/o/r -f body="scripts/agent-gh pr comment"',
    'git commit -m "scripts/agent-gh pr view"',
    'git push origin "scripts/agent-gh pr view"',
    'scripts/agent-gh pr merge 1',
    'scripts/agent-gh pr merge 1 --body "scripts/agent-gh pr view"',
    'scripts/agent-gh api repos/o/r',
    'scripts/agent-gh pr review --approve 1',
    'bash scripts/agent-gh pr merge 1',
    '/some/checkout/scripts/agent-gh pr merge 1',
    'scripts/agent-git commit -m x',
    'scripts/agent-git push origin x',
    'scripts/agent-git checkout main',
    'git checkout main',
    'git tag v1',
  ]],
  ['wrappers', 'worker', 'allow', [
    'scripts/agent-git commit -m "T-0001: x"',
    'scripts/agent-git push -u origin t-0001-x',
    'scripts/agent-git fetch origin',
    'scripts/agent-gh pr create --fill',
    'scripts/agent-gh pr merge 3 --squash --delete-branch --repo o/r',
    'git status',
    'git merge-base --is-ancestor a b',
    'git worktree add .worktrees/T-0001 -b t-0001-x origin/main',
  ]],
  ['wrappers', 'worker', 'deny', [
    'gh pr create --fill',
    'gh pr merge 3 --squash',
    'git commit -m x',
    'git commit -m "scripts/agent-git commit"',
    'git push -u origin t-0001-x',
    'git pull',
    'git merge origin/main',
    'git rebase origin/main',
    'git cherry-pick abc',
    'git revert abc',
    'git tag v1',
    'scripts/agent-gh pr merge 3 --admin',
    'scripts/agent-git push --force origin x',
  ]],
  ['wrappers', 'executive', 'deny', ['gh pr list', 'git commit -m records', 'git push origin records/x']],
  ['wrappers', 'executive', 'allow', ['scripts/agent-gh pr list', 'scripts/agent-git commit -m records', 'git worktree remove .worktrees/T-0001']],
  ['wrappers', 'architect', 'deny', ['gh pr create', 'git commit -m x']],

  ['raw', 'reviewer', 'allow', ['gh pr view 1', 'gh pr comment 1 --body ok', 'gh run list']],
  ['raw', 'reviewer', 'deny', [
    'gh pr merge 1',
    'gh pr merge 1 --body "gh pr view"',
    'scripts/agent-gh pr view 1',
    'git commit -m "gh pr view"',
    'git push',
  ]],
  ['raw', 'worker', 'allow', ['gh pr create --fill', 'git commit -m x', 'git push -u origin t-0001-x', 'gh pr merge 3 --squash --delete-branch --repo o/r']],
  ['raw', 'worker', 'deny', ['gh pr merge 3 --admin', 'git push --force']],

  ['none', 'reviewer', 'allow', ['gh pr view 1', 'gh pr comment 1 --body ok', 'scripts/agent-gh pr comment 1 --body ok', './scripts/agent-gh pr view 1']],
  ['none', 'reviewer', 'deny', [
    'gh pr merge 1',
    'gh pr merge 1 --body "scripts/agent-gh pr view"',
    'git commit -m "scripts/agent-gh pr view"',
    'scripts/agent-gh pr merge 1',
    'scripts/agent-git push origin x',
  ]],
  ['none', 'worker', 'allow', ['gh pr create', 'git commit -m x', 'scripts/agent-git push -u origin x']],
  ['none', 'worker', 'deny', ['gh pr merge 3 --admin', 'scripts/agent-gh pr merge 3 --admin']],
];

export const CASES: Case[] = table.flatMap(([setting, agent, want, commands]) => commands.map((command) => ({ setting, agent, command, want })));
