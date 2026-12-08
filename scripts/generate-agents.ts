#!/usr/bin/env node
// Generate native agent files for every harness from the canonical definitions, for
// every plugin that has a definitions/ directory (engineering-team, animation-studio, ...).
//
//   node scripts/generate-agents.ts          write the generated files
//   node scripts/generate-agents.ts --check  fail if any generated file is missing, stale or
//                                            extra, or if two plugins would install the same name
//
// Outputs (inside each plugins/<plugin>/):
//   agents/, commands/, hooks/hooks.json, hooks/policies.json   Claude Code plugin components
//   hooks/guard.sh, hooks/guard.mjs                              copies of the engineering-team guard
//                                                                (plugins other than engineering-team)
//   generated/opencode/{agents,commands}/                        OpenCode (installed by install-agents.ts)
//   generated/codex/{agents/*.toml, *.config.toml}               Codex agents and profiles
//   generated/COMPATIBILITY.md                                   what each harness enforces
// Generated files carry no model ids: models are chosen per installation (install-agents.ts --config).

import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, statSync, chmodSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HARNESSES, loadTeam, loadTeamConfig } from './lib/definitions.ts';
import { compatibilityMarkdown, render, type OutputFile } from './lib/adapters.ts';
import { isMain } from './lib/cli.ts';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PLUGIN_DIR = join(ROOT, 'plugins', 'engineering-team');
// The hand-written guard lives with the engineering team; other plugins get generated copies.
export const GUARD_SOURCE = join(PLUGIN_DIR, 'hooks');
const GUARD_FILES = ['guard.sh', 'guard.mjs'];

// Directories whose contents are entirely generated (stale files there are errors in --check).
const WORK_TEMPLATES = 'skills/engineering-team-setup/templates/managed/work/templates';
const OWNED_DIRS = ['agents', 'commands', 'generated', WORK_TEMPLATES];
// Generated files that live next to hand-written ones.
const OWNED_FILES = ['hooks/hooks.json', 'hooks/policies.json'];

// pluginDirs: every plugin with canonical definitions.
export function pluginDirs(root = ROOT): string[] {
  const base = join(root, 'plugins');
  return readdirSync(base).sort().map((p) => join(base, p)).filter((p) => existsSync(join(p, 'definitions')));
}

// The work-contract skill is the single source of the record templates; projects get copies.
export function workTemplates(pluginDir = PLUGIN_DIR): Map<string, string> {
  const skill = readFileSync(join(pluginDir, 'skills/work-contract/SKILL.md'), 'utf8');
  const out = new Map<string, string>();
  for (const [heading, file] of [
    ['contract.md template', 'contract.md'],
    ['result.md template', 'result.md'],
    ['verification.md template', 'verification.md'],
    ['decision template', 'decision.md'],
  ]) {
    const m = new RegExp(`^## ${heading}\\n[\\s\\S]*?^\`\`\`markdown\\n([\\s\\S]*?)^\`\`\`$`, 'm').exec(skill);
    if (!m) throw new Error(`skills/work-contract/SKILL.md: no \`\`\`markdown block under '## ${heading}'`);
    out.set(join(WORK_TEMPLATES, file), m[1]);
  }
  return out;
}

// usesGuardCopy: every plugin except engineering-team, which holds the hand-written guard
// (a copy of it, as tests make, keeps its own).
function usesGuardCopy(pluginDir: string): boolean {
  return loadTeamConfig(pluginDir).plugin !== 'engineering-team';
}

export function plan(pluginDir = PLUGIN_DIR): Map<string, string> {
  const team = loadTeam(pluginDir);
  const out = new Map<string, string>();
  const add = (prefix: string, files: OutputFile[]) => {
    for (const f of files) out.set(join(prefix, f.path), f.content);
  };
  add('', render(team, { harness: 'claude', variant: 'plugin', models: {} }).files);
  add('generated/opencode', render(team, { harness: 'opencode', variant: 'standalone', models: {} }).files);
  add('generated/codex', render(team, { harness: 'codex', variant: 'standalone', models: {} }).files);
  out.set('generated/COMPATIBILITY.md', compatibilityMarkdown(team));
  if (existsSync(join(pluginDir, 'skills/work-contract/SKILL.md'))) {
    for (const [p, c] of workTemplates(pluginDir)) out.set(p, c);
  }
  if (usesGuardCopy(pluginDir)) {
    for (const g of GUARD_FILES) out.set(join('hooks', g), readFileSync(join(GUARD_SOURCE, g), 'utf8'));
  }
  return out;
}

function owned(pluginDir: string): string[] {
  return usesGuardCopy(pluginDir) ? [...OWNED_FILES, ...GUARD_FILES.map((g) => `hooks/${g}`)] : OWNED_FILES;
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

export function existing(pluginDir = PLUGIN_DIR): string[] {
  const files = OWNED_DIRS.flatMap((d) => walk(join(pluginDir, d))).map((p) => relative(pluginDir, p));
  return [...files, ...owned(pluginDir).filter((f) => existsSync(join(pluginDir, f)))].sort();
}

export function check(pluginDir = PLUGIN_DIR): string[] {
  const want = plan(pluginDir);
  const problems: string[] = [];
  for (const [path, content] of want) {
    const p = join(pluginDir, path);
    if (!existsSync(p)) problems.push(`missing: ${path}`);
    else if (readFileSync(p, 'utf8') !== content) problems.push(`stale: ${path}`);
  }
  for (const path of existing(pluginDir)) if (!want.has(path)) problems.push(`not generated (remove it): ${path}`);
  return problems;
}

export function write(pluginDir = PLUGIN_DIR): string[] {
  const want = plan(pluginDir);
  for (const path of existing(pluginDir)) if (!want.has(path)) rmSync(join(pluginDir, path));
  const changed: string[] = [];
  for (const [path, content] of want) {
    const p = join(pluginDir, path);
    if (existsSync(p) && readFileSync(p, 'utf8') === content) continue;
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
    // Generated copies of the guard stay executable, like their source.
    if (path.startsWith('hooks/guard.')) chmodSync(p, 0o755);
    changed.push(path);
  }
  return changed;
}

// collisions: names two plugins would both install into the same harness location:
// agents, commands, Codex profiles, skills, the Claude Code guard directory and the
// installer manifest directory. Installing both plugins must never make one overwrite the other.
export function collisions(dirs = pluginDirs()): string[] {
  const seen = new Map<string, string>();
  const problems: string[] = [];
  const claim = (key: string, plugin: string) => {
    const prev = seen.get(key);
    if (prev && prev !== plugin) problems.push(`${key}: claimed by both ${prev} and ${plugin}`);
    else seen.set(key, plugin);
  };
  // Plugins without definitions still ship skills: include every plugin directory.
  const all = readdirSync(join(ROOT, 'plugins')).sort().map((p) => join(ROOT, 'plugins', p));
  for (const dir of all) {
    const skills = join(dir, 'skills');
    if (existsSync(skills)) for (const s of readdirSync(skills)) claim(`skill ${s}`, relative(join(ROOT, 'plugins'), dir));
  }
  for (const dir of dirs) {
    const team = loadTeam(dir);
    const p = team.config.plugin;
    claim(`plugin directory ${p}`, p);
    for (const h of HARNESSES) {
      const files = render(team, { harness: h, variant: 'standalone', models: {}, guardDir: '/guard' }).files;
      for (const f of files) claim(`${h} ${f.path}`, p);
    }
  }
  return problems;
}

function main(args: string[]) {
  if (args.includes('-h') || args.includes('--help')) {
    console.log('Usage: node scripts/generate-agents.ts [--check]');
    return 0;
  }
  const unknown = args.filter((a) => a !== '--check');
  if (unknown.length) {
    console.error(`generate-agents: unknown argument '${unknown[0]}'`);
    return 2;
  }
  try {
    const dirs = pluginDirs();
    const clash = collisions(dirs);
    for (const c of clash) console.error(`generate-agents: collision: ${c}`);
    if (clash.length) return 1;
    if (args.includes('--check')) {
      let total = 0;
      let failed = false;
      for (const dir of dirs) {
        const name = relative(join(ROOT, 'plugins'), dir);
        const problems = check(dir);
        for (const p of problems) console.error(`generate-agents: ${name}: ${p}`);
        if (problems.length) failed = true;
        total += plan(dir).size;
      }
      if (failed) {
        console.error('generate-agents: generated files are out of date; run: node scripts/generate-agents.ts');
        return 1;
      }
      console.log(`generate-agents: ${total} generated file(s) up to date in ${dirs.length} plugin(s)`);
      return 0;
    }
    const changed = dirs.flatMap((dir) => write(dir).map((c) => `${relative(ROOT, dir)}/${c}`));
    console.log(changed.length ? changed.map((c) => `wrote ${c}`).join('\n') : 'generate-agents: nothing to change');
    return 0;
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)));
