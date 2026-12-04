// Helpers for the animation-studio tests: scaffold a throwaway production and run the
// studio CLI as an agent would (a separate process with no controlling terminal).

import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, tmp } from './helpers.ts';
// @ts-ignore: plain JavaScript shipped with the plugin
import { parseYaml, dumpYaml } from '../plugins/animation-studio/skills/animation-studio-setup/templates/managed/scripts/studio-lib/yaml.mjs';

export const STUDIO = join(ROOT, 'plugins', 'animation-studio');
export const SETUP = join(STUDIO, 'skills', 'animation-studio-setup');
export const SCAFFOLD = join(SETUP, 'scripts', 'studio-scaffold.mjs');
export const LIB = join(SETUP, 'templates', 'managed', 'scripts', 'studio-lib');
export { parseYaml, dumpYaml };

export const HAVE_FFMPEG = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 && spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Owner', GIT_AUTHOR_EMAIL: 'owner@example.invalid', GIT_COMMITTER_NAME: 'Owner', GIT_COMMITTER_EMAIL: 'owner@example.invalid',
};

// production: a scaffolded repository. `settings` patches production.yaml.
export function production(settings: (p: any) => void = () => {}, title = 'Test Film'): string {
  const repo = join(tmp('studio-'), 'film');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', repo], { env: { ...process.env, ...GIT_ENV } });
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Owner']);
  const r = spawnSync(process.execPath, [SCAFFOLD, '--title', title], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`scaffold failed: ${r.stdout}${r.stderr}`);
  editYaml(repo, 'production/production.yaml', settings);
  return repo;
}

export function editYaml(repo: string, rel: string, fn: (d: any) => void) {
  const f = join(repo, rel);
  const d = parseYaml(readFileSync(f, 'utf8'));
  fn(d);
  writeFileSync(f, dumpYaml(d));
}

export function readYaml(repo: string, rel: string): any {
  return parseYaml(readFileSync(join(repo, rel), 'utf8'));
}

export interface Run {
  code: number;
  out: string;
}

// studio: run scripts/studio in the repository, detached from any terminal.
export function studio(repo: string, args: string[], env: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(join(repo, 'scripts', 'studio'), args, {
      cwd: repo, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH!, HOME: process.env.HOME!, STUDIO_AGENT: 'test-agent', ...env },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code: code ?? 1, out }));
  });
}

// ok: run and require exit 0.
export async function ok(repo: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  const r = await studio(repo, args, env);
  if (r.code !== 0) throw new Error(`studio ${args.join(' ')} exited ${r.code}:\n${r.out}`);
  return r.out;
}

// fillShot: a complete, valid spec for a shot created with `new shot`.
export function fillShot(repo: string, id: string, patch: (spec: any) => void = () => {}) {
  const [sc, sh] = id.split('-');
  editYaml(repo, `production/scenes/${sc}/shots/${sh}/shot.yaml`, (d) => {
    Object.assign(d.spec, {
      purpose: 'Establish the character', actions: [{ order: 1, who: 'mina', action: 'lifts the kettle' }],
      camera: { framing: 'medium', angle: 'eye level', movement: 'static' }, lighting: 'warm window light',
      acceptance: [{ id: 'AC1', criterion: 'the kettle is lifted' }], limits: { max_attempts: 2, budget_usd: 1 },
    });
    d.spec.strategy = { capability: 'text-to-video', model: 'mock-video', notes: '' };
    patch(d.spec);
  });
}

export function shotYaml(repo: string, id: string): any {
  const [sc, sh] = id.split('-');
  return readYaml(repo, `production/scenes/${sc}/shots/${sh}/shot.yaml`);
}

export function takeYaml(repo: string, ref: string): any {
  return readYaml(repo, `production/${ref}/take.yaml`);
}

// passReview: fill a review created by `review init` with a passing verdict.
export function passReview(repo: string, rel: string, recommendation = 'approve') {
  editYaml(repo, rel, (d) => {
    d.methods = ['frames-extracted'];
    d.criteria = d.criteria.map((c: any) => ({ ...c, result: 'pass', evidence: 'frames 1-6' }));
    for (const k of Object.keys(d.checks)) d.checks[k] = { result: 'pass', note: '' };
    d.limitations = ['test footage'];
    d.confidence = 'medium';
    d.recommendation = recommendation;
  });
}

export function mockSubmissions(repo: string): number {
  try {
    return JSON.parse(readFileSync(join(repo, '.studio-cache', 'mock-provider', 'state.json'), 'utf8')).submissions;
  } catch {
    return 0;
  }
}

export function ledger(repo: string): any[] {
  try {
    return readFileSync(join(repo, 'production', 'ledger', 'ledger.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

export const LIVE = { allow_flag: true };
// live: settings for a mock rehearsal that may approve with --yes.
export function live(p: any) {
  p.approvals.allow_flag = true;
  p.generation.mode = 'live';
  p.budget.planned_usd = 50;
}
