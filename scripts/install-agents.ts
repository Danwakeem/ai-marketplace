#!/usr/bin/env node
// Install, update, list and uninstall a team's native agents, commands, skills and guard
// for OpenCode, Claude Code and Codex, globally or in one project. The team is a plugin
// with canonical definitions: engineering-team (the default) or animation-studio
// (--plugin). Each plugin keeps its own manifest, so the teams never manage each
// other's files.
// Run `node scripts/install-agents.ts --help`. Node 22.18+ (TypeScript type stripping); no dependencies.
//
// Safety: every file the installer writes is recorded with its sha256 in a manifest.
// It never overwrites or deletes a file it does not manage, never overwrites a managed
// file that was changed since it was installed (unless --force), and writes nothing
// when a conflict or an unenforceable required rule is found.

import { createHash } from 'node:crypto';
import {
  accessSync, chmodSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync,
  statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { HARNESSES, loadTeam, loadTeamConfig, type Harness, type Team } from './lib/definitions.ts';
import { EnforcementError, render } from './lib/adapters.ts';

const HERE = dirname(new URL(import.meta.url).pathname);
export const PLUGINS_ROOT = join(HERE, '..', 'plugins');
export const PLUGIN_DIR = join(PLUGINS_ROOT, 'engineering-team');
const COMPONENTS = ['agents', 'commands', 'skills', 'guard', 'profiles'] as const;
type ComponentName = (typeof COMPONENTS)[number];
type Scope = 'global' | 'project';

export class UsageError extends Error {}

interface Env {
  [key: string]: string | undefined;
}

export interface Options {
  command: 'detect' | 'install' | 'update' | 'list' | 'uninstall';
  harnesses: Harness[] | 'auto' | 'all';
  scope: Scope;
  project: string;
  agents: string[] | null;
  components: ComponentName[] | null;
  config: string | null;
  dryRun: boolean;
  force: boolean;
  skipConflicts: boolean;
  plugin: string | null; // --plugin NAME; null: the plugin directory passed to run()
}

export interface ManifestEntry {
  harness: Harness;
  component: ComponentName;
  id: string;
  path: string; // absolute (global) or project-relative (project)
  sha256: string;
}

interface Manifest {
  version: 1;
  entries: ManifestEntry[];
}

interface Desired {
  harness: Harness;
  component: ComponentName;
  id: string;
  abs: string;
  content: Buffer;
  mode: number;
}

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

// --- locations -------------------------------------------------------------

function home(env: Env): string {
  const h = env.HOME;
  if (!h || !isAbsolute(h)) throw new UsageError('HOME must be set to an absolute path');
  return h;
}

export function harnessRoot(h: Harness, scope: Scope, project: string, env: Env): string {
  if (scope === 'project') return join(project, { opencode: '.opencode', claude: '.claude', codex: '.codex' }[h]);
  if (h === 'opencode') return join(env.XDG_CONFIG_HOME || join(home(env), '.config'), 'opencode');
  if (h === 'claude') return env.CLAUDE_CONFIG_DIR || join(home(env), '.claude');
  return env.CODEX_HOME || join(home(env), '.codex');
}

// Codex reads skills from .agents/skills (project) and ~/.agents/skills (user), not from ~/.codex.
function skillsRoot(h: Harness, scope: Scope, project: string, env: Env): string {
  if (h === 'codex') return scope === 'project' ? join(project, '.agents', 'skills') : join(home(env), '.agents', 'skills');
  return join(harnessRoot(h, scope, project, env), 'skills');
}

// Per-plugin state: <project>/.<plugin>/ or ~/.config/<plugin>/ (engineering-team keeps
// its original locations, so existing installations are found unchanged).
export function manifestPath(scope: Scope, project: string, env: Env, plugin = 'engineering-team'): string {
  if (scope === 'project') return join(project, `.${plugin}`, 'installed.json');
  return join(env.XDG_CONFIG_HOME || join(home(env), '.config'), plugin, 'installed.json');
}

function defaultConfig(scope: Scope, project: string, env: Env, plugin: string): string | null {
  const p = scope === 'project'
    ? join(project, `.${plugin}`, 'models.json')
    : join(env.XDG_CONFIG_HOME || join(home(env), '.config'), plugin, 'config.json');
  return existsSync(p) ? p : null;
}

function onPath(cmd: string, env: Env): string | null {
  for (const d of (env.PATH || '').split(':')) {
    if (!d) continue;
    const p = join(d, cmd);
    try {
      accessSync(p, constants.X_OK); // fails for broken symlinks
      if (statSync(p).isFile()) return p;
    } catch {
      /* not here */
    }
  }
  return null;
}

export function detect(env: Env): { harness: Harness; binary: string | null; config: boolean }[] {
  const bins: Record<Harness, string> = { opencode: 'opencode', claude: 'claude', codex: 'codex' };
  const configDir = (h: Harness) => {
    try {
      return existsSync(harnessRoot(h, 'global', '', env));
    } catch {
      return false; // no usable HOME: nothing to detect
    }
  };
  return HARNESSES.map((h) => ({ harness: h, binary: onPath(bins[h], env), config: configDir(h) }));
}

// --- models config ---------------------------------------------------------

export interface ModelsConfig {
  models: Partial<Record<Harness, Record<string, string>>>;
}

export function loadModels(path: string | null, team: Team): ModelsConfig {
  if (!path) return { models: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new UsageError(`cannot read models config ${path}: ${(e as Error).message}`);
  }
  const ids = team.agents.map((a) => a.id);
  const errs: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new UsageError(`${path}: must be a JSON object`);
  for (const k of Object.keys(raw)) if (k !== 'models' && k !== '$comment') errs.push(`unknown key '${k}'`);
  const models = (raw as { models?: unknown }).models ?? {};
  if (typeof models !== 'object' || Array.isArray(models) || models === null) errs.push(`'models' must be an object`);
  else {
    for (const [h, m] of Object.entries(models)) {
      if (!(HARNESSES as readonly string[]).includes(h)) errs.push(`models.${h}: unknown harness (expected ${HARNESSES.join(', ')})`);
      else if (!m || typeof m !== 'object' || Array.isArray(m)) errs.push(`models.${h}: must be an object of agent -> model`);
      else {
        for (const [a, v] of Object.entries(m as object)) {
          if (!ids.includes(a)) errs.push(`models.${h}.${a}: unknown agent (expected ${ids.join(', ')})`);
          else if (typeof v !== 'string' || !/^[A-Za-z0-9._:/@#+-]+$/.test(v)) errs.push(`models.${h}.${a}: must be a model id without spaces or quotes`);
        }
      }
    }
  }
  if (errs.length) throw new UsageError(`${path}:\n  ${errs.join('\n  ')}`);
  return { models: models as ModelsConfig['models'] };
}

export function family(model: string | undefined, h: Harness): string {
  if (h === 'claude') return 'anthropic';
  if (h === 'codex') return 'codex session provider';
  if (!model) return 'the session model';
  const m = model.toLowerCase();
  if (/claude|anthropic|opus|sonnet|haiku|fable/.test(m)) return 'anthropic';
  if (/gpt|openai|codex|(^|\/)o\d/.test(m)) return 'openai';
  if (/gemini|google/.test(m)) return 'google';
  return m.split('/')[0];
}

// independenceWarnings: the reviewer should not share a model family with an author.
export function independenceWarnings(team: Team, h: Harness, models: Record<string, string>, only: string[] | null): string[] {
  const sel = team.agents.filter((a) => !only || only.includes(a.id));
  const reviewer = sel.find((a) => a.model.family === 'reviewer');
  if (!reviewer) return [];
  const rf = family(models[reviewer.id], h);
  const authors = team.agents.filter((a) => a.model.family === 'author');
  const clash = authors.filter((a) => family(models[a.id], h) === rf).map((a) => a.id);
  if (!clash.length) return [];
  const where = team.config.plugin === 'engineering-team'
    ? "review_command in the project's .engineering-team/config"
    : "review.command in the production's production/production.yaml";
  const why = h === 'opencode'
    ? `set models.opencode.${reviewer.id} to a model from another provider family`
    : `${h === 'claude' ? 'Claude Code' : 'Codex'} runs one model family; set ${where} to run the ${reviewer.id} in another harness`;
  return [`${h}: the ${reviewer.id} shares a model family (${rf}) with ${clash.join(', ')}: ${why}`];
}

// --- desired state ---------------------------------------------------------

function walk(dir: string): string[] {
  return readdirSync(dir).sort().flatMap((f) => {
    const p = join(dir, f);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) throw new Error(`refusing to install a symlink from the plugin: ${p}`);
    return st.isDirectory() ? walk(p) : [p];
  });
}

export function desired(team: Team, opts: Options, harnesses: Harness[], models: ModelsConfig, env: Env, pluginDir = PLUGIN_DIR): { files: Desired[]; notes: string[] } {
  const files: Desired[] = [];
  const notes: string[] = [];
  const want = (c: ComponentName) => !opts.components || opts.components.includes(c);
  const errors: string[] = [];
  for (const h of harnesses) {
    const root = harnessRoot(h, opts.scope, opts.project, env);
    const plugin = team.config.plugin;
    const guardDir = opts.scope === 'project' ? `\${CLAUDE_PROJECT_DIR}/.claude/${plugin}` : join(root, plugin);
    let rendered;
    try {
      rendered = render(team, { harness: h, variant: 'standalone', models: models.models[h] ?? {}, guardDir, only: opts.agents ?? undefined });
    } catch (e) {
      if (e instanceof EnforcementError) {
        errors.push(e.message);
        continue;
      }
      throw e;
    }
    for (const f of rendered.files) {
      const comp: ComponentName = f.component === 'agent' ? 'agents' : f.component === 'command' ? 'commands' : f.component === 'guard' ? 'guard' : 'profiles';
      if (!want(comp)) continue;
      if (comp === 'profiles' && opts.scope === 'project') {
        notes.push(`codex: profiles are global only (~/.codex/<name>.config.toml); skipped ${f.path} at project scope`);
        continue;
      }
      files.push({ harness: h, component: comp, id: f.id, abs: join(root, f.path), content: Buffer.from(f.content), mode: 0o644 });
    }
    if (h === 'claude' && want('guard')) {
      for (const g of ['guard.sh', 'guard.mjs']) {
        files.push({ harness: h, component: 'guard', id: g, abs: join(root, plugin, g), content: readFileSync(join(pluginDir, 'hooks', g)), mode: 0o755 });
      }
    }
    if (h === 'claude' && !want('guard') && want('agents')) {
      errors.push('claude: agents need the guard component (their file and command rules are enforced by it); refusing to install agents without it');
    }
    if (want('skills')) {
      const skills = readdirSync(join(pluginDir, 'skills')).sort();
      for (const s of skills) {
        const base = join(pluginDir, 'skills', s);
        for (const p of walk(base)) {
          const exec = (statSync(p).mode & 0o111) !== 0;
          files.push({ harness: h, component: 'skills', id: s, abs: join(skillsRoot(h, opts.scope, opts.project, env), s, relative(base, p)), content: readFileSync(p), mode: exec ? 0o755 : 0o644 });
        }
      }
    }
  }
  if (errors.length) throw new EnforcementError(errors.join('\n'));
  // Codex and OpenCode/Claude may share a skills path (e.g. .agents/skills); keep one copy.
  const seen = new Map<string, Desired>();
  for (const f of files) {
    const prev = seen.get(f.abs);
    if (prev && !prev.content.equals(f.content)) throw new Error(`two different files want ${f.abs}`);
    if (!prev) seen.set(f.abs, f);
  }
  return { files: [...seen.values()], notes };
}

// --- manifest --------------------------------------------------------------

function readManifest(path: string): Manifest {
  if (!existsSync(path)) return { version: 1, entries: [] };
  const m = JSON.parse(readFileSync(path, 'utf8')) as Manifest;
  if (m.version !== 1 || !Array.isArray(m.entries)) throw new Error(`${path}: unrecognized manifest`);
  return m;
}

function writeManifest(path: string, m: Manifest) {
  m.entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const text = JSON.stringify(m, null, 2) + '\n';
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

function key(opts: Options, abs: string): string {
  if (opts.scope === 'global') return abs;
  const rel = relative(opts.project, abs);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`refusing to manage ${abs}: outside the project ${opts.project}`);
  return rel.split(sep).join('/');
}

function absOf(opts: Options, p: string): string {
  return opts.scope === 'global' ? p : join(opts.project, p);
}

// --- planning --------------------------------------------------------------

export type Action = 'create' | 'update' | 'unchanged' | 'adopt' | 'remove' | 'conflict' | 'keep';

export interface Step {
  action: Action;
  abs: string;
  note?: string;
  file?: Desired;
  entry?: ManifestEntry;
}

function fileState(abs: string): 'missing' | 'file' | 'other' {
  try {
    const st = lstatSync(abs);
    return st.isFile() ? 'file' : 'other';
  } catch {
    return 'missing';
  }
}

export function planInstall(opts: Options, files: Desired[], manifest: Manifest, retireFor: Harness[] | null): Step[] {
  const steps: Step[] = [];
  const byPath = new Map(manifest.entries.map((e) => [e.path, e]));
  for (const f of files) {
    const k = key(opts, f.abs);
    const entry = byPath.get(k);
    const state = fileState(f.abs);
    const want = sha256(f.content);
    if (state === 'missing') {
      steps.push({ action: 'create', abs: f.abs, file: f });
    } else if (state === 'other') {
      steps.push({ action: 'conflict', abs: f.abs, note: 'not a regular file (a symlink or directory); left alone' });
    } else {
      const have = sha256(readFileSync(f.abs));
      if (!entry) {
        if (have === want) steps.push({ action: 'adopt', abs: f.abs, file: f });
        else steps.push({ action: 'conflict', abs: f.abs, note: 'exists and is not managed by this installer (installed by npx skills, a plugin or by hand?); move it away to install here' });
      } else if (have === want) {
        steps.push({ action: 'unchanged', abs: f.abs, file: f });
      } else if (have === entry.sha256 || opts.force) {
        steps.push({ action: 'update', abs: f.abs, file: f, note: have === entry.sha256 ? undefined : 'overwriting local changes (--force)' });
      } else {
        steps.push({ action: 'conflict', abs: f.abs, note: 'changed since it was installed; rerun with --force to overwrite, or keep your version' });
      }
    }
  }
  if (retireFor) {
    const wanted = new Set(files.map((f) => key(opts, f.abs)));
    for (const e of manifest.entries) {
      if (!retireFor.includes(e.harness) || wanted.has(e.path)) continue;
      steps.push(...planRemove(opts, [e]));
    }
  }
  return steps;
}

export function planRemove(opts: Options, entries: ManifestEntry[]): Step[] {
  return entries.map((e) => {
    const abs = absOf(opts, e.path);
    const state = fileState(abs);
    if (state === 'missing') return { action: 'remove', abs, entry: e, note: 'already gone' };
    if (state === 'other') return { action: 'conflict', abs, entry: e, note: 'no longer a regular file; left alone' };
    const have = sha256(readFileSync(abs));
    if (have === e.sha256 || opts.force) return { action: 'remove', abs, entry: e };
    return { action: 'conflict', abs, entry: e, note: 'changed since it was installed; left alone (rerun with --force to delete it)' };
  });
}

// --- applying --------------------------------------------------------------

function writeAtomic(abs: string, content: Buffer, mode: number) {
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${process.pid}`;
  writeFileSync(tmp, content, { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, abs);
}

function pruneDirs(abs: string, stops: Set<string>) {
  let d = dirname(abs);
  while (!stops.has(d) && d !== dirname(d)) {
    try {
      if (readdirSync(d).length) return;
      rmdirSync(d);
    } catch {
      return;
    }
    d = dirname(d);
  }
}

function stopDirs(opts: Options, env: Env): Set<string> {
  const s = new Set<string>([opts.project, home(env)]);
  for (const h of HARNESSES) {
    const r = harnessRoot(h, opts.scope, opts.project, env);
    for (const d of [r, join(r, 'agents'), join(r, 'commands'), skillsRoot(h, opts.scope, opts.project, env), dirname(skillsRoot(h, opts.scope, opts.project, env))]) s.add(d);
  }
  return s;
}

export function apply(opts: Options, steps: Step[], manifest: Manifest, env: Env) {
  const byPath = new Map(manifest.entries.map((e) => [e.path, e]));
  const stops = stopDirs(opts, env);
  for (const s of steps) {
    if (s.action === 'create' || s.action === 'update') writeAtomic(s.abs, s.file!.content, s.file!.mode);
    if (s.file && ['create', 'update', 'unchanged', 'adopt'].includes(s.action)) {
      const k = key(opts, s.abs);
      byPath.set(k, { harness: s.file.harness, component: s.file.component, id: s.file.id, path: k, sha256: sha256(s.file.content) });
    }
    if (s.action === 'remove' && s.entry) {
      if (fileState(s.abs) === 'file') unlinkSync(s.abs);
      byPath.delete(s.entry.path);
      pruneDirs(s.abs, stops);
    }
  }
  manifest.entries = [...byPath.values()];
}

// --- CLI -------------------------------------------------------------------

const USAGE = `Usage: node scripts/install-agents.ts <command> [options]

Manages one team per run: --plugin engineering-team (default) or animation-studio.

Commands:
  detect      show which harnesses are installed
  install     install the team (idempotent; also updates what it installed before)
  update      re-render everything this installer manages in the scope, and remove
              managed files that are no longer generated
  list        list managed files and whether they were changed locally
  uninstall   delete managed files that were not changed locally

Options:
  --plugin NAME       the team: engineering-team (default) or animation-studio
  --harness H[,H]     opencode, claude, codex, all, or auto (default: auto = detected)
  --scope S           global (default) or project
  --project DIR       project root for --scope project (default: the current git repository)
  --agents A[,A]      only these agents (default: all; commands follow their agent)
  --components C[,C]  agents, commands, skills, guard, profiles (default: all that apply)
  --config FILE       models per harness and agent (JSON; see README). Default:
                      ~/.config/<plugin>/config.json (global) or
                      <project>/.<plugin>/models.json (project), if present
  --dry-run           print the plan; change nothing
  --force             overwrite or delete managed files changed since installation
                      (never files the installer does not manage)
  --skip-conflicts    apply everything else when some files conflict

Exit codes: 0 ok, 1 conflicts or enforcement errors (nothing written unless
--skip-conflicts), 2 usage error`;

export function parseArgs(argv: string[], cwd: string): Options {
  const cmd = argv[0];
  if (!cmd || cmd === '-h' || cmd === '--help') throw new UsageError(USAGE);
  if (!['detect', 'install', 'update', 'list', 'uninstall'].includes(cmd)) throw new UsageError(`unknown command '${cmd}'\n\n${USAGE}`);
  const o: Options = {
    command: cmd as Options['command'], harnesses: 'auto', scope: 'global', project: '', agents: null, components: null,
    config: null, dryRun: false, force: false, skipConflicts: false, plugin: null,
  };
  let project: string | null = null;
  const value = (i: number) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new UsageError(`${argv[i]} needs a value`);
    return v;
  };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') o.dryRun = true;
    else if (a === '--force') o.force = true;
    else if (a === '--skip-conflicts') o.skipConflicts = true;
    else if (a === '--harness') {
      const v = value(i++);
      if (v === 'auto' || v === 'all') o.harnesses = v;
      else {
        const hs = v.split(',');
        for (const h of hs) if (!(HARNESSES as readonly string[]).includes(h)) throw new UsageError(`unknown harness '${h}' (expected ${HARNESSES.join(', ')}, all or auto)`);
        o.harnesses = hs as Harness[];
      }
    } else if (a === '--scope') {
      const v = value(i++);
      if (v !== 'global' && v !== 'project') throw new UsageError(`--scope must be global or project`);
      o.scope = v;
    } else if (a === '--project') project = value(i++);
    else if (a === '--plugin') {
      const v = value(i++);
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(v)) throw new UsageError(`--plugin: '${v}' is not a plugin name`);
      o.plugin = v;
    }
    else if (a === '--agents') o.agents = value(i++).split(',');
    else if (a === '--components') {
      const cs = value(i++).split(',');
      for (const c of cs) if (!(COMPONENTS as readonly string[]).includes(c)) throw new UsageError(`unknown component '${c}' (expected ${COMPONENTS.join(', ')})`);
      o.components = cs as ComponentName[];
    } else if (a === '--config') o.config = value(i++);
    else throw new UsageError(`unknown option '${a}'`);
  }
  if (project && o.scope !== 'project') throw new UsageError('--project needs --scope project');
  if (o.scope === 'project') {
    let root = project ? resolve(cwd, project) : '';
    if (!root) {
      try {
        root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      } catch {
        throw new UsageError('--scope project: not inside a git repository; pass --project DIR');
      }
    }
    if (!existsSync(root) || !statSync(root).isDirectory()) throw new UsageError(`not a directory: ${root}`);
    o.project = root;
  }
  if (o.config) o.config = resolve(cwd, o.config);
  return o;
}

export interface Result {
  code: number;
  out: string[];
}

// run: pluginDir is the team to manage; --plugin NAME selects plugins/<NAME> instead.
export function run(argv: string[], env: Env, cwd: string, pluginDir = PLUGIN_DIR, pluginsRoot = PLUGINS_ROOT): Result {
  const out: string[] = [];
  let o: Options;
  try {
    o = parseArgs(argv, cwd);
  } catch (e) {
    if (e instanceof UsageError) return { code: e.message === USAGE ? (argv[0] ? 0 : 2) : 2, out: [e.message] };
    throw e;
  }
  if (o.plugin) {
    pluginDir = join(pluginsRoot, o.plugin);
    if (!existsSync(join(pluginDir, 'definitions'))) {
      const known = readdirSync(pluginsRoot).filter((p) => existsSync(join(pluginsRoot, p, 'definitions'))).sort();
      return { code: 2, out: [`unknown plugin '${o.plugin}' (plugins with agents: ${known.join(', ')})`] };
    }
  }
  let plugin: string;
  try {
    plugin = loadTeamConfig(pluginDir).plugin;
  } catch (e) {
    return { code: 1, out: [(e as Error).message] };
  }
  const det = detect(env);
  if (o.command === 'detect') {
    for (const d of det) out.push(`${d.harness.padEnd(9)} ${d.binary ? `binary: ${d.binary}` : 'binary: not found'}; config: ${d.config ? harnessRoot(d.harness, 'global', '', env) : 'none'}`);
    if (det.some((d) => d.binary && !d.config)) out.push('(a harness with a binary but no config directory is still installable: pass --harness explicitly)');
    return { code: 0, out };
  }
  const mpath = manifestPath(o.scope, o.project, env, plugin);
  const manifest = readManifest(mpath);
  let harnesses: Harness[];
  if (o.harnesses === 'all') harnesses = [...HARNESSES];
  else if (o.harnesses === 'auto') {
    harnesses = o.command === 'install' ? det.filter((d) => d.binary || d.config).map((d) => d.harness) : [...HARNESSES];
    if (!harnesses.length) return { code: 2, out: ['no harness detected (opencode, claude, codex): pass --harness'] };
  } else harnesses = o.harnesses;

  if (o.command === 'list') {
    const entries = manifest.entries.filter((e) => harnesses.includes(e.harness));
    if (!entries.length) out.push(`nothing installed (${mpath})`);
    for (const e of entries) {
      const abs = absOf(o, e.path);
      const st = fileState(abs);
      const state = st === 'missing' ? 'missing' : st === 'other' ? 'not a file' : sha256(readFileSync(abs)) === e.sha256 ? 'ok' : 'modified';
      out.push(`${state.padEnd(10)} ${e.harness.padEnd(9)} ${e.component.padEnd(9)} ${e.id.padEnd(24)} ${abs}`);
    }
    return { code: 0, out };
  }

  let steps: Step[];
  const notes: string[] = [];
  if (o.command === 'uninstall') {
    let entries = manifest.entries.filter((e) => harnesses.includes(e.harness));
    if (o.components) entries = entries.filter((e) => o.components!.includes(e.component));
    if (o.agents) entries = entries.filter((e) => o.agents!.includes(e.id));
    steps = planRemove(o, entries);
  } else {
    let team: Team;
    try {
      team = loadTeam(pluginDir);
    } catch (e) {
      return { code: 1, out: [(e as Error).message] };
    }
    if (o.agents) {
      const ids = team.agents.map((a) => a.id);
      const bad = o.agents.filter((a) => !ids.includes(a));
      if (bad.length) return { code: 2, out: [`unknown agent(s): ${bad.join(', ')} (expected ${ids.join(', ')})`] };
    }
    let models: ModelsConfig;
    try {
      models = loadModels(o.config ?? defaultConfig(o.scope, o.project, env, plugin), team);
    } catch (e) {
      return { code: 2, out: [(e as Error).message] };
    }
    if (o.command === 'update') {
      // Re-render exactly what was installed: the harnesses, agents and components in the manifest.
      const recorded = manifest.entries.filter((e) => harnesses.includes(e.harness));
      if (!recorded.length) return { code: 0, out: [`nothing installed to update (${mpath})`] };
      harnesses = HARNESSES.filter((h) => recorded.some((e) => e.harness === h));
      const agentIds = team.agents.map((a) => a.id);
      const recAgents = [...new Set(recorded.filter((e) => e.component === 'agents' || e.component === 'profiles').map((e) => e.id))].filter((a) => agentIds.includes(a));
      if (!o.agents && recAgents.length) o.agents = recAgents.length === agentIds.length ? null : recAgents;
      if (!o.components) o.components = [...new Set(recorded.map((e) => e.component))];
    }
    let d;
    try {
      d = desired(team, o, harnesses, models, env, pluginDir);
    } catch (e) {
      if (e instanceof EnforcementError) return { code: 1, out: ['refusing to install: required restrictions cannot be enforced', e.message] };
      throw e;
    }
    notes.push(...d.notes);
    for (const h of harnesses) notes.push(...independenceWarnings(team, h, models.models[h] ?? {}, o.agents).map((w) => `warning: ${w}`));
    steps = planInstall(o, d.files, manifest, o.command === 'update' ? harnesses : null);
  }

  const conflicts = steps.filter((s) => s.action === 'conflict');
  for (const s of steps) out.push(`${s.action.padEnd(9)} ${s.abs}${s.note ? `  (${s.note})` : ''}`);
  out.push(...notes);
  if (conflicts.length && !o.skipConflicts) {
    out.push(`${conflicts.length} conflict(s): nothing was changed${o.dryRun ? ' (dry run)' : ''}. Resolve them, or rerun with --skip-conflicts to apply the rest.`);
    return { code: 1, out };
  }
  if (o.dryRun) {
    out.push('dry run: nothing was changed');
    return { code: conflicts.length ? 1 : 0, out };
  }
  apply(o, steps.filter((s) => s.action !== 'conflict'), manifest, env);
  if (manifest.entries.length || existsSync(mpath)) writeManifest(mpath, manifest);
  const changed = steps.filter((s) => ['create', 'update', 'remove'].includes(s.action)).length;
  out.push(`${changed} change(s); manifest: ${mpath}`);
  return { code: conflicts.length ? 1 : 0, out };
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const r = run(process.argv.slice(2), process.env, process.cwd());
  const text = r.out.join('\n');
  if (text) (r.code === 0 ? console.log : console.error)(text);
  process.exit(r.code);
}
