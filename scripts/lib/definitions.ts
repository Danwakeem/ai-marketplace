// Canonical agent and command definitions: loading and validation.
// A definition is Markdown with YAML frontmatter (see plugins/engineering-team/definitions/README.md).

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { parseYaml, splitFrontmatter, type Yaml } from './yaml.ts';

export const HARNESSES = ['opencode', 'claude', 'codex'] as const;
export type Harness = (typeof HARNESSES)[number];

// Built-in helper agents each harness ships, addressed canonically as 'explorer'.
export const BUILTIN_AGENTS = ['explorer'] as const;

export const ACTIONS = ['edit', 'shell', 'read', 'outside_project'] as const;
export type Action = (typeof ACTIONS)[number];
export type Effect = 'allow' | 'deny' | 'ask';
export type Level = 'guardrail' | 'required';

export interface Rule {
  action: Action;
  resource: string;
  effect: Effect;
  level: Level;
}

export interface HarnessOverride {
  name?: string;
  color?: string;
  // Explicit acceptance that guardrail rules this harness cannot enforce become
  // instructions only. Never applies to 'required' rules.
  accept_prompt_only?: { reason: string };
  // Codex only: sandbox_mode for this agent's standalone profile.
  profile_sandbox?: 'read-only' | 'workspace-write';
}

export interface AgentDef {
  id: string;
  file: string;
  description: string;
  role: string;
  mode: 'primary' | 'subagent';
  delegates_to: string[];
  ask_user: boolean;
  skills: string[];
  model: { tier: 'strong' | 'balanced' | 'fast'; family: 'author' | 'reviewer' };
  budget: { max_steps: number | null; stop_when: string };
  permissions: Rule[];
  harness: Partial<Record<Harness, HarnessOverride>>;
  body: string;
}

export interface CommandDef {
  id: string;
  file: string;
  description: string;
  agent: string;
  skill: string;
  context_command: string | null;
  names: Partial<Record<'opencode' | 'claude' | 'claude-plugin', string>>;
  body: string;
}

export class DefinitionError extends Error {}

const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

type Obj = { [key: string]: Yaml };

function isObj(v: Yaml | undefined): v is Obj {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

class Checker {
  errors: string[] = [];
  file: string;
  constructor(file: string) {
    this.file = file;
  }
  err(msg: string) {
    this.errors.push(`${this.file}: ${msg}`);
  }
  keys(obj: Obj, allowed: string[], where: string) {
    for (const k of Object.keys(obj)) if (!allowed.includes(k)) this.err(`${where}: unknown field '${k}'`);
  }
  str(obj: Obj, key: string, where: string, required = true): string {
    const v = obj[key];
    if (v === undefined || v === null) {
      if (required) this.err(`${where}: '${key}' is required`);
      return '';
    }
    if (typeof v !== 'string' || v.trim() === '') {
      this.err(`${where}: '${key}' must be a non-empty string`);
      return '';
    }
    return v;
  }
  oneOf<T extends string>(obj: Obj, key: string, values: readonly T[], where: string, fallback?: T): T {
    const v = obj[key];
    if ((v === undefined || v === null) && fallback !== undefined) return fallback;
    if (typeof v !== 'string' || !values.includes(v as T)) {
      this.err(`${where}: '${key}' must be one of ${values.join(', ')}`);
      return values[0];
    }
    return v as T;
  }
  list(obj: Obj, key: string, where: string): string[] {
    const v = obj[key];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) {
      this.err(`${where}: '${key}' must be a list of strings`);
      return [];
    }
    return v as string[];
  }
}

function parseFile(path: string): { fm: Obj; body: string } {
  const text = readFileSync(path, 'utf8');
  const { yaml, body } = splitFrontmatter(text);
  const fm = parseYaml(yaml);
  if (!isObj(fm)) throw new DefinitionError(`${path}: frontmatter must be a mapping`);
  return { fm, body: body.replace(/^\s*\n/, '').replace(/\s*$/, '\n') };
}

const AGENT_KEYS = [
  'id', 'description', 'role', 'mode', 'delegates_to', 'ask_user', 'skills', 'model', 'budget', 'permissions', 'harness',
];

export function parseAgent(path: string, label = path): AgentDef {
  let parsed;
  try {
    parsed = parseFile(path);
  } catch (e) {
    throw new DefinitionError(`${label}: ${(e as Error).message}`);
  }
  const { fm, body } = parsed;
  const c = new Checker(label);
  c.keys(fm, AGENT_KEYS, 'frontmatter');
  const id = c.str(fm, 'id', 'frontmatter');
  if (id && !ID.test(id)) c.err(`id '${id}' must be lowercase kebab-case`);
  if (id && basename(path, '.md') !== id) c.err(`id '${id}' must match the file name`);
  const description = c.str(fm, 'description', 'frontmatter');
  const role = c.str(fm, 'role', 'frontmatter');
  const mode = c.oneOf(fm, 'mode', ['primary', 'subagent'] as const, 'frontmatter');
  const delegates_to = c.list(fm, 'delegates_to', 'frontmatter');
  const ask_user = fm.ask_user;
  if (typeof ask_user !== 'boolean') c.err(`frontmatter: 'ask_user' must be true or false`);
  const skills = c.list(fm, 'skills', 'frontmatter');

  const modelRaw = fm.model;
  let model: AgentDef['model'] = { tier: 'balanced', family: 'author' };
  if (!isObj(modelRaw)) c.err(`frontmatter: 'model' must be a mapping with tier and family`);
  else {
    c.keys(modelRaw, ['tier', 'family'], 'model');
    model = {
      tier: c.oneOf(modelRaw, 'tier', ['strong', 'balanced', 'fast'] as const, 'model'),
      family: c.oneOf(modelRaw, 'family', ['author', 'reviewer'] as const, 'model'),
    };
  }

  const budgetRaw = fm.budget;
  let budget: AgentDef['budget'] = { max_steps: null, stop_when: '' };
  if (!isObj(budgetRaw)) c.err(`frontmatter: 'budget' must be a mapping with stop_when (and optional max_steps)`);
  else {
    c.keys(budgetRaw, ['max_steps', 'stop_when'], 'budget');
    const ms = budgetRaw.max_steps;
    if (ms !== undefined && ms !== null && (typeof ms !== 'number' || ms < 1)) c.err(`budget: 'max_steps' must be a positive integer`);
    budget = { max_steps: typeof ms === 'number' ? ms : null, stop_when: c.str(budgetRaw, 'stop_when', 'budget') };
  }

  const permissions: Rule[] = [];
  const permsRaw = fm.permissions;
  if (permsRaw !== undefined && permsRaw !== null && !Array.isArray(permsRaw)) c.err(`frontmatter: 'permissions' must be a list`);
  (Array.isArray(permsRaw) ? permsRaw : []).forEach((r, i) => {
    const where = `permissions[${i}]`;
    if (!isObj(r)) return c.err(`${where}: must be a mapping`);
    c.keys(r, ['action', 'resource', 'effect', 'level'], where);
    permissions.push({
      action: c.oneOf(r, 'action', ACTIONS, where),
      resource: c.str(r, 'resource', where),
      effect: c.oneOf(r, 'effect', ['allow', 'deny', 'ask'] as const, where),
      level: c.oneOf(r, 'level', ['guardrail', 'required'] as const, where, 'guardrail'),
    });
  });

  const harness: AgentDef['harness'] = {};
  const hRaw = fm.harness;
  if (hRaw !== undefined && hRaw !== null) {
    if (!isObj(hRaw)) c.err(`frontmatter: 'harness' must be a mapping`);
    else {
      c.keys(hRaw, [...HARNESSES], 'harness');
      for (const h of HARNESSES) {
        const o = hRaw[h];
        if (o === undefined || o === null) continue;
        const where = `harness.${h}`;
        if (!isObj(o)) {
          c.err(`${where}: must be a mapping`);
          continue;
        }
        c.keys(o, ['name', 'color', 'accept_prompt_only', 'profile_sandbox'], where);
        const ov: HarnessOverride = {};
        if (o.name !== undefined) {
          ov.name = c.str(o, 'name', where);
          if (ov.name && !ID.test(ov.name)) c.err(`${where}: name '${ov.name}' must be lowercase kebab-case`);
        }
        if (o.color !== undefined) ov.color = c.str(o, 'color', where);
        if (o.accept_prompt_only !== undefined) {
          const a = o.accept_prompt_only;
          if (!isObj(a)) c.err(`${where}.accept_prompt_only: must be a mapping with a reason`);
          else {
            c.keys(a, ['reason'], `${where}.accept_prompt_only`);
            ov.accept_prompt_only = { reason: c.str(a, 'reason', `${where}.accept_prompt_only`) };
          }
        }
        if (o.profile_sandbox !== undefined) {
          if (h !== 'codex') c.err(`${where}: profile_sandbox applies to codex only`);
          ov.profile_sandbox = c.oneOf(o, 'profile_sandbox', ['read-only', 'workspace-write'] as const, where);
        }
        harness[h] = ov;
      }
    }
  }

  if (!body.trim()) c.err('the Markdown body (the agent instructions) is empty');
  if (c.errors.length) throw new DefinitionError(c.errors.join('\n'));
  return {
    id, file: path, description, role, mode, delegates_to, ask_user: ask_user as boolean, skills, model, budget,
    permissions, harness, body,
  };
}

export function parseCommand(path: string, label = path): CommandDef {
  let parsed;
  try {
    parsed = parseFile(path);
  } catch (e) {
    throw new DefinitionError(`${label}: ${(e as Error).message}`);
  }
  const { fm, body } = parsed;
  const c = new Checker(label);
  c.keys(fm, ['id', 'description', 'agent', 'skill', 'context_command', 'names'], 'frontmatter');
  const id = c.str(fm, 'id', 'frontmatter');
  if (id && basename(path, '.md') !== id) c.err(`id '${id}' must match the file name`);
  const names: CommandDef['names'] = {};
  if (isObj(fm.names)) {
    c.keys(fm.names, ['opencode', 'claude', 'claude-plugin'], 'names');
    for (const [k, v] of Object.entries(fm.names)) {
      if (typeof v !== 'string' || !ID.test(v)) c.err(`names.${k}: must be a kebab-case name`);
      else names[k as keyof CommandDef['names']] = v;
    }
  } else if (fm.names !== undefined) c.err(`frontmatter: 'names' must be a mapping`);
  const def: CommandDef = {
    id,
    file: path,
    description: c.str(fm, 'description', 'frontmatter'),
    agent: c.str(fm, 'agent', 'frontmatter'),
    skill: c.str(fm, 'skill', 'frontmatter'),
    context_command: fm.context_command === undefined ? null : c.str(fm, 'context_command', 'frontmatter'),
    names,
    body,
  };
  if (c.errors.length) throw new DefinitionError(c.errors.join('\n'));
  return def;
}

export interface TeamConfig {
  plugin: string; // plugin name: Claude Code namespace, guard directory, installer manifest directory
  title: string; // human title used in generated reports
  codex_prefix: string; // Codex agent and profile names are '<codex_prefix><id>'
  // The project file naming gh_cmd and git_cmd, relative to the project root, for a team whose
  // shell rules use {{gh}} and {{git}}; null for a team without a GitHub identity.
  identity_config: string | null;
}

export interface Team {
  agents: AgentDef[];
  commands: CommandDef[];
  config: TeamConfig;
  license: string; // the plugin's own LICENSE, which must travel with its agents; '' without one
}

export const DEFAULT_TEAM_CONFIG: TeamConfig = { plugin: 'engineering-team', title: 'Engineering team', codex_prefix: 'team-', identity_config: '.engineering-team/config' };

export function loadTeamConfig(pluginDir: string): TeamConfig {
  const file = join(pluginDir, 'definitions', 'team.yaml');
  const fallbackName = basename(pluginDir);
  if (!existsSync(file)) {
    return fallbackName === DEFAULT_TEAM_CONFIG.plugin
      ? { ...DEFAULT_TEAM_CONFIG }
      : { plugin: fallbackName, title: fallbackName, codex_prefix: DEFAULT_TEAM_CONFIG.codex_prefix, identity_config: null };
  }
  let raw: Yaml;
  try {
    raw = parseYaml(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new DefinitionError(`definitions/team.yaml: ${(e as Error).message}`);
  }
  if (!isObj(raw)) throw new DefinitionError('definitions/team.yaml: must be a mapping');
  const c = new Checker('definitions/team.yaml');
  c.keys(raw, ['plugin', 'title', 'codex_prefix'], 'team');
  const plugin = c.str(raw, 'plugin', 'team');
  if (plugin && !ID.test(plugin)) c.err(`plugin '${plugin}' must be lowercase kebab-case`);
  const title = c.str(raw, 'title', 'team');
  const codex_prefix = c.str(raw, 'codex_prefix', 'team');
  if (codex_prefix && !/^[a-z0-9]+(-[a-z0-9]+)*-$/.test(codex_prefix)) c.err(`codex_prefix '${codex_prefix}' must be kebab-case ending in '-'`);
  if (c.errors.length) throw new DefinitionError(c.errors.join('\n'));
  return { plugin, title, codex_prefix, identity_config: null };
}

// harnessName: an agent's local name in a harness. Codex defaults to '<codex_prefix><id>'
// ('team-<id>' for the engineering team) so a team never replaces Codex's built-in agents
// (default, worker, explorer).
export function harnessName(a: Pick<AgentDef, 'id' | 'harness'>, h: Harness, codexPrefix = DEFAULT_TEAM_CONFIG.codex_prefix): string {
  return a.harness[h]?.name ?? (h === 'codex' ? `${codexPrefix}${a.id}` : a.id);
}

// Cross-definition checks: delegation targets exist, skills exist, placeholders resolve.
export function validateTeam(team: Team, skillIds: string[]): string[] {
  const errors: string[] = [];
  const ids = new Set(team.agents.map((a) => a.id));
  const names = new Map<string, string>();
  const prefix = team.config?.codex_prefix ?? DEFAULT_TEAM_CONFIG.codex_prefix;
  for (const a of team.agents) {
    for (const d of a.delegates_to) {
      if (!ids.has(d) && !(BUILTIN_AGENTS as readonly string[]).includes(d)) {
        errors.push(`${a.file}: delegates_to '${d}' is neither a team agent nor a built-in (${BUILTIN_AGENTS.join(', ')})`);
      }
      if (d === a.id) errors.push(`${a.file}: an agent cannot delegate to itself`);
    }
    for (const s of a.skills) if (!skillIds.includes(s)) errors.push(`${a.file}: skill '${s}' does not exist in this plugin`);
    for (const r of a.permissions) {
      if (!r.resource.includes('{{')) continue;
      if (r.action !== 'shell' || !/^\{\{(gh|git)\}\}( |$)/.test(r.resource) || r.resource.indexOf('{{', 2) >= 0) {
        errors.push(`${a.file}: '${r.resource}': {{gh}} and {{git}} may only start a shell rule`);
      } else if (!team.config?.identity_config) {
        errors.push(`${a.file}: '${r.resource}': {{gh}} and {{git}} need a team with a GitHub identity (identity_config)`);
      }
    }
    for (const m of a.body.matchAll(/\{\{([^}]*)\}\}/g)) {
      const [kind, arg] = m[1].split(':');
      if (kind !== 'agent' || !(ids.has(arg) || (BUILTIN_AGENTS as readonly string[]).includes(arg))) {
        errors.push(`${a.file}: unknown placeholder {{${m[1]}}}`);
      }
    }
    for (const h of HARNESSES) {
      const n = harnessName(a, h, prefix);
      const key = `${h}:${n}`;
      if (names.has(key)) errors.push(`${a.file}: ${h} name '${n}' is also used by ${names.get(key)}`);
      names.set(key, a.file);
    }
    if (a.mode === 'subagent' && a.delegates_to.length) {
      errors.push(`${a.file}: subagents may not delegate (nested delegation is not portable)`);
    }
  }
  for (const c of team.commands) {
    if (!ids.has(c.agent)) errors.push(`${c.file}: agent '${c.agent}' does not exist`);
    if (!skillIds.includes(c.skill)) errors.push(`${c.file}: skill '${c.skill}' does not exist in this plugin`);
  }
  return errors;
}

export function loadTeam(pluginDir: string): Team {
  const dir = join(pluginDir, 'definitions');
  const config = loadTeamConfig(pluginDir);
  const errors: string[] = [];
  const agents: AgentDef[] = [];
  const commands: CommandDef[] = [];
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith('.md') || f === 'README.md') continue;
    try {
      agents.push(parseAgent(join(dir, f), `definitions/${f}`));
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  const cdir = join(dir, 'commands');
  if (existsSync(cdir)) {
    for (const f of readdirSync(cdir).sort()) {
      if (!f.endsWith('.md')) continue;
      try {
        commands.push(parseCommand(join(cdir, f), `definitions/commands/${f}`));
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
  }
  if (errors.length) throw new DefinitionError(errors.join('\n'));
  const license = join(pluginDir, 'LICENSE');
  const team: Team = { agents, commands, config, license: existsSync(license) ? readFileSync(license, 'utf8').trim() : '' };
  const skillsDir = join(pluginDir, 'skills');
  const skillIds = existsSync(skillsDir) ? readdirSync(skillsDir).filter((s) => existsSync(join(skillsDir, s, 'SKILL.md'))) : [];
  const cross = validateTeam(team, skillIds);
  if (cross.length) throw new DefinitionError(cross.join('\n'));
  return team;
}
