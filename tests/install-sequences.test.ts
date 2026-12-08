// Installer behavior across several commands, checked through the files a harness would load
// and the guard that Claude Code would run.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { run } from '../scripts/install-agents.ts';
import { ROOT, PLUGIN, tmp, cleanup, copyPlugin, edit } from './helpers.ts';

after(cleanup);

const home = () => tmp('et-seq-');
const inst = (h: string, args: string, pluginDir = PLUGIN) => run(args.split(' '), { HOME: h, PATH: '/usr/bin:/bin' }, h, pluginDir);
function ok(h: string, args: string, pluginDir = PLUGIN) {
  const r = inst(h, args, pluginDir);
  assert.equal(r.code, 0, `${args}\n${r.out.join('\n')}`);
  return r;
}
const files = (dir: string) => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1)).sort() : []);
const installed = (h: string) => files(h).filter((f) => !f.endsWith('installed.json'));
const opencodeAgents = (h: string) => files(join(h, '.config/opencode/agents'));

function guardDecision(claudeDir: string, agent: string, command: string): string {
  const dir = join(claudeDir, 'engineering-team');
  const r = spawnSync('bash', [join(dir, 'guard.sh'), '--policy', join(dir, 'policies.json'), '--agent', agent], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: '/repo' }), encoding: 'utf8', env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: '/repo' },
  });
  if (r.status !== 0) return `blocked (${r.status})`;
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision : 'no objection';
}

test('the installed guard enforces its rules when ~/.claude is a symlink', () => {
  const h = home();
  mkdirSync(join(h, 'dotfiles'));
  symlinkSync(join(h, 'dotfiles'), join(h, '.claude'));
  ok(h, 'install --harness claude');
  assert.equal(guardDecision(join(h, '.claude'), 'reviewer', 'git push origin main'), 'deny');
  assert.equal(guardDecision(join(h, '.claude'), 'reviewer', 'git status'), 'no objection');
});

test('the command-line tools work from a path with a space and through a symlink', () => {
  const real = join(tmp('et-cli-'), 'my repo');
  for (const d of ['scripts', 'plugins']) cpSync(join(ROOT, d), join(real, d), { recursive: true });
  const link = join(tmp('et-cli-'), 'link');
  symlinkSync(real, link);
  edit(join(real, 'plugins/engineering-team/agents/worker.md'), (s) => s + 'stale\n');
  for (const root of [real, link]) {
    const cli = (script: string, ...args: string[]) => spawnSync('node', [join(root, 'scripts', script), ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home() } });
    assert.equal(cli('generate-agents.ts', '--check').status, 1, `${root}: --check reports the stale file`);
    const r = cli('install-agents.ts', 'install', '--harness', 'opencode');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /create .*executive\.md/, root);
  }
});

test('update repeats each harness exactly as it was installed', () => {
  for (const sequence of [
    ['install --harness opencode --components agents', 'install --harness claude'],
    ['install --harness opencode --agents worker --components agents', 'install --harness claude --components agents,guard'],
    ['install --harness codex --components agents', 'install --harness opencode --components commands'],
    ['install --harness claude --agents worker', 'install --harness claude --agents reviewer', 'install --harness codex --components skills'],
    ['install --harness claude --agents reviewer --components agents,guard', 'install --harness claude --components commands'],
    ['install --harness codex --components agents', 'install --harness codex --agents reviewer --components profiles'],
    ['install --harness opencode', 'uninstall --agents worker'],
    ['install --harness opencode --agents executive --components commands'],
    ['install --harness opencode,codex', 'uninstall --components skills'],
  ]) {
    const h = home();
    for (const s of sequence) ok(h, s);
    const before = installed(h);
    assert.ok(before.length, sequence.join(', '));
    assert.match(ok(h, 'update').out.at(-1)!, /^0 change\(s\)/, sequence.join(', '));
    assert.deepEqual(installed(h), before, sequence.join(', '));
  }
});

test('a second install adds to the first', () => {
  const h = home();
  ok(h, 'install --harness opencode --agents worker --components agents');
  ok(h, 'install --harness opencode --agents reviewer --components agents');
  assert.deepEqual(opencodeAgents(h), ['reviewer.md', 'worker.md']);
});

test('update adds the first command of a fully installed plugin', () => {
  const h = home();
  const plugin = copyPlugin();
  const commands = join(plugin, 'definitions/commands');
  cpSync(commands, join(h, 'later'), { recursive: true });
  rmSync(commands, { recursive: true });
  ok(h, 'install --harness opencode', plugin);
  cpSync(join(h, 'later'), commands, { recursive: true });
  ok(h, 'update', plugin);
  assert.deepEqual(files(join(h, '.config/opencode/commands')), ['team-resume.md']);
});

test('an adopted file is managed from then on', () => {
  const h = home();
  ok(h, 'install --harness opencode');
  rmSync(join(h, '.config/engineering-team'), { recursive: true });
  ok(h, 'install --harness opencode');
  ok(h, 'uninstall');
  assert.deepEqual(installed(h), []);
});

test('harness directories from the environment are used, also when they are relative', () => {
  const h = home();
  const env = { HOME: h, PATH: '/usr/bin:/bin', CLAUDE_CONFIG_DIR: relative(process.cwd(), join(h, 'cc')), CODEX_HOME: join(h, 'cx') };
  const go = (...args: string[]) => run(args, env, h);
  assert.equal(go('install', '--harness', 'claude,codex').code, 0);
  assert.ok(existsSync(join(h, 'cc/agents/worker.md')) && existsSync(join(h, 'cx/agents/team-worker.toml')));
  assert.ok(go('list').out.every((l) => l.startsWith('ok ')));
  assert.equal(go('uninstall').code, 0);
  assert.deepEqual(installed(h), []);
});

test('linked agent directories never give Claude Code an agent without its guard', () => {
  const h = home();
  mkdirSync(join(h, '.config/opencode/agents'), { recursive: true });
  mkdirSync(join(h, '.claude'));
  symlinkSync(join(h, '.config/opencode/agents'), join(h, '.claude/agents'));
  const r = inst(h, 'install --harness claude,opencode');
  assert.equal(r.code, 1);
  assert.match(r.out.join('\n'), /two different files/);
  assert.deepEqual(installed(h), []);
});

test('update leaves alone a file that the owner kept with --skip-conflicts', () => {
  const h = home();
  const mine = join(h, '.config/opencode/agents/worker.md');
  mkdirSync(join(mine, '..'), { recursive: true });
  writeFileSync(mine, 'my own worker\n');
  assert.equal(inst(h, 'install --harness opencode --skip-conflicts').code, 1);
  assert.match(ok(h, 'update').out.at(-1)!, /^0 change\(s\)/);
  assert.equal(readFileSync(mine, 'utf8'), 'my own worker\n');
});

test('uninstall works while a definition is broken', () => {
  const h = home();
  const plugin = copyPlugin();
  ok(h, 'install --harness opencode', plugin);
  writeFileSync(join(plugin, 'definitions/worker.md'), 'broken');
  ok(h, 'uninstall', plugin);
  assert.deepEqual(installed(h), []);
});

test('update refuses a selection instead of deleting everything outside it', () => {
  const h = home();
  ok(h, 'install --harness opencode');
  const before = installed(h);
  for (const filter of ['--agents worker', '--components skills']) assert.equal(inst(h, `update ${filter}`).code, 2, filter);
  assert.deepEqual(installed(h), before);
});

test('update --harness leaves the other harnesses alone', () => {
  const h = home();
  const plugin = copyPlugin();
  ok(h, 'install --harness opencode,claude', plugin);
  edit(join(plugin, 'definitions/worker.md'), (s) => s.replace('You are an implementation worker.', 'You are the new worker.'));
  const claudeWorker = readFileSync(join(h, '.claude/agents/worker.md'), 'utf8');
  ok(h, 'update --harness opencode', plugin);
  assert.match(readFileSync(join(h, '.config/opencode/agents/worker.md'), 'utf8'), /You are the new worker/);
  assert.equal(readFileSync(join(h, '.claude/agents/worker.md'), 'utf8'), claudeWorker);
});

test('update adds an agent that joined the team after a full install, and not after a partial one', () => {
  for (const [args, expected] of [
    ['install --harness opencode', ['architect.md', 'executive.md', 'reviewer.md', 'tester.md', 'worker.md']],
    ['install --harness opencode, install --harness opencode --agents worker', ['architect.md', 'executive.md', 'reviewer.md', 'tester.md', 'worker.md']],
    ['install --harness opencode --agents worker', ['worker.md']],
  ] as const) {
    const h = home();
    const plugin = copyPlugin();
    for (const a of args.split(', ')) ok(h, a, plugin);
    writeFileSync(join(plugin, 'definitions/tester.md'), readFileSync(join(plugin, 'definitions/worker.md'), 'utf8').replace('id: worker', 'id: tester'));
    ok(h, 'update', plugin);
    assert.deepEqual(opencodeAgents(h), expected, args);
  }
});

test('models from --config survive update and reinstall, until another --config replaces them', () => {
  const h = home();
  const model = () => /^model: (.*)$/m.exec(readFileSync(join(h, '.config/opencode/agents/reviewer.md'), 'utf8'))?.[1];
  const config = (file: string, reviewer: string) => {
    mkdirSync(join(h, file, '..'), { recursive: true });
    writeFileSync(join(h, file), JSON.stringify({ models: { opencode: { reviewer } } }));
  };
  config('mine.json', 'other/model-a');
  ok(h, `install --harness opencode --config ${join(h, 'mine.json')}`);
  ok(h, 'update');
  assert.equal(model(), 'other/model-a');
  ok(h, 'install --harness opencode');
  assert.equal(model(), 'other/model-a');
  config('mine.json', 'other/model-b');
  ok(h, `update --config ${join(h, 'mine.json')}`);
  assert.equal(model(), 'other/model-b');
  config('.config/engineering-team/config.json', 'other/default');
  ok(h, 'update');
  assert.equal(model(), 'other/model-b', 'an explicit choice beats the default file');
  ok(h, 'uninstall');
  ok(h, 'install --harness opencode');
  assert.equal(model(), 'other/default', 'a full uninstall forgets the choice');
});

test('a partial install with --config keeps the models of the other agents', () => {
  const h = home();
  for (const agent of ['worker', 'reviewer']) {
    writeFileSync(join(h, 'm.json'), JSON.stringify({ models: { opencode: { [agent]: `other/${agent}` } } }));
    ok(h, `install --harness opencode --agents ${agent} --config ${join(h, 'm.json')}`);
  }
  ok(h, 'update');
  for (const agent of ['worker', 'reviewer']) assert.ok(readFileSync(join(h, `.config/opencode/agents/${agent}.md`), 'utf8').includes(`model: other/${agent}`), agent);
});

test('a partial install with --config keeps the models of the default file', () => {
  const h = home();
  const agent = (id: string) => readFileSync(join(h, `.config/opencode/agents/${id}.md`), 'utf8');
  mkdirSync(join(h, '.config/engineering-team'), { recursive: true });
  writeFileSync(join(h, '.config/engineering-team/config.json'), JSON.stringify({ models: { opencode: { reviewer: 'other/rev' } } }));
  writeFileSync(join(h, 'w.json'), JSON.stringify({ models: { opencode: { worker: 'other/wrk' } } }));
  ok(h, 'install --harness opencode');
  ok(h, `install --harness opencode --agents worker --config ${join(h, 'w.json')}`);
  ok(h, 'update');
  assert.match(agent('reviewer'), /^model: other\/rev$/m);
  assert.match(agent('worker'), /^model: other\/wrk$/m);
});

test('the default models file is read again on every update', () => {
  const h = home();
  const file = join(h, '.config/engineering-team/config.json');
  mkdirSync(join(file, '..'), { recursive: true });
  for (const reviewer of ['other/model-a', 'other/model-b']) {
    writeFileSync(file, JSON.stringify({ models: { opencode: { reviewer } } }));
    ok(h, reviewer.endsWith('a') ? 'install --harness opencode' : 'update');
    assert.ok(readFileSync(join(h, '.config/opencode/agents/reviewer.md'), 'utf8').includes(`model: ${reviewer}`), reviewer);
  }
});

test('Claude agents installed in separate runs all keep a working guard', () => {
  const h = home();
  ok(h, 'install --harness claude --agents worker');
  ok(h, 'install --harness claude --agents reviewer');
  const claude = join(h, '.claude');
  assert.equal(guardDecision(claude, 'worker', 'git push origin t-1'), 'no objection');
  assert.equal(guardDecision(claude, 'worker', 'git push --force origin t-1'), 'deny');
  assert.equal(guardDecision(claude, 'reviewer', 'git push origin t-1'), 'deny');
});

test('Claude agents are never left with a missing or foreign guard', () => {
  const foreign = home();
  mkdirSync(join(foreign, '.claude/engineering-team'), { recursive: true });
  writeFileSync(join(foreign, '.claude/engineering-team/guard.sh'), 'exit 0\n');
  assert.equal(inst(foreign, 'install --harness claude --skip-conflicts').code, 1);
  assert.ok(!existsSync(join(foreign, '.claude/agents/worker.md')), 'no agent without our guard');

  const h = home();
  ok(h, 'install --harness claude');
  for (const flags of ['', ' --force', ' --skip-conflicts']) {
    assert.equal(inst(h, `uninstall --components guard${flags}`).code, 1, flags);
    assert.equal(guardDecision(join(h, '.claude'), 'reviewer', 'git push'), 'deny', flags);
  }
  edit(join(h, '.claude/agents/reviewer.md'), (s) => s + '\nmy tweak\n');
  assert.equal(inst(h, 'uninstall --skip-conflicts').code, 1);
  assert.deepEqual(files(join(h, '.claude/agents')), ['reviewer.md'], 'the edited agent stays');
  assert.equal(guardDecision(join(h, '.claude'), 'reviewer', 'git push'), 'deny', 'and so does its guard');
  ok(h, 'uninstall --force');
  assert.deepEqual(installed(h), []);
});

test('uninstall removes what the filters select and nothing else', () => {
  const removedBy = (filter: string) => {
    const h = home();
    ok(h, 'install --harness opencode,codex --components agents,commands,profiles');
    const before = installed(h);
    ok(h, `uninstall --dry-run ${filter}`);
    assert.deepEqual(installed(h), before, `--dry-run ${filter}`);
    ok(h, `uninstall ${filter}`);
    return before.filter((f) => !installed(h).includes(f));
  };
  assert.deepEqual(removedBy('--agents worker'), ['.codex/agents/team-worker.toml', '.codex/team-worker.config.toml', '.config/opencode/agents/worker.md']);
  assert.deepEqual(removedBy('--harness opencode --agents executive'), ['.config/opencode/agents/executive.md', '.config/opencode/commands/team-resume.md']);
  assert.deepEqual(removedBy('--components commands'), ['.config/opencode/commands/team-resume.md']);
  assert.deepEqual(removedBy('--harness codex --components agents'), ['.codex/agents/team-architect.toml', '.codex/agents/team-reviewer.toml', '.codex/agents/team-worker.toml']);
  const h = home();
  ok(h, 'install --harness opencode');
  assert.equal(inst(h, 'uninstall --agents wroker').code, 2, 'a misspelled agent is an error');
});

test('a file that two harnesses share through a symlink stays until both are uninstalled', () => {
  const h = home();
  mkdirSync(join(h, '.agents/skills'), { recursive: true });
  mkdirSync(join(h, '.claude'));
  symlinkSync(join(h, '.agents/skills'), join(h, '.claude/skills'));
  ok(h, 'install --harness claude,codex');
  const skills = files(join(h, '.agents/skills'));
  ok(h, 'uninstall --harness claude');
  assert.deepEqual(files(join(h, '.agents/skills')), skills, 'Codex still uses them');
  ok(h, 'uninstall --harness codex');
  assert.deepEqual(files(join(h, '.agents/skills')), []);
});

test('a project manifest cannot reach outside the project', () => {
  const h = home();
  const project = join(h, 'project');
  const precious = join(h, 'precious.txt');
  writeFileSync(precious, 'keep\n');
  mkdirSync(join(project, '.engineering-team'), { recursive: true });
  symlinkSync(h, join(project, 'out'));
  for (const path of ['../precious.txt', precious, 'out/precious.txt']) {
    writeFileSync(join(project, '.engineering-team/installed.json'), JSON.stringify({ version: 1, entries: [{ harness: 'opencode', component: 'agents', id: 'x', path, sha256: '0' }] }));
    for (const command of ['uninstall', 'update']) assert.equal(inst(h, `${command} --scope project --project ${project} --force`).code, 1, `${command} ${path}`);
    assert.equal(readFileSync(precious, 'utf8'), 'keep\n', path);
  }
});

test('an unreadable manifest is reported, and nothing is written', () => {
  for (const text of ['', '{"version":1,"entr', '{"version":2,"entries":[]}', '{"version":1,"entries":[{"path":5}]}', '{"version":1,"entries":[],"choices":{"opencode":{"models":{"worker":"x\\npermissions: []"}}}}']) {
    const h = home();
    mkdirSync(join(h, '.config/engineering-team'), { recursive: true });
    writeFileSync(join(h, '.config/engineering-team/installed.json'), text);
    for (const command of ['install --harness opencode', 'list', 'uninstall']) {
      const r = inst(h, command);
      assert.equal(r.code, 1, `${command}: ${text}`);
      assert.match(r.out.join('\n'), /installed\.json/);
    }
    assert.deepEqual(installed(h), []);
  }
});

test('a manifest written by an older installer still updates and uninstalls', () => {
  const h = home();
  ok(h, 'install --harness opencode,claude');
  edit(join(h, '.config/engineering-team/installed.json'), (s) => {
    const { version, entries } = JSON.parse(s);
    return JSON.stringify({ version, entries });
  });
  const before = installed(h);
  assert.match(ok(h, 'update').out.at(-1)!, /^0 change\(s\)/);
  assert.deepEqual(installed(h), before);
  const plugin = copyPlugin();
  writeFileSync(join(plugin, 'definitions/tester.md'), readFileSync(join(plugin, 'definitions/worker.md'), 'utf8').replace('id: worker', 'id: tester'));
  ok(h, 'update', plugin);
  assert.ok(opencodeAgents(h).includes('tester.md'), 'that update recorded a whole team');
  ok(h, 'uninstall');
  assert.deepEqual(installed(h), []);
});
