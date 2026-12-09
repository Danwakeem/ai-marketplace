// Harness adapters: render canonical definitions into native files, and report
// which capabilities each harness enforces natively, enforces through an adapter,
// or can only state as instructions. Rendering is deterministic: same input, same bytes.

import {
  BUILTIN_AGENTS, HARNESSES, harnessName, type AgentDef, type Harness, type Rule, type Team,
} from './definitions.ts';
import { toYaml, type Yaml } from './yaml.ts';
import { expandRules, OWNER_COMMANDS, UNKNOWN_IDENTITY } from '../../plugins/engineering-team/hooks/guard.mjs';

export type Component = 'agent' | 'command' | 'guard' | 'profile';
export type Status = 'native' | 'adapted' | 'prompt-only';

export interface RenderContext {
  harness: Harness;
  // claude only: 'plugin' renders for the Claude Code plugin (namespaced names, hooks.json);
  // 'standalone' renders for ~/.claude or .claude (agent-frontmatter hooks).
  variant: 'plugin' | 'standalone';
  // Concrete model per agent id for this harness. Missing: the harness default.
  models: Record<string, string>;
  // claude standalone: directory holding guard.sh and policies.json, as the hook will see it.
  guardDir?: string;
  // Limit output to these agent ids (commands are kept only if their agent is selected).
  only?: string[];
  // The project's GitHub identity (gh_cmd, git_cmd), read by a project-scope install. Missing:
  // unknown, as for the plugin and global installs. Claude Code ignores it: its guard reads the
  // project's config on every call.
  identity?: Identity;
}

export interface Identity {
  gh: string | null;
  git: string | null;
}

export interface OutputFile {
  path: string; // relative to the harness root (e.g. agents/worker.md)
  content: string;
  component: Component;
  id: string; // agent or command id
}

export interface CapabilityRow {
  agent: string;
  harness: Harness;
  capability: string;
  status: Status;
  detail: string;
}

export interface RenderResult {
  files: OutputFile[];
  report: CapabilityRow[];
}

export class EnforcementError extends Error {}

const HARNESS_TITLE: Record<Harness, string> = { opencode: 'OpenCode', claude: 'Claude Code', codex: 'Codex' };
const BUILTIN_NAMES: Record<Harness, Record<string, string>> = {
  opencode: { explorer: 'explore' },
  claude: { explorer: 'Explore' },
  codex: { explorer: 'explorer' },
};
const OPENCODE_ACTION: Record<Rule['action'], string> = {
  edit: 'edit', shell: 'shell', read: 'read', outside_project: 'external_directory',
};

// agentName: the id a harness uses for an agent (built-ins map to the harness's own explorer).
export function agentName(team: Team, id: string, harness: Harness, variant: RenderContext['variant'] = 'standalone'): string {
  if ((BUILTIN_AGENTS as readonly string[]).includes(id)) return BUILTIN_NAMES[harness][id];
  const a = team.agents.find((x) => x.id === id);
  if (!a) throw new Error(`unknown agent '${id}'`);
  const base = harnessName(a, harness, team.config.codex_prefix);
  return harness === 'claude' && variant === 'plugin' ? `${team.config.plugin}:${base}` : base;
}

function localName(team: Team, id: string, harness: Harness): string {
  return agentName(team, id, harness, 'standalone');
}

interface Capability {
  capability: string;
  status: Status;
  detail: string;
  enforcement: 'guardrail' | 'required' | 'informational';
}

// capabilities: how each part of an agent's definition maps onto a harness.
export function capabilities(team: Team, a: AgentDef, harness: Harness): Capability[] {
  const caps: Capability[] = [];
  const delegates = a.delegates_to.map((d) => agentName(team, d, harness)).join(', ') || 'none';
  const deleg = { opencode: ['native', '`subagent` permission rules'], claude: ['adapted', 'guard hook on the Agent tool'], codex: ['prompt-only', 'Codex has no per-agent spawn allowlist'] } as const;
  if (harness === 'claude' && !a.delegates_to.length) {
    caps.push({ capability: `delegation (${delegates})`, status: 'native', detail: '`disallowedTools: Agent`', enforcement: 'guardrail' });
  } else {
    caps.push({ capability: `delegation (${delegates})`, status: deleg[harness][0], detail: deleg[harness][1], enforcement: 'guardrail' });
  }
  if (!a.ask_user) {
    const q = { opencode: ['native', '`question` denied'], claude: ['native', '`disallowedTools: AskUserQuestion`'], codex: ['prompt-only', 'no per-agent question switch'] } as const;
    caps.push({ capability: 'no direct questions to the owner', status: q[harness][0], detail: q[harness][1], enforcement: 'guardrail' });
  }
  for (const r of [...a.permissions, ...(a.layer?.permissions ?? [])]) {
    const label = `${r.action} \`${r.resource}\` → ${r.effect}`;
    const m = { opencode: ['native', `\`${OPENCODE_ACTION[r.action]}\` permission rule`], claude: ['adapted', 'guard hook (PreToolUse, onFailure: block)'], codex: ['prompt-only', 'Codex agents inherit the parent sandbox; no per-agent rules'] } as const;
    caps.push({ capability: label, status: m[harness][0], detail: m[harness][1], enforcement: r.level });
  }
  if (team.config.identity_config) {
    const cfg = team.config.identity_config;
    const i = {
      opencode: ['native', `shell rules built from \`${cfg}\` by a project-scope install (a global install cannot read it)`],
      claude: ['adapted', `guard hook, which reads \`${cfg}\` on every call`],
      codex: ['prompt-only', 'Codex agents inherit the parent sandbox; no per-agent rules'],
    } as const;
    caps.push({ capability: 'GitHub identity: raw `gh` and owner `git` commands denied when `gh_cmd` or `git_cmd` names a wrapper', status: i[harness][0], detail: i[harness][1], enforcement: 'guardrail' });
  }
  if (a.budget.max_steps) {
    const b = { opencode: ['native', '`steps`'], claude: ['native', '`maxTurns`'], codex: ['prompt-only', 'no per-agent step limit'] } as const;
    caps.push({ capability: `step budget (${a.budget.max_steps})`, status: b[harness][0], detail: b[harness][1], enforcement: 'informational' });
  }
  if (a.mode === 'primary') {
    const cmd = team.commands.find((c) => c.agent === a.id);
    const p = {
      opencode: ['native', cmd ? `\`mode: primary\`; \`/${cmd.names.opencode ?? cmd.id}\` selects it` : '`mode: primary`'],
      claude: ['native', `\`claude --agent ${agentName(team, a.id, 'claude', 'plugin')}\``],
      codex: ['adapted', `\`codex --profile ${localName(team, a.id, 'codex')}\` (profile with developer_instructions)`],
    } as const;
    caps.push({ capability: 'run as the main agent', status: p[harness][0], detail: p[harness][1], enforcement: 'informational' });
  }
  const mm = { opencode: '`model` (any provider, so the reviewer can use another family)', claude: '`model` (Anthropic models only)', codex: '`model` (the session provider only)' } as const;
  caps.push({ capability: 'model selection', status: 'native', detail: mm[harness], enforcement: 'informational' });
  return caps;
}

// checkEnforcement: fail closed. A guardrail the harness can only state as an
// instruction needs an explicit accept_prompt_only override; a required rule never degrades.
export function checkEnforcement(team: Team, a: AgentDef, harness: Harness): string[] {
  const errors: string[] = [];
  for (const c of capabilities(team, a, harness)) {
    if (c.status !== 'prompt-only' || c.enforcement === 'informational') continue;
    if (c.enforcement === 'required') {
      errors.push(`${a.file}: required rule "${c.capability}" cannot be enforced by ${HARNESS_TITLE[harness]} (${c.detail}); refusing to generate`);
    } else if (!a.harness[harness]?.accept_prompt_only) {
      errors.push(`${a.file}: "${c.capability}" cannot be enforced by ${HARNESS_TITLE[harness]} (${c.detail}); add harness.${harness}.accept_prompt_only with a reason to accept it as an instruction only`);
    }
  }
  return errors;
}

function substitute(team: Team, text: string, harness: Harness, variant: RenderContext['variant']): string {
  return text.replace(/\{\{agent:([a-z0-9-]+)\}\}/g, (_, id) => agentName(team, id, harness, variant));
}

// rulesFor: an agent's rules as a harness applies them. Claude Code's guard resolves {{gh}} and
// {{git}} on every call, so its rules keep them, shown as <gh_cmd> and <git_cmd>.
// The project's layer rules follow the shared rules (and their owner-command denies), so they win.
export function ruleParts(team: Team, a: AgentDef, harness: Harness, identity: Identity = UNKNOWN_IDENTITY): { shared: Rule[]; project: Rule[] } {
  const project = a.layer?.permissions ?? [];
  if (!team.config.identity_config) return { shared: a.permissions, project };
  if (harness === 'claude') {
    const show = (rules: Rule[]) => rules.map((r) => ({ ...r, resource: r.resource.replace(/^\{\{(gh|git)\}\}/, '<$1_cmd>') }));
    return { shared: show(a.permissions), project: show(project) };
  }
  return { shared: expandRules(a.permissions, identity), project: expandRules(project, identity, false) };
}

export function rulesFor(team: Team, a: AgentDef, harness: Harness, identity: Identity = UNKNOWN_IDENTITY): Rule[] {
  const { shared, project } = ruleParts(team, a, harness, identity);
  return [...shared, ...project];
}

function ownerCommands(tools: string[]): string {
  const all = tools.flatMap((t) => OWNER_COMMANDS[t as 'gh' | 'git']).map((c: string) => `\`${c.replace(/ \*$/, '')}\``);
  return all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}` : all[0];
}

function identityNote(team: Team, harness: Harness, identity: Identity): string {
  const cfg = team.config.identity_config;
  if (!cfg) return '';
  if (harness === 'claude') {
    return `- \`<gh_cmd>\` and \`<git_cmd>\` are \`gh_cmd\` and \`git_cmd\` in \`${cfg}\` (\`gh\` and \`git\` when unset). The guard reads them on every call: a deny covers the raw command and every wrapper, an allow only the configured command. When one names a wrapper, these raw commands act as the owner and are denied as well: ${ownerCommands(['gh', 'git'])}.`;
  }
  if (identity.gh === null || identity.git === null) {
    return `- This copy was installed without a project's \`${cfg}\`, and does not know whether \`gh\` and \`git\` run through wrappers: its rules cover them both raw and through \`scripts/agent-gh\` and \`scripts/agent-git\`. Where \`gh_cmd\` or \`git_cmd\` names a wrapper, use only the wrapper: raw ${ownerCommands(['gh', 'git'])} act as the owner.${harness === 'opencode' ? ' Installing the team at project scope enforces this.' : ''}`;
  }
  const wrapped = (['gh', 'git'] as const).filter((t) => identity[t] !== t);
  const built = `- Built from \`${cfg}\`: \`gh_cmd=${identity.gh}\`, \`git_cmd=${identity.git}\`.`;
  return wrapped.length ? `${built} Raw ${ownerCommands([...wrapped])} act as the owner, so the last rules above deny them.` : built;
}

function boundaries(team: Team, a: AgentDef, harness: Harness, variant: RenderContext['variant'], identity: Identity = UNKNOWN_IDENTITY): string {
  const lines = ['## Boundaries', ''];
  lines.push(
    a.delegates_to.length
      ? `- Delegate only to: ${a.delegates_to.map((d) => `\`${agentName(team, d, harness, variant)}\``).join(', ')}.`
      : '- Do not delegate to other agents.',
  );
  lines.push(
    a.ask_user
      ? '- You may ask the owner questions directly.'
      : '- Do not ask the owner questions. Report what you need to whoever delegated to you, and stop.',
  );
  const { shared, project } = ruleParts(team, a, harness, identity);
  const extra = harness === 'opencode' ? a.layer?.opencode_permissions ?? [] : [];
  if (shared.length || project.length || extra.length) {
    lines.push('- File and command rules, in order; the last matching rule wins (`*` matches any characters, including `/`):');
    for (const r of shared) lines.push(`  - ${r.action} \`${r.resource}\`: ${r.effect}`);
    if (project.length || extra.length) {
      lines.push(`- Then this project's rules, from \`${a.layer!.file}\`. They come last, so they win:`);
      for (const r of [...project, ...extra]) lines.push(`  - ${r.action} \`${r.resource}\`: ${r.effect}`);
    }
    if (harness !== 'opencode' && a.layer?.opencode_permissions.length) {
      lines.push(`- \`${a.layer.file}\` also has rules for OpenCode only (\`opencode_permissions\`); ${HARNESS_TITLE[harness]} does not apply them.`);
    }
    const note = identityNote(team, harness, identity);
    if (note) lines.push(note);
    lines.push('- Shell rules match command text. They are guardrails against mistakes, not a sandbox: never work around them.');
  }
  lines.push(`- Budget: ${a.budget.max_steps ? `at most ${a.budget.max_steps} steps. ` : ''}${a.budget.stop_when}`);
  lines.push('');
  const how: Record<Harness, string> = {
    opencode: 'OpenCode enforces the delegation, question and file and command rules above.',
    claude: `Claude Code enforces the rules above through tool restrictions and the ${team.config.plugin} guard hook; a blocked call means the rule applies, not that you should find another way.`,
    codex: `Codex cannot enforce these rules for an individual agent, so they are instructions you must follow.${a.harness.codex?.accept_prompt_only ? ` (${a.harness.codex.accept_prompt_only.reason})` : ''}`,
  };
  lines.push(how[harness]);
  return `${lines.join('\n')}\n`;
}

function instructions(team: Team, a: AgentDef, harness: Harness, variant: RenderContext['variant'], identity?: Identity): string {
  const project = a.layer?.body ? `\n## This project\n\n${a.layer.body.replace(/\s*$/, '\n')}` : '';
  return `${substitute(team, a.body, harness, variant).replace(/\s*$/, '\n')}${project}\n${boundaries(team, a, harness, variant, identity)}`;
}

function header(team: Team, file: string, layer?: string): string {
  const origin = layer
    ? `Generated from ${file.replace(/^.*?(definitions\/)/, '$1')} and this project's ${layer} by scripts/install-agents.ts. Do not edit; change the layer file and run update.`
    : `Generated from ${file.replace(/^.*?(definitions\/)/, '$1')} by scripts/generate-agents.ts. Do not edit; change the definition and regenerate.`;
  return [origin, ...(team.license ? ['', ...team.license.split('\n')] : [])].map((l) => `# ${l}`.trimEnd() + '\n').join('');
}

function frontmatter(comment: string, fm: Record<string, Yaml>): string {
  return `---\n${comment}${toYaml(fm)}\n---\n`;
}

function selected(ctx: RenderContext, id: string): boolean {
  return !ctx.only || ctx.only.includes(id);
}

function renderOpenCode(team: Team, ctx: RenderContext): OutputFile[] {
  const files: OutputFile[] = [];
  for (const a of team.agents) {
    if (!selected(ctx, a.id)) continue;
    const perms: Yaml[] = [];
    perms.push({ action: 'subagent', resource: '*', effect: 'deny' });
    for (const d of a.delegates_to) perms.push({ action: 'subagent', resource: agentName(team, d, 'opencode'), effect: 'allow' });
    if (!a.ask_user) perms.push({ action: 'question', resource: '*', effect: 'deny' });
    for (const r of rulesFor(team, a, 'opencode', ctx.identity)) perms.push({ action: OPENCODE_ACTION[r.action], resource: r.resource, effect: r.effect });
    for (const r of a.layer?.opencode_permissions ?? []) perms.push({ action: r.action, resource: r.resource, effect: r.effect });
    const fm: Record<string, Yaml> = { description: a.description, mode: a.mode };
    const model = a.layer?.models[ctx.harness] ?? ctx.models[a.id];
    if (model) fm.model = model;
    if (a.harness.opencode?.color) fm.color = a.harness.opencode.color;
    if (a.budget.max_steps) fm.steps = a.budget.max_steps;
    fm.permissions = perms;
    files.push({
      path: `agents/${localName(team, a.id, 'opencode')}.md`,
      content: frontmatter(header(team, a.file, a.layer?.file), fm) + '\n' + instructions(team, a, 'opencode', 'standalone', ctx.identity),
      component: 'agent',
      id: a.id,
    });
  }
  for (const c of team.commands) {
    if (!selected(ctx, c.agent)) continue;
    const name = c.names.opencode ?? c.id;
    const fm: Record<string, Yaml> = { description: c.description, agent: agentName(team, c.agent, 'opencode') };
    let body = substitute(team, c.body, 'opencode', 'standalone');
    if (c.context_command) {
      body += `\n## Repository state (collected when this command ran)\n\n!\`${c.context_command} 2>&1 || echo "(${c.context_command} is missing or failed: collect the state by hand as skill ${c.skill} describes)"\`\n`;
    }
    body += '\n$ARGUMENTS\n';
    files.push({ path: `commands/${name}.md`, content: frontmatter(header(team, c.file), fm) + '\n' + body, component: 'command', id: c.id });
  }
  return files;
}

const GUARD_TOOLS = 'Edit|Write|MultiEdit|NotebookEdit|Bash|Read|Glob|Grep|Agent|Task|AskUserQuestion';

export interface GuardPolicy {
  version: 1;
  plugin_prefix: string;
  identity_config?: string; // the guard resolves {{gh}} and {{git}} from this project file
  agents: Record<string, { delegates: string[]; ask_user: boolean; rules: { action: string; resource: string; effect: string }[]; project_rules?: { action: string; resource: string; effect: string }[] }>;
}

// The whole team, whatever is being installed: agents installed in separate runs share this file.
export function guardPolicy(team: Team): GuardPolicy {
  const agents: GuardPolicy['agents'] = {};
  for (const a of team.agents) {
    agents[localName(team, a.id, 'claude')] = {
      delegates: a.delegates_to.map((d) => localName(team, d, 'claude')),
      ask_user: a.ask_user,
      rules: a.permissions.map((r) => ({ action: r.action, resource: r.resource, effect: r.effect })),
      ...(a.layer?.permissions.length ? { project_rules: a.layer.permissions.map((r) => ({ action: r.action, resource: r.resource, effect: r.effect })) } : {}),
    };
  }
  return { version: 1, plugin_prefix: `${team.config.plugin}:`, ...(team.config.identity_config ? { identity_config: team.config.identity_config } : {}), agents };
}

function renderClaude(team: Team, ctx: RenderContext): OutputFile[] {
  const files: OutputFile[] = [];
  const plugin = ctx.variant === 'plugin';
  if (!plugin && !ctx.guardDir) throw new Error('claude standalone rendering needs guardDir');
  for (const a of team.agents) {
    if (!selected(ctx, a.id)) continue;
    const name = localName(team, a.id, 'claude');
    const fm: Record<string, Yaml> = { name, description: a.description };
    const model = a.layer?.models[ctx.harness] ?? ctx.models[a.id];
    if (model) fm.model = model;
    if (a.harness.claude?.color) fm.color = a.harness.claude.color;
    if (a.budget.max_steps) fm.maxTurns = a.budget.max_steps;
    const disallowed = [];
    if (!a.delegates_to.length) disallowed.push('Agent');
    if (!a.ask_user) disallowed.push('AskUserQuestion');
    if (disallowed.length) fm.disallowedTools = disallowed.join(', ');
    if (!plugin) {
      // Plugin agents ignore frontmatter hooks; the plugin registers hooks/hooks.json instead.
      fm.hooks = {
        PreToolUse: [{
          matcher: GUARD_TOOLS,
          hooks: [{
            type: 'command',
            command: 'bash',
            args: [`${ctx.guardDir}/guard.sh`, '--policy', `${ctx.guardDir}/policies.json`, '--agent', name],
            onFailure: 'block',
          }],
        }],
      };
    }
    files.push({
      path: `agents/${name}.md`,
      content: frontmatter(header(team, a.file, a.layer?.file), fm) + '\n' + instructions(team, a, 'claude', ctx.variant),
      component: 'agent',
      id: a.id,
    });
  }
  for (const c of team.commands) {
    if (!selected(ctx, c.agent)) continue;
    const name = (plugin ? c.names['claude-plugin'] : c.names.claude) ?? c.id;
    const exec = agentName(team, c.agent, 'claude', ctx.variant);
    const fm: Record<string, Yaml> = { description: c.description };
    let body = `This command expects the session to run the \`${exec}\` agent (\`claude --agent ${exec}\`). If it does not, tell the owner to restart Claude Code that way and stop.\n\n`;
    body += substitute(team, c.body, 'claude', ctx.variant);
    if (c.context_command) body += `\nStart by running \`${c.context_command}\` from the repository root (if it is missing, collect the state by hand as skill \`${c.skill}\` describes).\n`;
    body += '\n$ARGUMENTS\n';
    files.push({ path: `commands/${name}.md`, content: frontmatter(header(team, c.file), fm) + '\n' + body, component: 'command', id: c.id });
  }
  const policy = guardPolicy(team);
  files.push({ path: plugin ? 'hooks/policies.json' : `${team.config.plugin}/policies.json`, content: JSON.stringify(policy, null, 2) + '\n', component: 'guard', id: 'policies' });
  if (plugin) {
    const hooks = {
      description: `${team.config.plugin} guard: enforces per-agent delegation, question, file and command rules for ${team.config.plugin} agents. Generated by scripts/generate-agents.ts.`,
      hooks: {
        PreToolUse: [{
          matcher: GUARD_TOOLS,
          hooks: [{
            type: 'command',
            command: 'bash',
            args: ['${CLAUDE_PLUGIN_ROOT}/hooks/guard.sh', '--policy', '${CLAUDE_PLUGIN_ROOT}/hooks/policies.json'],
            onFailure: 'block',
            timeout: 30,
          }],
        }],
      },
    };
    files.push({ path: 'hooks/hooks.json', content: JSON.stringify(hooks, null, 2) + '\n', component: 'guard', id: 'hooks' });
  }
  return files;
}

function tomlString(s: string): string {
  return JSON.stringify(s); // JSON strings are valid TOML basic strings for the characters we emit
}

function tomlMultiline(s: string, where: string): string {
  if (s.includes("'''")) throw new Error(`${where}: instructions contain ''' and cannot be a TOML literal string`);
  return `'''\n${s}'''`;
}

function renderCodex(team: Team, ctx: RenderContext): OutputFile[] {
  const files: OutputFile[] = [];
  for (const a of team.agents) {
    if (!selected(ctx, a.id)) continue;
    const name = localName(team, a.id, 'codex');
    const text = instructions(team, a, 'codex', 'standalone', ctx.identity);
    const chosen = a.layer?.models.codex ?? ctx.models[a.id];
    const model = chosen ? `model = ${tomlString(chosen)}\n` : '';
    if (a.mode === 'subagent') {
      files.push({
        path: `agents/${name}.toml`,
        content: `${header(team, a.file, a.layer?.file)}name = ${tomlString(name)}\ndescription = ${tomlString(a.description)}\n${model}developer_instructions = ${tomlMultiline(text, a.file)}\n`,
        component: 'agent',
        id: a.id,
      });
    }
    // A profile runs the agent as the main session: `codex --profile <name>` or `codex exec -p <name>`.
    const sandbox = a.harness.codex?.profile_sandbox ? `sandbox_mode = ${tomlString(a.harness.codex.profile_sandbox)}\n` : '';
    files.push({
      path: `${name}.config.toml`,
      content: `${header(team, a.file, a.layer?.file)}# Profile: codex --profile ${name}\n${model}${sandbox}developer_instructions = ${tomlMultiline(text, a.file)}\n`,
      component: 'profile',
      id: a.id,
    });
  }
  return files;
}

export function render(team: Team, ctx: RenderContext): RenderResult {
  const errors: string[] = [];
  for (const a of team.agents) if (selected(ctx, a.id)) errors.push(...checkEnforcement(team, a, ctx.harness));
  if (errors.length) throw new EnforcementError(errors.join('\n'));
  const files = ctx.harness === 'opencode' ? renderOpenCode(team, ctx) : ctx.harness === 'claude' ? renderClaude(team, ctx) : renderCodex(team, ctx);
  const report: CapabilityRow[] = [];
  for (const a of team.agents) {
    if (!selected(ctx, a.id)) continue;
    for (const c of capabilities(team, a, ctx.harness)) report.push({ agent: a.id, harness: ctx.harness, capability: c.capability, status: c.status, detail: c.detail });
  }
  return { files, report };
}

export function compatibilityMarkdown(team: Team): string {
  const out = [
    `# ${team.config.title}: generated compatibility report`,
    '',
    'Generated by `scripts/generate-agents.ts` from `definitions/`. Do not edit.',
    '',
    '- **native**: the harness enforces or supports it with its own configuration.',
    '- **adapted**: enforced through a component this plugin ships (the Claude Code guard hook, Codex profiles).',
    '- **prompt-only**: stated in the agent instructions only. Allowed only where the definition explicitly accepts it (`accept_prompt_only`).',
    '',
  ];
  for (const a of team.agents) {
    out.push(`## ${a.id}`, '', '| Capability | OpenCode | Claude Code | Codex |', '| --- | --- | --- | --- |');
    const per = HARNESSES.map((h) => capabilities(team, a, h));
    per[0].forEach((c, i) => {
      const cells = per.map((caps) => `${caps[i].status}: ${caps[i].detail}`);
      out.push(`| ${c.capability.replace(/\|/g, '\\|')} | ${cells.map((x) => x.replace(/\|/g, '\\|')).join(' | ')} |`);
    });
    const acc = HARNESSES.filter((h) => a.harness[h]?.accept_prompt_only).map((h) => `${HARNESS_TITLE[h]}: ${a.harness[h]!.accept_prompt_only!.reason}`);
    if (acc.length) out.push('', `Accepted as prompt-only: ${acc.join('; ')}`);
    out.push('');
  }
  return out.join('\n');
}
