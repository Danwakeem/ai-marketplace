// Production workspace: locating it, reading and writing manifests, ids, hashes, locks.
// Everything the tooling knows lives in production/; nothing depends on a session.

import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync,
  unlinkSync, writeFileSync, writeSync, copyFileSync, constants,
} from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { dumpYaml, parseYaml } from './yaml.mjs';
import { validate } from './schema.mjs';

export class StudioError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

export const SCHEMA_VERSIONS = {
  production: 1, providers: 1, catalog: 1, scene: 1, shot: 1, take: 1, review: 1, approval: 1, timeline: 1, 'ledger-entry': 1,
};

export const SHOT_STATUSES = [
  'planned', 'storyboarded', 'keyframes-ready', 'awaiting-approval', 'generating', 'in-review', 'approved', 'edited',
  'revision', 'blocked',
];

export const ID = {
  scene: /^sc\d{2,3}$/,
  shot: /^(sc\d{2,3})-(sh\d{3}[a-z]?)$/,
  asset: /^[a-z0-9]+(-[a-z0-9]+)*$/,
  request: /^R-\d{4}$/,
  take: /^[tia]\d{3}$/,
};

// now: ISO timestamp; STUDIO_NOW pins it (tests, reproducible records).
export function now() {
  return process.env.STUDIO_NOW || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// findRoot: the directory that holds production/production.yaml (searching upwards).
export function findRoot(start = process.cwd()) {
  let d = resolve(start);
  for (;;) {
    if (existsSync(join(d, 'production', 'production.yaml'))) return d;
    const up = dirname(d);
    if (up === d) throw new StudioError('no production/production.yaml here or in a parent directory (run the animation-studio-setup scaffold first)', 2);
    d = up;
  }
}

export function prod(root, ...parts) {
  return join(root, 'production', ...parts);
}

// rel: a production-relative path with forward slashes ("scenes/sc01/...").
export function rel(root, abs) {
  return relative(join(root, 'production'), abs).split(sep).join('/');
}

// inside: resolve a production-relative path, refusing anything that escapes production/.
export function inside(root, p) {
  if (typeof p !== 'string' || !p || isAbsolute(p) || p.includes('\0')) throw new StudioError(`not a production-relative path: ${JSON.stringify(p)}`);
  const abs = resolve(join(root, 'production'), p);
  const r = relative(join(root, 'production'), abs);
  if (r.startsWith('..') || isAbsolute(r)) throw new StudioError(`path escapes production/: ${p}`);
  return abs;
}

// --- hashing ---------------------------------------------------------------

export function sha256File(path) {
  const h = createHash('sha256');
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return h.digest('hex');
}

// hashCached: sha256 reused while a file's size and modification time are unchanged
// (.studio-cache/hashes.json), so status and check stay fast on large media. `media verify`
// always hashes in full.
let hashCache = null;
let hashCacheDirty = false;
export function hashCached(root, abs) {
  const file = join(root, '.studio-cache', 'hashes.json');
  if (!hashCache) {
    try {
      hashCache = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      hashCache = {};
    }
    process.once('exit', () => {
      if (hashCacheDirty) {
        try {
          writeAtomic(file, JSON.stringify(hashCache));
        } catch {
          /* best effort */
        }
      }
    });
  }
  const st = statSync(abs);
  const key = relative(root, abs);
  const c = hashCache[key];
  if (c && c.size === st.size && c.mtimeMs === st.mtimeMs) return c.sha256;
  const h = sha256File(abs);
  hashCache[key] = { size: st.size, mtimeMs: st.mtimeMs, sha256: h };
  hashCacheDirty = true;
  return h;
}

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

// canonical: JSON with sorted keys, so a hash does not depend on key order or formatting.
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

export function hashValue(v) {
  return sha256(canonical(v));
}

// --- files -----------------------------------------------------------------

export function writeAtomic(path, content, mode) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`;
  writeFileSync(tmp, content, mode ? { mode } : undefined);
  renameSync(tmp, path);
}

// copyNew: copy a file to a destination that must not exist yet (approved and canonical
// media is never overwritten).
export function copyNew(src, dest) {
  if (existsSync(dest)) throw new StudioError(`refusing to overwrite ${dest}`);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest, constants.COPYFILE_EXCL);
}

export function readYamlFile(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new StudioError(`cannot read ${path}: ${e.message}`);
  }
  try {
    return parseYaml(text);
  } catch (e) {
    throw new StudioError(`${path}: ${e.message}`);
  }
}

const HEADER = {
  take: 'Written by scripts/studio. Do not edit by hand: takes are immutable records.',
  approval: 'Written by scripts/studio (request, approve, deny). Do not edit by hand.',
  review: 'Continuity review. Created by `scripts/studio review init`; the reviewer fills in the verdicts.',
};

export function writeYamlFile(path, doc, kind) {
  writeAtomic(path, dumpYaml(doc, HEADER[kind] ?? ''));
}

// --- schemas ---------------------------------------------------------------

const schemaCache = new Map();

export function loadSchema(root, name) {
  const key = `${root}:${name}`;
  if (schemaCache.has(key)) return schemaCache.get(key);
  const file = prod(root, 'schemas', `${name}.schema.json`);
  if (!existsSync(file)) throw new StudioError(`missing schema ${rel(root, file)} (run the scaffold with --update)`);
  const s = JSON.parse(readFileSync(file, 'utf8'));
  const want = `animation-studio/${name}@${SCHEMA_VERSIONS[name]}`;
  if (s.$id !== want) throw new StudioError(`${rel(root, file)}: $id is ${s.$id}, this tooling needs ${want} (update the tooling and schemas together)`);
  schemaCache.set(key, s);
  return s;
}

// checkDoc: schema problems for a manifest of the given kind (empty when valid).
export function checkDoc(root, kind, doc) {
  const want = `animation-studio/${kind}@${SCHEMA_VERSIONS[kind]}`;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['(root): must be a mapping'];
  if (doc.schema !== want) return [`schema: is ${JSON.stringify(doc.schema)}, expected ${want}`];
  return validate(loadSchema(root, kind), doc);
}

// loadDoc: read and validate; throws with every problem listed.
export function loadDoc(root, kind, path) {
  const doc = readYamlFile(path);
  const problems = checkDoc(root, kind, doc);
  if (problems.length) throw new StudioError(`${rel(root, path)}:\n  ${problems.join('\n  ')}`);
  return doc;
}

export function saveDoc(root, kind, path, doc) {
  const problems = checkDoc(root, kind, doc);
  if (problems.length) throw new StudioError(`refusing to write an invalid ${kind} manifest ${rel(root, path)}:\n  ${problems.join('\n  ')}`);
  writeYamlFile(path, doc, kind);
}

// --- production entities ---------------------------------------------------

export function loadProduction(root) {
  return loadDoc(root, 'production', prod(root, 'production.yaml'));
}

export function parseShotId(id) {
  const m = ID.shot.exec(String(id));
  if (!m) throw new StudioError(`'${id}' is not a shot id (expected e.g. sc01-sh010)`, 2);
  return { scene: m[1], shot: m[2] };
}

export function shotDir(root, id) {
  const { scene, shot } = parseShotId(id);
  return prod(root, 'scenes', scene, 'shots', shot);
}

export function loadShot(root, id) {
  const dir = shotDir(root, id);
  const file = join(dir, 'shot.yaml');
  if (!existsSync(file)) throw new StudioError(`no such shot: ${id} (${rel(root, file)})`, 2);
  const doc = loadDoc(root, 'shot', file);
  if (doc.id !== id) throw new StudioError(`${rel(root, file)}: id is ${doc.id}, expected ${id}`);
  return { doc, dir, file };
}

export function saveShot(root, shot) {
  saveDoc(root, 'shot', shot.file, shot.doc);
}

export function listShots(root) {
  const scenes = prod(root, 'scenes');
  if (!existsSync(scenes)) return [];
  const out = [];
  for (const sc of readdirSync(scenes).sort()) {
    if (!ID.scene.test(sc)) continue;
    const sd = join(scenes, sc, 'shots');
    if (!existsSync(sd)) continue;
    for (const sh of readdirSync(sd).sort()) {
      if (existsSync(join(sd, sh, 'shot.yaml'))) out.push(`${sc}-${sh}`);
    }
  }
  return out;
}

export function specHash(shotDoc) {
  return hashValue(shotDoc.spec);
}

// --- takes -----------------------------------------------------------------

// A take is one generation job: takes/<id>/take.yaml under a shot (video) or under any
// other target directory (images and audio for assets, keyframes, references, audio).
export function takeRef(root, takeDir) {
  return rel(root, takeDir);
}

export function takeDirOf(root, ref) {
  const abs = inside(root, ref);
  if (!/\/takes\/[tia]\d{3}$/.test(ref)) throw new StudioError(`'${ref}' is not a take reference (…/takes/t001)`, 2);
  return abs;
}

// resolveTake: "sc01-sh010/t003", "sc01-sh010:t003" or a production-relative take path.
export function resolveTake(root, spec) {
  const m = /^(sc\d{2,3}-sh\d{3}[a-z]?)[/:]([tia]\d{3})$/.exec(spec);
  if (m) return join(shotDir(root, m[1]), 'takes', m[2]);
  return takeDirOf(root, spec);
}

export function loadTake(root, dir) {
  return loadDoc(root, 'take', join(dir, 'take.yaml'));
}

export function saveTake(root, dir, doc) {
  doc.updated_at = now();
  saveDoc(root, 'take', join(dir, 'take.yaml'), doc);
}

// listTakes: every take directory in the production (sorted).
export function listTakes(root) {
  const out = [];
  const walk = (d) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const p = join(d, e.name);
      if (basename(d) === 'takes' && ID.take.test(e.name) && existsSync(join(p, 'take.yaml'))) out.push(p);
      else walk(p);
    }
  };
  walk(prod(root));
  return out;
}

export function nextTakeId(dir, letter) {
  const takes = join(dir, 'takes');
  let max = 0;
  if (existsSync(takes)) {
    for (const t of readdirSync(takes)) {
      const m = /^[tia](\d{3})$/.exec(t);
      if (m) max = Math.max(max, Number(m[1]));
    }
  }
  if (max >= 999) throw new StudioError(`${dir}: no take numbers left`);
  return `${letter}${String(max + 1).padStart(3, '0')}`;
}

// --- requests (approvals) --------------------------------------------------

export function approvalsDir(root) {
  return prod(root, 'approvals');
}

export function listRequests(root) {
  const d = approvalsDir(root);
  if (!existsSync(d)) return [];
  return readdirSync(d).filter((f) => /^R-\d{4}\.yaml$/.test(f)).sort().map((f) => loadDoc(root, 'approval', join(d, f)));
}

// --- locking ---------------------------------------------------------------

// One writer at a time for budget, take allocation and approvals. The lock file holds
// host, pid and time. A lock from a dead process on this host is stale; a lock from
// another host is stale after 10 minutes.
function lockFile(root) {
  const dir = prod(root, 'ledger');
  mkdirSync(dir, { recursive: true });
  return join(dir, '.lock');
}

function acquire(root) {
  const file = lockFile(root);
  for (let attempt = 0; ; attempt++) {
    try {
      const fd = openSync(file, 'wx');
      writeSync(fd, `${hostname()} ${process.pid} ${Date.now()}`);
      closeSync(fd);
      return file;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let stale = false;
      try {
        const [host, pid, t] = readFileSync(file, 'utf8').split(' ');
        if (host === hostname()) {
          try {
            process.kill(Number(pid), 0);
          } catch (err) {
            stale = err.code === 'ESRCH';
          }
        } else stale = Date.now() - Number(t) > 10 * 60 * 1000;
      } catch {
        stale = true; // unreadable or vanished: try again
      }
      if (stale) {
        try {
          unlinkSync(file);
        } catch {
          /* raced with another process */
        }
        continue;
      }
      if (attempt > 100) throw new StudioError(`the production is locked by another studio command (${file}); retry when it finishes`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

function release(file) {
  try {
    unlinkSync(file);
  } catch {
    /* already gone */
  }
}

export function withLock(root, fn) {
  const f = acquire(root);
  try {
    return fn();
  } finally {
    release(f);
  }
}

export async function withLockAsync(root, fn) {
  const f = acquire(root);
  try {
    return await fn();
  } finally {
    release(f);
  }
}

// --- identity --------------------------------------------------------------

export function whoami(root) {
  try {
    const n = execFileSync('git', ['config', 'user.name'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (n) return n;
  } catch {
    /* not configured */
  }
  return process.env.USER || process.env.USERNAME || 'unknown';
}

// --- owner confirmation ------------------------------------------------------

// ownerConfirm: owner-only operations confirm on the controlling terminal (typing the
// expected phrase), or take --yes only when production.yaml sets approvals.allow_flag.
// Agent shells have no controlling terminal; agent permission rules also deny these commands.
export function ownerConfirm(root, { yes, allowFlag, lines, expected }) {
  let fd = -1;
  if (!yes) {
    try {
      fd = openSync('/dev/tty', 'r+');
    } catch {
      fd = -1;
    }
  }
  if (fd >= 0) {
    writeSync(fd, `${lines.join('\n')}\nType '${expected}' to confirm: `);
    const buf = Buffer.alloc(256);
    const n = readSync(fd, buf, 0, buf.length, null);
    closeSync(fd);
    if (buf.subarray(0, n).toString('utf8').trim() !== expected) throw new StudioError('not confirmed; nothing changed');
    return 'terminal';
  }
  if (!yes) throw new StudioError('no terminal to confirm on: the owner runs this in their own terminal (or passes --yes where approvals.allow_flag allows it)', 2);
  if (!allowFlag) throw new StudioError('approvals.allow_flag is false in production.yaml: confirm in a terminal instead of --yes', 2);
  return 'flag';
}

// --- environment -----------------------------------------------------------

// credential: a provider key from the environment or the project's git-ignored .env.
// The value is never written to any record or log.
export function credential(root, name) {
  if (!name) return null;
  if (process.env[name]) return process.env[name];
  const envFile = join(root, '.env');
  if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, 'utf8').split('\n')) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && m[1] === name) return m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  return null;
}

export function fileSize(p) {
  return statSync(p).size;
}
