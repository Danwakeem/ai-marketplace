// Approval requests: agents ask, the owner decides.
//
// `request` (any agent) writes production/approvals/R-NNNN.yaml with state pending and a
// subject that pins exactly what is being approved: spec version and hash, take media
// hashes, asset files, timeline hash, or an amount. `approve` and `deny` are for the owner:
// they confirm on the terminal, or take --yes only when production.yaml allows it. Agent
// permission rules deny both commands (natively in OpenCode, through the guard in Claude Code).

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  StudioError, now, prod, rel, inside, loadProduction, loadShot, saveShot, loadTake, saveTake, listRequests,
  approvalsDir, saveDoc, specHash, sha256File, withLock, whoami, loadDoc, shotDir, ownerConfirm, readYamlFile, checkDoc, writeAtomic,
} from './project.mjs';
import { append, round } from './ledger.mjs';
import { transition } from './jobs.mjs';
import { loadCatalog, saveCatalog } from './assets.mjs';

function nextId(root) {
  const d = approvalsDir(root);
  let max = 0;
  if (existsSync(d)) for (const f of readdirSync(d)) {
    const m = /^R-(\d{4})\.yaml$/.exec(f);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `R-${String(max + 1).padStart(4, '0')}`;
}

function record(root, fields) {
  const id = nextId(root);
  const doc = {
    schema: 'animation-studio/approval@1', id, state: 'pending', requested_by: fields.by, requested_at: now(), reason: fields.reason ?? '',
    amount_usd: null, decided_by: null, decided_at: null, via: null, note: null, ...fields.doc,
  };
  delete doc.by;
  saveDoc(root, 'approval', join(approvalsDir(root), `${id}.yaml`), doc);
  return doc;
}

function pendingFor(root, kind, match) {
  return listRequests(root).find((r) => r.kind === kind && r.state === 'pending' && match(r.subject));
}

export function requestBudget(root, { usd, reason, by }) {
  if (!(usd > 0)) throw new StudioError('--usd must be a positive amount', 2);
  if (!reason) throw new StudioError('--reason is required: say what the money is for', 2);
  return withLock(root, () => record(root, { by, reason, doc: { kind: 'budget', summary: `Add $${usd.toFixed(2)} to the production budget`, subject: { scope: 'production' }, amount_usd: round(usd) } }));
}

export function requestSpec(root, shotId, { maxAttempts, budgetUsd, reason, by, estimatePerTake }) {
  return withLock(root, () => {
    const shot = loadShot(root, shotId);
    const s = shot.doc.state.status;
    if (!['storyboarded', 'keyframes-ready', 'revision'].includes(s)) throw new StudioError(`${shotId}: status is '${s}'; request spec approval from storyboarded, keyframes-ready or revision`);
    for (const k of [...shot.doc.spec.keyframes, ...shot.doc.spec.references]) {
      if (!k.sha256) throw new StudioError(`${shotId}: ${k.path} has no sha256 (run \`scripts/studio spec sync ${shotId}\`)`);
      const abs = inside(root, k.path);
      if (!existsSync(abs)) throw new StudioError(`${shotId}: ${k.path} is missing`);
      if (sha256File(abs) !== k.sha256) throw new StudioError(`${shotId}: ${k.path} differs from its recorded sha256 (run \`scripts/studio spec sync ${shotId}\`)`);
    }
    if (pendingFor(root, 'spec', (x) => x.shot === shotId)) throw new StudioError(`${shotId}: a spec request is already pending`);
    const production = loadProduction(root);
    const limits = shot.doc.spec.limits;
    const subject = {
      shot: shotId, spec_version: shot.doc.spec_version, spec_sha256: specHash(shot.doc),
      max_attempts: maxAttempts ?? limits.max_attempts ?? production.defaults.max_attempts,
      budget_usd: round(budgetUsd ?? limits.budget_usd),
      capability: shot.doc.spec.strategy.capability, model: shot.doc.spec.strategy.model ?? null,
      estimate_per_take_usd: estimatePerTake ?? null,
      spec: shot.doc.spec,
    };
    const doc = record(root, { by, reason, doc: { kind: 'spec', summary: `Generate ${shotId} "${shot.doc.spec.title}" (spec v${shot.doc.spec_version}): up to ${subject.max_attempts} take(s), at most $${subject.budget_usd.toFixed(2)}`, subject, amount_usd: subject.budget_usd } });
    transition(shot, 'awaiting-approval', by, `${doc.id}`);
    saveShot(root, shot);
    return doc;
  });
}

export function latestReview(root, shotId, takeId) {
  const dir = join(shotDir(root, shotId), 'reviews');
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => new RegExp(`^${takeId}-r(\\d+)\\.yaml$`).test(f)).sort((a, b) => Number(/-r(\d+)/.exec(a)[1]) - Number(/-r(\d+)/.exec(b)[1]));
  if (!files.length) return null;
  const file = join(dir, files.at(-1));
  return { file, doc: loadDoc(root, 'review', file) };
}

export function requestTake(root, shotId, takeId, { reason, by }) {
  return withLock(root, () => {
    const shot = loadShot(root, shotId);
    const dir = join(shot.dir, 'takes', takeId);
    if (!existsSync(join(dir, 'take.yaml'))) throw new StudioError(`no take ${shotId}/${takeId}`);
    const take = loadTake(root, dir);
    if (take.status !== 'completed') throw new StudioError(`${shotId}/${takeId} is '${take.status}'; only completed takes can be approved`);
    if (take.spec_version !== shot.doc.spec_version) throw new StudioError(`${shotId}/${takeId} was generated for spec v${take.spec_version}; the shot is at v${shot.doc.spec_version}`);
    for (const o of take.outputs) {
      const abs = inside(root, o.path);
      if (existsSync(abs) && sha256File(abs) !== o.sha256) throw new StudioError(`${o.path} changed after generation (sha256 mismatch): takes are immutable`);
    }
    const review = latestReview(root, shotId, takeId);
    if (!review) throw new StudioError(`${shotId}/${takeId} has no continuity review yet; the continuity supervisor reviews it first`);
    const rv = review.doc;
    if (rv.recommendation === 'pending') throw new StudioError(`${rel(root, review.file)} is not finished (recommendation: pending)`);
    if (rv.spec_version !== take.spec_version || JSON.stringify(rv.media.map((m) => m.sha256)) !== JSON.stringify(take.outputs.map((o) => o.sha256))) {
      throw new StudioError(`${rel(root, review.file)} does not cover this take's media and spec version`);
    }
    if (pendingFor(root, 'take', (x) => x.shot === shotId)) throw new StudioError(`${shotId}: a take request is already pending`);
    const subject = {
      shot: shotId, take: takeId, spec_version: take.spec_version, spec_sha256: take.spec_sha256,
      media: take.outputs.map((o) => ({ path: o.path, sha256: o.sha256 })), review: rel(root, review.file), recommendation: rv.recommendation,
      blocking_findings: rv.findings.filter((f) => f.severity === 'blocking').length,
    };
    return record(root, { by, reason, doc: { kind: 'take', summary: `Approve ${shotId} take ${takeId} (continuity: ${rv.recommendation}, confidence ${rv.confidence})`, subject } });
  });
}

export function requestAsset(root, assetId, version, { reason, by }) {
  return withLock(root, () => {
    const cat = loadCatalog(root);
    const a = cat.doc.assets[assetId];
    if (!a) throw new StudioError(`unknown asset '${assetId}'`);
    const v = a.versions.find((x) => x.version === version);
    if (!v) throw new StudioError(`${assetId} has no version ${version}`);
    if (v.status === 'canonical') throw new StudioError(`${assetId} v${version} is already canonical`);
    for (const f of v.files) {
      const abs = inside(root, f.path);
      if (!existsSync(abs) || sha256File(abs) !== f.sha256) throw new StudioError(`${f.path} is missing or differs from the catalog`);
    }
    if (pendingFor(root, 'asset', (x) => x.asset === assetId)) throw new StudioError(`${assetId}: an asset request is already pending`);
    const subject = { asset: assetId, version, type: a.type, files: v.files.map((f) => ({ path: f.path, sha256: f.sha256 })) };
    return record(root, { by, reason, doc: { kind: 'asset', summary: `Make ${a.type} '${a.name}' (${assetId}) v${version} canonical`, subject } });
  });
}

export function requestTimeline(root, name, { reason, by, resolved }) {
  return withLock(root, () => {
    const file = prod(root, 'edits', `${name}.yaml`);
    if (!existsSync(file)) throw new StudioError(`no timeline production/edits/${name}.yaml`);
    if (pendingFor(root, 'timeline', (x) => x.timeline === name)) throw new StudioError(`timeline ${name}: a request is already pending`);
    const subject = { timeline: name, sha256: sha256File(file), clips: resolved };
    return record(root, { by, reason, doc: { kind: 'timeline', summary: `Lock the cut '${name}' for final export (${resolved.length} clip(s))`, subject } });
  });
}

// requestConfig: agents never edit production.yaml or providers.yaml (limits, providers,
// prices, approval settings). They write a proposed file and ask; approval installs it.
export const CONFIG_FILES = { production: 'production.yaml', providers: 'providers.yaml' };

export function requestConfig(root, which, proposed, { reason, by }) {
  const target = CONFIG_FILES[which];
  if (!target) throw new StudioError(`config must be one of ${Object.keys(CONFIG_FILES).join(', ')}`, 2);
  if (!reason) throw new StudioError('--reason is required: say what changes and why', 2);
  return withLock(root, () => {
    const abs = inside(root, proposed);
    if (!existsSync(abs)) throw new StudioError(`no such file: ${proposed}`);
    const doc = readYamlFile(abs);
    const problems = checkDoc(root, which, doc);
    if (problems.length) throw new StudioError(`${proposed} is not a valid ${target}:\n  ${problems.join('\n  ')}`);
    if (pendingFor(root, 'config', (x) => x.file === target)) throw new StudioError(`a ${target} change is already pending`);
    const subject = { file: target, proposed: rel(root, abs), proposed_sha256: sha256File(abs), current_sha256: sha256File(prod(root, target)), changes: diffKeys(readYamlFile(prod(root, target)), doc) };
    return record(root, { by, reason, doc: { kind: 'config', summary: `Change ${target}: ${subject.changes.slice(0, 6).join('; ') || 'formatting only'}${subject.changes.length > 6 ? '; …' : ''}`, subject } });
  });
}

function diffKeys(a, b, path = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => diffKeys(a[k], b[k], path ? `${path}.${k}` : k));
  }
  const show = (v) => (v === undefined ? '(absent)' : JSON.stringify(v).slice(0, 60));
  return [`${path}: ${show(a)} -> ${show(b)}`];
}

export function withdraw(root, id, { by, note }) {
  return withLock(root, () => {
    const { file, doc } = load(root, id);
    if (doc.state !== 'pending') throw new StudioError(`${id} is ${doc.state}`);
    doc.state = 'withdrawn';
    doc.decided_by = by;
    doc.decided_at = now();
    doc.note = note ?? null;
    saveDoc(root, 'approval', file, doc);
    if (doc.kind === 'spec') {
      const shot = loadShot(root, doc.subject.shot);
      if (shot.doc.state.status === 'awaiting-approval') {
        transition(shot, 'revision', by, `${id} withdrawn`);
        shot.doc.state.revision_note = note ?? `${id} withdrawn`;
        saveShot(root, shot);
      }
    }
    return `${id} withdrawn`;
  });
}

function load(root, id) {
  if (!/^R-\d{4}$/.test(id)) throw new StudioError(`'${id}' is not a request id (R-NNNN)`, 2);
  const file = join(approvalsDir(root), `${id}.yaml`);
  if (!existsSync(file)) throw new StudioError(`no request ${id}`);
  return { file, doc: loadDoc(root, 'approval', file) };
}

function confirm(root, doc, verb, { yes }) {
  const production = loadProduction(root);
  const lines = ['', `${doc.id} (${doc.kind}): ${doc.summary}`, `requested by ${doc.requested_by} at ${doc.requested_at}`];
  if (doc.reason) lines.push(`reason: ${doc.reason}`);
  if (doc.amount_usd !== null) lines.push(`amount: $${doc.amount_usd.toFixed(2)}`);
  lines.push(`subject: ${JSON.stringify({ ...doc.subject, spec: undefined }).slice(0, 600)}`, '');
  return ownerConfirm(root, { yes, allowFlag: production.approvals.allow_flag, lines, expected: `${verb} ${doc.id}` });
}

export function approve(root, id, { yes, note }) {
  const pre = load(root, id);
  if (pre.doc.state !== 'pending') throw new StudioError(`${id} is ${pre.doc.state}, not pending`);
  const via = confirm(root, pre.doc, 'approve', { yes });
  const by = whoami(root);
  return withLock(root, () => {
    const { file, doc } = load(root, id);
    if (doc.state !== 'pending') throw new StudioError(`${id} is ${doc.state}, not pending`);
    applyApproval(root, doc, by);
    doc.state = 'approved';
    doc.decided_by = by;
    doc.decided_at = now();
    doc.via = via;
    doc.note = note ?? null;
    saveDoc(root, 'approval', file, doc);
    return `${id} approved by ${by} (${via}): ${doc.summary}`;
  });
}

function applyApproval(root, doc, by) {
  const s = doc.subject;
  if (doc.kind === 'budget') {
    append(root, { type: 'grant', usd: doc.amount_usd, approval: doc.id, source: 'approval', by, note: doc.summary });
  } else if (doc.kind === 'spec') {
    const shot = loadShot(root, s.shot);
    if (shot.doc.spec_version !== s.spec_version || specHash(shot.doc) !== s.spec_sha256) {
      throw new StudioError(`${s.shot} changed after ${doc.id} was requested; deny it and have the director request again`);
    }
    shot.doc.state.spec_approval = doc.id;
    transition(shot, 'generating', by, `${doc.id} approved`);
    saveShot(root, shot);
  } else if (doc.kind === 'take') {
    const shot = loadShot(root, s.shot);
    const dir = join(shot.dir, 'takes', s.take);
    const take = loadTake(root, dir);
    if (take.spec_version !== shot.doc.spec_version) throw new StudioError(`${s.shot} moved to spec v${shot.doc.spec_version}; this take no longer matches`);
    for (const m of s.media) {
      const abs = inside(root, m.path);
      if (existsSync(abs) && sha256File(abs) !== m.sha256) throw new StudioError(`${m.path} changed after the request`);
    }
    take.status = 'approved';
    take.decision = { state: 'approved', by, at: now(), reason: null, approval: doc.id };
    saveTake(root, dir, take);
    shot.doc.state.approved_take = s.take;
    transition(shot, 'approved', by, `${doc.id}: take ${s.take}`);
    saveShot(root, shot);
  } else if (doc.kind === 'asset') {
    const cat = loadCatalog(root);
    const a = cat.doc.assets[s.asset];
    for (const v of a.versions) if (v.status === 'canonical') v.status = 'superseded';
    const v = a.versions.find((x) => x.version === s.version);
    v.status = 'canonical';
    v.approval = doc.id;
    a.canonical = s.version;
    saveCatalog(root, cat);
  } else if (doc.kind === 'config') {
    const live = prod(root, s.file);
    const proposed = inside(root, s.proposed);
    if (sha256File(live) !== s.current_sha256) throw new StudioError(`${s.file} changed after ${doc.id} was requested; deny it and request again`);
    if (!existsSync(proposed) || sha256File(proposed) !== s.proposed_sha256) throw new StudioError(`${s.proposed} changed after ${doc.id} was requested`);
    writeAtomic(live, readFileSync(proposed));
  } else if (doc.kind === 'timeline') {
    const file = prod(root, 'edits', `${s.timeline}.yaml`);
    if (sha256File(file) !== s.sha256) throw new StudioError(`edits/${s.timeline}.yaml changed after ${doc.id} was requested`);
  }
}

export function deny(root, id, { yes, note }) {
  const pre = load(root, id);
  if (pre.doc.state !== 'pending') throw new StudioError(`${id} is ${pre.doc.state}, not pending`);
  if (!note) throw new StudioError('--note is required: say why, so the team can revise', 2);
  const via = confirm(root, pre.doc, 'deny', { yes });
  const by = whoami(root);
  return withLock(root, () => {
    const { file, doc } = load(root, id);
    doc.state = 'denied';
    doc.decided_by = by;
    doc.decided_at = now();
    doc.via = via;
    doc.note = note;
    saveDoc(root, 'approval', file, doc);
    if (doc.kind === 'spec') {
      const shot = loadShot(root, doc.subject.shot);
      if (shot.doc.state.status === 'awaiting-approval') {
        transition(shot, 'revision', by, `${id} denied: ${note}`);
        shot.doc.state.revision_note = note;
        saveShot(root, shot);
      }
    } else if (doc.kind === 'take') {
      const dir = join(shotDir(root, doc.subject.shot), 'takes', doc.subject.take);
      const take = loadTake(root, dir);
      if (take.status === 'completed') {
        take.status = 'rejected';
        take.decision = { state: 'rejected', by, at: now(), reason: note, approval: id };
        saveTake(root, dir, take);
      }
    }
    return `${id} denied by ${by}: ${note}`;
  });
}

// rejectTake: any agent may reject a finished take (it stays on disk; nothing is deleted).
export function rejectTake(root, dir, { by, reason }) {
  if (!reason) throw new StudioError('--reason is required', 2);
  return withLock(root, () => {
    const take = loadTake(root, dir);
    if (take.status !== 'completed') throw new StudioError(`${rel(root, dir)} is '${take.status}'; only completed takes can be rejected`);
    take.status = 'rejected';
    take.decision = { state: 'rejected', by, at: now(), reason, approval: null };
    saveTake(root, dir, take);
    return `rejected  ${rel(root, dir)}: ${reason}`;
  });
}
