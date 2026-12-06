// Generation jobs: authorize, estimate, reserve, submit, record, poll, download, charge.
//
// Order of operations for every paid job (all under the production lock until the provider
// job id is on disk). Local inputs are uploaded between 2 and 3 where the provider needs URLs:
// a failed upload leaves no take, reservation or used attempt.
//   1. authorize: the shot spec version is approved (shots) or the job is under the loose-job
//      limit (images and audio); the provider is allowed; the attempt limit is not reached
//   2. estimate from the registry (unknown price: the configured reserve, or refuse)
//   3. reserve the estimate in the ledger, refusing if the production or shot budget is short
//   4. write the take as 'submitting', submit, and write the provider job id at once
// A crash between 4's submit and its write leaves the take 'submitting' without a job id:
// it is never resubmitted automatically. `jobs reconcile` resolves it (the job id from the
// provider's dashboard, or confirmation that nothing was submitted, or 'lost').

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import {
  StudioError, now, prod, rel, inside, loadProduction, loadShot, saveShot, loadTake, saveTake, listTakes, nextTakeId,
  specHash, sha256File, hashValue, withLockAsync, withLock, credential, listRequests, writeAtomic, shotDir,
} from './project.mjs';
import { append, refusals, summarize, round } from './ledger.mjs';
import {
  loadRegistry, getModel, estimate, capabilityProblems, adapterFor, download, authHeader, takesPrompt,
} from './providers.mjs';
import { extensionFor, probe, mediaType } from './media.mjs';

const IN_FLIGHT = ['queued', 'running'];
const UNRESOLVED = ['reserved', 'submitting'];

function log(out, msg) {
  out.push(msg);
}

// attemptsUsed: takes of this spec version that reached (or may have reached) a provider.
export function attemptsUsed(root, shotId, specVersion) {
  const dir = join(shotDir(root, shotId), 'takes');
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const t of readdirSync(dir).sort()) {
    const f = join(dir, t, 'take.yaml');
    if (!existsSync(f)) continue;
    const take = loadTake(root, join(dir, t));
    if (take.spec_version !== specVersion) continue;
    if (take.status === 'dry-run' || (take.status === 'cancelled' && !take.job.submitted_at && !take.job.id)) continue;
    n++;
  }
  return n;
}

export function specApproval(root, shot) {
  const id = shot.doc.state.spec_approval;
  if (!id) return { ok: false, why: 'no approved spec' };
  const r = listRequests(root).find((x) => x.id === id);
  if (!r || r.kind !== 'spec' || r.state !== 'approved') return { ok: false, why: `${id} is not an approved spec request` };
  if (r.subject.shot !== shot.doc.id) return { ok: false, why: `${id} approves ${r.subject.shot}, not ${shot.doc.id}` };
  if (r.subject.spec_version !== shot.doc.spec_version) return { ok: false, why: `${id} approves spec v${r.subject.spec_version}; the shot is at v${shot.doc.spec_version}` };
  if (r.subject.spec_sha256 !== specHash(shot.doc)) return { ok: false, why: `the spec changed after ${id} approved it (bump spec_version with \`scripts/studio spec bump\` and request approval again)` };
  return { ok: true, request: r };
}

// shotInputs: the spec's keyframes and references, verified against their recorded hashes.
function shotInputs(root, spec, ignore) {
  const inputs = [];
  for (const k of [...spec.keyframes, ...spec.references]) {
    if (ignore.includes(k.role)) continue;
    const abs = inside(root, k.path);
    if (!existsSync(abs)) throw new StudioError(`input ${k.path} is missing on this machine (fetch the media, see \`scripts/studio media missing\`)`);
    if (!k.sha256) throw new StudioError(`input ${k.path} has no sha256 in the spec (run \`scripts/studio spec sync\`)`);
    const h = sha256File(abs);
    if (h !== k.sha256) throw new StudioError(`input ${k.path} changed since the spec recorded it (sha256 mismatch); the approved spec no longer describes it`);
    inputs.push({ role: k.role, path: k.path, abs, sha256: h });
  }
  return inputs;
}

function looseInputs(root, refs) {
  return refs.map(({ role, path }) => {
    const abs = inside(root, path);
    if (!existsSync(abs)) throw new StudioError(`input ${path} does not exist`);
    return { role, path, abs, sha256: sha256File(abs) };
  });
}

function readPrompt(opts) {
  if (opts.promptFile) return readFileSync(opts.promptFile, 'utf8').trim();
  return opts.prompt ?? '';
}

// promptFor: the prompt as it is sent; a model without a prompt field gets, and records, none.
function promptFor(model, opts, out, n) {
  const prompt = readPrompt(opts);
  if (!prompt || takesPrompt(model)) return prompt;
  if (n === 0) log(out, 'note      this model takes no prompt: yours is not sent or recorded');
  return '';
}

function context(root, reg, take, providerId, inputs, extra = {}) {
  const { model, provider } = getModel(reg, take.model);
  const cred = provider.type === 'mock' ? null : credential(root, provider.credential_env);
  return {
    root, providerId, provider, modelId: take.model, model, credential: cred,
    billingCredential: provider.billing_credential_env ? credential(root, provider.billing_credential_env) : null,
    request: { ...take.request, raw: extra.raw ?? {} }, inputs, take, estimate: take.estimate_usd, ...extra,
  };
}

// submitTake: the shared reserve/submit/record path. `prepare` runs under the lock and
// returns the take document to create (or throws to refuse).
async function submitTake(root, { prepare, dryRun, out, raw }) {
  return withLockAsync(root, async () => {
    const { dir, take, reg, providerId, inputs, shotCap = null, commit = () => {} } = prepare();
    const reasons = refusals(root, { estimate: take.estimate_usd, shot: take.target.shot, shotCap });
    if (!dryRun) {
      const limit = loadProduction(root).defaults.max_parallel_jobs;
      const busy = listTakes(root).filter((d) => [...IN_FLIGHT, ...UNRESOLVED].includes(loadTake(root, d).status)).length;
      if (busy >= limit) reasons.push(`${busy} job(s) are already in flight (defaults.max_parallel_jobs is ${limit}); collect them with \`scripts/studio jobs poll\` first`);
    }
    if (reasons.length) throw new StudioError(`not submitted: ${reasons.join('; ')}`);
    const ctx = context(root, reg, take, providerId, inputs, { raw });
    const adapter = adapterFor(ctx.provider);
    if (!dryRun && inputs.length && adapter.upload && ctx.credential) {
      try {
        ctx.uploaded = await adapter.upload(ctx);
      } catch (e) {
        throw new StudioError(`not submitted: uploading the inputs failed: ${e.message}. No attempt or budget was used`);
      }
    }
    commit();
    saveTake(root, dir, take);
    const ref = rel(root, dir);
    append(root, { type: 'reserve', usd: take.estimate_usd, take: ref, shot: take.target.shot, source: take.estimate_source === 'registry' ? 'registry' : 'unknown-reserve', by: 'studio' });
    if (dryRun) {
      take.status = 'dry-run';
      take.notes = 'dry run: nothing was sent to the provider';
      saveTake(root, dir, take);
      append(root, { type: 'release', usd: 0, take: ref, shot: take.target.shot, source: 'none', by: 'studio', note: 'dry run' });
      log(out, `dry-run   ${ref}  ${take.model}  estimate $${take.estimate_usd.toFixed(2)}  (not submitted)`);
      return { ref, take };
    }
    if (ctx.provider.type !== 'mock' && !ctx.credential) {
      take.status = 'cancelled';
      take.error = `the ${ctx.provider.credential_env} environment variable is not set; nothing was submitted`;
      saveTake(root, dir, take);
      append(root, { type: 'release', usd: 0, take: ref, shot: take.target.shot, source: 'none', by: 'studio', note: 'no credential' });
      throw new StudioError(take.error);
    }
    take.status = 'submitting';
    saveTake(root, dir, take);
    let sub;
    try {
      sub = await adapter.submit(ctx);
    } catch (e) {
      if (e.status) {
        // The provider answered with an error: the job was refused, nothing to charge.
        take.status = 'failed';
        take.error = `submit refused: ${e.message}`;
        saveTake(root, dir, take);
        append(root, { type: 'release', usd: 0, take: ref, shot: take.target.shot, source: 'none', by: 'studio', note: 'provider refused the request' });
        throw new StudioError(take.error);
      }
      take.error = `submit outcome unknown: ${e.message}. Not resubmitted; resolve with \`scripts/studio jobs reconcile ${ref}\``;
      saveTake(root, dir, take);
      throw new StudioError(take.error);
    }
    if (process.env.STUDIO_TEST_CRASH === 'after-submit') process.exit(99); // test hook: an interruption at the worst moment
    take.job = { ...take.job, id: sub.jobId, submitted_at: now(), status_url: sub.statusUrl ?? null, response_url: sub.responseUrl ?? null, cancel_url: sub.cancelUrl ?? null };
    take.status = 'queued';
    saveTake(root, dir, take);
    log(out, `submitted ${ref}  ${take.model}  job ${sub.jobId}  estimate $${take.estimate_usd.toFixed(2)}`);
    if (sub.immediate) await finish(root, dir, take, ctx, sub.immediate, out, { locked: true });
    return { ref, take };
  });
}

function baseTake(id, target, fields) {
  return {
    schema: 'animation-studio/take@1', id, target, attempt: 1, status: 'reserved', created_at: now(), updated_at: now(),
    spec_version: null, spec_sha256: null, spec_approval: null, ...fields,
    job: { id: null, submitted_at: null, status_url: null, response_url: null, cancel_url: null, provider_status: null },
    cost: { usd: null, source: 'none' }, outputs: [], error: null, decision: null,
  };
}

function priced(root, production, model, request) {
  const e = estimate(model, request);
  if (e !== null) return { usd: round(e), source: 'registry' };
  const reserve = production.budget.unknown_cost_reserve_usd;
  if (reserve === null || reserve === undefined) {
    throw new StudioError('this model has no price in the registry and budget.unknown_cost_reserve_usd is null: add pricing to production/providers.yaml, or have the owner set a reserve for unpriced jobs');
  }
  return { usd: reserve, source: 'unknown-reserve' };
}

function checkProvider(production, providerId) {
  if (!production.generation.allowed_providers.includes(providerId)) {
    throw new StudioError(`provider '${providerId}' is not in generation.allowed_providers (${production.generation.allowed_providers.join(', ')}); the owner decides which providers may be used`);
  }
}

// generateShot: video (or lip-sync) takes for an approved shot spec.
export async function generateShot(root, shotId, opts) {
  const out = [];
  const production = loadProduction(root);
  const reg = loadRegistry(root);
  const count = opts.takes ?? 1;
  const dryRun = opts.dryRun || production.generation.mode === 'dry-run';
  for (let n = 0; n < count; n++) {
    await submitTake(root, {
      dryRun, out, raw: opts.raw ?? {},
      prepare: () => {
        const shot = loadShot(root, shotId);
        const spec = shot.doc.spec;
        const modelId = opts.model ?? spec.strategy.model;
        if (!modelId) throw new StudioError(`${shotId}: no model: pass --model or set spec.strategy.model`);
        const { model, providerId } = getModel(reg, modelId);
        checkProvider(production, providerId);
        const auth = specApproval(root, shot);
        if (!auth.ok) throw new StudioError(`${shotId}: not authorized to generate: ${auth.why}. Request approval with \`scripts/studio request spec ${shotId}\`.`);
        if (!['generating', 'in-review', 'revision'].includes(shot.doc.state.status)) {
          throw new StudioError(`${shotId}: status is '${shot.doc.state.status}'; generation runs in generating, in-review or revision`);
        }
        const takes = listTakes(root).filter((d) => d.startsWith(join(shot.dir, 'takes')));
        const open = takes.map((d) => ({ d, t: loadTake(root, d) })).filter(({ t }) => UNRESOLVED.includes(t.status));
        if (open.length) throw new StudioError(`${shotId}: ${rel(root, open[0].d)} is '${open[0].t.status}' (its submission outcome is unknown); resolve it with \`scripts/studio jobs reconcile\` before generating again`);
        const maxAttempts = auth.request.subject.max_attempts;
        const used = attemptsUsed(root, shotId, shot.doc.spec_version);
        if (!dryRun && used >= maxAttempts) {
          throw new StudioError(`${shotId}: attempt limit reached (${used}/${maxAttempts} for spec v${shot.doc.spec_version}); revise the approach and request a new spec version, or ask the owner for more attempts`);
        }
        const inputs = shotInputs(root, spec, opts.ignoreRoles ?? []);
        const request = {
          prompt: promptFor(model, opts, out, n),
          negative_prompt: opts.negativePrompt ?? null,
          params: clean({ duration_s: opts.duration ?? spec.duration_s, aspect_ratio: spec.aspect_ratio, resolution: opts.resolution, seed: opts.seed }),
          inputs: inputs.map(({ role, path, sha256 }) => ({ role, path, sha256 })),
        };
        if (!request.prompt && takesPrompt(model)) throw new StudioError('a prompt is required (--prompt or --prompt-file)');
        const problems = capabilityProblems(model, spec.strategy.capability, request, inputs);
        if (problems.length) throw new StudioError(`${shotId}: ${modelId} cannot run this shot:\n  ${problems.join('\n  ')}`);
        const cost = priced(root, production, model, request);
        const shotCap = auth.request.subject.budget_usd ?? null;
        const key = hashValue({ shot: shotId, spec: specHash(shot.doc), model: modelId, request, raw: opts.raw ?? {} });
        const dup = takes.map((d) => loadTake(root, d)).find((t) => t.idempotency_key === key && IN_FLIGHT.includes(t.status));
        if (dup && !opts.again && n === 0) throw new StudioError(`${shotId}: take ${dup.id} with the identical request is still ${dup.status}; poll it (\`scripts/studio jobs poll\`) or pass --again for a deliberate extra take`);
        const id = nextTakeId(shot.dir, 't');
        const dir = join(shot.dir, 'takes', id);
        const take = baseTake(id, { kind: 'shot', shot: shotId, dir: rel(root, shot.dir) }, {
          attempt: used + 1, spec_version: shot.doc.spec_version, spec_sha256: specHash(shot.doc), spec_approval: auth.request.id,
          provider: providerId, model: modelId, endpoint: model.endpoint, kind: model.kind, capability: spec.strategy.capability,
          request, idempotency_key: key, estimate_usd: cost.usd, estimate_source: cost.source,
        });
        const commit = () => {
          if (dryRun || shot.doc.state.status !== 'revision') return;
          transition(shot, 'generating', 'studio', 'retake under the approved spec');
          saveShot(root, shot);
        };
        return { dir, take, reg, providerId, inputs, shotCap, commit };
      },
    });
  }
  return out;
}

const LOOSE_ROOTS = [/^assets\/(characters|environments|props|style-references)\/[a-z0-9-]+(\/|$)/, /^scenes\/sc\d{2,3}\/shots\/sh\d{3}[a-z]?\/(keyframes|references|motion)(\/|$)/, /^audio\/(dialogue|music|effects)(\/|$)/, /^scenes\/sc\d{2,3}\/storyboard(\/|$)/];

// generateLoose: an image or audio job for an asset, keyframe, reference or soundtrack
// directory. Authorized by the production budget and the loose-job limit.
export async function generateLoose(root, dirArg, opts) {
  const out = [];
  const production = loadProduction(root);
  const reg = loadRegistry(root);
  const target = dirArg.replace(/\/+$/, '');
  if (!LOOSE_ROOTS.some((re) => re.test(target))) {
    throw new StudioError(`'${target}' is not a generation directory (assets/<type>/<id>, scenes/<sc>/shots/<sh>/keyframes|references|motion, scenes/<sc>/storyboard, audio/dialogue|music|effects)`, 2);
  }
  const { model, providerId } = getModel(reg, opts.model);
  checkProvider(production, providerId);
  if (model.kind === 'video' && !opts.capability) throw new StudioError('video jobs outside a shot need --capability (and normally belong to a shot: `scripts/studio generate <shot>`)');
  const capability = opts.capability ?? (model.kind === 'image' ? (opts.refs?.some((r) => r.role === 'source_image') ? 'image-edit' : 'text-to-image') : model.capabilities.find((c) => ['text-to-speech', 'music', 'sound-effects'].includes(c)));
  const dryRun = opts.dryRun || production.generation.mode === 'dry-run';
  const inputs = looseInputs(root, opts.refs ?? []);
  const request = {
    prompt: promptFor(model, opts, out, 0), negative_prompt: opts.negativePrompt ?? null,
    params: clean({ count: opts.count, aspect_ratio: opts.aspect, resolution: opts.resolution, seed: opts.seed, duration_s: opts.duration, text: opts.text, voice: opts.voice }),
    inputs: inputs.map(({ role, path, sha256 }) => ({ role, path, sha256 })),
  };
  if (!request.prompt && !request.params.text && takesPrompt(model)) throw new StudioError('a prompt is required (--prompt or --prompt-file)');
  const problems = capabilityProblems(model, capability, request, inputs);
  if (problems.length) throw new StudioError(`${opts.model} cannot run this job:\n  ${problems.join('\n  ')}`);
  const cost = priced(root, production, model, request);
  if (cost.usd > production.budget.loose_job_limit_usd) {
    throw new StudioError(`the estimate $${cost.usd.toFixed(2)} exceeds budget.loose_job_limit_usd ($${production.budget.loose_job_limit_usd.toFixed(2)}) for a job outside a shot spec; ask the owner`);
  }
  const absDir = inside(root, target);
  await submitTake(root, {
    dryRun, out, raw: opts.raw ?? {},
    prepare: () => {
      const letter = model.kind === 'audio' ? 'a' : model.kind === 'image' ? 'i' : 't';
      const id = nextTakeId(absDir, letter);
      const dir = join(absDir, 'takes', id);
      const key = hashValue({ dir: target, model: opts.model, request, raw: opts.raw ?? {} });
      const take = baseTake(id, { kind: 'loose', shot: null, dir: target }, {
        provider: providerId, model: opts.model, endpoint: model.endpoint, kind: model.kind, capability, request,
        idempotency_key: key, estimate_usd: cost.usd, estimate_source: cost.source,
      });
      return { dir, take, reg, providerId, inputs };
    },
  });
  return out;
}

function clean(o) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));
}

// --- polling ---------------------------------------------------------------------------

async function finish(root, dir, take, ctx, st, out, { locked = false } = {}) {
  const ref = rel(root, dir);
  const production = loadProduction(root);
  const maxBytes = production.media.max_download_mb * 1024 * 1024;
  take.job.provider_status = st.state;
  if (st.state === 'completed') {
    const outputs = [];
    try {
      let n = 0;
      for (const o of st.outputs) {
        n++;
        const ext = extensionFor(o.contentType, o.url ?? '', take.kind);
        const dest = join(dir, `output-${n}${ext}`);
        if (o.data) writeAtomic(dest, o.data);
        else if (o.file) writeAtomic(dest, readFileSync(o.file));
        else {
          await download(o.url, dest, {
            maxBytes, providerBase: ctx.provider.base_url || { fal: 'https://queue.fal.run', openrouter: 'https://openrouter.ai/api/v1' }[ctx.provider.type],
            credentialHeader: o.auth ? authHeader(ctx.provider, ctx.credential) : null,
          });
        }
        const info = take.kind === 'image' ? null : o.placeholder ? null : probe(dest);
        outputs.push({
          path: rel(root, dest), sha256: sha256File(dest), bytes: readFileSync(dest).length, media_type: mediaType(dest),
          duration_s: info?.duration_s ?? null, width: info?.width ?? null, height: info?.height ?? null, fps: info?.fps ?? null, has_audio: info ? info.has_audio : null,
        });
      }
    } catch (e) {
      take.error = `download failed (the job finished at the provider; rerun \`scripts/studio jobs poll\` to retry): ${e.message}`;
      saveTake(root, dir, take);
      log(out, `retry     ${ref}  ${take.error}`);
      return;
    }
    take.outputs = outputs;
    take.status = 'completed';
    take.error = null;
  } else {
    take.status = st.state === 'cancelled' ? 'cancelled' : 'failed';
    take.error = st.error ?? `the provider reported ${st.state}`;
  }
  const charge = st.costUsd !== null && st.costUsd !== undefined
    ? { usd: round(st.costUsd), source: 'provider' }
    : { usd: take.estimate_usd, source: st.costSource === 'unknown' || take.estimate_source !== 'registry' ? 'unknown' : 'estimate' };
  take.cost = { usd: charge.source === 'unknown' ? null : charge.usd, source: charge.source };
  const record = () => {
    saveTake(root, dir, take);
    append(root, { type: 'charge', usd: charge.usd, take: ref, shot: take.target.shot, source: charge.source, by: 'studio', note: take.status === 'completed' ? null : take.error?.slice(0, 200) ?? null });
    if (take.target.kind === 'shot' && take.status === 'completed') {
      const shot = loadShot(root, take.target.shot);
      if (shot.doc.state.status === 'generating') {
        transition(shot, 'in-review', 'studio', `take ${take.id} is ready for review`);
        saveShot(root, shot);
      }
    }
  };
  if (locked) record();
  else withLock(root, record);
  log(out, `${take.status.padEnd(9)} ${ref}  ${take.status === 'completed' ? take.outputs.map((o) => o.path.split('/').pop()).join(', ') : take.error}  cost $${charge.usd.toFixed(2)} (${charge.source})`);
}

// poll: check every in-flight take once (or until done with --wait).
export async function poll(root, { only, wait = false, intervalMs = 5000, maxPolls = 720 } = {}) {
  const out = [];
  const reg = loadRegistry(root);
  for (let round_ = 0; round_ < (wait ? maxPolls : 1); round_++) {
    const dirs = listTakes(root).filter((d) => !only || rel(root, d).startsWith(only));
    let pending = 0;
    for (const dir of dirs) {
      const take = loadTake(root, dir);
      if (!IN_FLIGHT.includes(take.status)) continue;
      const ctx = context(root, reg, take, getModel(reg, take.model).providerId, []);
      let st;
      try {
        st = await adapterFor(ctx.provider).status(ctx, take.job);
      } catch (e) {
        log(out, `error     ${rel(root, dir)}  status check failed: ${e.message}`);
        pending++;
        continue;
      }
      if (st.state === 'queued' || st.state === 'running') {
        if (take.status !== st.state) {
          take.status = st.state;
          take.job.provider_status = st.state;
          saveTake(root, dir, take);
        }
        pending++;
        log(out, `${st.state.padEnd(9)} ${rel(root, dir)}  job ${take.job.id}`);
        continue;
      }
      await finish(root, dir, take, ctx, st, out);
      // A failed download leaves the take in flight: the next poll fetches it again.
      if (IN_FLIGHT.includes(take.status)) pending++;
    }
    if (!wait || pending === 0) break;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  if (!out.length) out.push('no jobs in flight');
  return out;
}

// reconcile: resolve a take whose submission outcome is unknown, without resubmitting.
export function reconcile(root, dir, { jobId, notSubmitted, lost, by }) {
  return withLock(root, () => {
    const take = loadTake(root, dir);
    const ref = rel(root, dir);
    if (!UNRESOLVED.includes(take.status)) throw new StudioError(`${ref} is '${take.status}': nothing to reconcile`);
    if (jobId) {
      take.job.id = jobId;
      take.job.submitted_at = take.job.submitted_at ?? now();
      take.status = 'queued';
      take.error = null;
      take.notes = `job id recorded by reconcile (${by})`;
      saveTake(root, dir, take);
      return `queued    ${ref}  job ${jobId}: \`scripts/studio jobs poll\` will collect it`;
    }
    if (notSubmitted) {
      take.status = 'cancelled';
      take.notes = `confirmed not submitted by ${by}`;
      saveTake(root, dir, take);
      append(root, { type: 'release', usd: 0, take: ref, shot: take.target.shot, source: 'human', by, note: 'confirmed not submitted' });
      return `cancelled ${ref}  reservation released`;
    }
    if (lost) {
      take.status = 'lost';
      take.cost = { usd: null, source: 'unknown' };
      take.notes = `marked lost by ${by}: it may have been billed`;
      saveTake(root, dir, take);
      append(root, { type: 'charge', usd: take.estimate_usd, take: ref, shot: take.target.shot, source: 'unknown', by, note: 'lost: may have been billed' });
      return `lost      ${ref}  charged at its estimate $${take.estimate_usd.toFixed(2)} as an unknown cost`;
    }
    throw new StudioError('reconcile needs --job-id ID, --not-submitted or --lost', 2);
  });
}

// cancel: ask the provider to cancel an in-flight job. The charge is settled by the next poll.
export async function cancel(root, dir) {
  const reg = loadRegistry(root);
  const take = loadTake(root, dir);
  if (!IN_FLIGHT.includes(take.status)) throw new StudioError(`${rel(root, dir)} is '${take.status}', not in flight`);
  const ctx = context(root, reg, take, getModel(reg, take.model).providerId, []);
  const a = adapterFor(ctx.provider);
  if (!a.cancel) throw new StudioError(`provider type '${ctx.provider.type}' has no cancel operation`);
  await a.cancel(ctx, take.job);
  return `cancel requested for ${rel(root, dir)}; \`scripts/studio jobs poll\` records the outcome and any charge`;
}

// --- shot lifecycle ----------------------------------------------------------------------

export const TRANSITIONS = {
  planned: ['storyboarded', 'blocked'],
  storyboarded: ['planned', 'keyframes-ready', 'revision', 'blocked'],
  'keyframes-ready': ['storyboarded', 'revision', 'blocked'],
  'awaiting-approval': ['revision', 'blocked'],
  generating: ['revision', 'blocked'],
  'in-review': ['revision', 'blocked'],
  approved: ['edited', 'revision'],
  edited: ['revision'],
  revision: ['storyboarded', 'keyframes-ready', 'blocked'],
  blocked: ['planned', 'storyboarded', 'keyframes-ready', 'revision'],
};
// Set only by the tooling: awaiting-approval (request spec), generating (approve spec, or a
// retake), in-review (a take finishes), approved (approve take).

export function transition(shot, to, by, note = null) {
  const from = shot.doc.state.status;
  if (from === to) return;
  shot.doc.state.status = to;
  shot.doc.state.history.push({ at: now(), from, to, by, note });
}

export function setStatus(root, shotId, to, { by, note, approvedTimeline }) {
  return withLock(root, () => {
    const shot = loadShot(root, shotId);
    const from = shot.doc.state.status;
    if (!TRANSITIONS[from]?.includes(to)) {
      const tool = { 'awaiting-approval': '`scripts/studio request spec`', generating: 'an approved spec (or a retake with `scripts/studio generate`)', 'in-review': 'a finished take', approved: 'the owner approving a take' }[to];
      throw new StudioError(`${shotId}: ${from} -> ${to} is not allowed${tool ? `; ${to} is set by ${tool}` : ` (allowed: ${TRANSITIONS[from].join(', ')})`}`);
    }
    if ((to === 'blocked' || to === 'revision') && !note) throw new StudioError(`${to} needs --note with the reason`);
    if (to === 'keyframes-ready') {
      const missing = shot.doc.spec.keyframes.filter((k) => !k.sha256 || !existsSync(inside(root, k.path)));
      if (missing.length) throw new StudioError(`${shotId}: keyframes without a file or sha256: ${missing.map((k) => k.path).join(', ')} (\`scripts/studio spec sync\`)`);
    }
    if (to === 'edited' && !approvedTimeline) throw new StudioError(`${shotId}: 'edited' is recorded when an approved take is rendered into a timeline (\`scripts/studio render\`)`);
    if (to === 'blocked') shot.doc.state.blocked_reason = note;
    if (to === 'revision') {
      shot.doc.state.revision_note = note;
      shot.doc.state.approved_take = from === 'approved' || from === 'edited' ? null : shot.doc.state.approved_take;
    }
    if (from === 'blocked') shot.doc.state.blocked_reason = null;
    transition(shot, to, by, note);
    saveShot(root, shot);
    return `${shotId}: ${from} -> ${to}`;
  });
}

export function inFlight(root) {
  return listTakes(root).map((d) => ({ dir: d, take: loadTake(root, d) })).filter(({ take }) => IN_FLIGHT.includes(take.status) || UNRESOLVED.includes(take.status));
}

export { summarize };
export function takeShotDir(root, take) {
  return take.target.kind === 'shot' ? shotDir(root, take.target.shot) : dirname(inside(root, take.target.dir));
}
export { prod };
