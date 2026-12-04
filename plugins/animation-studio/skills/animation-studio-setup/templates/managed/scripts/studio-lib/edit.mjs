// Editorial tooling: timeline resolution, reproducible ffmpeg renders, animatics, review frames.
//
// A render only uses each shot's approved take, unless the timeline names another take and
// --draft is given: then the export is marked DRAFT in its name and manifest. Every render
// writes exports/<timeline>/<name>/render.json (inputs with sha256, the exact ffmpeg argument
// vector, tool versions) and render.sh, so it can be reproduced and audited.

import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  StudioError, prod, rel, inside, loadDoc, loadShot, saveShot, loadTake, sha256File, writeAtomic, now, listRequests,
  loadProduction, shotDir, saveDoc, withLock, specHash,
} from './project.mjs';
import { probe, run, ffmpegBin, have, png, stillClip, extractFrames, contactSheet } from './media.mjs';
import { transition } from './jobs.mjs';
import { latestReview } from './approvals.mjs';

export function loadTimeline(root, name) {
  const file = prod(root, 'edits', `${name}.yaml`);
  if (!existsSync(file)) throw new StudioError(`no timeline production/edits/${name}.yaml`, 2);
  return { file, doc: loadDoc(root, 'timeline', file) };
}

// resolveClips: each video entry as a concrete file with its provenance.
export function resolveClips(root, tl, { draft }) {
  return tl.video.map((c, i) => {
    const where = `video[${i}]`;
    if (c.path) {
      const abs = inside(root, c.path);
      if (!existsSync(abs)) throw new StudioError(`${where}: ${c.path} is not on this machine`);
      if (!c.sha256 || sha256File(abs) !== c.sha256) throw new StudioError(`${where}: ${c.path} does not match its pinned sha256`);
      return { ...c, abs, source: { path: c.path, sha256: c.sha256 }, approved: true };
    }
    const shot = loadShot(root, c.shot);
    const wanted = c.take ?? 'approved';
    const takeId = wanted === 'approved' ? shot.doc.state.approved_take : wanted;
    if (!takeId) throw new StudioError(`${where}: ${c.shot} has no approved take; nothing is substituted (approve a take, or name one and render with --draft)`);
    const approved = takeId === shot.doc.state.approved_take;
    if (!approved && !draft) throw new StudioError(`${where}: ${c.shot}/${takeId} is not the shot's approved take; unapproved footage renders only with --draft`);
    const tdir = join(shot.dir, 'takes', takeId);
    const take = loadTake(root, tdir);
    const out = take.outputs.find((o) => o.media_type.startsWith('video/'));
    if (!out) throw new StudioError(`${where}: ${c.shot}/${takeId} has no video output`);
    const abs = inside(root, out.path);
    if (!existsSync(abs)) throw new StudioError(`${where}: ${out.path} is not on this machine (\`scripts/studio media missing\`)`);
    if (sha256File(abs) !== out.sha256) throw new StudioError(`${where}: ${out.path} differs from its take record`);
    return { ...c, abs, take: takeId, source: { shot: c.shot, take: takeId, path: out.path, sha256: out.sha256 }, approved };
  });
}

function codecArgs(output) {
  const encoders = run(ffmpegBin(), ['-hide_banner', '-encoders']);
  const vc = output.video_codec;
  if (!encoders.includes(` ${vc} `)) throw new StudioError(`this ffmpeg has no '${vc}' encoder (timeline output.video_codec)`);
  const args = ['-c:v', vc];
  if (vc === 'libx264' || vc === 'libx265') args.push('-crf', String(output.crf), '-preset', 'medium');
  args.push('-pix_fmt', output.pix_fmt);
  return args;
}

// buildRender: the ffmpeg argument vector for a resolved timeline (pure; no execution).
export function buildRender(root, tl, clips, outFile) {
  const [W, H] = tl.output.resolution.split('x').map(Number);
  const fps = tl.output.fps;
  const args = ['-y', '-v', 'error'];
  const filters = [];
  let acc = null;
  let accDur = 0;
  const clipAudio = [];
  clips.forEach((c, i) => {
    const info = probe(c.abs);
    if (!info?.duration_s) throw new StudioError(`video[${i}]: cannot read the duration of ${rel(root, c.abs)} (is ffprobe installed?)`);
    const inS = c.in_s ?? 0;
    const outS = c.out_s ?? info.duration_s;
    if (outS <= inS || outS > info.duration_s + 0.05) throw new StudioError(`video[${i}]: in ${inS}s / out ${outS}s is outside the clip (0–${info.duration_s}s)`);
    const dur = Math.round((outS - inS) * 1000) / 1000;
    args.push('-ss', String(inS), '-t', String(dur), '-i', c.abs);
    filters.push(`[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS[v${i}]`);
    const tr = c.transition ?? { type: 'cut' };
    let start = accDur;
    if (acc === null) {
      if (tr.type === 'fade-from-black' && tr.duration_s > 0) {
        filters.push(`[v${i}]fade=t=in:st=0:d=${tr.duration_s}[f${i}]`);
        acc = `f${i}`;
      } else acc = `v${i}`;
      accDur = dur;
    } else if (tr.type === 'crossfade' && tr.duration_s > 0) {
      const d = Math.min(tr.duration_s, dur, accDur);
      const offset = Math.round((accDur - d) * 1000) / 1000;
      filters.push(`[${acc}][v${i}]xfade=transition=fade:duration=${d}:offset=${offset}[x${i}]`);
      acc = `x${i}`;
      start = offset;
      accDur = offset + dur;
    } else {
      filters.push(`[${acc}][v${i}]concat=n=2:v=1:a=0[c${i}]`);
      acc = `c${i}`;
      accDur += dur;
    }
    if (c.use_clip_audio) {
      if (!info.has_audio) throw new StudioError(`video[${i}]: use_clip_audio is set but the clip has no audio stream`);
      clipAudio.push({ input: i, start, dur });
    }
  });
  if (!clips.length) throw new StudioError('the timeline has no video clips');
  const audioLabels = [];
  clipAudio.forEach(({ input, start, dur }, k) => {
    const ms = Math.round(start * 1000);
    filters.push(`[${input}:a]atrim=0:${dur},asetpts=PTS-STARTPTS,aresample=${tl.output.audio_rate},adelay=${ms}|${ms}[ca${k}]`);
    audioLabels.push(`[ca${k}]`);
  });
  let n = clips.length;
  for (const a of tl.audio) {
    const abs = inside(root, a.path);
    if (!existsSync(abs)) throw new StudioError(`audio ${a.path} is not on this machine`);
    if (sha256File(abs) !== a.sha256) throw new StudioError(`audio ${a.path} does not match its pinned sha256`);
    args.push('-i', abs);
    const chain = [];
    const inS = a.in_s ?? 0;
    chain.push(a.duration_s ? `atrim=start=${inS}:duration=${a.duration_s}` : `atrim=start=${inS}`, 'asetpts=PTS-STARTPTS', `aresample=${tl.output.audio_rate}`);
    if (a.gain_db) chain.push(`volume=${a.gain_db}dB`);
    if (a.fade_in_s) chain.push(`afade=t=in:st=0:d=${a.fade_in_s}`);
    if (a.fade_out_s && a.duration_s) chain.push(`afade=t=out:st=${Math.max(0, a.duration_s - a.fade_out_s)}:d=${a.fade_out_s}`);
    const ms = Math.round(a.start_s * 1000);
    chain.push(`adelay=${ms}|${ms}`);
    filters.push(`[${n}:a]${chain.join(',')}[au${n}]`);
    audioLabels.push(`[au${n}]`);
    n++;
  }
  let subIndex = null;
  if (tl.subtitles) {
    const abs = inside(root, tl.subtitles.path);
    if (sha256File(abs) !== tl.subtitles.sha256) throw new StudioError(`subtitles ${tl.subtitles.path} do not match their pinned sha256`);
    args.push('-i', abs);
    subIndex = n++;
  }
  if (audioLabels.length) filters.push(`${audioLabels.join('')}amix=inputs=${audioLabels.length}:normalize=0:duration=longest,atrim=0:${accDur}[aout]`);
  args.push('-filter_complex', filters.join(';'), '-map', `[${acc}]`);
  if (audioLabels.length) args.push('-map', '[aout]', '-c:a', tl.output.audio_codec, '-ar', String(tl.output.audio_rate));
  if (subIndex !== null) args.push('-map', `${subIndex}:s`, '-c:s', 'mov_text', ...(tl.subtitles.language ? ['-metadata:s:s:0', `language=${tl.subtitles.language}`] : []));
  args.push(...codecArgs(tl.output), '-r', String(fps), '-t', String(accDur), '-movflags', '+faststart', '-map_metadata', '-1', outFile);
  return { args, duration_s: Math.round(accDur * 1000) / 1000 };
}

function shellQuote(s) {
  return /^[A-Za-z0-9_./:=+,@%-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// render: resolve, build, run (unless dry run) and record.
export function render(root, name, { draft = false, dryRun = false, out: outName } = {}) {
  const tl = loadTimeline(root, name);
  const clips = resolveClips(root, tl.doc, { draft });
  const unapproved = clips.filter((c) => !c.approved);
  const isDraft = draft || unapproved.length > 0;
  const lock = listRequests(root).find((r) => r.kind === 'timeline' && r.state === 'approved' && r.subject.timeline === name && r.subject.sha256 === sha256File(tl.file));
  const label = outName ?? `${name}${isDraft ? '-DRAFT' : lock ? '' : '-cut'}`;
  if (!/^[a-z0-9]+([-_][A-Za-z0-9]+)*$/.test(label)) throw new StudioError(`--out '${label}' must be a simple file name`, 2);
  const dir = prod(root, 'exports', name, label);
  const outFile = join(dir, `${label}.mp4`);
  if (!have(ffmpegBin())) throw new StudioError('ffmpeg is not installed: install it to render (the timeline and approvals are unaffected)');
  const { args, duration_s } = buildRender(root, tl.doc, clips, outFile);
  const lines = [];
  lines.push(`${dryRun ? 'would render' : 'rendering'} ${rel(root, outFile)} (${duration_s}s, ${clips.length} clip(s))${isDraft ? ' as DRAFT: contains unapproved takes' : ''}${lock ? ` from the cut locked by ${lock.id}` : ''}`);
  for (const c of clips) lines.push(`  ${c.source.shot ? `${c.source.shot}/${c.source.take}` : c.source.path}${c.approved ? '' : '  (NOT APPROVED)'}`);
  const cmd = [ffmpegBin(), ...args].map((a) => shellQuote(a.startsWith(root) ? a.replace(`${root}/`, '') : a)).join(' ');
  if (dryRun) {
    lines.push(`  ${cmd}`);
    return lines;
  }
  if (existsSync(outFile)) throw new StudioError(`${rel(root, outFile)} exists; exports are never overwritten (use --out NAME)`);
  mkdirSync(dir, { recursive: true });
  run(ffmpegBin(), args);
  const manifest = {
    timeline: name, timeline_sha256: sha256File(tl.file), locked_by: lock?.id ?? null, draft: isDraft, rendered_at: now(),
    output: { path: rel(root, outFile), sha256: sha256File(outFile), duration_s: probe(outFile)?.duration_s ?? duration_s },
    clips: clips.map((c) => ({ ...c.source, approved: c.approved, in_s: c.in_s ?? 0, out_s: c.out_s ?? null })),
    audio: tl.doc.audio.map((a) => ({ path: a.path, sha256: a.sha256 })),
    ffmpeg: run(ffmpegBin(), ['-version']).split('\n')[0],
    args: args.map((a) => (a.startsWith(root) ? a.replace(`${root}/`, '') : a)),
  };
  writeAtomic(join(dir, 'render.json'), JSON.stringify(manifest, null, 2) + '\n');
  writeAtomic(join(dir, 'render.sh'), `#!/usr/bin/env bash\n# Reproduces ${rel(root, outFile)} from the repository root. Generated by scripts/studio render.\nset -eu\ncd "$(dirname "$0")/../../../.."\n${cmd}\n`, 0o755);
  lines.push(`wrote ${rel(root, outFile)}, render.json, render.sh`);
  if (lock && !isDraft) {
    withLock(root, () => {
      for (const c of clips) {
        if (!c.source.shot) continue;
        const shot = loadShot(root, c.source.shot);
        if (shot.doc.state.status === 'approved') {
          transition(shot, 'edited', 'studio', `rendered in ${label}`);
          saveShot(root, shot);
        }
      }
    });
    lines.push('shots in the locked cut are now edited');
  }
  return lines;
}

// animatic: storyboard panels (or numbered cards) held for each shot's duration.
export function animatic(root, sceneId, { dryRun = false } = {}) {
  const scene = loadDoc(root, 'scene', prod(root, 'scenes', sceneId, 'scene.yaml'));
  const production = loadProduction(root);
  const [W, H] = production.format.resolution.split('x').map(Number);
  const fps = production.format.fps;
  const dir = prod(root, 'scenes', sceneId, 'animatic');
  const panels = [];
  scene.shots.forEach((sh, i) => {
    const shot = loadShot(root, `${sceneId}-${sh}`);
    const board = [join(shot.dir, 'references'), join(shot.dir, 'keyframes')]
      .flatMap((d) => (existsSync(d) ? readdirSync(d).filter((f) => /^(storyboard|first-frame)[^/]*\.(png|jpe?g|webp)$/.test(f)).sort().map((f) => join(d, f)) : []))[0];
    panels.push({ shot: shot.doc.id, image: board ?? null, seconds: shot.doc.spec.duration_s, seed: i });
  });
  const lines = panels.map((p) => `  ${p.shot} ${p.seconds}s ${p.image ? rel(root, p.image) : '(placeholder card: no storyboard panel yet)'}`);
  if (dryRun) return [`would build scenes/${sceneId}/animatic/animatic.mp4`, ...lines];
  if (!have(ffmpegBin())) throw new StudioError('ffmpeg is not installed');
  const work = join(root, '.studio-cache', 'animatic', sceneId);
  const parts = panels.map((p, i) => {
    let img = p.image;
    if (!img) {
      img = join(work, `card-${i}.png`);
      writeAtomic(img, png(Math.round(W / 4), Math.round(H / 4), p.seed));
    }
    const part = join(work, `part-${i}.mp4`);
    stillClip(img, part, { seconds: p.seconds, width: W, height: H, fps });
    return part;
  });
  mkdirSync(dir, { recursive: true });
  const list = join(work, 'list.txt');
  writeAtomic(list, parts.map((p) => `file '${p.replace(/'/g, `'\\''`)}'`).join('\n') + '\n');
  const out = join(dir, 'animatic.mp4');
  run(ffmpegBin(), ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', out]);
  writeAtomic(join(dir, 'animatic.json'), JSON.stringify({ scene: sceneId, built_at: now(), panels: panels.map((p) => ({ shot: p.shot, seconds: p.seconds, image: p.image ? rel(root, p.image) : null, image_sha256: p.image ? sha256File(p.image) : null })) }, null, 2) + '\n');
  return [`wrote ${rel(root, out)}`, ...lines];
}

// frames: review evidence for a take: stills and a contact sheet under reviews/evidence/.
export function frames(root, shotId, takeId, { fps = 2 } = {}) {
  const shot = loadShot(root, shotId);
  const take = loadTake(root, join(shot.dir, 'takes', takeId));
  const out = take.outputs.find((o) => o.media_type.startsWith('video/'));
  if (!out) throw new StudioError(`${shotId}/${takeId} has no video output`);
  const abs = inside(root, out.path);
  if (sha256File(abs) !== out.sha256) throw new StudioError(`${out.path} differs from its take record`);
  const dir = join(shot.dir, 'reviews', 'evidence', takeId);
  extractFrames(abs, join(dir, 'frames'), fps);
  contactSheet(abs, join(dir, 'contact-sheet.png'));
  const info = probe(abs);
  return [`frames at ${fps}/s: ${rel(root, join(dir, 'frames'))}/`, `contact sheet: ${rel(root, join(dir, 'contact-sheet.png'))}`, `media: ${JSON.stringify(info)}`];
}

// reviewInit: a review skeleton bound to the take's media hashes and spec version.
export function reviewInit(root, shotId, takeId, { agent, model }) {
  const shot = loadShot(root, shotId);
  const take = loadTake(root, join(shot.dir, 'takes', takeId));
  if (!['completed', 'approved', 'rejected'].includes(take.status)) throw new StudioError(`${shotId}/${takeId} is '${take.status}'; review finished takes`);
  if (take.spec_version !== shot.doc.spec_version) throw new StudioError(`${shotId}/${takeId} was made for spec v${take.spec_version}; the shot is at v${shot.doc.spec_version}`);
  const prev = latestReview(root, shotId, takeId);
  const n = prev ? Number(/-r(\d+)\.yaml$/.exec(prev.file)[1]) + 1 : 1;
  const id = `${takeId}-r${n}`;
  const file = join(shot.dir, 'reviews', `${id}.yaml`);
  const doc = {
    schema: 'animation-studio/review@1', id, shot: shotId, take: takeId, spec_version: take.spec_version, spec_sha256: take.spec_sha256,
    media: take.outputs.map((o) => ({ path: o.path, sha256: o.sha256 })), reviewer: { agent: agent ?? 'continuity-supervisor', model: model ?? 'unrecorded' },
    created_at: now(), methods: ['pending'], evidence: [],
    criteria: shot.doc.spec.acceptance.map((a) => ({ id: a.id, criterion: a.criterion, result: 'uncertain', evidence: '' })),
    checks: Object.fromEntries(['identity', 'action', 'visual_consistency', 'camera', 'object_permanence', 'timing', 'continuity'].map((k) => [k, { result: 'uncertain', note: '' }])),
    findings: [], limitations: ['review not started'], confidence: 'low', recommendation: 'pending', summary: '',
  };
  if (specHash(shot.doc) !== take.spec_sha256) throw new StudioError(`${shotId}: the spec changed since ${takeId} was generated`);
  saveDoc(root, 'review', file, doc);
  return `created ${rel(root, file)}: fill in methods, evidence, criteria, checks, findings, limitations, confidence and recommendation`;
}
