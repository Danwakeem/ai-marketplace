// Unit and integration tests for the studio tooling's building blocks: the strict YAML
// subset, the schema validator, the shipped schemas and templates, and the provider
// adapters against local fake HTTP servers (no network, no credentials).

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, readdirSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cleanup } from './helpers.ts';
import { production, studio, ok, editYaml, takeYaml, shotYaml, fillShot, live, LIB, SETUP, STUDIO, parseYaml, dumpYaml, ledger } from './studio.helpers.ts';
// @ts-ignore: plain JavaScript shipped with the plugin
import { validate } from '../plugins/animation-studio/skills/animation-studio-setup/templates/managed/scripts/studio-lib/schema.mjs';
// @ts-ignore: plain JavaScript shipped with the plugin
import { urlAllowed, mapParams, capabilityProblems, estimate, errorText, takesPrompt } from '../plugins/animation-studio/skills/animation-studio-setup/templates/managed/scripts/studio-lib/providers.mjs';

after(cleanup);
const SCHEMAS = join(SETUP, 'templates', 'managed', 'production', 'schemas');
const schema = (n: string) => JSON.parse(readFileSync(join(SCHEMAS, `${n}.schema.json`), 'utf8'));

test('YAML: round trip, block scalars, flow collections, and strict errors', () => {
  const v = {
    schema: 'x@1', title: "Mina's kettle", ratio: '16:9', n: 4.5, i: 3, yes: 'yes', empty: [], obj: {}, nul: null,
    text: 'line one\n# not a comment\n\nline three\n', list: ['a', 'b, c', { k: 'v' }], nested: { deep: [1, 2] }, odd: '- dash', colon: 'a: b',
  };
  const text = dumpYaml(v);
  assert.deepEqual(parseYaml(text), v);
  assert.match(text, /^ratio: "16:9"$/m, 'quoted: YAML 1.1 tools read 16:9 as a number');
  assert.match(text, /^yes: "yes"$/m);
  assert.deepEqual(parseYaml('a: >-\n  one\n  two\nb: [x, {y: 1}]\n'), { a: 'one two', b: ['x', { y: 1 }] });
  for (const bad of ['a: &x 1', 'a: yes', 'a: b: c', 'a:\n\tb: 1', 'a: 1\na: 2', 'a: [1, 2', 'a: "x" y', '---\na: 1\n---\nb: 2', 'a: *ref']) {
    assert.throws(() => parseYaml(bad), /line \d+/, JSON.stringify(bad));
  }
});

test('schema validator: keywords, refs, and refusal of unknown keywords', () => {
  const s = { $id: 't', type: 'object', additionalProperties: false, required: ['a'], properties: { a: { $ref: '#/$defs/n' }, b: { enum: ['x'] } }, $defs: { n: { type: 'integer', minimum: 1 } } };
  assert.deepEqual(validate(s, { a: 2 }), []);
  assert.deepEqual(validate(s, { a: 0, b: 'y', c: 1 }), ["a: 0 is less than 1", 'b: "y" is not one of "x"', "(root): unknown field 'c'"]);
  assert.deepEqual(validate(s, {}), ["(root): 'a' is required"]);
  assert.throws(() => validate({ format: 'date' }, 'x'), /unsupported keyword 'format'/);
});

test('every shipped schema is versioned, and every seed manifest validates', () => {
  const names = readdirSync(SCHEMAS).map((f) => f.replace('.schema.json', '')).sort();
  assert.deepEqual(names, ['approval', 'catalog', 'ledger-entry', 'production', 'providers', 'review', 'scene', 'shot', 'take', 'timeline']);
  for (const n of names) assert.equal(schema(n).$id, `animation-studio/${n}@1`);
  const seeds = join(SETUP, 'templates', 'seed', 'production');
  const fill = (t: string) => t.replaceAll('@@PROJECT@@', 'film').replaceAll('@@TITLE@@', 'Film');
  for (const [file, kind] of [['production.yaml', 'production'], ['providers.yaml', 'providers'], ['assets/catalog.yaml', 'catalog'], ['edits/main.yaml', 'timeline']]) {
    assert.deepEqual(validate(schema(kind), parseYaml(fill(readFileSync(join(seeds, file), 'utf8')))), [], file);
  }
});

test('the registry examples are valid registry entries', () => {
  const examples = parseYaml(readFileSync(join(STUDIO, 'skills', 'studio-providers', 'references', 'registry-examples.yaml'), 'utf8'));
  const doc = { schema: 'animation-studio/providers@1', providers: { fal: { type: 'fal', credential_env: 'FAL_KEY' }, openrouter: { type: 'openrouter', credential_env: 'OPENROUTER_API_KEY' } }, models: examples };
  assert.deepEqual(validate(schema('providers'), doc), []);
  for (const [id, m] of Object.entries<any>(examples)) {
    assert.ok(m.verified && /2026-\d\d-\d\d/.test(m.verified), `${id}: verified date`);
    assert.equal(m.pricing.per, 'unknown', `${id}: prices are never guessed`);
  }
});

test('capability checks and parameter mapping', () => {
  const model = { kind: 'video', capabilities: ['image-to-video'], inputs: { first_frame: { field: 'image_url' } }, params: { duration_s: 'duration:string' }, fixed: { audio: false }, limits: { durations_s: [5, 10] }, pricing: { per: 'second', usd: 0.1 } };
  const req = { prompt: 'p', params: { duration_s: 5 } };
  assert.deepEqual(capabilityProblems(model, 'image-to-video', req, [{ role: 'first_frame' }]), []);
  assert.match(capabilityProblems(model, 'first-last-frame', req, [{ role: 'first_frame' }, { role: 'last_frame' }]).join(';'), /does not list capability.*does not accept input role 'last_frame'/);
  assert.match(capabilityProblems(model, 'image-to-video', { prompt: 'p', params: { duration_s: 7 } }, [{ role: 'first_frame' }]).join(), /not one of the model's durations \(5, 10\)/);
  assert.deepEqual(mapParams(model, req), { audio: false, prompt: 'p', duration: '5' });
  assert.equal(estimate(model, req), 0.5);
  assert.ok(urlAllowed('https://cdn.example.com/x.mp4'));
  assert.ok(urlAllowed('http://127.0.0.1:9/x'));
  for (const bad of ['http://example.com/x', 'file:///etc/passwd', 'https://user:pw@example.com/', 'ftp://x/y', 'not a url']) assert.ok(!urlAllowed(bad), bad);
});

// --- adapters against fake providers ---------------------------------------------------

interface Seen {
  method: string;
  url: string;
  auth: string | undefined;
  headers: Record<string, any>;
  body: any;
}

async function fakeServer(handler: (req: IncomingMessage, body: any, res: ServerResponse, base: string) => void) {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const body = !raw.length ? null : req.method === 'PUT' ? raw : JSON.parse(raw.toString());
      seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, headers: req.headers, body });
      handler(req, body, res, base);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  return { base, seen, close: () => new Promise((r) => server.close(r)) };
}

const send = (res: ServerResponse, code: number, data: any, type = 'application/json') => {
  res.writeHead(code, { 'content-type': type });
  res.end(typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
};

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

async function providerProduction(type: 'fal' | 'openrouter', base: string, model: any) {
  const repo = production(live);
  editYaml(repo, 'production/production.yaml', (p) => {
    p.generation.allowed_providers = ['mock', type];
  });
  editYaml(repo, 'production/providers.yaml', (d) => {
    d.providers[type] = { type, credential_env: type === 'fal' ? 'FAL_KEY' : 'OPENROUTER_API_KEY', base_url: base };
    d.models.remote = { provider: type, ...model };
  });
  await ok(repo, ['request', 'budget', '--usd', '1', '--reason', 'x']);
  await ok(repo, ['approve', 'R-0001', '--yes']);
  return repo;
}

test('fal adapter: queue submit, status, result, download; key only to the provider; estimate cost', async () => {
  let polls = 0;
  const srv = await fakeServer((req, body, res, base) => {
    if (req.method === 'POST' && req.url === '/owner/app/sub') {
      return send(res, 200, { request_id: 'req-1', status_url: `${base}/owner/app/requests/req-1/status`, response_url: `${base}/owner/app/requests/req-1`, cancel_url: `${base}/owner/app/requests/req-1/cancel` });
    }
    if (req.url === '/owner/app/requests/req-1/status') return send(res, 200, { status: ++polls < 2 ? 'IN_QUEUE' : 'COMPLETED' });
    if (req.url === '/owner/app/requests/req-1') return send(res, 200, { images: [{ url: `${base}/files/out.png`, content_type: 'image/png' }] });
    if (req.url === '/files/out.png') return send(res, 200, PNG, 'image/png');
    send(res, 404, { detail: 'nope' });
  });
  try {
    const repo = await providerProduction('fal', srv.base, { endpoint: 'owner/app/sub', kind: 'image', capabilities: ['text-to-image'], params: { count: 'num_images:int' }, fixed: { safety: true }, pricing: { per: 'image', usd: 0.03 } });
    const env = { FAL_KEY: 'test-fal-key' };
    assert.match(await ok(repo, ['generate-media', 'audio/effects', '--model', 'remote', '--prompt', 'a cat', '--count', '2'], env), /submitted .* job req-1/);
    const submit = srv.seen.find((s) => s.method === 'POST')!;
    assert.equal(submit.auth, 'Key test-fal-key');
    assert.deepEqual(submit.body, { safety: true, prompt: 'a cat', num_images: 2 });
    let take = takeYaml(repo, 'audio/effects/takes/i001');
    assert.equal(take.job.id, 'req-1');
    assert.ok(take.job.status_url.endsWith('/status'), 'the status URL from the submit response is kept');
    assert.match(await ok(repo, ['jobs', 'poll'], env), /queued/);
    assert.match(await ok(repo, ['jobs', 'poll'], env), /completed\s+audio\/effects\/takes\/i001\s+output-1\.png\s+cost \$0\.06 \(estimate\)/);
    take = takeYaml(repo, 'audio/effects/takes/i001');
    assert.equal(take.outputs[0].bytes, PNG.length);
    assert.equal(take.cost.source, 'estimate');
    const download = srv.seen.find((s) => s.url === '/files/out.png')!;
    assert.equal(download.auth, undefined, 'no credential on output downloads');
    // Nothing secret is written anywhere.
    for (const f of ['production/audio/effects/takes/i001/take.yaml', 'production/ledger/ledger.jsonl']) assert.doesNotMatch(readFileSync(join(repo, f), 'utf8'), /test-fal-key/);
    assert.match(await ok(repo, ['check']), /0 error\(s\)/);
  } finally {
    await srv.close();
  }
});

test('fal adapter: refused requests release the reservation; untrusted output URLs are not fetched', async () => {
  const srv = await fakeServer((req, body, res, base) => {
    if (req.method === 'POST' && req.url === '/bad/model') return send(res, 422, { detail: 'prompt too long' });
    if (req.method === 'POST') return send(res, 200, { request_id: 'r2', status_url: `${base}/s`, response_url: `${base}/r` });
    if (req.url === '/s') return send(res, 200, { status: 'COMPLETED' });
    if (req.url === '/r') return send(res, 200, { image: { url: 'http://evil.example.com/x.png' } });
    send(res, 404, {});
  });
  try {
    const repo = await providerProduction('fal', srv.base, { endpoint: 'bad/model', kind: 'image', capabilities: ['text-to-image'], pricing: { per: 'image', usd: 0.03 } });
    const env = { FAL_KEY: 'k' };
    const r = await studio(repo, ['generate-media', 'audio/effects', '--model', 'remote', '--prompt', 'x'], env);
    assert.equal(r.code, 1);
    assert.match(r.out, /submit refused: .*HTTP 422: prompt too long/);
    assert.equal(takeYaml(repo, 'audio/effects/takes/i001').status, 'failed');
    assert.equal(JSON.parse(await ok(repo, ['cost', '--json'])).remaining_usd, 1);
    editYaml(repo, 'production/providers.yaml', (d) => {
      d.models.remote.endpoint = 'good/model';
    });
    await ok(repo, ['generate-media', 'audio/effects', '--model', 'remote', '--prompt', 'x'], env);
    assert.match(await ok(repo, ['jobs', 'poll'], env), /download failed .*only https URLs/);
    assert.equal(takeYaml(repo, 'audio/effects/takes/i002').status, 'queued', 'still in flight: a later poll can retry');
    assert.ok(!srv.seen.some((s) => s.url.includes('evil')));
  } finally {
    await srv.close();
  }
});

// --- fal storage uploads ---------------------------------------------------------------

const LIPSYNC = { endpoint: 'owner/lipsync', kind: 'video', capabilities: ['lip-sync'], inputs: { source_video: { field: 'video_url' }, audio: { field: 'audio_url' } }, params: {}, fixed: { sync_mode: 'cut_off' }, output_paths: ['video.url'], pricing: { per: 'second', usd: 0.1 } };
const VIDEO = Buffer.from([0, 1, 2, 250, 251, 252, 10, 13, 0]);
const AUDIO = Buffer.from('RIFF fake audio');

// falStorage: a fake fal with its queue, its storage API, and the presigned upload host on a
// second server (so a key sent there would be seen).
async function falStorage(opts: { initiate?: number; put?: number; result?: (res: ServerResponse, base: string) => void; status?: object } = {}) {
  const cdn = await fakeServer((req, _body, res) => (opts.put ? send(res, opts.put, { detail: 'storage is full' }) : send(res, 200, {})));
  let n = 0;
  const api = await fakeServer((req, body, res, base) => {
    if (req.url === '/storage/upload/initiate?storage_type=fal-cdn-v3') {
      if (opts.initiate) return send(res, opts.initiate, { detail: 'no uploads today' });
      n++;
      return send(res, 200, { upload_url: `${cdn.base}/put/secret-${n}?signature=s3cret`, file_url: `https://v3b.fal.media/files/b/secret-${n}/${body.file_name}` });
    }
    if (req.method === 'POST') return send(res, 200, { request_id: 'job-1', status_url: `${base}/s`, response_url: `${base}/r` });
    if (req.url === '/s') return send(res, 200, opts.status ?? { status: 'COMPLETED' });
    if (req.url === '/r') return opts.result ? opts.result(res, base) : send(res, 200, { video: { url: `${base}/out.mp4`, content_type: 'video/mp4' } });
    if (req.url === '/out.mp4') return send(res, 200, Buffer.from('fake mp4'), 'video/mp4');
    send(res, 404, {});
  });
  return { api, cdn, close: async () => { await api.close(); await cdn.close(); } };
}

// lipsyncShot: an approved lip-sync shot with a source video and audio attached, in revision.
async function lipsyncShot(api: string, provider: object = {}, model: object = {}) {
  const repo = await providerProduction('fal', api, { ...LIPSYNC, ...model });
  editYaml(repo, 'production/providers.yaml', (d) => Object.assign(d.providers.fal, { upload_url: api, ...provider }));
  await ok(repo, ['new', 'scene', 'sc01', '--title', 'S']);
  await ok(repo, ['new', 'shot', 'sc01-sh010', '--title', 'T', '--duration', '2']);
  fillShot(repo, 'sc01-sh010', (s) => {
    s.strategy = { capability: 'lip-sync', model: 'remote', notes: '' };
    s.limits = { max_attempts: 1, budget_usd: 1 };
  });
  mkdirSync(join(repo, 'production/proposals'), { recursive: true });
  for (const [role, name, data] of [['source_video', 'secret-title.mp4', VIDEO], ['audio', 'line.wav', AUDIO]] as const) {
    writeFileSync(join(repo, 'production/proposals', name), data);
    await ok(repo, ['reference', 'sc01-sh010', role, '--file', `proposals/${name}`]);
  }
  await ok(repo, ['shot', 'status', 'sc01-sh010', 'storyboarded']);
  await ok(repo, ['request', 'spec', 'sc01-sh010']);
  await ok(repo, ['approve', 'R-0002', '--yes']);
  await ok(repo, ['shot', 'status', 'sc01-sh010', 'revision', '--note', 'again']);
  return repo;
}
const KEY = { FAL_KEY: 'test-fal-key' };
const records = (repo: string) => spawnSync('grep', ['-rlE', 'secret-[0-9]|s3cret|fal\\.media', join(repo, 'production')], { encoding: 'utf8' }).stdout;

test('fal uploads: inputs go to storage with an expiry, the job gets URLs, and neither key nor URLs leak', async () => {
  const f = await falStorage();
  try {
    const repo = await lipsyncShot(f.api.base);
    await ok(repo, ['generate', 'sc01-sh010', '--dry-run'], KEY);
    assert.equal(f.api.seen.length, 0, 'a dry run uploads nothing');
    const out = await ok(repo, ['generate', 'sc01-sh010', '--prompt', 'they talk'], KEY);
    assert.match(out, /takes no prompt: yours is not sent or recorded/);
    const [a, b, submit] = f.api.seen;
    for (const s of [a, b]) {
      assert.equal(s.auth, 'Key test-fal-key');
      for (const h of ['x-fal-object-lifecycle-preference', 'x-fal-object-lifecycle']) assert.deepEqual(JSON.parse(s.headers[h]), { expiration_duration_seconds: 3600 }, h);
    }
    assert.deepEqual([a.body, b.body], [{ file_name: 'input-1.mp4', content_type: 'video/mp4' }, { file_name: 'input-2.wav', content_type: 'audio/wav' }]);
    assert.deepEqual(f.cdn.seen.map((s) => [s.method, s.auth, s.headers['content-type']]), [['PUT', undefined, 'video/mp4'], ['PUT', undefined, 'audio/wav']], 'no key at the upload host');
    assert.deepEqual(f.cdn.seen.map((s) => s.body), [VIDEO, AUDIO]);
    // No prompt field, no data URIs, and a start deadline inside the inputs' lifetime.
    assert.deepEqual(submit.body, { sync_mode: 'cut_off', video_url: 'https://v3b.fal.media/files/b/secret-1/input-1.mp4', audio_url: 'https://v3b.fal.media/files/b/secret-2/input-2.wav' });
    const deadline = Number(submit.headers['x-fal-request-start-timeout']);
    assert.ok(deadline > 2600 && deadline <= 2700, `start deadline ${deadline}`);
    assert.match(await ok(repo, ['jobs', 'poll'], KEY), /completed/);
    const take = takeYaml(repo, 'scenes/sc01/shots/sh010/takes/t002');
    assert.equal(take.request.prompt, '');
    assert.deepEqual(take.request.inputs.map((i: any) => Object.keys(i)), [['role', 'path', 'sha256'], ['role', 'path', 'sha256']]);
    assert.equal(records(repo), '', 'no uploaded URL in any record');
    assert.doesNotMatch(out, /secret|s3cret/);
    assert.match(await ok(repo, ['check']), /0 error\(s\)/);
  } finally {
    await f.close();
  }
});

test('fal uploads: a failed upload uses no attempt, no budget and leaves no take', async () => {
  for (const [opts, message] of [[{ initiate: 403 }, /uploading the inputs failed: .*HTTP 403: no uploads today\. No attempt or budget was used/], [{ put: 507 }, /uploading the inputs failed: PUT to fal storage: HTTP 507: .*storage is full/]] as const) {
    const f = await falStorage(opts);
    try {
      const repo = await lipsyncShot(f.api.base);
      const before = ledger(repo);
      const r = await studio(repo, ['generate', 'sc01-sh010'], KEY);
      assert.equal(r.code, 1);
      assert.match(r.out, message);
      assert.doesNotMatch(r.out, /secret|s3cret/);
      assert.ok(!f.api.seen.some((s) => s.url === '/owner/lipsync'), 'nothing was submitted');
      assert.deepEqual(ledger(repo), before);
      assert.ok(!existsSync(join(repo, 'production/scenes/sc01/shots/sh010/takes/t001')));
      assert.equal(shotYaml(repo, 'sc01-sh010').state.status, 'revision', 'the shot did not move');
    } finally {
      await f.close();
    }
  }
  // The same when storage does not answer at all.
  const repo = await lipsyncShot('http://127.0.0.1:9');
  assert.match((await studio(repo, ['generate', 'sc01-sh010'], KEY)).out, /uploading the inputs failed: .*No attempt or budget was used/);
  assert.ok(!existsSync(join(repo, 'production/scenes/sc01/shots/sh010/takes/t001')));
});

test('fal uploads: the expiry is a provider setting that cannot be turned off; only fal hosts get the key', async () => {
  const f = await falStorage();
  try {
    const repo = await lipsyncShot(f.api.base, { upload_expires_s: 1200 });
    await ok(repo, ['generate', 'sc01-sh010'], KEY);
    assert.equal(JSON.parse(f.api.seen[0].headers['x-fal-object-lifecycle-preference']).expiration_duration_seconds, 1200);
    assert.ok(Number(f.api.seen[2].headers['x-fal-request-start-timeout']) <= 900);
    for (const [patch, message] of [[{ upload_expires_s: 0 }, /upload_expires_s: 0 is less than 600/], [{ upload_expires_s: 31536000 }, /is more than 86400/], [{ upload_url: 'https://fal.ai.example.com' }, /upload_url: must be a fal host/], [{ upload_url: 'https://notfal.ai' }, /upload_url: must be a fal host/]] as const) {
      editYaml(repo, 'production/providers.yaml', (d) => Object.assign(d.providers.fal, { upload_url: f.api.base, upload_expires_s: 1200 }, patch));
      assert.match((await studio(repo, ['providers'])).out, message);
    }
  } finally {
    await f.close();
  }
});

test('fal errors: recorded in full without inputs; a rejected job stays counted; expired inputs are explained', async () => {
  const long = `must be a publicly accessible URL. ${'Details. '.repeat(60)}END`;
  const f = await falStorage({
    result: (res) => send(res, 422, { detail: [
      { loc: ['body', 'video_url'], msg: long, type: 'value_error', url: 'https://docs.fal.ai/errors#value_error', input: 'https://v3b.fal.media/files/b/secret-1/input-1.mp4' },
      { loc: ['body', 'audio_url'], msg: 'could not fetch https://v3b.fal.media/files/b/secret-2/input-2.wav', type: 'file_download_error', input: { audio_url: `data:audio/wav;base64,${'A'.repeat(5000)}` } },
    ] }),
  });
  try {
    const repo = await lipsyncShot(f.api.base);
    await ok(repo, ['generate', 'sc01-sh010'], KEY);
    await ok(repo, ['jobs', 'poll'], KEY);
    const t = takeYaml(repo, 'scenes/sc01/shots/sh010/takes/t001');
    assert.equal(t.status, 'failed');
    assert.ok(t.error.includes(`body.video_url: ${long} [value_error]`), t.error);
    assert.match(t.error, /body\.audio_url: could not fetch https:\/\/v3b\.fal\.media\/\[removed\] \[file_download_error\]/);
    assert.match(t.error, /uploaded inputs are deleted after 3600s/);
    assert.equal(records(repo).split('\n').filter((l) => l && !l.endsWith('take.yaml') && !l.endsWith('ledger.jsonl')).length, 0);
    assert.doesNotMatch(readFileSync(join(repo, 'production/scenes/sc01/shots/sh010/takes/t001/take.yaml'), 'utf8'), /secret-|AAAA/);
    // fal may bill an input error: it counts at the estimate, and as an attempt.
    assert.equal(t.cost.source, 'unknown');
    assert.equal(ledger(repo).at(-1).usd, 0.2);
    assert.match((await studio(repo, ['generate', 'sc01-sh010'], KEY)).out, /attempt limit reached \(1\/1/);
  } finally {
    await f.close();
  }
  const g = await falStorage({ status: { status: 'COMPLETED', error: 'Request timed out', error_type: 'request_timeout' }, result: (res) => send(res, 504, { detail: 'Request timed out', error_type: 'request_timeout' }) });
  try {
    const repo = await lipsyncShot(g.api.base);
    await ok(repo, ['generate', 'sc01-sh010'], KEY);
    assert.match(await ok(repo, ['jobs', 'poll'], KEY), /Request timed out \(a job that has not started before its uploaded inputs expire is dropped/);
  } finally {
    await g.close();
  }
  // No answer for a finished job is not a failure: the next poll fetches it again.
  let drop = true;
  const h = await falStorage({ result: (res, base) => {
    if (!drop) return send(res, 200, { video: { url: `${base}/out.mp4`, content_type: 'video/mp4' } });
    drop = false;
    res.destroy();
  } });
  try {
    const repo = await lipsyncShot(h.api.base);
    await ok(repo, ['generate', 'sc01-sh010'], KEY);
    assert.match(await ok(repo, ['jobs', 'poll'], KEY), /status check failed/);
    assert.match(await ok(repo, ['jobs', 'poll'], KEY), /completed/);
  } finally {
    await h.close();
  }
});

test('prompt field: sent by default, renamed or absent per model, and never to a lip-sync-only model', () => {
  const req = { prompt: 'p', params: {} };
  const m = (capabilities: string[], params?: object) => ({ capabilities, ...(params ? { params } : {}) });
  assert.deepEqual(mapParams(m(['image-to-video']), req), { prompt: 'p' });
  assert.deepEqual(mapParams(m(['image-to-video'], { prompt: 'text_prompt' }), req), { text_prompt: 'p' });
  assert.deepEqual(mapParams(m(['video-to-video'], { prompt: null }), req), {});
  assert.deepEqual(mapParams(m(['lip-sync'], {}), req), {});
  assert.deepEqual(mapParams(m(['lip-sync'], { prompt: 'prompt' }), req), { prompt: 'p' });
  assert.ok(takesPrompt(m(['lip-sync', 'video-to-video'])));
  assert.equal(errorText('Inline data: URIs are not supported'), 'Inline data: URIs are not supported');
  assert.equal(errorText({ reason: 'bad', input: 'x'.repeat(99) }), '{"reason":"bad"}');
  assert.match(errorText('x'.repeat(9000)), /\[1000 more characters\]$/);
});

test('OpenRouter adapter: async video with frame images, provider-reported cost, authenticated unsigned URLs only on its host', async () => {
  let polls = 0;
  const srv = await fakeServer((req, body, res, base) => {
    if (req.method === 'POST' && req.url === '/api/v1/videos') return send(res, 200, { id: 'vid-1', polling_url: `${base}/api/v1/videos/vid-1`, status: 'pending' });
    if (req.url === '/api/v1/videos/vid-1') {
      return send(res, 200, ++polls < 2 ? { status: 'in_progress' } : { status: 'completed', unsigned_urls: [`${base}/api/v1/videos/vid-1/content`], usage: { cost: 0.42 } });
    }
    if (req.url === '/api/v1/videos/vid-1/content') return send(res, 200, Buffer.from('fake mp4 bytes'), 'video/mp4');
    send(res, 404, {});
  });
  try {
    const repo = await providerProduction('openrouter', `${srv.base}/api/v1`, { endpoint: 'some/video-model', kind: 'video', capabilities: ['image-to-video', 'text-to-video'], inputs: { first_frame: {} }, params: { duration_s: 'duration:int', aspect_ratio: 'aspect_ratio' }, pricing: { per: 'second', usd: 0.1 } });
    await ok(repo, ['new', 'scene', 'sc01', '--title', 'S']);
    await ok(repo, ['new', 'shot', 'sc01-sh010', '--title', 'T', '--duration', '4']);
    // A first frame from a mock image job.
    await ok(repo, ['generate-media', 'scenes/sc01/shots/sh010/keyframes', '--model', 'mock-image', '--prompt', 'f']);
    await ok(repo, ['jobs', 'poll']);
    await ok(repo, ['keyframe', 'sc01-sh010', 'first_frame', '--from-take', 'scenes/sc01/shots/sh010/keyframes/takes/i001']);
    editYaml(repo, 'production/scenes/sc01/shots/sh010/shot.yaml', (d) => {
      Object.assign(d.spec, { purpose: 'p', actions: [{ order: 1, action: 'a' }], camera: { framing: 'f', angle: 'a', movement: 'm' }, lighting: 'l', acceptance: [{ id: 'AC1', criterion: 'c' }], limits: { max_attempts: 1, budget_usd: 0.5 } });
      d.spec.strategy = { capability: 'image-to-video', model: 'remote', notes: '' };
    });
    await ok(repo, ['shot', 'status', 'sc01-sh010', 'storyboarded']);
    await ok(repo, ['request', 'spec', 'sc01-sh010']);
    await ok(repo, ['approve', 'R-0002', '--yes']);
    const env = { OPENROUTER_API_KEY: 'or-test-key' };
    await ok(repo, ['generate', 'sc01-sh010', '--prompt', 'she turns'], env);
    const submit = srv.seen.find((s) => s.method === 'POST')!;
    assert.equal(submit.auth, 'Bearer or-test-key');
    assert.equal(submit.body.model, 'some/video-model');
    assert.equal(submit.body.duration, 4);
    assert.equal(submit.body.aspect_ratio, '16:9');
    assert.equal(submit.body.frame_images.length, 1);
    assert.equal(submit.body.frame_images[0].frame_type, 'first_frame');
    assert.match(submit.body.frame_images[0].image_url.url, /^data:image\/png;base64,/);
    await ok(repo, ['jobs', 'poll'], env);
    assert.match(await ok(repo, ['jobs', 'poll'], env), /completed .* cost \$0\.42 \(provider\)/);
    const dl = srv.seen.find((s) => s.url.endsWith('/content'))!;
    assert.equal(dl.auth, 'Bearer or-test-key', 'unsigned URLs on the provider host need the key');
    const t = takeYaml(repo, 'scenes/sc01/shots/sh010/takes/t001');
    assert.equal(t.cost.usd, 0.42);
    assert.equal(t.cost.source, 'provider');
    assert.equal(ledger(repo).filter((e) => e.type === 'charge').at(-1).usd, 0.42);
    // Attempt limit 1 is now used up.
    assert.match((await studio(repo, ['generate', 'sc01-sh010', '--prompt', 'again'], env)).out, /attempt limit reached \(1\/1/);
  } finally {
    await srv.close();
  }
});

test('the Blender blocking script is valid Python and touches only its arguments', () => {
  const script = readFileSync(join(SETUP, 'templates', 'managed', 'scripts', 'studio-blocking.py'), 'utf8');
  assert.doesNotMatch(script, /urllib|requests|subprocess|os\.system|exec\(|eval\(/, 'no network or process execution');
  const py = spawnSync('python3', ['-I', '-c', 'import ast,sys; ast.parse(sys.stdin.read())'], { input: script, encoding: 'utf8' });
  if (py.error) return; // python3 not installed: nothing more to check offline
  assert.equal(py.status, 0, py.stderr);
});

test('scaffold: idempotent, never overwrites, tracks managed files, and --update respects local edits', () => {
  const repo = production();
  const run = (...a: string[]) => spawnSync(process.execPath, [join(SETUP, 'scripts', 'studio-scaffold.mjs'), ...a], { cwd: repo, encoding: 'utf8' });
  const again = run();
  assert.equal(again.status, 0);
  assert.doesNotMatch(again.stdout, /^create/m);
  assert.match(again.stdout, /^keep\s+production\/production\.yaml/m);
  const status = run('--status');
  assert.match(status.stdout, /^ok\s+scripts\/studio-lib\/cli\.mjs/m);
  const lib = join(repo, 'scripts/studio-lib/report.mjs');
  const original = readFileSync(lib, 'utf8');
  writeFileSync(lib, original + '\n// local change\n');
  assert.match(run('--status').stdout, /^modified\s+scripts\/studio-lib\/report\.mjs/m);
  const upd = run('--update');
  assert.equal(upd.status, 1, 'a locally changed managed file is a conflict');
  assert.match(readFileSync(lib, 'utf8'), /local change/);
  assert.ok(existsSync(join(repo, '.animation-studio/managed.lock')));
  assert.equal(spawnSync(process.execPath, [join(SETUP, 'scripts', 'studio-scaffold.mjs')], { cwd: '/', encoding: 'utf8' }).status, 2, 'outside a git repository');
});
