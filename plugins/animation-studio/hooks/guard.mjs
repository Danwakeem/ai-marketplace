#!/usr/bin/env node
// Agent guard for Claude Code (PreToolUse hook): engineering-team, and every plugin
// generated from canonical definitions (scripts/generate-agents.ts copies this file).
//
// Claude Code has no per-subagent path or command rules, so this hook enforces the
// rules from the canonical agent definitions (compiled into policies.json):
//   delegation allowlist (Agent/Task), no direct questions (AskUserQuestion),
//   ordered edit/shell/read/outside_project rules where the last match wins.
// Semantics follow OpenCode's permission rules so every harness reads a rule the same way.
// It never grants anything: "allow" means "no objection", and Claude Code's own
// permission flow still applies. Plain JavaScript, Node 18+, no dependencies.

import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// wildcard: whole-string match; '*' matches anything including '/', '?' one character.
export function wildcard(pattern, value) {
  let re = '^';
  for (const c of pattern) {
    if (c === '*') re += '[\\s\\S]*';
    else if (c === '?') re += '[\\s\\S]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  if (new RegExp(re + '$').test(value)) return true;
  // A shell pattern ending in ' *' also matches the command without arguments.
  return pattern.endsWith(' *') && wildcard(pattern.slice(0, -2), value);
}

// decide: last matching rule for this action wins; no match means no objection.
export function decide(rules, action, resource) {
  let effect = 'allow';
  for (const r of rules) if (r.action === action && wildcard(r.resource, resource)) effect = r.effect;
  return effect;
}

// Text before a command that does not change which command runs.
const PREFIXES = [
  /^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S*)(?: |$)/,
  /^(?:env(?: -i)?|command(?: -p)?|time(?: -p)?|exec|nohup|builtin)(?: |$)/,
  /^timeout(?: -[ks] \S+| --[a-z-]+(?:=\S+)?)* [\d.]+[smhd]?(?: |$)/,
  /^(?:if|then|elif|else|while|until|do|!|\{)(?: |$)/,
];
// A wrapper with any options. Some run a command themselves (env -Sgit push), so this reading
// is checked in addition to the one above.
const WRAPPER_WITH_OPTIONS = /^(?:env|command|exec|nohup|time|builtin)(?: -\S+)+(?: |$)/;
// Options between 'git' and its subcommand.
const GIT_OPTIONS = /^git(?: (?:-[Cc]|--git-dir|--work-tree) (?:'[^']*'|"[^"]*"|[^\s'"])+| --?[A-Za-z][\w-]*(?:=\S+)?)+(?= )/;
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);

// splitShell: split a command line into simple commands. Returns null when the text
// cannot be analysed safely (substitutions, eval, nested shells, unbalanced quotes).
function splitShell(text) {
  const parts = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = '';
      cur += c;
      continue;
    }
    if (c === '\\') {
      cur += c + (text[i + 1] ?? '');
      i++;
      continue;
    }
    if (c === '`') return null;
    if (c === '$' && text[i + 1] === '(') return null;
    if ((c === '<' || c === '>') && text[i + 1] === '(' && !quote) return null;
    if (quote === '"') {
      if (c === '"') quote = '';
      cur += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      cur += c;
      continue;
    }
    const two = text.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      parts.push(cur);
      cur = '';
      i++;
      continue;
    }
    if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '(' || c === ')') {
      // '>&' and '&>' are redirections, not separators.
      if (c === '&' && (text[i - 1] === '>' || text[i + 1] === '>')) {
        cur += c;
        continue;
      }
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  if (quote) return null;
  parts.push(cur);
  const out = [];
  for (const part of parts) {
    const written = part.trim().replace(/\s+/g, ' ');
    const readings = [PREFIXES, [WRAPPER_WITH_OPTIONS, ...PREFIXES]].map((prefixes) => {
      let p = written;
      for (let re; (re = prefixes.find((x) => x.test(p))); ) p = p.replace(re, '');
      return p;
    });
    // Always checked as written too, so that removing a prefix can add a match but never lose one.
    const candidates = new Set([written]);
    for (const p of readings.filter(Boolean)) {
      const first = p.split(' ')[0];
      const base = first.slice(first.lastIndexOf('/') + 1);
      if (base === 'eval' || base === 'source' || base === '.' || base === 'xargs') return null;
      if (SHELLS.has(base) && / -[a-z]*c( |$)/.test(p)) return null;
      const named = base + p.slice(first.length);
      for (const c of [p, named, named.replace(GIT_OPTIONS, 'git')]) candidates.add(c);
    }
    if (readings.some(Boolean)) out.push(...candidates);
  }
  return out;
}

function inside(root, abs) {
  const rel = relative(root, abs);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function pathResources(root, cwd, p) {
  const abs = resolve(cwd, p);
  const res = [abs.split(sep).join('/')];
  if (inside(root, abs)) {
    const rel = relative(root, abs).split(sep).join('/');
    if (rel) res.push(rel);
  }
  return { abs, res, outside: !inside(root, abs) };
}

const STRENGTH = { allow: 0, ask: 1, deny: 2 };

// evaluate: the decision for one hook input under one agent's policy.
// prefix: the plugin's agent namespace ('engineering-team:'), from policies.json.
export function evaluate(policy, input, env, prefix) {
  const tool = input.tool_name;
  const ti = input.tool_input || {};
  const root = resolve(env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
  const cwd = resolve(input.cwd || root);
  const rules = policy.rules || [];
  const verdicts = [];
  const check = (action, resources, what) => {
    for (const r of resources) verdicts.push({ effect: decide(rules, action, r), why: `${action} ${what}` });
  };

  switch (tool) {
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
    case 'NotebookEdit': {
      const p = ti.file_path || ti.notebook_path;
      if (typeof p !== 'string' || !p) return { effect: 'deny', reason: `${tool} without a file path` };
      const { abs, res, outside } = pathResources(root, cwd, p);
      check('edit', res, abs);
      if (outside) check('outside_project', [abs], abs);
      break;
    }
    case 'Read':
    case 'Glob':
    case 'Grep': {
      const p = ti.file_path || ti.path || cwd;
      const { abs, res, outside } = pathResources(root, cwd, String(p));
      check('read', res, abs);
      if (outside) check('outside_project', [abs], abs);
      break;
    }
    case 'Bash': {
      const cmd = String(ti.command || '');
      const parts = splitShell(cmd);
      if (parts === null) {
        if (rules.some((r) => r.action === 'shell' && r.effect !== 'allow')) {
          return { effect: 'deny', reason: 'this command uses substitutions, eval or a nested shell, which the guard cannot check against your shell rules; run the commands directly' };
        }
        break;
      }
      for (const p of parts) check('shell', [p], `\`${p}\``);
      break;
    }
    case 'Agent':
    case 'Task': {
      let target = String(ti.subagent_type || '');
      if (target.startsWith(prefix)) target = target.slice(prefix.length);
      if (!(policy.delegates || []).includes(target)) {
        return { effect: 'deny', reason: `delegation to '${ti.subagent_type || '(default)'}' is not allowed; allowed: ${(policy.delegates || []).join(', ') || 'none'}` };
      }
      break;
    }
    case 'AskUserQuestion':
      if (!policy.ask_user) return { effect: 'deny', reason: 'this agent does not ask the owner questions; report what you need to whoever delegated to you' };
      break;
    default:
      break;
  }
  let worst = { effect: 'allow', reason: '' };
  for (const v of verdicts) if (STRENGTH[v.effect] > STRENGTH[worst.effect]) worst = { effect: v.effect, reason: `${v.why} is ${v.effect === 'deny' ? 'denied' : 'restricted'} by this agent's rules` };
  return worst;
}

// agentFor: which policy applies to this hook call, or null when it is not ours.
export function agentFor(policies, input, explicit) {
  if (explicit) return policies.agents[explicit] ? explicit : null;
  const t = input.agent_type;
  if (typeof t !== 'string' || !t.startsWith(policies.plugin_prefix)) return null;
  const name = t.slice(policies.plugin_prefix.length);
  return policies.agents[name] ? name : null;
}

function main(argv) {
  let policyPath = '';
  let explicit = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--policy') policyPath = argv[++i];
    else if (argv[i] === '--agent') explicit = argv[++i];
  }
  let label = 'agent';
  const fail = (msg) => {
    process.stderr.write(`${label} guard: ${msg}\n`);
    process.exit(2); // exit 2 blocks the tool call
  };
  if (!policyPath) fail('missing --policy');
  let policies;
  let input;
  try {
    policies = JSON.parse(readFileSync(policyPath, 'utf8'));
  } catch (e) {
    fail(`cannot read ${policyPath}: ${e.message}`);
  }
  if (typeof policies?.plugin_prefix === 'string' && /^[a-z0-9-]+:$/.test(policies.plugin_prefix)) label = policies.plugin_prefix.slice(0, -1);
  else fail(`${policyPath}: missing or invalid plugin_prefix`);
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
  } catch (e) {
    fail(`invalid hook input: ${e.message}`);
  }
  if (explicit && !policies.agents[explicit]) fail(`no policy for agent '${explicit}' in ${policyPath}`);
  const agent = agentFor(policies, input, explicit);
  if (!agent) process.exit(0);
  const { effect, reason } = evaluate(policies.agents[agent], input, process.env, policies.plugin_prefix);
  if (effect === 'allow') process.exit(0);
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: effect,
      permissionDecisionReason: `${label} (${agent}): ${reason}`,
    },
  }) + '\n');
  process.exit(0);
}

// Both sides are resolved because a symlinked ~/.claude makes them differ, and a guard that
// does not run exits 0, which Claude Code reads as "no objection".
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2));
