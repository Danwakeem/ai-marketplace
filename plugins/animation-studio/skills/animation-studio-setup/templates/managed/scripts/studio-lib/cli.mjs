#!/usr/bin/env node
// scripts/studio: the animation studio's deterministic tooling. Run `scripts/studio help`.
// Node 22+ built-ins only. Exit codes: 0 ok, 1 refused or failed, 2 usage error.

import { existsSync, readdirSync, mkdirSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import {
  StudioError, findRoot, prod, rel, inside, loadDoc, saveDoc, loadShot, parseShotId, shotDir, listShots, resolveTake,
  listTakes, loadTake, sha256File, withLock, whoami, now, loadProduction, ID, ownerConfirm, credential,
} from './project.mjs';
import { check } from './check.mjs';
import { statusText, writeStatus, costText } from './report.mjs';
import { generateShot, generateLoose, poll, reconcile, cancel, setStatus } from './jobs.mjs';
import {
  requestBudget, requestSpec, requestTake, requestAsset, requestTimeline, requestConfig, withdraw, approve, deny, rejectTake,
} from './approvals.mjs';
import { addAsset, addVersion, attach, specSync, specBump, promote, loadCatalog } from './assets.mjs';
import { render, animatic, frames, reviewInit, loadTimeline, resolveClips } from './edit.mjs';
import { loadRegistry, getModel, estimate } from './providers.mjs';
import { append, summarize } from './ledger.mjs';

const HELP = `scripts/studio <command> [options]   (run from anywhere inside the production repository)

Reports (read-only)
  status [--write]                 board, pending approvals, jobs, blockers, next actions
                                   (--write: production/STATUS.md)
  check                            validate schemas, references, hashes, lifecycle, ledger, timelines
  cost [--json]                    approved budget, reserved, charged, remaining, per shot
  providers                        the capability registry and whether each credential is set
  media verify|missing|list        recorded media: hash check / not on this machine / all paths

Planning
  new scene <sc01> --title T
  new shot <sc01-sh010> --title T [--duration S]
  shot status <shot> <status> [--note N]     lifecycle moves an agent may make
  spec sync <shot>                 record sha256 of keyframe and reference files
  spec bump <shot> --note N        start a new spec version (after approval)
  keyframe <shot> <first_frame|last_frame|intermediate_frame> (--file P | --from-take REF) [--at S]
  reference <shot> <role> (--file P | --from-take REF) [--note N]

Assets
  asset add <id> --type character|environment|prop|style --name N [--description D]
  asset version <id> (--file P:ROLE | --from-take REF:ROLE)... [--notes N]
  promote <take> --to PATH [--output N]      copy a take output to a new file

Generation (paid; budget-checked)
  estimate <shot> [--model M] [--duration S]
  generate <shot> (--prompt P | --prompt-file F) [--model M] [--takes N] [--duration S]
           (no prompt for models without a prompt field, such as lip-sync)
           [--resolution R] [--seed N] [--negative P] [--param k=v]... [--ignore-role R]... [--again] [--dry-run]
  generate-media <dir> --model M (--prompt P | --prompt-file F) [--ref ROLE=PATH]... [--count N]
           [--aspect A] [--resolution R] [--duration S] [--text T] [--voice V] [--capability C] [--dry-run]
  jobs [list | poll [--wait] [--interval S] [--only PREFIX] | cancel <take> | reconcile <take> --job-id ID|--lost]

Review and edit
  frames <shot> <take> [--fps N]   stills and a contact sheet for review evidence
  review init <shot> <take> [--model M]
  take reject <take> --reason R
  animatic <sc01> [--dry-run]
  render <timeline> [--draft] [--dry-run] [--out NAME]

Approvals
  request budget --usd N --reason R
  request spec <shot> [--max-attempts N] [--budget-usd N] [--reason R]
  request take <shot> <take> [--reason R]
  request asset <id> <version> [--reason R]
  request timeline <name> [--reason R]
  request config production|providers --file PROPOSED.yaml --reason R
                                   (agents never edit production.yaml or providers.yaml directly)
  request withdraw <R-NNNN> [--note N]
  approve <R-NNNN> [--yes] [--note N]        OWNER ONLY (confirms on the terminal)
  deny <R-NNNN> --note N [--yes]             OWNER ONLY
  jobs reconcile <take> --not-submitted [--yes]   OWNER ONLY (releases the reservation)
  ledger adjust <take> --usd N --note N [--yes]   OWNER ONLY (correct a charge from an invoice)

Takes are written as <shot>/<take> (sc01-sh010/t003) or as their production-relative path.
`;

// parse: positional words and --flags (repeatable flags collect into arrays).
const REPEAT = new Set(['file', 'from-take', 'ref', 'param', 'ignore-role']);
const BOOL = new Set(['write', 'json', 'dry-run', 'draft', 'yes', 'wait', 'again', 'lost', 'not-submitted', 'help']);
export function parse(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      pos.push(a);
      continue;
    }
    const k = a.slice(2);
    if (BOOL.has(k)) {
      flags[k] = true;
      continue;
    }
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new StudioError(`${a} needs a value`, 2);
    i++;
    if (REPEAT.has(k)) (flags[k] ??= []).push(v);
    else if (k in flags) throw new StudioError(`${a} given twice`, 2);
    else flags[k] = v;
  }
  return { pos, flags };
}

const num = (v, name) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new StudioError(`--${name} must be a number`, 2);
  return n;
};
const int = (v, name) => {
  const n = num(v, name);
  if (n !== undefined && (!Number.isInteger(n) || n < 1)) throw new StudioError(`--${name} must be a positive integer`, 2);
  return n;
};
const need = (v, what) => {
  if (v === undefined || v === '') throw new StudioError(`missing ${what}`, 2);
  return v;
};

function params(list = []) {
  const out = {};
  for (const p of list) {
    const m = /^([A-Za-z_][A-Za-z0-9_.-]*)=(.*)$/.exec(p);
    if (!m) throw new StudioError(`--param must be key=value (got '${p}')`, 2);
    let v = m[2];
    if (/^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
    else if (v === 'true' || v === 'false') v = v === 'true';
    out[m[1]] = v;
  }
  return out;
}

function sources(flags) {
  const out = [];
  for (const f of flags.file ?? []) {
    const [path, role] = f.split(/:(?=[a-z][a-z0-9_-]*$)/);
    out.push({ file: path, role: need(role, `a role in --file ${f} (PATH:ROLE)`) });
  }
  for (const f of flags['from-take'] ?? []) {
    const m = /^(.+?)(?:#(\d+))?:([a-z][a-z0-9_-]*)$/.exec(f);
    if (!m) throw new StudioError(`--from-take ${f}: expected REF[#OUTPUT]:ROLE`, 2);
    out.push({ fromTake: m[1], output: m[2] ? Number(m[2]) : 1, role: m[3] });
  }
  return out;
}

function by() {
  return process.env.STUDIO_AGENT || 'agent';
}

// --- small commands --------------------------------------------------------------------

function newScene(root, id, { title }) {
  if (!ID.scene.test(id)) throw new StudioError(`scene ids look like sc01`, 2);
  const file = prod(root, 'scenes', id, 'scene.yaml');
  if (existsSync(file)) throw new StudioError(`${rel(root, file)} exists`);
  saveDoc(root, 'scene', file, { schema: 'animation-studio/scene@1', id, title: need(title, '--title'), summary: '', environment: null, characters: [], shots: [], notes: '' });
  return `created ${rel(root, file)}`;
}

function newShot(root, id, { title, duration }) {
  const { scene, shot } = parseShotId(id);
  const sceneFile = prod(root, 'scenes', scene, 'scene.yaml');
  if (!existsSync(sceneFile)) throw new StudioError(`no scene ${scene} (\`scripts/studio new scene ${scene} --title ...\`)`);
  const dir = shotDir(root, id);
  if (existsSync(join(dir, 'shot.yaml'))) throw new StudioError(`${id} exists`);
  const production = loadProduction(root);
  return withLock(root, () => {
    const doc = {
      schema: 'animation-studio/shot@1', id, scene, spec_version: 1,
      spec: {
        title: need(title, '--title'), purpose: 'TODO: what this shot must achieve for the story', duration_s: duration ?? 4, aspect_ratio: production.format.aspect_ratio,
        characters: [], environment: null, props: [],
        actions: [{ order: 1, who: null, action: 'TODO: the action, in one achievable beat' }],
        camera: { framing: 'TODO', angle: 'TODO', movement: 'TODO' }, lighting: 'TODO',
        keyframes: [], references: [], continuity: [],
        acceptance: [{ id: 'AC1', criterion: 'TODO: an observable, checkable criterion' }],
        strategy: { capability: 'image-to-video', model: null, notes: '' }, prompt_notes: '',
        limits: { max_attempts: production.defaults.max_attempts, budget_usd: 0 },
      },
      state: { status: 'planned', spec_approval: null, approved_take: null, blocked_reason: null, revision_note: null, history: [] },
    };
    for (const d of ['references', 'keyframes', 'motion', 'prompts', 'takes', 'reviews']) mkdirSync(join(dir, d), { recursive: true });
    saveDoc(root, 'shot', join(dir, 'shot.yaml'), doc);
    const sc = loadDoc(root, 'scene', sceneFile);
    if (!sc.shots.includes(shot)) {
      sc.shots.push(shot);
      sc.shots.sort();
      saveDoc(root, 'scene', sceneFile, sc);
    }
    return `created ${rel(root, join(dir, 'shot.yaml'))} (fill in the TODOs)`;
  });
}

// recordedMedia: every media path the records pin, with its sha256.
function recordedMedia(root) {
  const out = [];
  const cat = loadCatalog(root).doc;
  for (const [id, a] of Object.entries(cat.assets)) for (const v of a.versions) for (const f of v.files) out.push({ path: f.path, sha256: f.sha256, what: `asset ${id} v${v.version}` });
  for (const id of listShots(root)) {
    const { doc } = loadShot(root, id);
    for (const k of [...doc.spec.keyframes, ...doc.spec.references]) out.push({ path: k.path, sha256: k.sha256, what: `${id} ${k.role}` });
  }
  for (const d of listTakes(root)) {
    const t = loadTake(root, d);
    for (const o of t.outputs) out.push({ path: o.path, sha256: o.sha256, what: `take ${rel(root, d)} (${t.status})` });
  }
  const edits = prod(root, 'edits');
  if (existsSync(edits)) for (const f of readdirSync(edits).filter((x) => x.endsWith('.yaml'))) {
    const tl = loadDoc(root, 'timeline', join(edits, f));
    for (const a of tl.audio) out.push({ path: a.path, sha256: a.sha256, what: `edits/${f} audio` });
    for (const c of tl.video) if (c.path) out.push({ path: c.path, sha256: c.sha256, what: `edits/${f} clip` });
  }
  return out;
}

function media(root, sub) {
  const all = recordedMedia(root);
  if (sub === 'list') return all.map((m) => m.path);
  const lines = [];
  let bad = 0;
  for (const m of all) {
    const abs = inside(root, m.path);
    if (!existsSync(abs)) {
      lines.push(`missing   ${m.path}  (${m.what})`);
      continue;
    }
    if (sub === 'verify' && m.sha256 && sha256File(abs) !== m.sha256) {
      bad++;
      lines.push(`CHANGED   ${m.path}  (${m.what}): sha256 differs from the record`);
    } else if (sub === 'verify') lines.push(`ok        ${m.path}`);
  }
  if (sub === 'missing' && !lines.length) lines.push('every recorded media file is present');
  if (bad) throw new StudioError(`${lines.join('\n')}\n${bad} file(s) changed after they were recorded`);
  return lines;
}

function providers(root) {
  const reg = loadRegistry(root);
  const production = loadProduction(root);
  const lines = ['Providers:'];
  for (const [id, p] of Object.entries(reg.providers)) {
    const allowed = production.generation.allowed_providers.includes(id);
    const cred = p.type === 'mock' ? 'no credential needed' : `${p.credential_env} ${credential(root, p.credential_env) ? 'is set' : 'is NOT set'}`;
    lines.push(`  ${id.padEnd(12)} ${p.type.padEnd(11)} ${allowed ? 'allowed  ' : 'not allowed'}  ${cred}`);
  }
  lines.push('Models:');
  for (const [id, m] of Object.entries(reg.models)) {
    lines.push(`  ${id.padEnd(22)} ${m.provider}:${m.endpoint}  ${m.kind}  [${m.capabilities.join(', ')}]  ${m.pricing.per === 'unknown' ? 'price unknown' : `$${m.pricing.usd}/${m.pricing.per}`}${m.verified ? `  (verified ${m.verified})` : ''}`);
  }
  return lines;
}

function ledgerAdjust(root, ref, { usd, note, yes }) {
  if (usd === undefined || usd < 0) throw new StudioError('--usd must be zero or more', 2);
  if (!note) throw new StudioError('--note is required (for example the invoice line)', 2);
  ownerGate(root, yes, `adjust the charge of ${ref} to $${usd.toFixed(2)}`);
  const dir = resolveTake(root, ref);
  const take = loadTake(root, dir);
  const r = rel(root, dir);
  return withLock(root, () => {
    const s = summarize(root);
    const t = s.takes.get(r);
    if (!t || t.open) throw new StudioError(`${r} has no settled charge to adjust`);
    append(root, { type: 'adjust', usd, take: r, shot: take.target.shot, source: 'human', by: whoami(root), note });
    take.cost = { usd, source: 'adjusted' };
    saveDoc(root, 'take', join(dir, 'take.yaml'), { ...take, updated_at: now() });
    return `${r}: charge set to $${usd.toFixed(2)} (was $${t.charged.toFixed(2)}, ${t.source})`;
  });
}

// ownerGate: the same confirmation as approvals, for owner-only bookkeeping.
function ownerGate(root, yes, what) {
  const production = loadProduction(root);
  ownerConfirm(root, { yes, allowFlag: production.approvals.allow_flag, lines: ['', `Owner action: ${what}`], expected: 'yes' });
}

// --- dispatch --------------------------------------------------------------------------

export async function main(argv, cwd = process.cwd()) {
  const { pos, flags } = parse(argv);
  const [cmd, sub, a1, a2] = pos;
  if (!cmd || cmd === 'help' || flags.help) return { out: [HELP], code: 0 };
  const root = findRoot(cwd);
  const out = (x) => ({ out: Array.isArray(x) ? x : [x], code: 0 });
  switch (cmd) {
    case 'status':
      if (flags.write) return out(writeStatus(root));
      {
        const { text } = statusText(root);
        return { out: [text.trimEnd()], code: 0 };
      }
    case 'check': {
      const { errors, warnings } = check(root);
      const lines = [...errors.map((e) => `error    ${e}`), ...warnings.map((w) => `warning  ${w}`)];
      lines.push(`studio check: ${errors.length} error(s), ${warnings.length} warning(s)`);
      return { out: lines, code: errors.length ? 1 : 0 };
    }
    case 'cost':
      return out(costText(root, { json: flags.json }).trimEnd());
    case 'providers':
      return out(providers(root));
    case 'media':
      if (!['verify', 'missing', 'list'].includes(sub)) throw new StudioError('media verify|missing|list', 2);
      return out(media(root, sub));
    case 'new':
      if (sub === 'scene') return out(newScene(root, need(a1, 'a scene id'), flags));
      if (sub === 'shot') return out(newShot(root, need(a1, 'a shot id'), { title: flags.title, duration: num(flags.duration, 'duration') }));
      throw new StudioError('new scene|shot', 2);
    case 'shot':
      if (sub !== 'status') throw new StudioError('shot status <shot> <status> [--note N]', 2);
      return out(setStatus(root, need(a1, 'a shot id'), need(a2, 'a status'), { by: by(), note: flags.note }));
    case 'spec':
      if (sub === 'sync') return out(specSync(root, need(a1, 'a shot id')));
      if (sub === 'bump') return out(specBump(root, need(a1, 'a shot id'), { by: by(), note: flags.note }));
      throw new StudioError('spec sync|bump <shot>', 2);
    case 'keyframe':
    case 'reference': {
      const src = flags.file?.[0] ? { file: flags.file[0] } : flags['from-take']?.[0] ? parseFromTake(flags['from-take'][0]) : null;
      if (!src) throw new StudioError('give --file PATH or --from-take REF[#OUTPUT]', 2);
      return out(attach(root, need(sub, 'a shot id'), cmd, need(a1, 'a role'), src, { at: num(flags.at, 'at'), note: flags.note }));
    }
    case 'asset':
      if (sub === 'add') return out(addAsset(root, need(a1, 'an asset id'), { type: flags.type, name: flags.name, description: flags.description }));
      if (sub === 'version') return out(addVersion(root, need(a1, 'an asset id'), sources(flags), { notes: flags.notes }));
      throw new StudioError('asset add|version', 2);
    case 'promote':
      return out(promote(root, need(sub, 'a take'), need(flags.to, '--to PATH'), { output: int(flags.output, 'output') }));
    case 'estimate': {
      const { doc } = loadShot(root, need(sub, 'a shot id'));
      const reg = loadRegistry(root);
      const modelId = need(flags.model ?? doc.spec.strategy.model, '--model (or spec.strategy.model)');
      const { model } = getModel(reg, modelId);
      const e = estimate(model, { prompt: '', params: { duration_s: num(flags.duration, 'duration') ?? doc.spec.duration_s, count: 1 } });
      return out(`${sub}: ${modelId} ${e === null ? 'price unknown (the unknown-cost reserve applies)' : `$${e.toFixed(2)} per take`}; spec limit $${doc.spec.limits.budget_usd.toFixed(2)} for up to ${doc.spec.limits.max_attempts} attempt(s)`);
    }
    case 'generate':
      return out(await generateShot(root, need(sub, 'a shot id'), {
        model: flags.model, prompt: flags.prompt, promptFile: flags['prompt-file'], takes: int(flags.takes, 'takes'),
        duration: num(flags.duration, 'duration'), resolution: flags.resolution, seed: num(flags.seed, 'seed'), negativePrompt: flags.negative,
        raw: params(flags.param), ignoreRoles: flags['ignore-role'] ?? [], again: flags.again, dryRun: flags['dry-run'],
      }));
    case 'generate-media':
      return out(await generateLoose(root, need(sub, 'a directory'), {
        model: need(flags.model, '--model'), prompt: flags.prompt, promptFile: flags['prompt-file'], count: int(flags.count, 'count'),
        aspect: flags.aspect, resolution: flags.resolution, duration: num(flags.duration, 'duration'), text: flags.text, voice: flags.voice,
        seed: num(flags.seed, 'seed'), negativePrompt: flags.negative, capability: flags.capability, raw: params(flags.param), dryRun: flags['dry-run'],
        refs: (flags.ref ?? []).map((r) => {
          const m = /^([a-z_]+)=(.+)$/.exec(r);
          if (!m) throw new StudioError(`--ref must be ROLE=PATH (got '${r}')`, 2);
          return { role: m[1], path: m[2] };
        }),
      }));
    case 'jobs': {
      const s = sub ?? 'list';
      if (s === 'list') {
        const rows = listTakes(root).map((d) => ({ d, t: loadTake(root, d) })).filter(({ t }) => !['dry-run'].includes(t.status));
        return out(rows.length ? rows.map(({ d, t }) => `${t.status.padEnd(10)} ${rel(root, d).padEnd(52)} ${t.model}  job ${t.job.id ?? '-'}  $${(t.cost.usd ?? t.estimate_usd).toFixed(2)} (${t.cost.source === 'none' ? 'estimate' : t.cost.source})`) : ['no takes yet']);
      }
      if (s === 'poll') return out(await poll(root, { only: flags.only, wait: flags.wait, intervalMs: flags.interval !== undefined ? num(flags.interval, 'interval') * 1000 : 5000 }));
      if (s === 'cancel') return out(await cancel(root, resolveTake(root, need(a1, 'a take'))));
      if (s === 'reconcile') {
        const dir = resolveTake(root, need(a1, 'a take'));
        if (flags['not-submitted']) ownerGate(root, flags.yes, `release the reservation of ${rel(root, dir)} because the provider never received it`);
        return out(reconcile(root, dir, { jobId: flags['job-id'], notSubmitted: flags['not-submitted'], lost: flags.lost, by: flags['not-submitted'] ? whoami(root) : by() }));
      }
      throw new StudioError('jobs list|poll|cancel|reconcile', 2);
    }
    case 'frames':
      return out(frames(root, need(sub, 'a shot id'), need(a1, 'a take id'), { fps: num(flags.fps, 'fps') }));
    case 'review':
      if (sub !== 'init') throw new StudioError('review init <shot> <take>', 2);
      return out(reviewInit(root, need(a1, 'a shot id'), need(a2, 'a take id'), { agent: by(), model: flags.model }));
    case 'take':
      if (sub !== 'reject') throw new StudioError('take reject <take> --reason R', 2);
      return out(rejectTake(root, resolveTake(root, need(a1, 'a take')), { by: by(), reason: flags.reason }));
    case 'animatic':
      return out(animatic(root, need(sub, 'a scene id'), { dryRun: flags['dry-run'] }));
    case 'render':
      return out(render(root, need(sub, 'a timeline name'), { draft: flags.draft, dryRun: flags['dry-run'], out: flags.out }));
    case 'request': {
      const who = by();
      if (sub === 'budget') return out(fmtReq(requestBudget(root, { usd: num(flags.usd, 'usd'), reason: flags.reason, by: who })));
      if (sub === 'spec') {
        const shotId = need(a1, 'a shot id');
        let per = null;
        try {
          const { doc } = loadShot(root, shotId);
          if (doc.spec.strategy.model) {
            const e = estimate(getModel(loadRegistry(root), doc.spec.strategy.model).model, { params: { duration_s: doc.spec.duration_s, count: 1 } });
            per = e === null ? null : Math.round(e * 1e6) / 1e6;
          }
        } catch {
          per = null;
        }
        return out(fmtReq(requestSpec(root, shotId, { maxAttempts: int(flags['max-attempts'], 'max-attempts'), budgetUsd: num(flags['budget-usd'], 'budget-usd'), reason: flags.reason, by: who, estimatePerTake: per })));
      }
      if (sub === 'take') return out(fmtReq(requestTake(root, need(a1, 'a shot id'), need(a2, 'a take id'), { reason: flags.reason, by: who })));
      if (sub === 'asset') return out(fmtReq(requestAsset(root, need(a1, 'an asset id'), int(need(a2, 'a version'), 'version'), { reason: flags.reason, by: who })));
      if (sub === 'timeline') {
        const name = need(a1, 'a timeline name');
        const tl = loadTimeline(root, name);
        const clips = resolveClips(root, tl.doc, { draft: false }).map((c) => c.source);
        return out(fmtReq(requestTimeline(root, name, { reason: flags.reason, by: who, resolved: clips })));
      }
      if (sub === 'config') return out(fmtReq(requestConfig(root, need(a1, 'production or providers'), need(flags.file?.[0], '--file PROPOSED.yaml'), { reason: flags.reason, by: who })));
      if (sub === 'withdraw') return out(withdraw(root, need(a1, 'a request id'), { by: who, note: flags.note }));
      throw new StudioError('request budget|spec|take|asset|timeline|withdraw', 2);
    }
    case 'approve':
      return out(approve(root, need(sub, 'a request id'), { yes: flags.yes, note: flags.note }));
    case 'deny':
      return out(deny(root, need(sub, 'a request id'), { yes: flags.yes, note: flags.note }));
    case 'ledger':
      if (sub !== 'adjust') throw new StudioError('ledger adjust <take> --usd N --note N', 2);
      return out(ledgerAdjust(root, need(a1, 'a take'), { usd: num(flags.usd, 'usd'), note: flags.note, yes: flags.yes }));
    default:
      throw new StudioError(`unknown command '${cmd}' (scripts/studio help)`, 2);
  }
}

function parseFromTake(s) {
  const m = /^(.+?)(?:#(\d+))?$/.exec(s);
  return { fromTake: m[1], output: m[2] ? Number(m[2]) : 1 };
}

function fmtReq(doc) {
  return `${doc.id} pending (${doc.kind}): ${doc.summary}\nThe owner decides in a terminal: scripts/studio approve ${doc.id}   (or: scripts/studio deny ${doc.id} --note "...")`;
}

// Main module check through realpath: macOS temp paths are symlinks (/var -> /private/var).
const isMain = (() => {
  try {
    return !!process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (isMain) {
  main(process.argv.slice(2)).then(
    ({ out, code }) => {
      const text = out.join('\n');
      if (text) (code === 0 ? process.stdout : process.stderr).write(text + '\n');
      process.exitCode = code;
    },
    (e) => {
      if (e instanceof StudioError) {
        process.stderr.write(`studio: ${e.message}\n`);
        process.exitCode = e.code;
      } else {
        process.stderr.write(`studio: unexpected error: ${e.stack ?? e}\n`);
        process.exitCode = 1;
      }
    },
  );
}
