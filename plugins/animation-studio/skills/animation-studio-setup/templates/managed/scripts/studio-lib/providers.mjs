// Provider capability registry (production/providers.yaml) and thin provider adapters.
//
// Every adapter has the same interface:
//   upload?(ctx)         -> sent-along data for submit (ctx.uploaded); runs before anything is recorded
//   submit(ctx)          -> { jobId, statusUrl?, responseUrl?, cancelUrl?, immediate? }
//   status(ctx, job)     -> { state: queued|running|completed|failed|cancelled, outputs, costUsd, costSource, error }
//   cancel?(ctx, job)
// ctx = { root, providerId, provider, modelId, model, credential, request, inputs, take }.
// Outputs are { url, contentType, auth } (downloaded by jobs.mjs) or { data, contentType }.
//
// Provider responses, URLs and metadata are untrusted: only https URLs (or loopback http for
// a local provider) are fetched, the credential is sent only to the provider's own host,
// output file names never come from the provider, and downloads are size-limited. Error texts
// are recorded without embedded data and without file URLs (an uploaded input is readable by
// anyone who has its URL).

import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { StudioError, loadDoc, prod, sha256, writeAtomic } from './project.mjs';
import { png, wav, testVideo, mediaType } from './media.mjs';

export const CAPABILITY_ROLES = {
  'image-to-video': ['first_frame'],
  'first-last-frame': ['first_frame', 'last_frame'],
  'video-to-video': ['source_video'],
  'motion-transfer': ['motion_reference'],
  'reference-video': ['reference_video'],
  'pose-conditioning': ['pose'],
  'depth-conditioning': ['depth'],
  'lip-sync': ['source_video', 'audio'],
  'image-edit': ['source_image'],
};

export function loadRegistry(root) {
  const file = prod(root, 'providers.yaml');
  if (!existsSync(file)) throw new StudioError('missing production/providers.yaml (the capability registry)');
  const reg = loadDoc(root, 'providers', file);
  const problems = [];
  for (const [id, m] of Object.entries(reg.models)) {
    const p = reg.providers[m.provider];
    if (!p) problems.push(`models.${id}: unknown provider '${m.provider}'`);
    if (p?.type === 'fal') {
      for (const [role, spec] of Object.entries(m.inputs ?? {})) if (!spec.field) problems.push(`models.${id}.inputs.${role}: fal inputs need a 'field'`);
    }
    if (m.pricing.per !== 'unknown' && (m.pricing.usd === null || m.pricing.usd === undefined)) problems.push(`models.${id}.pricing: usd is required unless per is 'unknown'`);
  }
  for (const [id, p] of Object.entries(reg.providers)) {
    if (p.type !== 'mock' && !p.credential_env) problems.push(`providers.${id}: credential_env (the NAME of the environment variable) is required`);
    if (p.base_url && !/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/.test(p.base_url)) problems.push(`providers.${id}.base_url: must be https (or http on localhost)`);
    if ((p.upload_url || p.upload_expires_s) && p.type !== 'fal') problems.push(`providers.${id}: upload_url and upload_expires_s are for fal`);
    // The upload request carries the key, so it goes to fal's own hosts only.
    if (p.upload_url && !/^https:\/\/([a-z0-9-]+\.)*fal\.(ai|run)(\/|$)|^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/.test(p.upload_url)) problems.push(`providers.${id}.upload_url: must be a fal host (https)`);
  }
  if (problems.length) throw new StudioError(`production/providers.yaml:\n  ${problems.join('\n  ')}`);
  return reg;
}

export function getModel(reg, modelId) {
  const m = reg.models[modelId];
  if (!m) throw new StudioError(`unknown model '${modelId}' (registered: ${Object.keys(reg.models).join(', ') || 'none'}); add it to production/providers.yaml`, 2);
  return { model: m, provider: reg.providers[m.provider], providerId: m.provider };
}

// estimate: the cost of one job from the registry's pricing, or null when unknown.
export function estimate(model, request) {
  const { per, usd } = model.pricing;
  if (per === 'unknown' || usd === null || usd === undefined) return null;
  if (per === 'second') return usd * (request.params.duration_s ?? 0);
  if (per === 'image') return usd * (request.params.count ?? 1);
  if (per === 'character') return usd * String(request.params.text ?? request.prompt ?? '').length;
  return usd;
}

// capabilityProblems: why this model cannot do this job (empty when it can).
export function capabilityProblems(model, capability, request, inputs) {
  const out = [];
  if (!model.capabilities.includes(capability)) out.push(`the model does not list capability '${capability}' (it has: ${model.capabilities.join(', ')})`);
  const supported = model.inputs ?? {};
  const counts = {};
  for (const i of inputs) counts[i.role] = (counts[i.role] ?? 0) + 1;
  for (const [role, n] of Object.entries(counts)) {
    if (!supported[role]) out.push(`the model does not accept input role '${role}' (accepts: ${Object.keys(supported).join(', ') || 'none'}); remove it from the spec or choose another model`);
    else if (n > (supported[role].max ?? 1)) out.push(`the model accepts at most ${supported[role].max ?? 1} '${role}' input(s), the job has ${n}`);
  }
  for (const role of CAPABILITY_ROLES[capability] ?? []) if (!counts[role]) out.push(`capability '${capability}' needs a '${role}' input`);
  const L = model.limits ?? {};
  const d = request.params.duration_s;
  if (d !== undefined && model.kind === 'video') {
    if (L.durations_s && !L.durations_s.includes(d)) out.push(`duration ${d}s is not one of the model's durations (${L.durations_s.join(', ')}); generate a supported length and trim in the edit`);
    if (L.max_duration_s && d > L.max_duration_s) out.push(`duration ${d}s exceeds the model's maximum ${L.max_duration_s}s; split the action into shorter shots`);
    if (L.min_duration_s && d < L.min_duration_s) out.push(`duration ${d}s is below the model's minimum ${L.min_duration_s}s`);
  }
  if (request.params.aspect_ratio && L.aspect_ratios && !L.aspect_ratios.includes(request.params.aspect_ratio)) out.push(`aspect ratio ${request.params.aspect_ratio} is not supported (${L.aspect_ratios.join(', ')})`);
  if (request.params.resolution && L.resolutions && !L.resolutions.includes(request.params.resolution)) out.push(`resolution ${request.params.resolution} is not supported (${L.resolutions.join(', ')})`);
  if (L.max_prompt_chars && (request.prompt ?? '').length > L.max_prompt_chars) out.push(`the prompt is longer than ${L.max_prompt_chars} characters`);
  return out;
}

// --- HTTP ------------------------------------------------------------------------------

export function urlAllowed(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
}

function sameHost(a, b) {
  try {
    return new URL(a).host === new URL(b).host;
  } catch {
    return false;
  }
}

export async function http(url, { method = 'GET', headers = {}, body, timeoutMs = 120000 } = {}) {
  if (!urlAllowed(url)) throw new StudioError(`refusing to contact ${String(url).slice(0, 120)}: only https URLs (or http on localhost) are allowed`);
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, { method, headers, body, signal: ctl.signal, redirect: 'manual' });
  } catch (e) {
    throw new StudioError(`${method} ${redact(url)}: ${e.name === 'AbortError' ? 'timed out' : e.message}`);
  } finally {
    clearTimeout(t);
  }
  return res;
}

export async function json(url, opts) {
  const res = await http(url, opts);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const err = new StudioError(`${opts?.method ?? 'GET'} ${redact(url)}: HTTP ${res.status}: ${errorText(data?.detail ?? data?.error?.message ?? data?.error ?? text)}`);
    err.status = res.status;
    err.types = [data?.error_type, ...(Array.isArray(data?.detail) ? data.detail.map((d) => d?.type) : [])].filter((t) => typeof t === 'string');
    throw err;
  }
  return data;
}

// errorText: a provider's error in full, for the record. Validation errors echo the offending
// input (embedded media, a file URL, the whole request): that part is dropped, and data and
// URLs inside the remaining text are removed.
const MAX_ERROR = 8000;
export function errorText(e) {
  const one = (d) => {
    if (!d || typeof d !== 'object' || typeof d.msg !== 'string') return typeof d === 'string' ? d : JSON.stringify(d, (k, v) => (k === 'input' ? undefined : v));
    const ctx = d.ctx && Object.keys(d.ctx).length ? ` ${JSON.stringify(d.ctx)}` : '';
    return `${Array.isArray(d.loc) ? `${d.loc.join('.')}: ` : ''}${d.msg}${d.type ? ` [${d.type}]` : ''}${ctx}`;
  };
  const text = scrub((Array.isArray(e) ? e.map(one).join('; ') : one(e)) ?? '');
  return text.length > MAX_ERROR ? `${text.slice(0, MAX_ERROR)} [${text.length - MAX_ERROR} more characters]` : text;
}

function scrub(text) {
  return String(text)
    .replace(/data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?(;[a-z0-9=._-]+)*,[A-Za-z0-9+/=_%-]*/gi, (m, type) => `data:${type ?? ''},[${m.length} characters removed]`)
    .replace(/https?:\/\/[^\s"'<>\\)\]}]+/gi, (m) => {
      try {
        const u = new URL(m);
        return u.pathname === '/' && !u.search ? u.origin : `${u.origin}/[removed]`;
      } catch {
        return '[url removed]';
      }
    })
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim();
}

function redact(url) {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '(invalid url)';
  }
}

// download: stream a provider output to a file with a size limit. The credential is only
// attached when the output is on the provider's own host.
export async function download(url, dest, { maxBytes, providerBase, credentialHeader }) {
  const headers = credentialHeader && providerBase && sameHost(url, providerBase) ? credentialHeader : {};
  const res = await http(url, { headers, timeoutMs: 600000 });
  if (!res.ok) throw new StudioError(`download ${redact(url)}: HTTP ${res.status}`);
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared && declared > maxBytes) throw new StudioError(`download ${redact(url)}: ${declared} bytes exceeds the ${maxBytes}-byte limit (media.max_download_mb)`);
  const chunks = [];
  let n = 0;
  for await (const c of res.body) {
    n += c.length;
    if (n > maxBytes) throw new StudioError(`download ${redact(url)}: exceeds the ${maxBytes}-byte limit (media.max_download_mb)`);
    chunks.push(Buffer.from(c));
  }
  writeAtomic(dest, Buffer.concat(chunks));
  return { bytes: n, contentType: res.headers.get('content-type') };
}

export function dataUri(abs) {
  return `data:${mediaType(abs)};base64,${readFileSync(abs).toString('base64')}`;
}

// takesPrompt: whether the model has a prompt field. params.prompt names it, null says there is
// none; without either, every model has one except those that only do lip-sync.
export function takesPrompt(model) {
  if (model.params && 'prompt' in model.params) return model.params.prompt !== null;
  return !model.capabilities.every((c) => c === 'lip-sync');
}

// providerBody: the registry's normalized -> provider field mapping. 'field:int' and
// 'field:string' cast the value; unmapped normalized params are not sent.
export function mapParams(model, request) {
  const body = { ...(model.fixed ?? {}) };
  const map = { ...(takesPrompt(model) ? { prompt: 'prompt' } : {}), ...(model.params ?? {}) };
  const norm = { prompt: request.prompt, negative_prompt: request.negative_prompt, ...request.params };
  for (const [k, v] of Object.entries(norm)) {
    if (v === null || v === undefined || v === '') continue;
    const target = map[k];
    if (!target) continue;
    const [field, cast] = target.split(':');
    body[field] = cast === 'int' ? Math.round(Number(v)) : cast === 'string' ? String(v) : cast === 'number' ? Number(v) : v;
  }
  for (const [k, v] of Object.entries(request.raw ?? {})) body[k] = v;
  return body;
}

// --- mock ------------------------------------------------------------------------------
// Offline, free and deterministic. Prompt markers steer it in tests and rehearsals:
//   [mock:fail]  the job fails (not charged)      [mock:unknown-cost]  no cost reported
//   [mock:polls=N]  completes on the Nth status poll (default 1)

function mockState(root) {
  const file = join(root, '.studio-cache', 'mock-provider', 'state.json');
  const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { submissions: 0, jobs: {} };
  return { file, state, save: () => writeAtomic(file, JSON.stringify(state, null, 2) + '\n') };
}

const mock = {
  async submit(ctx) {
    const { state, save } = mockState(ctx.root);
    state.submissions += 1;
    const id = `mock-${String(state.submissions).padStart(4, '0')}`;
    const p = ctx.request.prompt ?? '';
    state.jobs[id] = {
      model: ctx.modelId, kind: ctx.model.kind, take: ctx.take.target.dir + '/takes/' + ctx.take.id, polls: 0,
      needed: Number(/\[mock:polls=(\d+)\]/.exec(p)?.[1] ?? 1), fail: p.includes('[mock:fail]'), unknownCost: p.includes('[mock:unknown-cost]'),
      duration: ctx.request.params.duration_s ?? 2, count: ctx.request.params.count ?? 1, estimate: ctx.estimate,
      seed: Number.parseInt(createHash('sha256').update(id + p).digest('hex').slice(0, 6), 16) % 97,
    };
    save();
    return { jobId: id };
  },
  async status(ctx, job) {
    const { state, save } = mockState(ctx.root);
    const j = state.jobs[job.id];
    if (!j) return { state: 'failed', outputs: [], costUsd: null, costSource: 'unknown', error: `mock: unknown job ${job.id}` };
    j.polls += 1;
    save();
    if (j.polls < j.needed) return { state: j.polls === 1 ? 'queued' : 'running', outputs: [] };
    if (j.fail) return { state: 'failed', outputs: [], costUsd: 0, costSource: 'provider', error: 'mock: generation failed (requested with [mock:fail])' };
    const dir = join(ctx.root, '.studio-cache', 'mock-provider', 'out', job.id);
    mkdirSync(dir, { recursive: true });
    const outputs = [];
    if (j.kind === 'image') {
      for (let i = 0; i < j.count; i++) outputs.push({ data: png(320, 180, j.seed + i), contentType: 'image/png' });
    } else if (j.kind === 'audio') {
      outputs.push({ data: wav(j.duration, 220 + j.seed * 3), contentType: 'audio/wav' });
    } else {
      const file = join(dir, 'video.mp4');
      const [w, h] = (ctx.request.params.resolution && /^\d+x\d+$/.test(ctx.request.params.resolution) ? ctx.request.params.resolution : '320x180').split('x').map(Number);
      if (testVideo(file, { seconds: j.duration, width: w, height: h, fps: 24, seed: j.seed })) outputs.push({ file, contentType: 'video/mp4' });
      else outputs.push({ data: Buffer.from(`mock video placeholder ${job.id} (ffmpeg not installed)\n`), contentType: 'video/mp4', placeholder: true });
    }
    return { state: 'completed', outputs, costUsd: j.unknownCost ? null : j.estimate, costSource: j.unknownCost ? 'unknown' : 'provider', error: null };
  },
  async cancel() {
    return true;
  },
};

// --- fal (queue API) ---------------------------------------------------------------------
// POST {base}/{endpoint} -> request_id, status_url, response_url, cancel_url. The status and
// result URLs from the submit response are used as given (they differ from the endpoint path).

function falHeaders(ctx) {
  return { Authorization: `Key ${ctx.credential}`, 'Content-Type': 'application/json' };
}

// Local inputs are uploaded to fal storage and sent as URLs, which every model accepts (some
// refuse data URIs). Two steps, as in fal's docs and clients (checked 2026-12-06):
//   POST {upload_url}/storage/upload/initiate?storage_type=fal-cdn-v3 -> upload_url, file_url
//   PUT the bytes to upload_url (presigned: the key is never sent there)
// The expiry goes in a header on the first step. fal documents
// X-Fal-Object-Lifecycle-Preference for it; its JavaScript client sends X-Fal-Object-Lifecycle
// and its Python client both, so both are sent. fal returns nothing that confirms the expiry.
const FAL_UPLOAD_EXPIRES_S = 3600;
const FAL_UPLOAD_MAX = 90 * 1024 * 1024; // larger files need fal's multipart upload

async function falUpload(ctx) {
  const expires = ctx.provider.upload_expires_s ?? FAL_UPLOAD_EXPIRES_S;
  const base = (ctx.provider.upload_url || 'https://rest.fal.ai').replace(/\/$/, '');
  const startedAt = Date.now();
  const files = ctx.inputs.map((i) => ({ i, data: readFileSync(i.abs) }));
  for (const { i, data } of files) {
    if (sha256(data) !== i.sha256) throw new StudioError(`input ${i.path} changed while the job was prepared`);
    if (data.length > FAL_UPLOAD_MAX) throw new StudioError(`input ${i.path} is ${Math.ceil(data.length / 1048576)} MB; uploads are limited to ${FAL_UPLOAD_MAX / 1048576} MB`);
  }
  const urls = new Map();
  const lifecycle = JSON.stringify({ expiration_duration_seconds: expires });
  for (const { i, data } of files) {
    if (urls.has(i.sha256)) continue;
    const type = mediaType(i.abs);
    const r = await json(`${base}/storage/upload/initiate?storage_type=fal-cdn-v3`, {
      method: 'POST', headers: { ...falHeaders(ctx), 'X-Fal-Object-Lifecycle-Preference': lifecycle, 'X-Fal-Object-Lifecycle': lifecycle },
      // A neutral name: the local one may say more than the model needs.
      body: JSON.stringify({ file_name: `input-${urls.size + 1}${extname(i.abs).toLowerCase()}`, content_type: type }),
    });
    if (!urlAllowed(r?.upload_url) || !urlAllowed(r?.file_url)) throw new StudioError('fal storage returned no usable upload_url and file_url');
    let res;
    try {
      res = await http(r.upload_url, { method: 'PUT', headers: { 'Content-Type': type }, body: data, timeoutMs: 600000 });
    } catch (e) {
      throw new StudioError(`PUT to fal storage: ${/timed out/.test(e.message) ? 'timed out' : 'the connection failed'}`);
    }
    if (!res.ok) throw new StudioError(`PUT to fal storage: HTTP ${res.status}: ${errorText((await res.text()).slice(0, 2000))}`);
    urls.set(i.sha256, r.file_url);
  }
  // fal drops a job that no runner has started by this deadline, so a long queue cannot outlive
  // the inputs. A quarter of their lifetime is left for the runner to fetch them.
  const startTimeout = Math.floor(expires * 0.75 - (Date.now() - startedAt) / 1000);
  if (startTimeout < 60) throw new StudioError('the uploads took too long: the inputs would expire before the job could start (raise upload_expires_s in production/providers.yaml)');
  return { urls, startTimeout };
}

// falFailure: the recorded error, with what an expired or unreachable input means.
function falFailure(text, types, ctx) {
  const uploads = ctx.take.request.inputs.length > 0;
  if (uploads && types.includes('file_download_error')) return `${text} (uploaded inputs are deleted after ${ctx.provider.upload_expires_s ?? FAL_UPLOAD_EXPIRES_S}s; if the job ran later than that, generate again)`;
  if (uploads && types.includes('request_timeout')) return `${text} (a job that has not started before its uploaded inputs expire is dropped; generate again, or raise upload_expires_s in production/providers.yaml)`;
  return text;
}

function falInputs(ctx, body) {
  for (const i of ctx.inputs) {
    const spec = ctx.model.inputs[i.role];
    const v = ctx.uploaded.urls.get(i.sha256);
    if ((spec.max ?? 1) > 1) (body[spec.field] ??= []).push(v);
    else body[spec.field] = v;
  }
}

function findOutputs(result, paths) {
  const found = [];
  const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? o : Array.isArray(o) && /^\d+$/.test(k) ? o[Number(k)] : o[k]), obj);
  if (paths?.length) {
    for (const p of paths) {
      const v = get(result, p);
      for (const x of Array.isArray(v) ? v : [v]) {
        if (typeof x === 'string') found.push({ url: x });
        else if (x?.url) found.push({ url: x.url, contentType: x.content_type });
      }
    }
    return found;
  }
  const walk = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 4) return;
    if (typeof o.url === 'string' && /^https?:/.test(o.url)) {
      found.push({ url: o.url, contentType: o.content_type });
      return;
    }
    for (const v of Array.isArray(o) ? o : Object.values(o)) walk(v, depth + 1);
  };
  walk(result, 0);
  return found;
}

const fal = {
  upload: falUpload,
  async submit(ctx) {
    const base = (ctx.provider.base_url || 'https://queue.fal.run').replace(/\/$/, '');
    const body = mapParams(ctx.model, ctx.request);
    falInputs(ctx, body);
    const headers = falHeaders(ctx);
    if (ctx.inputs.length) headers['X-Fal-Request-Start-Timeout'] = String(ctx.uploaded.startTimeout);
    const r = await json(`${base}/${ctx.model.endpoint}`, { method: 'POST', headers, body: JSON.stringify(body) });
    if (!r?.request_id) throw new StudioError('fal: the submit response has no request_id');
    return { jobId: r.request_id, statusUrl: r.status_url ?? null, responseUrl: r.response_url ?? null, cancelUrl: r.cancel_url ?? null };
  },
  async status(ctx, job) {
    if (!job.status_url || !job.response_url) throw new StudioError('fal: the take has no status_url/response_url recorded');
    const s = await json(job.status_url, { headers: falHeaders(ctx) });
    if (s.status === 'IN_QUEUE') return { state: 'queued', outputs: [] };
    if (s.status === 'IN_PROGRESS') return { state: 'running', outputs: [] };
    if (s.status !== 'COMPLETED') return { state: 'running', outputs: [], note: `unrecognized fal status ${String(s.status).slice(0, 40)}` };
    // A failed job may still be billed (fal charges input errors a runner spent time on), so
    // without a billing event its cost is unknown and stays counted at the estimate.
    const failed = async (text, types) => {
      const c = await falCost(ctx, job);
      return { state: 'failed', outputs: [], ...(c.costSource === 'provider' ? c : { costUsd: null, costSource: 'unknown' }), error: falFailure(text, types, ctx) };
    };
    let result;
    try {
      result = await json(job.response_url, { headers: falHeaders(ctx) });
    } catch (e) {
      // The status has a summary; the result has the model's own error, such as which input.
      if (!e.status) throw e; // no answer: the next poll fetches the result again
      return failed(e.message, [s.error_type, ...(e.types ?? [])]);
    }
    if (s.error) return failed(`fal: ${s.error_type ? `${errorText(s.error_type)} ` : ''}${errorText(s.error)}`, [s.error_type]);
    const outputs = findOutputs(result, ctx.model.output_paths).map((o) => ({ ...o, auth: false }));
    const cost = await falCost(ctx, job);
    if (!outputs.length) return { state: 'failed', outputs: [], ...cost, error: 'fal: the result contains no output URL (set output_paths for this model in providers.yaml)' };
    return { state: 'completed', outputs, ...cost, error: null };
  },
  async cancel(ctx, job) {
    if (!job.cancel_url) return false;
    await http(job.cancel_url, { method: 'PUT', headers: falHeaders(ctx) });
    return true;
  },
};

// falCost: the billed cost from fal's billing events when a billing key is configured
// (providers.<id>.billing_credential_env); otherwise the estimate stands.
async function falCost(ctx, job) {
  const key = ctx.billingCredential;
  if (!key) return { costUsd: null, costSource: 'estimate' };
  try {
    const base = 'https://api.fal.ai/v1';
    const r = await json(`${base}/models/billing-events?request_id=${encodeURIComponent(job.id)}`, { headers: { Authorization: `Key ${key}` } });
    const events = Array.isArray(r?.billing_events) ? r.billing_events : [];
    if (!events.length) return { costUsd: null, costSource: 'estimate' };
    const total = events.reduce((s, e) => s + Number(e.cost_total ?? 0), 0);
    return Number.isFinite(total) ? { costUsd: total, costSource: 'provider' } : { costUsd: null, costSource: 'estimate' };
  } catch {
    return { costUsd: null, costSource: 'estimate' };
  }
}

// --- OpenRouter --------------------------------------------------------------------------
// Video: POST {base}/videos (async; poll polling_url; usage.cost). Images: POST {base}/images
// (synchronous; b64_json; usage.cost). Failed generations are not billed.

function orHeaders(ctx) {
  return { Authorization: `Bearer ${ctx.credential}`, 'Content-Type': 'application/json' };
}

function orInputs(ctx, body) {
  for (const i of ctx.inputs) {
    const ref = { type: 'image_url', image_url: { url: dataUri(i.abs) } };
    if (i.role === 'first_frame' || i.role === 'last_frame') (body.frame_images ??= []).push({ ...ref, frame_type: i.role });
    else (body.input_references ??= []).push(ref);
  }
}

const openrouter = {
  async submit(ctx) {
    const base = (ctx.provider.base_url || 'https://openrouter.ai/api/v1').replace(/\/$/, '');
    const body = { model: ctx.model.endpoint, ...mapParams(ctx.model, ctx.request) };
    orInputs(ctx, body);
    if (ctx.model.kind === 'image') {
      body.response_format = 'b64_json';
      const r = await json(`${base}/images`, { method: 'POST', headers: orHeaders(ctx), body: JSON.stringify(body), timeoutMs: 600000 });
      const outputs = (r?.data ?? []).map((d) => (d.b64_json ? { data: Buffer.from(d.b64_json, 'base64'), contentType: d.media_type ?? 'image/png' } : { url: d.url, contentType: d.media_type, auth: false }));
      const cost = typeof r?.usage?.cost === 'number' ? { costUsd: r.usage.cost, costSource: 'provider' } : { costUsd: null, costSource: 'estimate' };
      const id = `or-img-${createHash('sha256').update(JSON.stringify(r?.created ?? '') + ctx.take.idempotency_key).digest('hex').slice(0, 16)}`;
      return { jobId: id, immediate: { state: outputs.length ? 'completed' : 'failed', outputs, ...cost, error: outputs.length ? null : 'openrouter: no image in the response' } };
    }
    if (ctx.model.kind !== 'video') throw new StudioError(`openrouter adapter: '${ctx.model.kind}' models are not supported yet (use fal for audio)`);
    const r = await json(`${base}/videos`, { method: 'POST', headers: orHeaders(ctx), body: JSON.stringify(body) });
    if (!r?.id) throw new StudioError('openrouter: the submit response has no id');
    return { jobId: r.id, statusUrl: r.polling_url ?? `${base}/videos/${r.id}` };
  },
  async status(ctx, job) {
    const base = (ctx.provider.base_url || 'https://openrouter.ai/api/v1').replace(/\/$/, '');
    const r = await json(job.status_url || `${base}/videos/${job.id}`, { headers: orHeaders(ctx) });
    const cost = typeof r?.usage?.cost === 'number' ? { costUsd: r.usage.cost, costSource: 'provider' } : { costUsd: null, costSource: 'estimate' };
    if (r.status === 'pending') return { state: 'queued', outputs: [] };
    if (r.status === 'in_progress') return { state: 'running', outputs: [] };
    if (r.status === 'failed' || r.status === 'expired') return { state: 'failed', outputs: [], costUsd: 0, costSource: 'provider', error: `openrouter: ${r.status}${r.error ? `: ${errorText(r.error.message ?? r.error)}` : ''}` };
    if (r.status === 'cancelled') return { state: 'cancelled', outputs: [], costUsd: 0, costSource: 'provider', error: 'openrouter: cancelled' };
    if (r.status !== 'completed') return { state: 'running', outputs: [] };
    const signed = (r.urls ?? []).map((u) => ({ url: u, auth: false }));
    const unsigned = (r.unsigned_urls ?? []).map((u) => ({ url: u, auth: true }));
    const outputs = signed.length ? signed : unsigned;
    if (!outputs.length) return { state: 'failed', outputs: [], ...cost, error: 'openrouter: completed without output URLs' };
    return { state: 'completed', outputs, ...cost, error: null };
  },
};

export const ADAPTERS = { mock, fal, openrouter };

export function adapterFor(provider) {
  const a = ADAPTERS[provider.type];
  if (!a) throw new StudioError(`no adapter for provider type '${provider.type}'`);
  return a;
}

export function authHeader(provider, credential) {
  if (!credential) return null;
  if (provider.type === 'fal') return { Authorization: `Key ${credential}` };
  if (provider.type === 'openrouter') return { Authorization: `Bearer ${credential}` };
  return null;
}
