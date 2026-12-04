// Asset catalog and spec attachments. Files are copied into versioned locations and never
// overwritten: a new design is a new version, a new keyframe is a new file.

import { existsSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import {
  StudioError, now, prod, rel, inside, loadDoc, saveDoc, loadShot, saveShot, sha256File, copyNew, withLock,
  resolveTake, loadTake, specHash, listRequests,
} from './project.mjs';
import { transition } from './jobs.mjs';

const TYPE_DIR = { character: 'characters', environment: 'environments', prop: 'props', style: 'style-references' };

export function loadCatalog(root) {
  const file = prod(root, 'assets', 'catalog.yaml');
  return { file, doc: loadDoc(root, 'catalog', file) };
}

export function saveCatalog(root, cat) {
  saveDoc(root, 'catalog', cat.file, cat.doc);
}

export function addAsset(root, id, { type, name, description }) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) throw new StudioError(`asset id '${id}' must be lowercase kebab-case`, 2);
  if (!TYPE_DIR[type]) throw new StudioError(`--type must be one of ${Object.keys(TYPE_DIR).join(', ')}`, 2);
  return withLock(root, () => {
    const cat = loadCatalog(root);
    if (cat.doc.assets[id]) throw new StudioError(`asset '${id}' already exists`);
    cat.doc.assets[id] = { type, name: name || id, description: description ?? '', canonical: null, versions: [] };
    saveCatalog(root, cat);
    return `asset ${id} (${type}) added: ${rel(root, prod(root, 'assets', TYPE_DIR[type], id))}/`;
  });
}

// sourceFile: "--file PATH[:role]" or "--from-take REF[:output]" into { abs, role, from_take }.
function resolveSource(root, { file, fromTake, output = 1 }) {
  if (file) {
    const abs = inside(root, file);
    if (!existsSync(abs)) throw new StudioError(`no such file: ${file}`);
    return { abs, from_take: null };
  }
  const dir = resolveTake(root, fromTake);
  const take = loadTake(root, dir);
  if (!['completed', 'approved'].includes(take.status)) throw new StudioError(`${fromTake} is '${take.status}'; only finished takes can be used`);
  const o = take.outputs[output - 1];
  if (!o) throw new StudioError(`${fromTake} has no output ${output}`);
  const abs = inside(root, o.path);
  if (!existsSync(abs)) throw new StudioError(`${o.path} is not on this machine`);
  if (sha256File(abs) !== o.sha256) throw new StudioError(`${o.path} differs from its take record`);
  return { abs, from_take: rel(root, dir) };
}

// addVersion: copy design files into assets/<type>/<id>/vNNN/ as a new draft version.
export function addVersion(root, id, sources, { notes }) {
  if (!sources.length) throw new StudioError('give at least one --file PATH:ROLE or --from-take REF:ROLE', 2);
  return withLock(root, () => {
    const cat = loadCatalog(root);
    const a = cat.doc.assets[id];
    if (!a) throw new StudioError(`unknown asset '${id}' (add it with \`scripts/studio asset add\`)`);
    const version = (a.versions.at(-1)?.version ?? 0) + 1;
    const dir = prod(root, 'assets', TYPE_DIR[a.type], id, `v${String(version).padStart(3, '0')}`);
    if (existsSync(dir)) throw new StudioError(`${rel(root, dir)} already exists`);
    const files = [];
    const names = new Set();
    for (const s of sources) {
      const src = resolveSource(root, s);
      let name = `${s.role}${extname(src.abs).toLowerCase()}`;
      for (let i = 2; names.has(name); i++) name = `${s.role}-${i}${extname(src.abs).toLowerCase()}`;
      names.add(name);
      const dest = join(dir, name);
      copyNew(src.abs, dest);
      files.push({ path: rel(root, dest), role: s.role, sha256: sha256File(dest), from_take: src.from_take });
    }
    a.versions.push({ version, status: 'candidate', created_at: now(), files, notes: notes ?? '', approval: null });
    saveCatalog(root, cat);
    return `${id} v${version}: ${files.map((f) => f.path).join(', ')} (candidate; request canonical status with \`scripts/studio request asset ${id} ${version}\`)`;
  });
}

function specLocked(root, shot) {
  const id = shot.doc.state.spec_approval;
  if (!id) return false;
  const r = listRequests(root).find((x) => x.id === id);
  return !!r && r.state === 'approved' && r.subject.spec_version === shot.doc.spec_version;
}

function pendingSpec(root, shotId) {
  return listRequests(root).some((r) => r.kind === 'spec' && r.state === 'pending' && r.subject.shot === shotId);
}

function editable(root, shot) {
  if (specLocked(root, shot)) throw new StudioError(`${shot.doc.id}: spec v${shot.doc.spec_version} is approved; run \`scripts/studio spec bump ${shot.doc.id} --note "..."\` before changing it`);
  if (pendingSpec(root, shot.doc.id)) throw new StudioError(`${shot.doc.id}: a spec request is pending; withdraw it before changing the spec`);
}

// attach: copy a keyframe or reference into the shot and record it in the spec.
export function attach(root, shotId, kind, role, source, { at, note }) {
  const frameRoles = ['first_frame', 'last_frame', 'intermediate_frame'];
  if (kind === 'keyframe' && !frameRoles.includes(role)) throw new StudioError(`keyframe role must be one of ${frameRoles.join(', ')}`, 2);
  if (kind === 'reference' && frameRoles.includes(role)) throw new StudioError('use `scripts/studio keyframe` for frame roles', 2);
  return withLock(root, () => {
    const shot = loadShot(root, shotId);
    editable(root, shot);
    const src = resolveSource(root, source);
    const sub = kind === 'keyframe' ? 'keyframes' : role === 'motion_reference' ? 'motion' : 'references';
    const v = shot.doc.spec_version;
    let n = 1;
    let dest;
    do {
      dest = join(shot.dir, sub, `${role.replace(/_/g, '-')}-v${v}${n > 1 ? `-${n}` : ''}${extname(src.abs).toLowerCase()}`);
      n++;
    } while (existsSync(dest));
    copyNew(src.abs, dest);
    const entry = { role, path: rel(root, dest), sha256: sha256File(dest) };
    if (at !== undefined) entry.at_s = at;
    if (note) entry.note = note;
    const list = kind === 'keyframe' ? shot.doc.spec.keyframes : shot.doc.spec.references;
    if (kind === 'keyframe' && role !== 'intermediate_frame') {
      const i = list.findIndex((k) => k.role === role);
      if (i >= 0) list.splice(i, 1);
    }
    list.push(entry);
    saveShot(root, shot);
    return `${shotId}: ${role} = ${entry.path}${src.from_take ? ` (from ${src.from_take})` : ''}`;
  });
}

// specSync: record sha256 for keyframes and references whose files exist.
export function specSync(root, shotId) {
  return withLock(root, () => {
    const shot = loadShot(root, shotId);
    const changes = [];
    const missing = [];
    for (const k of [...shot.doc.spec.keyframes, ...shot.doc.spec.references]) {
      const abs = inside(root, k.path);
      if (!existsSync(abs)) {
        missing.push(k.path);
        continue;
      }
      const h = sha256File(abs);
      if (h !== k.sha256) {
        changes.push(k.path);
        k.sha256 = h;
      }
    }
    if (changes.length) {
      editable(root, shot);
      saveShot(root, shot);
    }
    return [
      ...changes.map((c) => `hashed    ${c}`),
      ...missing.map((m) => `missing   ${m}`),
      `${shotId}: spec sha256 ${specHash(shot.doc).slice(0, 12)}${changes.length ? '' : ' (unchanged)'}`,
    ];
  });
}

// specBump: start a new spec version (the approved one stays on record in its request).
export function specBump(root, shotId, { by, note }) {
  if (!note) throw new StudioError('--note is required: what will change and why', 2);
  return withLock(root, () => {
    const shot = loadShot(root, shotId);
    if (pendingSpec(root, shotId)) throw new StudioError(`${shotId}: a spec request is pending; withdraw it first`);
    shot.doc.spec_version += 1;
    shot.doc.state.spec_approval = null;
    shot.doc.state.revision_note = note;
    if (shot.doc.state.status === 'approved' || shot.doc.state.status === 'edited') shot.doc.state.approved_take = null;
    if (!['planned', 'storyboarded', 'keyframes-ready', 'revision'].includes(shot.doc.state.status)) transition(shot, 'revision', by, `spec v${shot.doc.spec_version}: ${note}`);
    saveShot(root, shot);
    return `${shotId}: now at spec v${shot.doc.spec_version} (status ${shot.doc.state.status}); edit the spec, then \`scripts/studio request spec ${shotId}\``;
  });
}

// promote: copy one output of a finished take to a new production path (never overwriting).
export function promote(root, takeSpec, to, { output = 1 } = {}) {
  const src = resolveSource(root, { fromTake: takeSpec, output });
  const dest = inside(root, to);
  if (extname(dest).toLowerCase() !== extname(src.abs).toLowerCase()) throw new StudioError(`--to must keep the extension ${extname(src.abs)}`);
  copyNew(src.abs, dest);
  return `copied ${basename(src.abs)} from ${src.from_take} to ${rel(root, dest)}`;
}

export { TYPE_DIR };
