#!/usr/bin/env node
// OPT-IN live check of fal's storage expiry. It uploads a few bytes of text with a 60-second
// expiry, once per way of sending it, and watches whether each file disappears. It runs no
// model. Like tests/studio-live-smoke.ts it never runs in scripts/check or CI.
//
//   STUDIO_LIVE=1 FAL_KEY=... node tests/studio-live-upload.ts
//   STUDIO_LIVE_WAIT_S=900   how long to watch (default 900)
//
// The studio sends both headers; that is safe when the line 'both' says deleted. Files that
// outlive the check are deleted through fal's API when the key allows it. URLs are not printed.

if (process.env.STUDIO_LIVE !== '1' || !process.env.FAL_KEY) {
  console.error('studio live upload: not run (it contacts fal with your key). Set STUDIO_LIVE=1 and FAL_KEY.');
  process.exit(2);
}
const auth = { Authorization: `Key ${process.env.FAL_KEY}`, 'Content-Type': 'application/json' };
const REST = 'https://rest.fal.ai/storage';
const EXPIRES = 60;
const value = JSON.stringify({ expiration_duration_seconds: EXPIRES });
const ways: Record<string, Record<string, string>> = {
  both: { 'X-Fal-Object-Lifecycle-Preference': value, 'X-Fal-Object-Lifecycle': value },
  'X-Fal-Object-Lifecycle-Preference': { 'X-Fal-Object-Lifecycle-Preference': value },
  'X-Fal-Object-Lifecycle': { 'X-Fal-Object-Lifecycle': value },
  'neither (account default)': {},
};
const opts = { redirect: 'manual' as const };
// A query string per request, so a cached copy at the edge does not answer.
const readable = async (url: string) => {
  const r = await fetch(`${url}?check=${Date.now()}`, { ...opts, headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(30000) });
  await r.arrayBuffer();
  return r.ok;
};

const files: { way: string; url: string; gone: number | null }[] = [];
for (const [way, headers] of Object.entries(ways)) {
  const init = await fetch(`${REST}/upload/initiate?storage_type=fal-cdn-v3`, { ...opts, method: 'POST', headers: { ...auth, ...headers }, body: JSON.stringify({ file_name: 'expiry-check.txt', content_type: 'text/plain' }) });
  if (!init.ok) throw new Error(`initiate (${way}): HTTP ${init.status}`);
  const { upload_url, file_url } = (await init.json()) as { upload_url: string; file_url: string };
  const put = await fetch(upload_url, { ...opts, method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: `expiry check ${way}\n` });
  if (!put.ok) throw new Error(`upload (${way}): HTTP ${put.status}`);
  if (!(await readable(file_url))) throw new Error(`upload (${way}): the file is not readable after uploading, so its expiry cannot be observed`);
  files.push({ way, url: file_url, gone: null });
  console.log(`uploaded  ${way}`);
}

const start = Date.now();
const wait = Number(process.env.STUDIO_LIVE_WAIT_S ?? 900) * 1000;
while (Date.now() - start < wait && files.some((f) => f.gone === null && !f.way.startsWith('neither'))) {
  await new Promise((r) => setTimeout(r, 15000));
  for (const f of files) if (f.gone === null && !(await readable(f.url))) f.gone = Math.round((Date.now() - start) / 1000);
}

console.log(`\nexpiry of ${EXPIRES}s, watched for ${Math.round((Date.now() - start) / 1000)}s:`);
for (const f of files) {
  let line = f.gone === null ? 'STILL READABLE' : `deleted (seen after ${f.gone}s)`;
  if (f.gone === null) {
    const del = await fetch(`${REST}/files/delete`, { ...opts, method: 'POST', headers: auth, body: JSON.stringify({ file_url: f.url }) });
    line += del.ok ? '; deleted now' : `; could not delete it (HTTP ${del.status}): remove it in the fal dashboard`;
  }
  console.log(`  ${f.way.padEnd(36)} ${line}`);
}
process.exit(files[0].gone === null ? 1 : 0);
