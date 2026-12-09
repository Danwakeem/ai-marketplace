import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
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
    const license = existsSync(join(ROOT, 'plugins', name, 'LICENSE')) ? 'MIT' : 'Unlicense';
    assert.equal(json(`plugins/${name}/.claude-plugin/plugin.json`).license, license, `${name}: license in plugin.json`);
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
function shipped(plugin: string): string[] {
  return ['definitions', 'agents', 'commands', 'hooks', 'generated', 'skills']
    .map((d) => join(ROOT, 'plugins', plugin, d))
    .filter((d) => existsSync(d))
    .flatMap((d) => readdirSync(d, { recursive: true, encoding: 'utf8' }).map((f) => join(d, f)))
    .filter((p) => statSync(p).isFile() && !/\.(png|mp4)$/.test(p));
}

type Forbidden = [RegExp, string][];
const FORBIDDEN_EVERYWHERE: Forbidden = [
  [/\bfounder\b/i, "the word 'founder' (use 'owner')"],
  [/\/Users\/|\/home\/[a-z]|C:\\\\Users/, 'machine path'],
  [/danwakeem/i, 'repository owner or person'],
  [/rulesets\/\d{5,}/, "a repository's ruleset id"],
  [/\b(claude-agent\/|gpt-\d|claude-(opus|sonnet|haiku)-\d|anthropic\/claude)/i, 'hard-coded model id'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}/, 'credential'],
];
const PROJECT_AGNOSTIC: Forbidden = [
  [/trade-?bot|alpaca|openrouter|day.?trad|spectral|\bpaper trading\b/i, 'source-project domain'],
  [/\buv run\b|\bpytest\b|\bpnpm\b|\bshadcn\b|\bReact\b/, 'stack choice (allowed only as examples in ci-project)'],
];
const CURSOR_ONLY: Forbidden = [
  [/\.cursor\b|poteto|AskQuestion|disable-model-invocation/, 'Cursor-specific mechanism left over from pstack'],
];

function leaks(plugin: string, forbidden: Forbidden): string[] {
  return shipped(plugin).flatMap((f) => {
    const text = readFileSync(f, 'utf8');
    return forbidden.flatMap(([re, what]) => {
      const m = re.exec(text);
      return m ? [`${relative(ROOT, f)}: ${what}: '${m[0]}'`] : [];
    });
  });
}

test('nothing project-specific, personal or secret leaks into shipped files', () => {
  const ciProjectExamples = /templates\/seed\/scripts\/ci-project: stack choice/;
  assert.deepEqual(leaks('engineering-team', [...FORBIDDEN_EVERYWHERE, ...PROJECT_AGNOSTIC]).filter((p) => !ciProjectExamples.test(p)), []);
  assert.deepEqual(leaks('engineering-team', [[/\bD-0\d{3}\b|\bINIT-\d{3}\b/, 'concrete decision or initiative id (use D-NNNN)']]).filter((p) => !/\.test\.sh: /.test(p)), []);
  assert.deepEqual(leaks('engineering-principles', [...FORBIDDEN_EVERYWHERE, ...PROJECT_AGNOSTIC, ...CURSOR_ONLY]), []);
  assert.deepEqual(leaks('github-agent-identity', FORBIDDEN_EVERYWHERE), []);
});

test('nothing personal, machine-specific, secret or film-specific leaks into the animation studio', () => {
  // Provider names are expected here (the studio documents its integrations); model ids are
  // allowed only in the registry examples and never in agent definitions or generated agents.
  assert.deepEqual(leaks('animation-studio', FORBIDDEN_EVERYWHERE), []);
  const agentFile = /^plugins\/animation-studio\/(definitions|agents|generated)\//;
  assert.deepEqual(leaks('animation-studio', [[/\b(kling|seedance|veo\d|sora|runway|fal-ai\/|elevenlabs\/)/i, 'a media model id in an agent file (models belong in production/providers.yaml)']]).filter((p) => agentFile.test(p)), []);
  assert.deepEqual(leaks('animation-studio', [[/\bD-0\d{3}\b|\bR-0\d{3}\b/, 'concrete decision or request id (use D-NNNN, R-NNNN)']]).filter((p) => !/\.mjs: /.test(p)), []);
});

test('every skill that an agent or skill names exists, and names from another plugin are marked optional', () => {
  const owner = new Map(plugins.flatMap((p) => readdirSync(join(ROOT, 'plugins', p, 'skills')).map((s) => [s, p] as const)));
  for (const p of plugins) {
    for (const f of shipped(p).filter((x) => x.endsWith('.md') && !/\/(agents|generated|templates)\//.test(x))) {
      const text = readFileSync(f, 'utf8');
      for (const [, name] of text.matchAll(/\bskills? `([a-z0-9-]+)`/g)) {
        const from = owner.get(name);
        assert.ok(from, `${relative(ROOT, f)}: skill \`${name}\` does not exist`);
        if (from === 'engineering-principles' && p !== from) {
          assert.match(text, /optional `engineering-principles` plugin.*If your session does not list it, carry on without it/s, `${relative(ROOT, f)}: names \`${name}\` without saying that it is optional`);
        }
      }
    }
  }
});

test('the github-agent-identity plugin is unchanged in shape and still self-contained', () => {
  const base = join(ROOT, 'plugins', 'github-agent-identity', 'skills', 'github-agent-identity');
  for (const f of ['SKILL.md', 'scripts/install.sh', 'scripts/create-app.mjs', 'templates/agent-git', 'templates/agent-gh', 'templates/gh-agent-token', 'references/opencode-permissions.jsonc']) {
    assert.ok(existsSync(join(base, f)), f);
  }
});

// A shell function named like a command hides it: `reset() { ... }` made every later `reset` in
// that script run the function instead of the terminal reset.
test('no shell function shipped or used in tests is named like a system command', () => {
  const files = [...plugins.flatMap((p) => shipped(p)), ...readdirSync(join(ROOT, 'tests')).map((f) => join(ROOT, 'tests', f)), join(ROOT, 'scripts', 'check')]
    .filter((f) => statSync(f).isFile() && (f.endsWith('.sh') || /^#!.*\b(ba)?sh\b/.test(readFileSync(f, 'utf8').split('\n')[0])));
  const names = new Map<string, string>();
  for (const f of files) {
    for (const m of readFileSync(f, 'utf8').matchAll(/^\s*([A-Za-z_][A-Za-z0-9_-]*)\(\)\s*\{/gm)) names.set(m[1], relative(ROOT, f));
  }
  assert.ok(names.size > 20, 'found the functions');
  const found = spawnSync('/bin/sh', ['-c', 'for n in "$@"; do p=$(command -v "$n") && case $p in /*) echo "$n $p" ;; esac; done', 'sh', ...names.keys()], {
    encoding: 'utf8', env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
  }).stdout.trim().split('\n').filter(Boolean);
  assert.deepEqual(found.map((l) => `${names.get(l.split(' ')[0])}: ${l}`), []);
});
