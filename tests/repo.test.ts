import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseYaml, splitFrontmatter } from '../scripts/lib/yaml.ts';
import { ROOT } from './helpers.ts';

const json = (p: string) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));
const plugins = readdirSync(join(ROOT, 'plugins')).filter((p) => statSync(join(ROOT, 'plugins', p)).isDirectory()).sort();

test('every plugin is listed in both marketplaces, with name, version and description in step', () => {
  const claudeMarket = json('.claude-plugin/marketplace.json');
  const codexMarket = json('.agents/plugins/marketplace.json');
  assert.deepEqual(claudeMarket.plugins.map((p: any) => p.name).sort(), plugins);
  assert.deepEqual(codexMarket.plugins.map((p: any) => p.name).sort(), plugins);
  for (const name of plugins) {
    const claude = json(`plugins/${name}/.claude-plugin/plugin.json`);
    const codex = json(`plugins/${name}/.codex-plugin/plugin.json`);
    const entry = claudeMarket.plugins.find((p: any) => p.name === name);
    const centry = codexMarket.plugins.find((p: any) => p.name === name);
    assert.equal(claude.name, name);
    assert.equal(codex.name, name);
    assert.equal(claude.version, codex.version, `${name}: plugin versions`);
    assert.equal(entry.version, claude.version, `${name}: marketplace version`);
    assert.equal(claude.description, codex.description, `${name}: plugin descriptions`);
    assert.equal(entry.description, claude.description, `${name}: marketplace description`);
    assert.equal(entry.source, `./plugins/${name}`);
    assert.deepEqual(centry.source, { source: 'local', path: `./plugins/${name}` });
    assert.ok(centry.policy?.installation && centry.policy?.authentication && centry.category, `${name}: Codex entry needs policy and category`);
    assert.equal(codex.skills, './skills/');
  }
});

test('the README covers every plugin, and the repository is licensed', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  assert.match(readFileSync(join(ROOT, 'LICENSE'), 'utf8'), /released into the public domain/);
  for (const name of plugins) {
    assert.equal(json(`plugins/${name}/.claude-plugin/plugin.json`).license, 'Unlicense', `${name}: license in plugin.json`);
    assert.ok(readme.includes(`\`${name}\``), `README mentions ${name}`);
  }
});

test('skills have npx-skills-compatible frontmatter (name = folder, kebab-case, description)', () => {
  for (const p of plugins) {
    const dir = join(ROOT, 'plugins', p, 'skills');
    for (const s of readdirSync(dir)) {
      const fm = parseYaml(splitFrontmatter(readFileSync(join(dir, s, 'SKILL.md'), 'utf8')).yaml) as Record<string, string>;
      assert.equal(fm.name, s, `${p}/${s}: name must match the folder`);
      assert.match(fm.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
      assert.ok(fm.description && fm.description.length > 40, `${p}/${s}: description`);
      for (const k of Object.keys(fm)) assert.ok(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'].includes(k), `${p}/${s}: '${k}' is not portable across harnesses`);
    }
  }
});

// Files that ship to other projects or machines: definitions, generated agents, skills, templates, hooks.
function shipped(plugin = 'engineering-team'): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(p);
    }
  };
  for (const d of ['definitions', 'agents', 'commands', 'hooks', 'generated', 'skills']) walk(join(ROOT, 'plugins', plugin, d));
  return out;
}

test('nothing project-specific, personal or secret leaks into shipped files', () => {
  const forbidden: [RegExp, string][] = [
    [/trade-?bot|alpaca|openrouter|day.?trad|spectral|\bpaper trading\b/i, 'source-project domain'],
    [/\bfounder\b/i, "the word 'founder' (use 'owner')"],
    [/\/Users\/|\/home\/[a-z]|C:\\\\Users/, 'machine path'],
    [/danwakeem|Danwakeem/, 'repository owner or person'],
    [/\b(claude-agent\/|gpt-\d|claude-(opus|sonnet|haiku)-\d|anthropic\/claude)/i, 'hard-coded model id'],
    [/\buv run\b|\bpytest\b|\bpnpm\b|\bshadcn\b|\bReact\b/, 'stack choice (allowed only as examples in ci-project)'],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}/, 'credential'],
  ];
  const problems: string[] = [];
  for (const f of shipped()) {
    const rel = relative(ROOT, f);
    const text = readFileSync(f, 'utf8');
    for (const [re, what] of forbidden) {
      if (what.startsWith('stack') && rel.endsWith('templates/seed/scripts/ci-project')) continue;
      const m = re.exec(text);
      if (m) problems.push(`${rel}: ${what}: '${m[0]}'`);
    }
    if (!/\.test\.sh$/.test(rel) && /\bD-0\d{3}\b|\bINIT-\d{3}\b/.test(text)) problems.push(`${rel}: concrete decision or initiative id (use D-NNNN)`);
  }
  assert.deepEqual(problems, []);
});

test('nothing personal, machine-specific, secret or film-specific leaks into the animation studio', () => {
  // Provider names are expected here (the studio documents its integrations); model ids are
  // allowed only in the registry examples and never in agent definitions or generated agents.
  const forbidden: [RegExp, string][] = [
    [/\bfounder\b/i, "the word 'founder' (use 'owner')"],
    [/\/Users\/|\/home\/[a-z]|C:\\\\Users/, 'machine path'],
    [/danwakeem|Danwakeem/, 'repository owner or person'],
    [/\b(claude-agent\/|gpt-\d|claude-(opus|sonnet|haiku)-\d|anthropic\/claude)/i, 'hard-coded model id'],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----\n|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}/, 'credential'],
  ];
  const agentFiles = /^plugins\/animation-studio\/(definitions|agents|generated)\//;
  const problems: string[] = [];
  for (const f of shipped('animation-studio')) {
    const rel = relative(ROOT, f);
    if (/\.(png|mp4)$/.test(rel)) continue;
    const text = readFileSync(f, 'utf8');
    for (const [re, what] of forbidden) {
      const m = re.exec(text);
      if (m) problems.push(`${rel}: ${what}: '${m[0]}'`);
    }
    if (agentFiles.test(rel) && /\b(kling|seedance|veo\d|sora|runway|fal-ai\/|elevenlabs\/)/i.test(text)) problems.push(`${rel}: a media model id in an agent file (models belong in production/providers.yaml)`);
    if (/\bD-0\d{3}\b|\bR-0\d{3}\b/.test(text) && !rel.endsWith('.mjs')) problems.push(`${rel}: concrete decision or request id (use D-NNNN, R-NNNN)`);
  }
  assert.deepEqual(problems, []);
});

test('the github-agent-identity plugin is unchanged in shape and still self-contained', () => {
  const base = join(ROOT, 'plugins', 'github-agent-identity', 'skills', 'github-agent-identity');
  for (const f of ['SKILL.md', 'scripts/install.sh', 'scripts/create-app.mjs', 'templates/agent-git', 'templates/agent-gh', 'templates/gh-agent-token', 'references/opencode-permissions.jsonc']) {
    assert.ok(existsSync(join(base, f)), f);
  }
});
