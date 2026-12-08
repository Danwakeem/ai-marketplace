// The animation-studio plugin as a team: canonical definitions, generated native files,
// guard decisions, installation next to the engineering team, and collision detection.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadTeam } from '../scripts/lib/definitions.ts';
import { render, agentName } from '../scripts/lib/adapters.ts';
import { check, collisions, plan, pluginDirs } from '../scripts/generate-agents.ts';
import { run } from '../scripts/install-agents.ts';
import { PLUGIN, ROOT, tmp, cleanup, edit } from './helpers.ts';
// @ts-ignore: plain JavaScript shipped with the plugin
import { evaluate } from '../plugins/animation-studio/hooks/guard.mjs';
import { STUDIO } from './studio.helpers.ts';

after(cleanup);
const team = loadTeam(STUDIO);
const AGENTS = ['animator', 'art-director', 'cinematographer', 'continuity-supervisor', 'director', 'editor', 'storyboard-artist'];

test('the studio team loads: seven agents, one primary director, an independent reviewer', () => {
  assert.equal(team.config.plugin, 'animation-studio');
  assert.equal(team.config.codex_prefix, 'studio-');
  assert.deepEqual(team.agents.map((a) => a.id), AGENTS);
  const director = team.agents.find((a) => a.id === 'director')!;
  assert.equal(director.mode, 'primary');
  assert.equal(director.ask_user, true);
  assert.deepEqual(director.delegates_to, ['storyboard-artist', 'art-director', 'cinematographer', 'animator', 'continuity-supervisor', 'editor', 'explorer']);
  for (const a of team.agents.filter((x) => x.id !== 'director')) {
    assert.equal(a.mode, 'subagent', a.id);
    assert.equal(a.ask_user, false, a.id);
  }
  assert.deepEqual(team.agents.filter((a) => a.model.family === 'reviewer').map((a) => a.id), ['continuity-supervisor']);
  assert.equal(team.commands.length, 1);
  assert.equal(team.commands[0].names.opencode, 'studio-resume');
});

test('generated files are up to date, and the guard copies match the hand-written source', () => {
  assert.deepEqual(check(STUDIO), []);
  for (const g of ['guard.sh', 'guard.mjs']) {
    assert.equal(readFileSync(join(STUDIO, 'hooks', g), 'utf8'), readFileSync(join(PLUGIN, 'hooks', g), 'utf8'), g);
    assert.ok((statSync(join(STUDIO, 'hooks', g)).mode & 0o111) !== 0, `${g} is executable`);
  }
  assert.deepEqual(pluginDirs().map((d) => d.split('/').pop()), ['animation-studio', 'engineering-team']);
  assert.ok(!plan(PLUGIN).has('hooks/guard.sh'), 'the engineering team keeps its hand-written guard');
});

test('native names: namespaced in the Claude plugin, prefixed in Codex, plain in OpenCode', () => {
  assert.equal(agentName(team, 'animator', 'claude', 'plugin'), 'animation-studio:animator');
  assert.equal(agentName(team, 'animator', 'codex'), 'studio-animator');
  assert.equal(agentName(team, 'animator', 'opencode'), 'animator');
  const codex = render(team, { harness: 'codex', variant: 'standalone', models: {} }).files.map((f) => f.path).sort();
  assert.ok(codex.includes('studio-director.config.toml') && codex.includes('agents/studio-continuity-supervisor.toml'));
  assert.ok(!codex.includes('agents/studio-director.toml'), 'the primary agent is a profile only');
  const oc = render(team, { harness: 'opencode', variant: 'standalone', models: {} }).files;
  const cmd = oc.find((f) => f.path === 'commands/studio-resume.md')!.content;
  assert.match(cmd, /^agent: director$/m);
  assert.match(cmd, /!`scripts\/studio status 2>&1/);
  const claude = render(team, { harness: 'claude', variant: 'plugin', models: {} }).files;
  assert.match(claude.find((f) => f.path === 'commands/resume.md')!.content, /claude --agent animation-studio:director/);
  assert.equal(JSON.parse(claude.find((f) => f.path === 'hooks/policies.json')!.content).plugin_prefix, 'animation-studio:');
});

test('no model ids, providers as requirements, or film-specific content in the agent definitions', () => {
  const files = [...readdirSync(join(STUDIO, 'definitions')).filter((f) => f.endsWith('.md')).map((f) => join(STUDIO, 'definitions', f))];
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    assert.doesNotMatch(text, /\b(kling|seedance|veo|sora|runway|gpt-\d|claude-(opus|sonnet|haiku)|gemini|fal-ai\/|elevenlabs)\b/i, f);
    assert.doesNotMatch(text, /\bmina\b|kettle/i, f);
  }
});

const policies = JSON.parse(readFileSync(join(STUDIO, 'hooks', 'policies.json'), 'utf8'));
const env = { CLAUDE_PROJECT_DIR: '/film' };
const call = (agent: string, tool_name: string, tool_input: object) => evaluate(policies.agents[agent], { tool_name, tool_input, cwd: '/film' }, env, policies.plugin_prefix).effect;

test('guard: no agent approves, edits approvals, the ledger, settings or takes, or reads keys', () => {
  for (const a of AGENTS) {
    for (const c of ['scripts/studio approve R-0001', 'scripts/studio approve R-0001 --yes', 'env -Sscripts/studio approve R-0001', 'node scripts/studio-lib/cli.mjs deny R-1 --note x', 'scripts/studio ledger adjust t --usd 0', 'scripts/studio jobs reconcile x --not-submitted', 'cat .env', 'printenv']) {
      assert.equal(call(a, 'Bash', { command: c }), 'deny', `${a}: ${c}`);
    }
    for (const p of ['/film/production/approvals/R-0001.yaml', '/film/production/ledger/ledger.jsonl', '/film/production/production.yaml', '/film/production/providers.yaml', '/film/production/scenes/sc01/shots/sh010/takes/t001/take.yaml', '/film/production/assets/characters/mina/takes/i001/output-1.png', '/film/scripts/studio-lib/jobs.mjs', '/film/.env']) {
      assert.equal(call(a, 'Write', { file_path: p }), 'deny', `${a}: ${p}`);
    }
    assert.equal(call(a, 'Read', { file_path: '/film/.env' }), 'deny', `${a} reads .env`);
    assert.equal(call(a, 'Bash', { command: 'scripts/studio status' }), 'allow', `${a}: status`);
  }
  assert.equal(call('director', 'Write', { file_path: '/film/production/decisions/D-0001-look.md' }), 'allow');
  assert.equal(call('director', 'Bash', { command: 'scripts/studio request budget --usd 5 --reason x' }), 'allow');
  assert.equal(call('director', 'Agent', { subagent_type: 'animation-studio:animator' }), 'allow');
  assert.equal(call('director', 'Agent', { subagent_type: 'engineering-team:worker' }), 'deny');
  assert.equal(call('storyboard-artist', 'Write', { file_path: '/film/production/scenes/sc01/shots/sh010/shot.yaml' }), 'allow');
  assert.equal(call('storyboard-artist', 'Write', { file_path: '/film/production/STYLE_GUIDE.md' }), 'deny');
  assert.equal(call('art-director', 'Write', { file_path: '/film/production/assets/catalog.yaml' }), 'allow');
  assert.equal(call('animator', 'Bash', { command: 'scripts/studio generate sc01-sh010 --prompt-file p.md' }), 'allow');
  assert.equal(call('animator', 'Bash', { command: 'scripts/studio request spec sc01-sh010' }), 'deny');
  assert.equal(call('editor', 'Write', { file_path: '/film/production/edits/main.yaml' }), 'allow');
  assert.equal(call('editor', 'Write', { file_path: '/film/production/exports/main/main/main.mp4' }), 'deny');
  // The continuity supervisor never changes what it reviews.
  const cs = 'continuity-supervisor';
  assert.equal(call(cs, 'Write', { file_path: '/film/production/scenes/sc01/shots/sh010/reviews/t001-r1.yaml' }), 'allow');
  assert.equal(call(cs, 'Write', { file_path: '/film/production/scenes/sc01/shots/sh010/shot.yaml' }), 'deny');
  for (const c of ['scripts/studio generate sc01-sh010 --prompt x', 'scripts/studio take reject sc01-sh010/t001 --reason x', 'rm production/scenes/sc01/shots/sh010/takes/t001/output-1.mp4', 'git commit -m x', 'git clean -fd', 'git stash', 'git merge x', 'git switch main', 'scripts/studio request take sc01-sh010 t001']) {
    assert.equal(call(cs, 'Bash', { command: c }), 'deny', c);
  }
  assert.equal(call(cs, 'Bash', { command: 'scripts/studio frames sc01-sh010 t001' }), 'allow');
  assert.equal(call(cs, 'Read', { file_path: '/elsewhere/x' }), 'deny', 'outside the project');
  assert.equal(call(cs, 'AskUserQuestion', {}), 'deny');
});

test('guard.sh: the studio guard governs studio agents only and fails closed without node', () => {
  const guard = join(STUDIO, 'hooks', 'guard.sh');
  const pol = join(STUDIO, 'hooks', 'policies.json');
  const BASH = spawnSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim();
  const runGuard = (input: object, path = process.env.PATH!) => spawnSync(BASH, [guard, '--policy', pol], { input: JSON.stringify(input), encoding: 'utf8', env: { PATH: path, CLAUDE_PROJECT_DIR: '/film' } });
  const deny = runGuard({ agent_type: 'animation-studio:animator', tool_name: 'Bash', tool_input: { command: 'scripts/studio approve R-0001' }, cwd: '/film' });
  assert.match(deny.stdout, /"permissionDecision":"deny".*animation-studio \(animator\)/);
  assert.equal(runGuard({ agent_type: 'engineering-team:worker', tool_name: 'Bash', tool_input: { command: 'scripts/studio approve R-1' } }).stdout, '', 'not ours');
  const noNode = tmp('studio-nonode-');
  for (const tool of ['cat', 'dirname']) {
    const real = spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    symlinkSync(real, join(noNode, tool));
  }
  const blocked = runGuard({ agent_type: 'animation-studio:editor', tool_name: 'Edit', tool_input: { file_path: '/film/x' } }, noNode);
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /animation-studio guard: node is not on PATH/);
  assert.equal(runGuard({ agent_type: 'engineering-team:worker', tool_name: 'Edit', tool_input: { file_path: '/x' } }, noNode).status, 0);
  assert.equal(runGuard({ agent_type: 'my-agent', tool_name: 'Edit', tool_input: { file_path: '/x' } }, noNode).status, 0);
});

function home() {
  const h = join(tmp('studio-home-'), 'home dir');
  mkdirSync(h, { recursive: true });
  return h;
}
const inst = (h: string, args: string[]) => run(args, { HOME: h, PATH: '/usr/bin:/bin' }, h);

test('install --plugin animation-studio: every harness, its own manifest, next to the engineering team', () => {
  const h = home();
  const et = inst(h, ['install', '--harness', 'all']);
  assert.equal(et.code, 0, et.out.join('\n'));
  const r = inst(h, ['install', '--plugin', 'animation-studio', '--harness', 'all']);
  assert.equal(r.code, 0, r.out.join('\n'));
  for (const p of [
    '.config/opencode/agents/director.md', '.config/opencode/agents/continuity-supervisor.md', '.config/opencode/commands/studio-resume.md',
    '.config/opencode/skills/studio-generation/SKILL.md', '.config/opencode/skills/animation-studio-setup/scripts/studio-scaffold.mjs',
    '.claude/agents/director.md', '.claude/commands/studio-resume.md', '.claude/animation-studio/guard.sh', '.claude/animation-studio/policies.json',
    '.codex/agents/studio-animator.toml', '.codex/studio-director.config.toml', '.agents/skills/animation-studio-resume/SKILL.md',
    '.config/animation-studio/installed.json',
    // The engineering team is untouched.
    '.config/opencode/agents/executive.md', '.claude/engineering-team/guard.sh', '.codex/team-executive.config.toml', '.config/engineering-team/installed.json',
  ]) assert.ok(existsSync(join(h, p)), p);
  assert.ok(readFileSync(join(h, '.claude/agents/editor.md'), 'utf8').includes(`${join(h, '.claude/animation-studio')}/guard.sh`));
  const studioManifest = JSON.parse(readFileSync(join(h, '.config/animation-studio/installed.json'), 'utf8'));
  const etManifest = JSON.parse(readFileSync(join(h, '.config/engineering-team/installed.json'), 'utf8'));
  const sp = new Set(studioManifest.entries.map((e: any) => e.path));
  assert.ok(etManifest.entries.every((e: any) => !sp.has(e.path)), 'no file is managed by both');
  // Idempotent, and listing is per plugin.
  assert.ok(inst(h, ['install', '--plugin', 'animation-studio', '--harness', 'all']).out.some((l) => /^0 change\(s\)/.test(l)));
  assert.ok(inst(h, ['list', '--plugin', 'animation-studio']).out.every((l) => !l.includes('executive.md')));
  // Uninstalling the studio leaves the engineering team intact.
  assert.equal(inst(h, ['uninstall', '--plugin', 'animation-studio']).code, 0);
  assert.ok(!existsSync(join(h, '.config/opencode/agents/director.md')));
  assert.ok(existsSync(join(h, '.config/opencode/agents/executive.md')));
  assert.ok(inst(h, ['list']).out.every((l) => l.startsWith('ok')), 'engineering-team files unchanged');
  assert.equal(inst(h, ['install', '--plugin', 'nope', '--harness', 'opencode']).code, 2);
  assert.equal(inst(h, ['install', '--plugin', '../x', '--harness', 'opencode']).code, 2);
});

test('install: project scope and the studio warning points at production.yaml', () => {
  const h = home();
  const p = join(tmp('studio-proj-'), 'film');
  mkdirSync(p, { recursive: true });
  spawnSync('git', ['init', '-q', p]);
  const r = run(['install', '--plugin', 'animation-studio', '--harness', 'opencode,claude', '--scope', 'project'], { HOME: h, PATH: '/usr/bin:/bin' }, p);
  assert.equal(r.code, 0, r.out.join('\n'));
  assert.ok(existsSync(join(p, '.opencode/agents/director.md')));
  assert.ok(existsSync(join(p, '.animation-studio/installed.json')));
  assert.match(readFileSync(join(p, '.claude/agents/director.md'), 'utf8'), /\$\{CLAUDE_PROJECT_DIR\}\/\.claude\/animation-studio\/guard\.sh/);
  assert.ok(r.out.some((l) => l.startsWith('warning: claude') && l.includes('review.command in the production')));
});

test('collisions between plugins are detected before anything is generated or installed', () => {
  assert.deepEqual(collisions(), []);
  const copy = join(tmp('studio-collide-'), 'animation-studio');
  cpSync(STUDIO, copy, { recursive: true });
  edit(join(copy, 'definitions', 'editor.md'), (s) => s.replace('  opencode:\n', '  opencode:\n    name: worker\n'));
  const problems = collisions([PLUGIN, copy]);
  assert.ok(problems.some((p) => p.startsWith('opencode agents/worker.md: claimed by both')), problems.join('\n'));
});

test('the marketplaces list the studio, and the Codex manifest points at its skills', () => {
  const claude = JSON.parse(readFileSync(join(ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  assert.ok(claude.plugins.some((p: any) => p.name === 'animation-studio' && p.source === './plugins/animation-studio'));
  const skills = readdirSync(join(STUDIO, 'skills')).sort();
  assert.deepEqual(skills, ['animation-studio-resume', 'animation-studio-setup', 'studio-assets', 'studio-budget', 'studio-cinematography', 'studio-continuity', 'studio-design', 'studio-direction', 'studio-editing', 'studio-generation', 'studio-motion-blocking', 'studio-providers', 'studio-storyboarding']);
});
