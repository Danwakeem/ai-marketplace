// Deterministic media tooling: ffprobe metadata, ffmpeg runs, frame extraction, contact
// sheets, animatics, and the placeholder media the mock provider produces. FFmpeg is found
// on PATH (or STUDIO_FFMPEG / STUDIO_FFPROBE); nothing here downloads or installs anything.

import { spawnSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, extname } from 'node:path';
import { StudioError } from './project.mjs';

export function ffmpegBin() {
  return process.env.STUDIO_FFMPEG || 'ffmpeg';
}
export function ffprobeBin() {
  return process.env.STUDIO_FFPROBE || 'ffprobe';
}

export function have(bin) {
  const r = spawnSync(bin, ['-version'], { stdio: 'ignore' });
  return r.status === 0;
}

// run: execute a tool with an argument vector (never through a shell).
export function run(bin, args, { quiet = true } = {}) {
  const r = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new StudioError(`${bin}: ${r.error.code === 'ENOENT' ? 'not found on PATH' : r.error.message}`);
  if (r.status !== 0) {
    const tail = (r.stderr || '').trim().split('\n').slice(-6).join('\n');
    throw new StudioError(`${bin} failed (exit ${r.status}):\n${tail}`);
  }
  if (!quiet && r.stderr) process.stderr.write(r.stderr);
  return r.stdout;
}

// probe: duration, size, fps and streams of a media file, or null without ffprobe.
export function probe(path) {
  if (!have(ffprobeBin())) return null;
  let info;
  try {
    info = JSON.parse(run(ffprobeBin(), ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path]));
  } catch {
    return null;
  }
  const v = (info.streams || []).find((s) => s.codec_type === 'video');
  const a = (info.streams || []).find((s) => s.codec_type === 'audio');
  const fps = v?.avg_frame_rate && v.avg_frame_rate !== '0/0' ? evalRate(v.avg_frame_rate) : null;
  const dur = Number(info.format?.duration ?? v?.duration ?? a?.duration);
  return {
    duration_s: Number.isFinite(dur) ? Math.round(dur * 1000) / 1000 : null,
    width: v?.width ?? null,
    height: v?.height ?? null,
    fps: fps ? Math.round(fps * 1000) / 1000 : null,
    has_audio: !!a,
    has_video: !!v,
  };
}

function evalRate(r) {
  const [n, d] = r.split('/').map(Number);
  return d ? n / d : n;
}

const TYPES = {
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.flac': 'audio/flac',
  '.srt': 'application/x-subrip', '.json': 'application/json',
};

export function mediaType(path) {
  return TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

// extensionFor: a safe file extension for a provider-declared content type or URL.
export function extensionFor(contentType, url, kind) {
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  for (const [ext, t] of Object.entries(TYPES)) if (t === ct && ext !== '.json' && ext !== '.srt') return ext;
  try {
    const e = extname(new URL(url).pathname).toLowerCase();
    if (TYPES[e] && e !== '.json' && e !== '.srt') return e;
  } catch {
    /* data or unparsable URL */
  }
  return { video: '.mp4', image: '.png', audio: '.wav' }[kind] ?? '.bin';
}

// --- placeholder media (mock provider, animatic cards) ---------------------------------

function crc32(buf) {
  let c;
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

// png: a deterministic RGB test card (gradient plus a band whose position encodes `seed`).
export function png(width, height, seed = 0) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  const band = (seed * 37) % Math.max(1, height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const i = row + 1 + x * 3;
      const inBand = Math.abs(y - band) < Math.max(2, height / 20);
      raw[i] = inBand ? 250 : (x * 255) / width + seed * 40;
      raw[i + 1] = inBand ? 250 : (y * 255) / height;
      raw[i + 2] = inBand ? 250 : 128 + ((seed * 53) % 120);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// wav: a deterministic 16-bit mono tone.
export function wav(seconds, hz = 440, rate = 22050) {
  const n = Math.max(1, Math.round(seconds * rate));
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 8000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// testVideo: a deterministic test-pattern clip with ffmpeg (null when ffmpeg is missing).
export function testVideo(dest, { seconds, width, height, fps, seed = 0, audio = false }) {
  if (!have(ffmpegBin())) return false;
  mkdirSync(dirname(dest), { recursive: true });
  const build = (codec) => {
    const args = ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=${width}x${height}:rate=${fps}:duration=${seconds}`];
    if (audio) args.push('-f', 'lavfi', '-i', `sine=frequency=${300 + seed * 50}:duration=${seconds}`);
    args.push('-vf', `hue=h=${(seed * 47) % 360}`, '-pix_fmt', 'yuv420p', ...codec, '-bitexact');
    if (audio) args.push('-c:a', 'aac', '-shortest');
    args.push('-map_metadata', '-1', dest);
    return args;
  };
  try {
    run(ffmpegBin(), build(['-c:v', 'libx264', '-preset', 'ultrafast']));
  } catch {
    // Builds without libx264: the built-in MPEG-4 encoder.
    run(ffmpegBin(), build(['-c:v', 'mpeg4', '-q:v', '5']));
  }
  return true;
}

// --- review helpers ---------------------------------------------------------------------

// extractFrames: still frames at a fixed rate into dir (frame-0001.png, ...).
export function extractFrames(src, dir, fps = 2) {
  mkdirSync(dir, { recursive: true });
  run(ffmpegBin(), ['-v', 'error', '-y', '-i', src, '-vf', `fps=${fps}`, `${dir}/frame-%04d.png`]);
}

// contactSheet: one image with `cols x rows` evenly spaced frames, for multimodal review.
export function contactSheet(src, dest, { cols = 4, rows = 3, width = 320 } = {}) {
  const info = probe(src);
  if (!info?.duration_s) throw new StudioError(`cannot read the duration of ${src}`);
  const n = cols * rows;
  const rate = n / info.duration_s;
  mkdirSync(dirname(dest), { recursive: true });
  run(ffmpegBin(), ['-v', 'error', '-y', '-i', src, '-vf', `fps=${rate},scale=${width}:-2,tile=${cols}x${rows}`, '-frames:v', '1', dest]);
}

// stillClip: a still image held for `seconds` (animatic panels).
export function stillClip(image, dest, { seconds, width, height, fps }) {
  mkdirSync(dirname(dest), { recursive: true });
  run(ffmpegBin(), [
    '-v', 'error', '-y', '-loop', '1', '-t', String(seconds), '-i', image,
    '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-bitexact', '-map_metadata', '-1', dest,
  ]);
}

export function ensureDir(p) {
  if (!existsSync(p)) mkdirSync(p, { recursive: true });
}

export function writeFile(p, data) {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, data);
}
