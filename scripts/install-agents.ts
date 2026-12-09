#!/usr/bin/env node
// Install, update, list and uninstall a team's native agents, commands, skills and guard
// for OpenCode, Claude Code and Codex, globally or in one project. The team is any plugin
// with canonical definitions (--plugin; default engineering-team). Each plugin keeps its
// own manifest, so the teams never manage each other's files.
// Run `node scripts/install-agents.ts --help`. Node 22.18+ (TypeScript type stripping); no dependencies.
//
// Safety: every file the installer writes is recorded with its sha256 in a manifest.
// It never overwrites or deletes a file it does not manage, never overwrites a managed
// file that was changed since it was installed (unless --force), and writes nothing
// when a conflict or an unenforceable required rule is found.

import { createHash } from 'node:crypto';
import {
  accessSync, chmodSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync,
  rmdirSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { HARNESSES, loadLayers, loadTeam, loadTeamConfig, MODEL_ID, withLayers, type Harness, type Team } from './lib/definitions.ts';
import { EnforcementError, render, type Identity } from './lib/adapters.ts';
import { readIdentity } from '../plugins/engineering-team/hooks/guard.mjs';
import { isMain } from './lib/cli.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
export const PLUGINS_ROOT = join(HERE, '..', 'plugins');
export const PLUGIN_DIR = join(PLUGINS_ROOT, 'engineering-team');
const COMPONENTS = ['agents', 'commands', 'skills', 'guard', 'profiles'] as const;
type ComponentName = (typeof COMPONENTS)[number];
type Scope = 'global' | 'project';

export class UsageError extends Error {}
class ManifestError extends Error {}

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

// What update needs to repeat an installation and cannot read back from the entries.
interface Choices {
  whole?: ComponentName[]; // installed for the whole team, so update adds new members
  models?: Record<string, string>; // from an explicit --config
}

interface Manifest {
  version: 1;
  entries: ManifestEntry[];
  choices?: Partial<Record<Harness, Choices>>;
}

interface Selection {
  harness: Harness;
  agents: string[] | null; // null: the whole team
  wants: (component: ComponentName, id?: string) => boolean;
  models: Record<string, string>;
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

function home(env: Env): string {
  const h = env.HOME;
  if (!h || !isAbsolute(h)) throw new UsageError('HOME must be set to an absolute path');
  return h;
}

export function harnessRoot(h: Harness, scope: Scope, project: string, env: Env): string {
  if (scope === 'project') return join(project, { opencode: '.opencode', claude: '.claude', codex: '.codex' }[h]);
  if (h === 'opencode') return resolve(env.XDG_CONFIG_HOME || join(home(env), '.config'), 'opencode');
  if (h === 'claude') return resolve(env.CLAUDE_CONFIG_DIR || join(home(env), '.claude'));
  return resolve(env.CODEX_HOME || join(home(env), '.codex'));
}

// Codex reads skills from .agents/skills (project) and ~/.agents/skills (user), not from ~/.codex.
function skillsRoot(h: Harness, scope: Scope, project: string, env: Env): string {
  if (h === 'codex') return scope === 'project' ? join(project, '.agents', 'skills') : join(home(env), '.agents', 'skills');
  return join(harnessRoot(h, scope, project, env), 'skills');
}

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
      continue;
    }
  }
  return null;
}

export function detect(env: Env): { harness: Harness; binary: string | null; config: boolean }[] {
  const configDir = (h: Harness) => {
    try {
      return existsSync(harnessRoot(h, 'global', '', env));
    } catch {
      return false; // no usable HOME: nothing to detect
    }
  };
  return HARNESSES.map((h) => ({ harness: h, binary: onPath(h, env), config: configDir(h) }));
}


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
          else if (typeof v !== 'string' || !MODEL_ID.test(v)) errs.push(`models.${h}.${a}: must be a model id without spaces or quotes`);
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

function walk(dir: string): string[] {
  return readdirSync(dir).sort().flatMap((f) => {
    const p = join(dir, f);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) throw new Error(`refusing to install a symlink from the plugin: ${p}`);
    return st.isDirectory() ? walk(p) : [p];
  });
}

export function desired(team: Team, opts: Options, selections: Selection[], env: Env, pluginDir = PLUGIN_DIR): { files: Desired[]; notes: string[] } {
  const files: Desired[] = [];
  const notes: string[] = [];
  const errors: string[] = [];
  const identity = projectIdentity(team, opts);
  if (identity && selections.some((s) => s.harness !== 'claude' && s.wants('agents'))) {
    notes.push(`${team.config.identity_config}: gh_cmd=${identity.gh}, git_cmd=${identity.git}; the OpenCode and Codex agents are built for these. After changing them, run: install-agents.ts update --scope project`);
  }
  if (opts.scope === 'global' && team.config.identity_config && selections.some((s) => s.harness === 'opencode' && s.wants('agents'))) {
    notes.push(`warning: opencode: a global install cannot read a project's ${team.config.identity_config}, so its agents allow gh both raw (acting as you) and through scripts/agent-gh, in every project. In a project whose gh_cmd or git_cmd names a wrapper, install the team at project scope (--scope project): its rules come last and deny raw gh and git commit, push and the like.`);
  }
  for (const { harness: h, agents, wants, models } of selections) {
    const root = harnessRoot(h, opts.scope, opts.project, env);
    const plugin = team.config.plugin;
    const guardDir = opts.scope === 'project' ? `\${CLAUDE_PROJECT_DIR}/.claude/${plugin}` : join(root, plugin);
    let rendered;
    try {
      rendered = render(team, { harness: h, variant: 'standalone', models, guardDir, only: agents ?? undefined, identity: identity ?? undefined });
    } catch (e) {
      if (e instanceof EnforcementError) {
        errors.push(e.message);
        continue;
      }
      throw e;
    }
    for (const f of rendered.files) {
      const comp: ComponentName = f.component === 'agent' ? 'agents' : f.component === 'command' ? 'commands' : f.component === 'guard' ? 'guard' : 'profiles';
      if (!wants(comp, f.id)) continue;
      if (comp === 'profiles' && opts.scope === 'project') {
        notes.push(`codex: profiles are global only (~/.codex/<name>.config.toml); skipped ${f.path} at project scope`);
        continue;
      }
      files.push({ harness: h, component: comp, id: f.id, abs: join(root, f.path), content: Buffer.from(f.content), mode: 0o644 });
    }
    if (h === 'claude' && wants('guard')) {
      for (const g of ['guard.sh', 'guard.mjs']) {
        files.push({ harness: h, component: 'guard', id: g, abs: join(root, plugin, g), content: readFileSync(join(pluginDir, 'hooks', g)), mode: 0o644 });
      }
    }
    if (h === 'claude' && !wants('guard') && wants('agents')) {
      errors.push('claude: agents need the guard component (their file and command rules are enforced by it); refusing to install agents without it');
    }
    if (wants('skills')) {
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
  const seen = new Map<string, Desired>();
  for (const f of files) {
    const prev = seen.get(f.abs);
    if (prev && !prev.content.equals(f.content)) throw new Error(`two different files want ${f.abs}`);
    if (!prev) seen.set(f.abs, f);
  }
  const byFile = new Map<string, Desired>();
  for (const f of seen.values()) {
    const other = byFile.get(withRealParent(f.abs));
    if (other && !other.content.equals(f.content)) throw new EnforcementError(`${other.harness} and ${f.harness} share ${withRealParent(f.abs)} through a symlink, and need two different files there`);
    byFile.set(withRealParent(f.abs), f);
  }
  return { files: [...seen.values()], notes };
}

// layerNotes: which project layers this installation combines in, and what they set.
function layerNotes(team: Team, selections: Selection[]): string[] {
  const notes: string[] = [];
  for (const a of team.agents) {
    if (!a.layer || !selections.some((s) => s.wants('agents', a.id) && (!s.agents || s.agents.includes(a.id)))) continue;
    const parts = [];
    if (a.layer.permissions.length) parts.push(`${a.layer.permissions.length} rule(s), applied last`);
    if (a.layer.opencode_permissions.length) parts.push(`${a.layer.opencode_permissions.length} OpenCode-only rule(s)`);
    const models = Object.keys(a.layer.models);
    if (models.length) parts.push(`model for ${models.join(', ')}`);
    if (a.layer.body) parts.push('a "This project" section');
    notes.push(`layer: ${a.layer.file}: ${parts.join('; ') || 'empty'}`);
  }
  return notes;
}

// currentFiles: what update would install now for each managed path (by sha256), so list can
// report files that are unchanged since installed but out of date.
function currentFiles(o: Options, manifest: Manifest, harnesses: Harness[], env: Env, pluginDir: string, plugin: string): { wanted: Map<string, string> | null; problem: string } {
  try {
    let team = loadTeam(pluginDir);
    if (o.scope === 'project') team = withLayers(team, loadLayers(o.project, team));
    const installed = harnesses.filter((h) => manifest.entries.some((e) => e.harness === h));
    const fallback = installed.some((h) => !manifest.choices?.[h]?.models) ? loadModels(defaultConfig(o.scope, o.project, env, plugin), team).models : {};
    const selections = installed.map((h) => ({ harness: h, ...recordedSelection(manifest, h, team), models: manifest.choices?.[h]?.models ?? fallback[h] ?? {} }));
    const wanted = new Map<string, string>();
    for (const f of desired(team, o, selections, env, pluginDir).files) wanted.set(key(o, f.abs), sha256(f.content));
    return { wanted, problem: '' };
  } catch (e) {
    return { wanted: null, problem: (e as Error).message.split('\n')[0] };
  }
}

// projectIdentity: gh_cmd and git_cmd from the project's config, for a project-scope install of a
// team with a GitHub identity. null: unknown (global scope, or no config file).
function projectIdentity(team: Team, opts: Options): Identity | null {
  if (opts.scope !== 'project' || !team.config.identity_config) return null;
  const { identity, error } = readIdentity(opts.project, team.config.identity_config);
  if (error) throw new UsageError(error);
  return identity.gh === null ? null : identity;
}

// A project's manifest arrives through git, so it is checked like any other input: its paths
// decide what uninstall deletes.
function readManifest(path: string, opts: Options): Manifest {
  if (!existsSync(path)) return { version: 1, entries: [] };
  const bad = (why: string) => new ManifestError(`${path}: ${why}. Restore the file, or delete it and run install, which adopts unchanged files.`);
  let m: Manifest;
  try {
    m = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw bad(`not valid JSON (${(e as Error).message})`);
  }
  if (m?.version !== 1 || !Array.isArray(m.entries)) throw bad('unrecognized manifest');
  for (const e of m.entries) {
    if (!HARNESSES.includes(e?.harness) || !COMPONENTS.includes(e.component) || [e.id, e.path, e.sha256].some((v) => typeof v !== 'string')) throw bad(`invalid entry ${JSON.stringify(e)}`);
    if (opts.scope === 'global' ? !isAbsolute(e.path) : !inside(opts.project, resolve(opts.project, e.path)) || isAbsolute(e.path)) throw bad(`'${e.path}' is outside the ${opts.scope} scope`);
  }
  for (const c of Object.values(m.choices ?? {})) {
    if (c?.whole !== undefined && (!Array.isArray(c.whole) || c.whole.some((x) => !COMPONENTS.includes(x)))) throw bad(`invalid choice ${JSON.stringify(c.whole)}`);
    for (const v of Object.values(c?.models ?? {})) if (typeof v !== 'string' || !MODEL_ID.test(v)) throw bad(`invalid model ${JSON.stringify(v)}`);
  }
  return m;
}

// Older manifests do not record 'whole': there, a complete set of agents counts as the whole team.
function wholeComponents(manifest: Manifest, h: Harness, team: Team): ComponentName[] {
  const recorded = manifest.choices?.[h]?.whole;
  if (recorded) return recorded;
  const entries = manifest.entries.filter((e) => e.harness === h);
  const agents = new Set(entries.filter((e) => e.component === 'agents' || e.component === 'profiles').map((e) => e.id));
  return team.agents.every((a) => agents.has(a.id)) ? [...new Set(entries.map((e) => e.component))] : [];
}

function recordedSelection(manifest: Manifest, h: Harness, team: Team): Pick<Selection, 'agents' | 'wants'> {
  const entries = manifest.entries.filter((e) => e.harness === h);
  const whole = wholeComponents(manifest, h, team);
  const perAgent = (c: ComponentName) => c === 'agents' || c === 'profiles' || c === 'commands';
  const commandAgents = team.commands.filter((c) => entries.some((e) => e.component === 'commands' && e.id === c.id)).map((c) => c.agent);
  return {
    agents: whole.some(perAgent) ? null : [...new Set([...entries.filter((e) => e.component === 'agents' || e.component === 'profiles').map((e) => e.id), ...commandAgents])],
    wants: (component, id) => whole.includes(component) || entries.some((e) => e.component === component && (id === undefined || !perAgent(component) || e.id === id)),
  };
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
  return opts.scope === 'global' ? abs : relative(opts.project, abs).split(sep).join('/');
}

function absOf(opts: Options, p: string): string {
  return opts.scope === 'global' ? p : join(opts.project, p);
}

export type Action = 'create' | 'update' | 'unchanged' | 'adopt' | 'remove' | 'unmanage' | 'conflict';

export interface Step {
  action: Action;
  abs: string;
  note?: string;
  file?: Desired;
  entry?: ManifestEntry;
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function withRealParent(abs: string): string {
  const parent = dirname(abs);
  if (parent === abs) return abs;
  return join(existsSync(parent) ? realpathSync(parent) : withRealParent(parent), basename(abs));
}

type FileState = 'missing' | 'file' | 'other' | 'outside';
const UNMANAGEABLE: Partial<Record<FileState, string>> = {
  other: 'not a regular file (a symlink or directory); left alone',
  outside: 'a symlinked directory leads outside the project; left alone',
};

function fileState(opts: Options, abs: string): FileState {
  if (opts.scope === 'project' && !inside(realpathSync(opts.project), withRealParent(abs))) return 'outside';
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
    const state = fileState(opts, f.abs);
    const want = sha256(f.content);
    if (state === 'missing') {
      steps.push({ action: 'create', abs: f.abs, file: f });
    } else if (state !== 'file') {
      steps.push({ action: 'conflict', abs: f.abs, file: f, note: UNMANAGEABLE[state] });
    } else {
      const have = sha256(readFileSync(f.abs));
      if (!entry) {
        if (have === want) steps.push({ action: 'adopt', abs: f.abs, file: f });
        else steps.push({ action: 'conflict', abs: f.abs, file: f, note: 'exists and is not managed by this installer (installed by npx skills, a plugin or by hand?); move it away to install here' });
      } else if (have === want) {
        steps.push({ action: 'unchanged', abs: f.abs, file: f });
      } else if (have === entry.sha256 || opts.force) {
        steps.push({ action: 'update', abs: f.abs, file: f, note: have === entry.sha256 ? undefined : 'overwriting local changes (--force)' });
      } else {
        steps.push({ action: 'conflict', abs: f.abs, file: f, note: 'changed since it was installed; rerun with --force to overwrite, or keep your version' });
      }
    }
  }
  if (retireFor) {
    const wanted = new Set(files.map((f) => key(opts, f.abs)));
    steps.push(...planRemove(opts, manifest.entries.filter((e) => retireFor.includes(e.harness) && !wanted.has(e.path)), manifest));
  }
  return steps;
}

export function planRemove(opts: Options, entries: ManifestEntry[], manifest: Manifest): Step[] {
  const leaving = new Set(entries);
  const stillUsed = new Set(manifest.entries.filter((e) => !leaving.has(e)).map((e) => withRealParent(absOf(opts, e.path))));
  return entries.map((e) => {
    const abs = absOf(opts, e.path);
    const state = fileState(opts, abs);
    if (state === 'missing') return { action: 'remove', abs, entry: e, note: 'already gone' };
    if (state !== 'file') return { action: 'conflict', abs, entry: e, note: UNMANAGEABLE[state] };
    if (stillUsed.has(withRealParent(abs))) return { action: 'unmanage', abs, entry: e, note: 'another installed harness uses this file through a symlink' };
    const have = sha256(readFileSync(abs));
    if (have === e.sha256 || opts.force) return { action: 'remove', abs, entry: e };
    return { action: 'conflict', abs, entry: e, note: 'changed since it was installed; left alone (rerun with --force to delete it)' };
  });
}

const isClaude = (component: ComponentName) => (x?: { harness: Harness; component: ComponentName }) => x?.harness === 'claude' && x.component === component;

function keepGuardForRemainingAgents(steps: Step[], manifest: Manifest): Step[] {
  const gone = new Set(steps.filter((s) => s.action === 'remove' || s.action === 'unmanage').map((s) => s.entry));
  if (!manifest.entries.some((e) => isClaude('agents')(e) && !gone.has(e))) return steps;
  return steps.map((s) => (isClaude('guard')(s.entry) ? { ...s, action: 'conflict', note: 'installed agents need the guard; uninstall them first' } : s));
}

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
    if (s.action === 'unmanage') byPath.delete(s.entry!.path);
    if (s.action === 'remove' && s.entry) {
      if (fileState(opts, s.abs) === 'file') unlinkSync(s.abs);
      byPath.delete(s.entry.path);
      pruneDirs(s.abs, stops);
    }
  }
  manifest.entries = [...byPath.values()];
}

const USAGE = `Usage: node scripts/install-agents.ts <command> [options]

Manages one plugin per run: any directory in plugins/ that has definitions/.

Commands:
  detect      show which harnesses are installed
  install     install the team (idempotent; also updates what it installed before)
  update      repeat each harness's installation with the current definitions, and remove
              managed files that are no longer generated (takes no --agents or --components)
  list        list managed files and whether they were changed locally
  uninstall   delete managed files that were not changed locally

Options:
  --plugin NAME       the plugin to manage (default: engineering-team)
  --harness H[,H]     opencode, claude, codex, all, or auto (default: auto = detected)
  --scope S           global (default) or project
  --project DIR       project root for --scope project (default: the current git repository)
  --agents A[,A]      only these agents (default: all; commands follow their agent)
  --components C[,C]  agents, commands, skills, guard, profiles (default: all that apply)
  --config FILE       models per harness and agent (JSON; see README), remembered until
                      the next --config. Default: ~/.config/<plugin>/config.json (global)
                      or <project>/.<plugin>/models.json (project), if present
  --dry-run           print the plan; change nothing
  --force             overwrite or delete managed files changed since installation
                      (never files the installer does not manage)
  --skip-conflicts    apply everything else when some files conflict (never without the
                      Claude Code guard)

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
  if (o.command === 'update' && (o.agents || o.components)) throw new UsageError('update repeats what was installed: use install or uninstall to change the selection');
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

export function run(argv: string[], env: Env, cwd: string, pluginDir = PLUGIN_DIR): Result {
  const out: string[] = [];
  let o: Options;
  try {
    o = parseArgs(argv, cwd);
  } catch (e) {
    if (e instanceof UsageError) return { code: e.message === USAGE ? (argv[0] ? 0 : 2) : 2, out: [e.message] };
    throw e;
  }
  if (o.plugin) {
    pluginDir = join(PLUGINS_ROOT, o.plugin);
    if (!existsSync(join(pluginDir, 'definitions'))) {
      const known = readdirSync(PLUGINS_ROOT).filter((p) => existsSync(join(PLUGINS_ROOT, p, 'definitions'))).sort();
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
  let manifest: Manifest;
  try {
    manifest = readManifest(mpath, o);
  } catch (e) {
    if (e instanceof ManifestError) return { code: 1, out: [e.message] };
    throw e;
  }
  let harnesses: Harness[];
  if (o.harnesses === 'all') harnesses = [...HARNESSES];
  else if (o.harnesses === 'auto') {
    harnesses = o.command === 'install' ? det.filter((d) => d.binary || d.config).map((d) => d.harness) : [...HARNESSES];
    if (!harnesses.length) return { code: 2, out: ['no harness detected (opencode, claude, codex): pass --harness'] };
  } else harnesses = o.harnesses;

  if (o.command === 'list') {
    const entries = manifest.entries.filter((e) => harnesses.includes(e.harness));
    if (!entries.length) out.push(`nothing installed (${mpath})`);
    const { wanted, problem } = entries.length ? currentFiles(o, manifest, harnesses, env, pluginDir, plugin) : { wanted: null, problem: '' };
    let stale = 0;
    for (const e of entries) {
      const abs = absOf(o, e.path);
      const st = fileState(o, abs);
      let state = st === 'missing' ? 'missing' : st !== 'file' ? 'not a file' : sha256(readFileSync(abs)) === e.sha256 ? 'ok' : 'modified';
      if (state === 'ok' && wanted && wanted.get(e.path) !== e.sha256) {
        state = 'stale';
        stale++;
      }
      out.push(`${state.padEnd(10)} ${e.harness.padEnd(9)} ${e.component.padEnd(9)} ${e.id.padEnd(24)} ${abs}`);
    }
    if (stale) out.push(`stale: unchanged since installed, but the definitions, a project layer or the project config changed since: run update${o.scope === 'project' ? ' --scope project' : ''}`);
    if (problem) out.push(`(not compared with the current definitions: ${problem})`);
    return { code: 0, out };
  }

  let team: Team = { agents: [], commands: [], config: loadTeamConfig(pluginDir), license: '' };
  if (o.command !== 'uninstall' || o.agents) {
    try {
      team = loadTeam(pluginDir);
    } catch (e) {
      return { code: 1, out: [(e as Error).message] };
    }
  }
  if (o.command !== 'uninstall' && o.scope === 'project') {
    try {
      team = withLayers(team, loadLayers(o.project, team));
    } catch (e) {
      return { code: 1, out: ['refusing to install: a project layer is invalid', (e as Error).message] };
    }
  }
  if (o.agents) {
    const known = new Set([...team.agents.map((a) => a.id), ...manifest.entries.filter((e) => e.component === 'agents').map((e) => e.id)]);
    const bad = o.agents.filter((a) => !known.has(a));
    if (bad.length) return { code: 2, out: [`unknown agent(s): ${bad.join(', ')} (expected ${[...known].join(', ')})`] };
  }
  let steps: Step[];
  const notes: string[] = [];
  const choices: NonNullable<Manifest['choices']> = { ...manifest.choices };
  if (o.command === 'uninstall') {
    let entries = manifest.entries.filter((e) => harnesses.includes(e.harness));
    if (o.components) entries = entries.filter((e) => o.components!.includes(e.component));
    if (o.agents) {
      const commands = team.commands.filter((c) => o.agents!.includes(c.agent)).map((c) => c.id);
      entries = entries.filter((e) => (e.component === 'commands' ? commands : o.agents!).includes(e.id));
    }
    steps = keepGuardForRemainingAgents(planRemove(o, entries, manifest), manifest);
    for (const h of harnesses) {
      if (!o.agents && !o.components) delete choices[h];
      else if (choices[h]?.whole) {
        const left = entries.filter((e) => e.harness === h).map((e) => e.component);
        choices[h] = { ...choices[h], whole: choices[h].whole.filter((c) => !left.includes(c) && !o.components?.includes(c)) };
      }
    }
  } else {
    if (o.command === 'update') {
      harnesses = harnesses.filter((h) => manifest.entries.some((e) => e.harness === h));
      if (!harnesses.length) return { code: 0, out: [`nothing installed to update (${mpath})`] };
    }
    let selections: Selection[];
    try {
      const explicit = o.config ? loadModels(o.config, team).models : null;
      const needsDefault = explicit && !o.agents ? false : harnesses.some((h) => !choices[h]?.models);
      const fallback = needsDefault ? loadModels(defaultConfig(o.scope, o.project, env, plugin), team).models : {};
      for (const h of harnesses) if (explicit) choices[h] = { ...choices[h], models: { ...(o.agents ? choices[h]?.models ?? fallback[h] : {}), ...explicit[h] } };
      selections = harnesses.map((h) => ({
        harness: h,
        ...(o.command === 'update' ? recordedSelection(manifest, h, team) : { agents: o.agents, wants: (c: ComponentName) => !o.components || o.components.includes(c) }),
        models: choices[h]?.models ?? fallback[h] ?? {},
      }));
    } catch (e) {
      return { code: 2, out: [(e as Error).message] };
    }
    const added = o.command === 'update' || o.agents ? [] : o.components ?? COMPONENTS;
    for (const h of harnesses) choices[h] = { ...choices[h], whole: [...new Set([...wholeComponents(manifest, h, team), ...added])] };
    let d;
    try {
      d = desired(team, o, selections, env, pluginDir);
    } catch (e) {
      if (e instanceof EnforcementError) return { code: 1, out: ['refusing to install: required restrictions cannot be enforced', e.message] };
      if (e instanceof UsageError) return { code: 1, out: [`refusing to install: ${e.message}`] };
      throw e;
    }
    notes.push(...d.notes, ...layerNotes(team, selections));
    for (const s of selections) notes.push(...independenceWarnings(team, s.harness, s.models, s.agents).map((w) => `warning: ${w}`));
    steps = planInstall(o, d.files, manifest, o.command === 'update' ? harnesses : null);
  }

  const conflicts = steps.filter((s) => s.action === 'conflict');
  for (const s of steps) out.push(`${s.action.padEnd(9)} ${s.abs}${s.note ? `  (${s.note})` : ''}`);
  const guardConflict = o.command !== 'uninstall' && conflicts.some((s) => isClaude('guard')(s.file));
  if (guardConflict) notes.push('claude: nothing is installed without the guard, which enforces the file and command rules');
  out.push(...notes);
  if (conflicts.length && (!o.skipConflicts || guardConflict)) {
    out.push(`${conflicts.length} conflict(s): nothing was changed${o.dryRun ? ' (dry run)' : ''}. Resolve them${guardConflict ? '' : ', or rerun with --skip-conflicts to apply the rest'}.`);
    return { code: 1, out };
  }
  if (o.dryRun) {
    out.push('dry run: nothing was changed');
    return { code: conflicts.length ? 1 : 0, out };
  }
  apply(o, steps.filter((s) => s.action !== 'conflict'), manifest, env);
  for (const { file } of conflicts) {
    const kept = file && !manifest.entries.some((e) => e.path === key(o, file.abs));
    if (kept) choices[file.harness] = { ...choices[file.harness], whole: choices[file.harness]!.whole!.filter((c) => c !== file.component) };
  }
  manifest.choices = choices;
  if (manifest.entries.length || existsSync(mpath)) writeManifest(mpath, manifest);
  const changed = steps.filter((s) => ['create', 'update', 'remove'].includes(s.action)).length;
  out.push(`${changed} change(s); manifest: ${mpath}`);
  return { code: conflicts.length ? 1 : 0, out };
}

if (isMain(import.meta.url)) {
  const r = run(process.argv.slice(2), process.env, process.cwd());
  const text = r.out.join('\n');
  if (text) (r.code === 0 ? console.log : console.error)(text);
  process.exit(r.code);
}
