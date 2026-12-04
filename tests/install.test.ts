import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { run, family } from '../scripts/install-agents.ts';
import { tmp, copyPlugin, cleanup, PLUGIN } from './helpers.ts';

after(cleanup);

function home() {
  // A space in the path catches quoting mistakes.
  const h = join(tmp('et-home-'), 'home dir');
  mkdirSync(h, { recursive: true });
  return h;
}
const envFor = (h: string) => ({ HOME: h, PATH: '/usr/bin:/bin' });
function inst(h: string, args: string[], cwd = h, pluginDir = PLUGIN) {
  return run(args, envFor(h), cwd, pluginDir);
}
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else out[p.slice(dir.length)] = readFileSync(p, 'utf8') + `|${statSync(p).mode & 0o777}`;
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

test('global install for every harness lands in the native locations', () => {
  const h = home();
  const r = inst(h, ['install', '--harness', 'all']);
  assert.equal(r.code, 0, r.out.join('\n'));
  for (const p of [
    '.config/opencode/agents/executive.md', '.config/opencode/commands/team-resume.md', '.config/opencode/skills/work-contract/SKILL.md',
    '.claude/agents/reviewer.md', '.claude/commands/team-resume.md', '.claude/engineering-team/guard.sh', '.claude/engineering-team/guard.mjs', '.claude/engineering-team/policies.json', '.claude/skills/engineering-team-setup/scripts/scaffold',
    '.codex/agents/team-worker.toml', '.codex/team-executive.config.toml', '.agents/skills/engineering-team-resume/SKILL.md',
    '.config/engineering-team/installed.json',
  ]) assert.ok(existsSync(join(h, p)), p);
  // Claude standalone agents point their guard hook at the installed guard.
  assert.ok(readFileSync(join(h, '.claude/agents/worker.md'), 'utf8').includes(`${join(h, '.claude/engineering-team')}/guard.sh`));
  assert.ok((statSync(join(h, '.claude/skills/engineering-team-setup/scripts/scaffold')).mode & 0o111) !== 0, 'scripts stay executable');
});

test('install is idempotent: a second run changes nothing', () => {
  const h = home();
  assert.equal(inst(h, ['install', '--harness', 'all']).code, 0);
  const before = snapshot(h);
  const r = inst(h, ['install', '--harness', 'all']);
  assert.equal(r.code, 0);
  assert.ok(r.out.some((l) => /^0 change\(s\)/.test(l)), r.out.slice(-3).join('\n'));
  assert.ok(!r.out.some((l) => /^(create|update|remove)/.test(l)));
  assert.deepEqual(snapshot(h), before);
});

test('dry run writes nothing', () => {
  const h = home();
  const r = inst(h, ['install', '--harness', 'opencode', '--dry-run']);
  assert.equal(r.code, 0);
  assert.ok(r.out.some((l) => l.startsWith('create')));
  assert.deepEqual(snapshot(h), {});
});

test('an unmanaged file at a target path is a conflict: nothing is written', () => {
  const h = home();
  const mine = join(h, '.config/opencode/agents/worker.md');
  mkdirSync(join(h, '.config/opencode/agents'), { recursive: true });
  writeFileSync(mine, 'my own worker\n');
  const r = inst(h, ['install', '--harness', 'opencode']);
  assert.equal(r.code, 1);
  assert.ok(r.out.some((l) => l.startsWith('conflict') && l.includes('worker.md') && l.includes('not managed')));
  assert.equal(readFileSync(mine, 'utf8'), 'my own worker\n');
  assert.ok(!existsSync(join(h, '.config/opencode/agents/executive.md')), 'all or nothing by default');
  assert.ok(!existsSync(join(h, '.config/engineering-team/installed.json')));
  // --force never overwrites a file the installer does not manage.
  assert.equal(inst(h, ['install', '--harness', 'opencode', '--force']).code, 1);
  assert.equal(readFileSync(mine, 'utf8'), 'my own worker\n');
  // --skip-conflicts installs the rest and leaves the file alone.
  const s = inst(h, ['install', '--harness', 'opencode', '--skip-conflicts']);
  assert.equal(s.code, 1);
  assert.ok(existsSync(join(h, '.config/opencode/agents/executive.md')));
  assert.equal(readFileSync(mine, 'utf8'), 'my own worker\n');
});

test('an identical existing file is adopted, a symlink is never written through', () => {
  const h = home();
  const other = home();
  inst(other, ['install', '--harness', 'opencode']);
  mkdirSync(join(h, '.config/opencode/agents'), { recursive: true });
  writeFileSync(join(h, '.config/opencode/agents/worker.md'), readFileSync(join(other, '.config/opencode/agents/worker.md')));
  symlinkSync(join(h, 'target.md'), join(h, '.config/opencode/agents/reviewer.md'));
  const r = inst(h, ['install', '--harness', 'opencode']);
  assert.equal(r.code, 1);
  assert.ok(r.out.some((l) => l.startsWith('adopt') && l.includes('worker.md')));
  assert.ok(r.out.some((l) => l.startsWith('conflict') && l.includes('reviewer.md') && l.includes('symlink')));
  assert.ok(!existsSync(join(h, 'target.md')));
});

test('local edits to a managed file are detected and preserved; --force overwrites them', () => {
  const h = home();
  inst(h, ['install', '--harness', 'opencode']);
  const f = join(h, '.config/opencode/agents/reviewer.md');
  writeFileSync(f, readFileSync(f, 'utf8') + '\nmy tweak\n');
  const list = inst(h, ['list']);
  assert.ok(list.out.some((l) => l.startsWith('modified') && l.endsWith('reviewer.md')));
  const r = inst(h, ['install', '--harness', 'opencode']);
  assert.equal(r.code, 1);
  assert.ok(r.out.some((l) => l.startsWith('conflict') && l.includes('changed since it was installed')));
  assert.match(readFileSync(f, 'utf8'), /my tweak/);
  const forced = inst(h, ['update', '--force']);
  assert.equal(forced.code, 0, forced.out.join('\n'));
  assert.doesNotMatch(readFileSync(f, 'utf8'), /my tweak/);
});

test('update follows definition changes and retires files no longer generated', () => {
  const h = home();
  const plugin = copyPlugin();
  assert.equal(inst(h, ['install', '--harness', 'opencode', '--components', 'agents'], h, plugin).code, 0);
  const arch = join(plugin, 'definitions', 'architect.md');
  writeFileSync(arch, readFileSync(arch, 'utf8').replace('max_steps: 120', 'max_steps: 80'));
  rmSync(join(plugin, 'definitions', 'commands'), { recursive: true });
  // Remove the architect from the team: the executive may no longer delegate to it.
  rmSync(arch);
  const exec = join(plugin, 'definitions', 'executive.md');
  writeFileSync(exec, readFileSync(exec, 'utf8').replace('[architect, worker, reviewer, explorer]', '[worker, reviewer, explorer]').replace(/`\{\{agent:architect\}\}` for research, evaluation design and proposals; /, ''));
  const r = inst(h, ['update'], h, plugin);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.ok(r.out.some((l) => l.startsWith('remove') && l.endsWith('architect.md')));
  assert.ok(r.out.some((l) => l.startsWith('update') && l.endsWith('executive.md')));
  assert.ok(!existsSync(join(h, '.config/opencode/agents/architect.md')));
  assert.ok(!existsSync(join(h, '.config/opencode/commands')), 'update keeps the recorded components only');
});

test('uninstall removes managed files only, keeps edited and unrelated ones', () => {
  const h = home();
  inst(h, ['install', '--harness', 'opencode,claude']);
  writeFileSync(join(h, '.config/opencode/agents/mine.md'), 'unrelated\n');
  const edited = join(h, '.claude/agents/worker.md');
  writeFileSync(edited, 'edited\n');
  const r = inst(h, ['uninstall']);
  assert.equal(r.code, 1, 'the edited file is reported');
  assert.ok(r.out.some((l) => l.startsWith('conflict') && l.includes('worker.md')));
  assert.ok(existsSync(join(h, '.config/opencode/agents/executive.md')), 'a conflict stops the whole uninstall');
  // With --skip-conflicts the rest is removed and the edited file stays.
  const s = inst(h, ['uninstall', '--skip-conflicts']);
  assert.equal(readFileSync(edited, 'utf8'), 'edited\n');
  assert.equal(readFileSync(join(h, '.config/opencode/agents/mine.md'), 'utf8'), 'unrelated\n');
  assert.ok(!existsSync(join(h, '.config/opencode/agents/executive.md')));
  assert.ok(!existsSync(join(h, '.config/opencode/skills/work-contract')), 'emptied skill directories are pruned');
  assert.ok(existsSync(join(h, '.config/opencode/agents')), 'shared harness directories stay');
  assert.ok(!existsSync(join(h, '.claude/agents/reviewer.md')), s.out.join('\n'));
  const list = inst(h, ['list']);
  assert.deepEqual(list.out.filter((l) => !l.includes('worker.md')), [], 'only the conflicted entry remains managed');
  // A second uninstall with --force deletes it.
  inst(h, ['uninstall', '--force']);
  assert.ok(!existsSync(edited));
  assert.equal(inst(h, ['list']).out[0].startsWith('nothing installed'), true);
});

test('project scope: relative manifest paths, harness project dirs, no Codex profiles', () => {
  const h = home();
  const p = join(tmp('et-proj-'), 'my project');
  mkdirSync(p, { recursive: true });
  execFileSync('git', ['init', '-q', p]);
  mkdirSync(join(p, 'sub'));
  const r = inst(h, ['install', '--harness', 'all', '--scope', 'project'], join(p, 'sub'));
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.ok(existsSync(join(p, '.opencode/agents/worker.md')));
  assert.ok(existsSync(join(p, '.claude/agents/worker.md')));
  assert.ok(existsSync(join(p, '.codex/agents/team-worker.toml')));
  assert.ok(existsSync(join(p, '.agents/skills/work-contract/SKILL.md')), 'Codex reads project skills from .agents/skills');
  assert.ok(!existsSync(join(p, '.codex/team-executive.config.toml')));
  assert.ok(r.out.some((l) => l.includes('profiles are global only')));
  assert.match(readFileSync(join(p, '.claude/agents/worker.md'), 'utf8'), /\$\{CLAUDE_PROJECT_DIR\}\/\.claude\/engineering-team\/guard\.sh/, 'portable hook path, no machine path');
  const m = JSON.parse(readFileSync(join(p, '.engineering-team/installed.json'), 'utf8'));
  assert.ok(m.entries.every((e: { path: string }) => !e.path.startsWith('/') && !e.path.includes(h)), 'manifest paths are project-relative');
  assert.deepEqual(snapshot(h), {}, 'nothing written to HOME');
  assert.equal(run(['install', '--scope', 'project'], envFor(h), tmp()).code, 2, 'outside a repository');
});

test('models come from a validated config; independence is checked', () => {
  const h = home();
  const cfg = join(h, 'models.json');
  writeFileSync(cfg, JSON.stringify({ models: { opencode: { executive: 'anthropic/claude-x', worker: 'anthropic/claude-y', architect: 'anthropic/claude-x', reviewer: 'openai/gpt-z#high' }, claude: { worker: 'sonnet' } } }));
  const r = inst(h, ['install', '--harness', 'opencode,claude', '--config', cfg]);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.match(readFileSync(join(h, '.config/opencode/agents/reviewer.md'), 'utf8'), /^model: "openai\/gpt-z#high"$/m, 'quoted: # would otherwise start a comment');
  assert.match(readFileSync(join(h, '.claude/agents/worker.md'), 'utf8'), /^model: sonnet$/m);
  assert.ok(!r.out.some((l) => l.startsWith('warning: opencode')), 'cross-family reviewer: no warning');
  assert.ok(r.out.some((l) => l.startsWith('warning: claude') && l.includes('review_command')), 'Claude Code: single family, use review_command');
  for (const bad of [
    { models: { cursor: {} } },
    { models: { opencode: { ghost: 'x' } } },
    { models: { opencode: { worker: 'has space' } } },
    { models: { opencode: { worker: 'x"; rm -rf /' } } },
    { extra: 1 },
  ]) {
    writeFileSync(cfg, JSON.stringify(bad));
    assert.equal(inst(h, ['install', '--harness', 'opencode', '--config', cfg]).code, 2, JSON.stringify(bad));
  }
  writeFileSync(cfg, '{not json');
  assert.equal(inst(h, ['install', '--harness', 'opencode', '--config', cfg]).code, 2);
  assert.equal(family('claude-agent/opus', 'opencode'), 'anthropic');
  assert.equal(family('openai/gpt-6', 'opencode'), 'openai');
});

test('selecting agents installs only them; commands follow their agent', () => {
  const h = home();
  const r = inst(h, ['install', '--harness', 'opencode', '--agents', 'worker', '--components', 'agents,commands']);
  assert.equal(r.code, 0);
  assert.deepEqual(readdirSync(join(h, '.config/opencode/agents')), ['worker.md']);
  assert.ok(!existsSync(join(h, '.config/opencode/commands')), 'the resume command belongs to the executive');
});

test('fail closed: unenforceable rules and a guardless Claude install write nothing', () => {
  const h = home();
  const plugin = copyPlugin();
  const w = join(plugin, 'definitions', 'worker.md');
  writeFileSync(w, readFileSync(w, 'utf8').replace(/  codex:\n    accept_prompt_only:\n      reason: [^\n]*\n/, ''));
  const r = inst(h, ['install', '--harness', 'opencode,codex'], h, plugin);
  assert.equal(r.code, 1);
  assert.match(r.out.join('\n'), /refusing to install: required restrictions cannot be enforced/);
  assert.deepEqual(snapshot(h), {}, 'not even the OpenCode files');
  const g = inst(h, ['install', '--harness', 'claude', '--components', 'agents']);
  assert.equal(g.code, 1);
  assert.match(g.out.join('\n'), /agents need the guard component/);
  assert.deepEqual(snapshot(h), {});
});

test('usage errors and detection', () => {
  const h = home();
  for (const args of [['frobnicate'], ['install', '--harness', 'cursor'], ['install', '--scope', 'galaxy'], ['install', '--components', 'kitchen'], ['install', '--agents', 'ghost', '--harness', 'opencode'], ['install', '--project', '/x'], ['install', '--config']]) {
    assert.equal(inst(h, args).code, 2, args.join(' '));
  }
  assert.equal(inst(h, []).code, 2);
  assert.equal(inst(h, ['--help']).code, 0);
  assert.equal(inst(h, ['install']).code, 2, 'auto-detect finds no harness in an empty HOME and PATH');
  mkdirSync(join(h, '.codex'));
  const d = inst(h, ['detect']);
  assert.ok(d.out.some((l) => l.startsWith('codex') && l.includes('config:') && !l.endsWith('none')));
  assert.equal(run(['detect'], { PATH: '/usr/bin' }, h).code, 0, 'detect works without HOME');
});
