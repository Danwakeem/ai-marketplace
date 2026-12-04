// Budget ledger: production/ledger/ledger.jsonl, append-only, one JSON object per line.
//
//   grant    an approved budget request adds money (production-wide)
//   reserve  an estimate is held against the budget before a job is submitted
//   charge   the job finished: its cost (provider-reported, estimated or unknown) replaces the reservation
//   release  the reservation is dropped with no charge (nothing was submitted)
//   adjust   a human corrects a take's charge (for example from the provider's invoice)
//
// Remaining = granted - open reservations - charges. Unknown costs are charged at their
// estimate (never zero) and listed separately, so they are visible and never silently free.

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { prod, now, StudioError, loadSchema } from './project.mjs';
import { validate } from './schema.mjs';

export function ledgerPath(root) {
  return prod(root, 'ledger', 'ledger.jsonl');
}

export function readLedger(root) {
  const p = ledgerPath(root);
  if (!existsSync(p)) return [];
  const out = [];
  readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let e;
    try {
      e = JSON.parse(line);
    } catch (err) {
      throw new StudioError(`production/ledger/ledger.jsonl line ${i + 1}: ${err.message}`);
    }
    out.push(e);
  });
  return out;
}

export function checkLedger(root) {
  const schema = loadSchema(root, 'ledger-entry');
  const problems = [];
  let seq = 0;
  for (const e of readLedger(root)) {
    for (const p of validate(schema, e)) problems.push(`ledger seq ${e.seq ?? '?'}: ${p}`);
    if (e.seq !== seq + 1) problems.push(`ledger seq ${e.seq}: expected ${seq + 1} (entries must not be removed or reordered)`);
    seq = e.seq;
  }
  return problems;
}

// append: callers hold the production lock (project.withLock).
export function append(root, entry) {
  const entries = readLedger(root);
  const e = { seq: (entries.at(-1)?.seq ?? 0) + 1, at: now(), take: null, shot: null, approval: null, note: null, ...entry };
  e.usd = round(e.usd);
  const problems = validate(loadSchema(root, 'ledger-entry'), e);
  if (problems.length) throw new StudioError(`refusing to append an invalid ledger entry: ${problems.join('; ')}`);
  appendFileSync(ledgerPath(root), JSON.stringify(e) + '\n');
  return e;
}

export function round(x) {
  return Math.round(x * 1e6) / 1e6;
}

// summarize: the budget position from the ledger alone.
export function summarize(root, entries = readLedger(root)) {
  const takes = new Map(); // take -> { shot, reserved, charged, source, open }
  let granted = 0;
  const grants = [];
  for (const e of entries) {
    if (e.type === 'grant') {
      granted += e.usd;
      grants.push(e);
      continue;
    }
    const t = takes.get(e.take) ?? { take: e.take, shot: e.shot, reserved: 0, charged: 0, source: null, open: false };
    if (e.type === 'reserve') {
      t.reserved = e.usd;
      t.open = true;
      t.reserveSource = e.source;
    } else if (e.type === 'charge') {
      t.charged = e.usd;
      t.source = e.source;
      t.open = false;
    } else if (e.type === 'release') {
      t.open = false;
    } else if (e.type === 'adjust') {
      t.charged = e.usd;
      t.source = 'adjusted';
      t.open = false;
    }
    takes.set(e.take, t);
  }
  let reserved = 0;
  let charged = 0;
  let unknown = 0;
  let unknownUsd = 0;
  const shots = new Map();
  for (const t of takes.values()) {
    const held = t.open ? t.reserved : t.charged;
    if (t.open) reserved += t.reserved;
    else charged += t.charged;
    if (!t.open && t.source === 'unknown') {
      unknown++;
      unknownUsd += t.charged;
    }
    if (t.shot) shots.set(t.shot, round((shots.get(t.shot) ?? 0) + held));
  }
  return {
    granted: round(granted),
    reserved: round(reserved),
    charged: round(charged),
    committed: round(reserved + charged),
    remaining: round(granted - reserved - charged),
    unknown,
    unknownUsd: round(unknownUsd),
    takes,
    shots,
    grants,
  };
}

// authorize: may a job with this estimate be reserved? Returns the reasons it may not.
export function refusals(root, { estimate, shot, shotCap }) {
  const s = summarize(root);
  const out = [];
  if (estimate > s.remaining + 1e-9) {
    out.push(`the estimate $${estimate.toFixed(2)} exceeds the remaining approved budget $${s.remaining.toFixed(2)} (granted $${s.granted.toFixed(2)}, committed $${s.committed.toFixed(2)}); request more budget with \`scripts/studio request budget\``);
  }
  if (shot && shotCap !== null && shotCap !== undefined) {
    const used = s.shots.get(shot) ?? 0;
    if (used + estimate > shotCap + 1e-9) {
      out.push(`${shot}: the estimate $${estimate.toFixed(2)} plus $${used.toFixed(2)} already committed exceeds the shot's approved limit $${shotCap.toFixed(2)}`);
    }
  }
  return out;
}
