// studio check: deterministic validation of the whole production.
//   schemas of every manifest; ids that match their directories; references between shots,
//   assets, takes, reviews, approvals and the ledger; immutability (recorded sha256 of every
//   present media file); lifecycle consistency; budget grants against approvals; timelines
//   that use only approved footage; and no credentials in production files.
// Missing media is a warning (it may live on another machine or in the media store);
// changed media is an error.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  prod, rel, inside, readYamlFile, checkDoc, listShots, shotDir, listTakes, specHash, hashCached, listRequests,
  ID, loadProduction, StudioError,
} from './project.mjs';
import { loadRegistry } from './providers.mjs';
import { checkLedger, readLedger, summarize } from './ledger.mjs';
import { latestReview } from './approvals.mjs';
import { TYPE_DIR } from './assets.mjs';

const SECRET = [
  [/\bsk-or-v1-[A-Za-z0-9]{20,}/, 'OpenRouter API key'],
  [/\bsk-(proj-|ant-)?[A-Za-z0-9_-]{24,}/, 'API key (sk-…)'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{24,}\b/, 'fal key'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'GitHub token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/\b(FAL_KEY|OPENROUTER_API_KEY|ELEVENLABS_API_KEY|COMFY_API_KEY)\s*[=:]\s*['"]?[A-Za-z0-9:_-]{16,}/, 'credential assignment'],
];

export function check(root) {
  const errors = [];
  const warnings = [];
  const E = (m) => errors.push(m);
  const W = (m) => warnings.push(m);
  const load = (kind, path) => {
    let doc;
    try {
      doc = readYamlFile(path);
    } catch (e) {
      E(e.message);
      return null;
    }
    const problems = checkDoc(root, kind, doc);
    for (const p of problems) E(`${rel(root, path)}: ${p}`);
    return problems.length ? null : doc;
  };
  const verify = (path, sha, what, strict) => {
    let abs;
    try {
      abs = inside(root, path);
    } catch (e) {
      E(`${what}: ${e.message}`);
      return;
    }
    if (!existsSync(abs)) {
      W(`${what}: ${path} is not on this machine`);
      return;
    }
    if (!sha) return;
    if (hashCached(root, abs) !== sha) (strict ? E : W)(`${what}: ${path} changed since it was recorded (sha256 mismatch)`);
  };

  // production and registry
  const production = load('production', prod(root, 'production.yaml'));
  try {
    loadRegistry(root);
  } catch (e) {
    E(e.message);
  }
  const requests = [];
  const reqDir = prod(root, 'approvals');
  if (existsSync(reqDir)) {
    for (const f of readdirSync(reqDir).sort()) {
      if (!f.endsWith('.yaml')) continue;
      const doc = load('approval', join(reqDir, f));
      if (!doc) continue;
      if (`${doc.id}.yaml` !== f) E(`approvals/${f}: id ${doc.id} does not match the file name`);
      const decided = doc.state !== 'pending';
      if (decided !== !!doc.decided_by || decided !== !!doc.decided_at) E(`approvals/${f}: decided_by/decided_at do not match state '${doc.state}'`);
      requests.push(doc);
    }
  }
  const req = (id) => requests.find((r) => r.id === id);

  // catalog
  const cat = load('catalog', prod(root, 'assets', 'catalog.yaml'));
  const assets = cat?.assets ?? {};
  for (const [id, a] of Object.entries(assets)) {
    const where = `assets/catalog.yaml: ${id}`;
    a.versions.forEach((v, i) => {
      if (v.version !== i + 1) E(`${where}: versions must be numbered 1, 2, 3… in order (found v${v.version} at position ${i + 1})`);
      const dir = `assets/${TYPE_DIR[a.type]}/${id}/v${String(v.version).padStart(3, '0')}/`;
      for (const f of v.files) {
        if (!f.path.startsWith(dir)) E(`${where} v${v.version}: ${f.path} must be inside ${dir}`);
        verify(f.path, f.sha256, `${where} v${v.version}`, true);
      }
      if (v.status === 'canonical') {
        const r = req(v.approval);
        if (!r || r.kind !== 'asset' || r.state !== 'approved' || r.subject.asset !== id || r.subject.version !== v.version) E(`${where} v${v.version}: canonical without an approved asset request`);
        else if (JSON.stringify(r.subject.files.map((x) => x.sha256)) !== JSON.stringify(v.files.map((x) => x.sha256))) E(`${where} v${v.version}: files differ from those ${r.id} approved`);
      }
    });
    const canon = a.versions.filter((v) => v.status === 'canonical');
    if (canon.length > 1) E(`${where}: more than one canonical version`);
    if ((canon[0]?.version ?? null) !== a.canonical) E(`${where}: canonical is ${a.canonical} but the canonical version is ${canon[0]?.version ?? 'none'}`);
  }

  // scenes and shots
  const shots = new Map();
  const scenesDir = prod(root, 'scenes');
  if (existsSync(scenesDir)) {
    for (const sc of readdirSync(scenesDir).sort()) {
      if (!statSync(join(scenesDir, sc)).isDirectory()) continue;
      if (!ID.scene.test(sc)) {
        E(`scenes/${sc}: scene directories are named sc01, sc02, …`);
        continue;
      }
      const scene = load('scene', join(scenesDir, sc, 'scene.yaml'));
      if (!scene) continue;
      if (scene.id !== sc) E(`scenes/${sc}/scene.yaml: id ${scene.id} does not match the directory`);
      const onDisk = existsSync(join(scenesDir, sc, 'shots')) ? readdirSync(join(scenesDir, sc, 'shots')).filter((d) => existsSync(join(scenesDir, sc, 'shots', d, 'shot.yaml'))) : [];
      for (const s of scene.shots) if (!onDisk.includes(s)) E(`scenes/${sc}/scene.yaml: shot ${s} has no shot.yaml`);
      for (const s of onDisk) if (!scene.shots.includes(s)) W(`scenes/${sc}: ${s} is not listed in scene.yaml shots`);
    }
  }
  for (const id of listShots(root)) {
    const file = join(shotDir(root, id), 'shot.yaml');
    const doc = load('shot', file);
    if (!doc) continue;
    const where = rel(root, file);
    if (doc.id !== id) E(`${where}: id ${doc.id} does not match the directory (${id})`);
    if (doc.scene !== id.split('-')[0]) E(`${where}: scene ${doc.scene} does not match the directory`);
    shots.set(id, doc);
    const sp = doc.spec;
    const st = doc.state.status;
    const late = ['awaiting-approval', 'generating', 'in-review', 'approved', 'edited'].includes(st);
    for (const ref of [...sp.characters, ...(sp.environment ? [sp.environment] : []), ...sp.props]) {
      const a = assets[ref.asset];
      if (!a) {
        E(`${where}: asset '${ref.asset}' is not in the catalog`);
        continue;
      }
      const v = a.versions.find((x) => x.version === ref.version);
      if (!v) E(`${where}: ${ref.asset} has no version ${ref.version}`);
      else if (late && !['canonical', 'superseded'].includes(v.status)) E(`${where}: ${ref.asset} v${ref.version} is ${v.status}; shots past keyframes use canonical assets`);
      else if (v.status === 'superseded' && !['approved', 'edited'].includes(st)) W(`${where}: ${ref.asset} v${ref.version} was superseded by v${a.canonical}`);
    }
    const approval = doc.state.spec_approval ? req(doc.state.spec_approval) : null;
    const locked = approval && approval.state === 'approved' && approval.kind === 'spec' && approval.subject.shot === id && approval.subject.spec_version === doc.spec_version;
    if (doc.state.spec_approval && !locked && ['generating', 'in-review', 'approved', 'edited'].includes(st)) E(`${where}: spec_approval ${doc.state.spec_approval} is not an approved spec request for v${doc.spec_version}`);
    if (locked && approval.subject.spec_sha256 !== specHash(doc)) E(`${where}: spec v${doc.spec_version} was approved by ${approval.id} and has changed since; restore it or run \`scripts/studio spec bump ${id}\``);
    for (const k of [...sp.keyframes, ...sp.references]) {
      if (!k.sha256) (late ? E : W)(`${where}: ${k.path} has no sha256 (\`scripts/studio spec sync ${id}\`)`);
      verify(k.path, k.sha256, where, !!locked);
    }
    if (['generating', 'in-review'].includes(st) && !locked) E(`${where}: status ${st} needs an approved spec for v${doc.spec_version}`);
    if (st === 'awaiting-approval' && !requests.some((r) => r.kind === 'spec' && r.state === 'pending' && r.subject.shot === id)) E(`${where}: awaiting-approval without a pending spec request`);
    if (st === 'blocked' && !doc.state.blocked_reason) E(`${where}: blocked without blocked_reason`);
    if (['approved', 'edited'].includes(st) && !doc.state.approved_take) E(`${where}: ${st} without approved_take`);
    if (doc.state.approved_take) {
      const tdir = join(shotDir(root, id), 'takes', doc.state.approved_take);
      const t = existsSync(join(tdir, 'take.yaml')) ? readYamlFile(join(tdir, 'take.yaml')) : null;
      if (!t) E(`${where}: approved_take ${doc.state.approved_take} does not exist`);
      else {
        if (t.status !== 'approved') E(`${where}: approved_take ${t.id} has status ${t.status}`);
        const r = req(t.decision?.approval);
        if (!r || r.kind !== 'take' || r.state !== 'approved' || r.subject.take !== t.id || r.subject.shot !== id) E(`${where}: approved_take ${t.id} has no approved take request`);
        if (t.spec_version !== doc.spec_version) E(`${where}: approved_take ${t.id} was generated for spec v${t.spec_version}, the shot is at v${doc.spec_version}`);
      }
    }
    if (/\bTODO\b/.test(JSON.stringify(sp)) && !['planned'].includes(st)) W(`${where}: the spec still contains TODO placeholders`);
  }

  // takes
  const ledger = (() => {
    try {
      return readLedger(root);
    } catch (e) {
      E(e.message);
      return [];
    }
  })();
  const sum = summarize(root, ledger);
  for (const dir of listTakes(root)) {
    const ref = rel(root, dir);
    const t = load('take', join(dir, 'take.yaml'));
    if (!t) continue;
    if (!ref.endsWith(`/takes/${t.id}`)) E(`${ref}: id ${t.id} does not match the directory`);
    if (`${t.target.dir}/takes/${t.id}` !== ref) E(`${ref}: target.dir ${t.target.dir} does not match its location`);
    for (const o of t.outputs) verify(o.path, o.sha256, ref, true);
    const lt = sum.takes.get(ref);
    if (['queued', 'running', 'submitting', 'reserved'].includes(t.status)) {
      if (!lt?.open) E(`${ref}: ${t.status} without an open reservation in the ledger`);
      if (['submitting', 'reserved'].includes(t.status)) W(`${ref}: submission outcome unknown (${t.status}); resolve with \`scripts/studio jobs reconcile ${ref}\``);
    } else if (['completed', 'failed', 'cancelled', 'lost', 'rejected', 'approved'].includes(t.status) && t.job.id) {
      if (!lt || lt.open) E(`${ref}: ${t.status} but its charge is not in the ledger`);
    }
    if (t.status === 'approved' && t.target.kind === 'shot') {
      const r = req(t.decision?.approval);
      if (!r || r.state !== 'approved') E(`${ref}: approved without an approved take request`);
    }
    if (t.target.kind === 'shot') {
      const shot = shots.get(t.target.shot);
      if (!shot && listShots(root).includes(t.target.shot)) continue;
      if (!shot) E(`${ref}: shot ${t.target.shot} does not exist`);
    }
  }
  for (const [ref, lt] of sum.takes) if (!existsSync(join(prod(root), ref, 'take.yaml'))) E(`ledger: take ${ref} does not exist`);

  // reviews
  for (const [id, doc] of shots) {
    const rdir = join(shotDir(root, id), 'reviews');
    if (!existsSync(rdir)) continue;
    for (const f of readdirSync(rdir).sort()) {
      if (!f.endsWith('.yaml')) continue;
      const rv = load('review', join(rdir, f));
      if (!rv) continue;
      const where = rel(root, join(rdir, f));
      if (`${rv.id}.yaml` !== f) E(`${where}: id ${rv.id} does not match the file name`);
      if (rv.shot !== id) E(`${where}: shot ${rv.shot} does not match the directory`);
      const tfile = join(shotDir(root, id), 'takes', rv.take, 'take.yaml');
      if (!existsSync(tfile)) {
        E(`${where}: take ${rv.take} does not exist`);
        continue;
      }
      const t = readYamlFile(tfile);
      if (rv.spec_version !== t.spec_version || rv.spec_sha256 !== t.spec_sha256) E(`${where}: spec version/hash differ from take ${rv.take}`);
      if (JSON.stringify(rv.media.map((m) => m.sha256)) !== JSON.stringify(t.outputs.map((o) => o.sha256))) E(`${where}: media hashes differ from take ${rv.take}'s outputs`);
      if (rv.spec_version === doc.spec_version) {
        const want = doc.spec.acceptance.map((a) => a.id).sort().join(',');
        const have = rv.criteria.map((c) => c.id).sort().join(',');
        if (want !== have) E(`${where}: criteria (${have}) do not match the spec's acceptance criteria (${want})`);
      }
      if (rv.recommendation === 'approve' && rv.criteria.some((c) => c.result === 'fail')) E(`${where}: recommends approve with a failed criterion`);
      if (rv.recommendation === 'approve' && rv.findings.some((x) => x.severity === 'blocking')) E(`${where}: recommends approve with a blocking finding`);
      if (rv.recommendation === 'pending') W(`${where}: review not finished`);
    }
    for (const tdir of listTakes(root).filter((d) => d.startsWith(join(shotDir(root, id), 'takes')))) {
      const t = readYamlFile(join(tdir, 'take.yaml'));
      if (t.status === 'completed' && !latestReview(root, id, t.id)) W(`${rel(root, tdir)}: completed and not reviewed yet`);
    }
  }

  // ledger and approvals
  for (const p of checkLedger(root)) E(p);
  for (const g of sum.grants) {
    const r = req(g.approval);
    if (!r || r.kind !== 'budget' || r.state !== 'approved' || Math.abs(r.amount_usd - g.usd) > 1e-6) E(`ledger seq ${g.seq}: grant of $${g.usd} without a matching approved budget request (${g.approval})`);
  }
  for (const r of requests.filter((x) => x.kind === 'budget' && x.state === 'approved')) {
    if (sum.grants.filter((g) => g.approval === r.id).length !== 1) E(`approvals/${r.id}.yaml: approved budget without exactly one ledger grant`);
  }
  if (production && sum.granted > production.budget.planned_usd + 1e-6) W(`approved grants ($${sum.granted.toFixed(2)}) exceed budget.planned_usd ($${production.budget.planned_usd.toFixed(2)})`);
  if (sum.remaining < -1e-6) W(`committed spend exceeds approved budget by $${(-sum.remaining).toFixed(2)} (provider costs above estimates)`);

  // timelines
  const edits = prod(root, 'edits');
  if (existsSync(edits)) {
    for (const f of readdirSync(edits).sort()) {
      if (!f.endsWith('.yaml')) continue;
      const tl = load('timeline', join(edits, f));
      if (!tl) continue;
      const where = `edits/${f}`;
      if (`${tl.id}.yaml` !== f) E(`${where}: id ${tl.id} does not match the file name`);
      tl.video.forEach((c, i) => {
        const w = `${where} video[${i}]`;
        if (!!c.shot === !!c.path) return E(`${w}: give either shot (with take) or path`);
        if (c.path) {
          if (!c.sha256) E(`${w}: path clips need sha256 so the exact file is pinned`);
          verify(c.path, c.sha256, w, true);
          return;
        }
        const shot = shots.get(c.shot);
        if (!shot) return E(`${w}: shot ${c.shot} does not exist`);
        const take = c.take ?? 'approved';
        if (take === 'approved' && !shot.state.approved_take) W(`${w}: ${c.shot} has no approved take yet`);
        if (take !== 'approved' && take !== shot.state.approved_take) W(`${w}: ${c.shot}/${take} is not the approved take (draft renders only)`);
      });
      for (const a of tl.audio) verify(a.path, a.sha256, `${where} audio`, true);
      if (tl.subtitles) verify(tl.subtitles.path, tl.subtitles.sha256, `${where} subtitles`, true);
    }
  }

  // secrets
  const scan = (dir) => {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, f.name);
      if (f.isDirectory()) {
        if (!f.name.startsWith('.')) scan(p);
        continue;
      }
      if (!/\.(ya?ml|md|json|jsonl|txt|srt|sh)$/.test(f.name) || statSync(p).size > 2_000_000) continue;
      const text = readFileSync(p, 'utf8');
      for (const [re, what] of SECRET) if (re.test(text)) E(`${rel(root, p)}: looks like it contains a ${what}; credentials belong in environment variables or the git-ignored .env`);
    }
  };
  scan(prod(root));
  return { errors, warnings };
}

export function assertClean(root) {
  const { errors } = check(root);
  if (errors.length) throw new StudioError(`studio check found ${errors.length} error(s); run \`scripts/studio check\``);
}

export { loadProduction };
