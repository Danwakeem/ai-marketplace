#!/usr/bin/env node
// OPT-IN live smoke test for one real provider. It SPENDS MONEY, so it never runs in
// scripts/check or CI (its name does not match tests/*.test.ts) and refuses to start unless
// every setting below is given explicitly.
//
//   STUDIO_LIVE=1                         I understand this calls a paid API
//   STUDIO_LIVE_PROVIDER=fal|openrouter
//   STUDIO_LIVE_ENDPOINT=<model id>       e.g. a cheap image model, checked on the provider's site
//   STUDIO_LIVE_KIND=image|video          (default image)
//   STUDIO_LIVE_PRICE_PER=image|second|request
//   STUDIO_LIVE_PRICE_USD=<price per unit, from the provider's price list>
//   STUDIO_LIVE_MAX_USD=<hard cap: the only budget the production will have>
//   FAL_KEY or OPENROUTER_API_KEY         the provider's key, in the environment
//   STUDIO_LIVE_PARAMS='{"field": value}' optional fixed request fields
//
//   node tests/studio-live-smoke.ts
//
// It scaffolds a throwaway production, approves exactly STUDIO_LIVE_MAX_USD, runs one job
// through scripts/studio (estimate, reservation, submission, polling, download, charge),
// prints the take record and the cost report, and leaves the directory for inspection.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIB = join(ROOT, 'plugins/animation-studio/skills/animation-studio-setup/templates/managed/scripts/studio-lib');
const { parseYaml, dumpYaml } = await import(join(LIB, 'yaml.mjs'));

const e = process.env;
const need = ['STUDIO_LIVE', 'STUDIO_LIVE_PROVIDER', 'STUDIO_LIVE_ENDPOINT', 'STUDIO_LIVE_PRICE_PER', 'STUDIO_LIVE_PRICE_USD', 'STUDIO_LIVE_MAX_USD'];
const missing = need.filter((k) => !e[k]);
if (e.STUDIO_LIVE !== '1' || missing.length) {
  console.error(`studio live smoke: not run (it spends money). Set: ${need.join(', ')} (missing: ${missing.join(', ') || 'none'}; STUDIO_LIVE must be 1).`);
  process.exit(2);
}
const provider = e.STUDIO_LIVE_PROVIDER!;
if (!['fal', 'openrouter'].includes(provider)) throw new Error('STUDIO_LIVE_PROVIDER must be fal or openrouter');
const keyName = provider === 'fal' ? 'FAL_KEY' : 'OPENROUTER_API_KEY';
if (!e[keyName]) throw new Error(`${keyName} is not set`);
const max = Number(e.STUDIO_LIVE_MAX_USD);
const price = Number(e.STUDIO_LIVE_PRICE_USD);
if (!(max > 0 && max <= 5)) throw new Error('STUDIO_LIVE_MAX_USD must be > 0 and at most 5');
if (!(price >= 0)) throw new Error('STUDIO_LIVE_PRICE_USD must be a number');
const kind = e.STUDIO_LIVE_KIND ?? 'image';

const dir = join(mkdtempSync(join(tmpdir(), 'studio-live-')), 'film');
const sh = (cmd: string, args: string[], cwd = dir) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, STUDIO_AGENT: 'live-smoke' }, stdio: ['ignore', 'pipe', 'pipe'] });
  process.stdout.write(`$ ${cmd === process.execPath ? 'node' : cmd} ${args.join(' ')}\n${r.stdout}${r.stderr}`);
  if (r.status !== 0) throw new Error(`exit ${r.status}`);
  return r.stdout;
};
spawnSync('mkdir', ['-p', dir]);
sh('git', ['init', '-q']);
sh(process.execPath, [join(ROOT, 'plugins/animation-studio/skills/animation-studio-setup/scripts/studio-scaffold.mjs'), '--title', 'Live smoke']);
const edit = (rel: string, fn: (d: any) => void) => {
  const f = join(dir, rel);
  const d = parseYaml(readFileSync(f, 'utf8'));
  fn(d);
  writeFileSync(f, dumpYaml(d));
};
edit('production/production.yaml', (p) => {
  p.generation.mode = 'live';
  p.generation.allowed_providers = [provider];
  p.approvals.allow_flag = true;
  p.budget.planned_usd = max;
  p.budget.loose_job_limit_usd = max;
});
edit('production/providers.yaml', (d) => {
  d.models.live = {
    provider, endpoint: e.STUDIO_LIVE_ENDPOINT, kind, capabilities: [kind === 'image' ? 'text-to-image' : 'text-to-video'],
    params: kind === 'video' ? { duration_s: 'duration:int' } : {}, fixed: e.STUDIO_LIVE_PARAMS ? JSON.parse(e.STUDIO_LIVE_PARAMS) : {},
    pricing: { per: e.STUDIO_LIVE_PRICE_PER, usd: price, source: 'STUDIO_LIVE_PRICE_USD' }, verified: 'live smoke test input',
  };
});
const studio = join(dir, 'scripts', 'studio');
sh(studio, ['request', 'budget', '--usd', String(max), '--reason', 'live smoke test']);
sh(studio, ['approve', 'R-0001', '--yes']);
if (kind === 'image') {
  sh(studio, ['generate-media', 'assets/style-references', '--model', 'live', '--prompt', 'a small red teapot on a plain grey background, simple flat illustration']);
} else {
  sh(studio, ['new', 'scene', 'sc01', '--title', 'Smoke']);
  sh(studio, ['new', 'shot', 'sc01-sh010', '--title', 'Smoke', '--duration', e.STUDIO_LIVE_DURATION ?? '4']);
  edit('production/scenes/sc01/shots/sh010/shot.yaml', (d) => {
    Object.assign(d.spec, { purpose: 'smoke test', actions: [{ order: 1, action: 'a red ball rolls left to right' }], camera: { framing: 'wide', angle: 'eye level', movement: 'static' }, lighting: 'flat', acceptance: [{ id: 'AC1', criterion: 'a ball moves' }], limits: { max_attempts: 1, budget_usd: max } });
    d.spec.strategy = { capability: 'text-to-video', model: 'live', notes: '' };
  });
  sh(studio, ['shot', 'status', 'sc01-sh010', 'storyboarded']);
  sh(studio, ['request', 'spec', 'sc01-sh010']);
  sh(studio, ['approve', 'R-0002', '--yes']);
  sh(studio, ['generate', 'sc01-sh010', '--prompt', 'A red ball rolls slowly from left to right across a grey floor. Static wide shot.']);
}
sh(studio, ['jobs', 'poll', '--wait', '--interval', '10']);
sh(studio, ['jobs', 'list']);
sh(studio, ['cost']);
sh(studio, ['check']);
console.log(`\nlive smoke: done. Inspect ${dir}`);
