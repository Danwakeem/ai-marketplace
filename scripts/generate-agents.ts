#!/usr/bin/env node
// Generate native agent files for every harness from the canonical definitions.
//
//   node scripts/generate-agents.ts          write the generated files
//   node scripts/generate-agents.ts --check  fail if any generated file is missing, stale or extra
//
// Outputs (all inside plugins/engineering-team/):
//   agents/, commands/, hooks/hooks.json, hooks/policies.json   Claude Code plugin components
//   generated/opencode/{agents,commands}/                        OpenCode (installed by install-agents.ts)
//   generated/codex/{agents/*.toml, *.config.toml}               Codex agents and profiles
//   generated/COMPATIBILITY.md                                   what each harness enforces
// Generated files carry no model ids: models are chosen per installation (install-agents.ts --config).

import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTeam } from './lib/definitions.ts';
import { compatibilityMarkdown, render, type OutputFile } from './lib/adapters.ts';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PLUGIN_DIR = join(ROOT, 'plugins', 'engineering-team');

// Directories whose contents are entirely generated (stale files there are errors in --check).
const WORK_TEMPLATES = 'skills/engineering-team-setup/templates/managed/work/templates';
const OWNED_DIRS = ['agents', 'commands', 'generated', WORK_TEMPLATES];
// Generated files that live next to hand-written ones.
const OWNED_FILES = ['hooks/hooks.json', 'hooks/policies.json'];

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
  for (const [p, c] of workTemplates(pluginDir)) out.set(p, c);
  return out;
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
  return [...files, ...OWNED_FILES.filter((f) => existsSync(join(pluginDir, f)))].sort();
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
    changed.push(path);
  }
  return changed;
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
    if (args.includes('--check')) {
      const problems = check();
      for (const p of problems) console.error(`generate-agents: ${p}`);
      if (problems.length) {
        console.error('generate-agents: generated files are out of date; run: node scripts/generate-agents.ts');
        return 1;
      }
      console.log(`generate-agents: ${plan().size} generated file(s) up to date`);
      return 0;
    }
    const changed = write();
    console.log(changed.length ? changed.map((c) => `wrote ${c}`).join('\n') : 'generate-agents: nothing to change');
    return 0;
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2)));
