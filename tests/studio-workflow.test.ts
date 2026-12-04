// End-to-end: a whole production with the mock provider, driven through scripts/studio as
// the agents and the owner would, plus the controls that must hold when things go wrong.
// Offline; no credentials. Video steps need ffmpeg/ffprobe (installed in CI) and are skipped
// without them.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { cleanup, tmp } from './helpers.ts';
import {
  production, studio, ok, fillShot, shotYaml, takeYaml, passReview, mockSubmissions, ledger, editYaml, readYaml, live, HAVE_FFMPEG,
} from './studio.helpers.ts';

after(cleanup);
const video = { skip: HAVE_FFMPEG ? false : 'ffmpeg/ffprobe not installed' };

test('a fresh production validates and reports its state', async () => {
  const repo = production();
  assert.match(await ok(repo, ['check']), /0 error\(s\), 0 warning\(s\)/);
  const s = await ok(repo, ['status']);
  assert.match(s, /Test Film/);
  assert.match(s, /no budget approved yet/);
  for (const f of ['production/production.yaml', 'production/providers.yaml', 'production/STYLE_GUIDE.md', 'production/HANDOFF.md', 'production/assets/catalog.yaml', 'production/edits/main.yaml', 'production/schemas/shot.schema.json', 'AGENTS.md', '.gitignore', '.env.example', '.animation-studio/managed.lock', 'scripts/studio-blocking.py']) {
    assert.ok(existsSync(join(repo, f)), f);
  }
  const gi = readFileSync(join(repo, '.gitignore'), 'utf8');
  for (const e of ['.env', 'production/**/*.mp4', '.studio-cache/']) assert.ok(gi.includes(e), e);
});

test('the full pipeline with the mock provider: plan, design, keyframes, generate, fail, retake, review, approve, edit', video, async () => {
  const repo = production(live);
  // Budget: nothing can be generated before the owner approves money.
  await ok(repo, ['asset', 'add', 'mina', '--type', 'character', '--name', 'Mina']);
  const early = await studio(repo, ['generate-media', 'assets/characters/mina', '--model', 'mock-image', '--prompt', 'turnaround']);
  assert.equal(early.code, 1);
  assert.match(early.out, /exceeds the remaining approved budget \$0\.00/);
  assert.equal(mockSubmissions(repo), 0, 'refused before contacting the provider');
  await ok(repo, ['request', 'budget', '--usd', '2', '--reason', 'development']);
  await ok(repo, ['approve', 'R-0001', '--yes']);

  // Design: an image take becomes an immutable asset version; canonical needs approval.
  await ok(repo, ['generate-media', 'assets/characters/mina', '--model', 'mock-image', '--prompt', 'turnaround', '--count', '2']);
  await ok(repo, ['jobs', 'poll']);
  await ok(repo, ['asset', 'version', 'mina', '--from-take', 'assets/characters/mina/takes/i001#2:turnaround']);
  assert.equal(readYaml(repo, 'production/assets/catalog.yaml').assets.mina.canonical, null);
  await ok(repo, ['request', 'asset', 'mina', '1']);
  await ok(repo, ['approve', 'R-0002', '--yes']);
  assert.equal(readYaml(repo, 'production/assets/catalog.yaml').assets.mina.canonical, 1);

  // Planning: scene, shot contract, keyframe, lifecycle.
  await ok(repo, ['new', 'scene', 'sc01', '--title', 'Kitchen']);
  await ok(repo, ['new', 'shot', 'sc01-sh010', '--title', 'Kettle', '--duration', '2']);
  fillShot(repo, 'sc01-sh010', (s) => {
    s.characters = [{ asset: 'mina', version: 1 }];
    s.strategy.capability = 'image-to-video';
  });
  await ok(repo, ['generate-media', 'scenes/sc01/shots/sh010/keyframes', '--model', 'mock-image', '--prompt', 'first frame']);
  await ok(repo, ['jobs', 'poll']);
  await ok(repo, ['keyframe', 'sc01-sh010', 'first_frame', '--from-take', 'scenes/sc01/shots/sh010/keyframes/takes/i001']);
  await ok(repo, ['shot', 'status', 'sc01-sh010', 'storyboarded']);
  await ok(repo, ['shot', 'status', 'sc01-sh010', 'keyframes-ready']);
  const manual = await studio(repo, ['shot', 'status', 'sc01-sh010', 'approved']);
  assert.match(manual.out, /not allowed; approved is set by the owner approving a take/);

  // Generation needs an approved spec.
  const unapproved = await studio(repo, ['generate', 'sc01-sh010', '--prompt', 'x']);
  assert.match(unapproved.out, /not authorized to generate: no approved spec/);
  await ok(repo, ['request', 'spec', 'sc01-sh010']);
  assert.equal(shotYaml(repo, 'sc01-sh010').state.status, 'awaiting-approval');
  await ok(repo, ['approve', 'R-0003', '--yes']);
  assert.equal(shotYaml(repo, 'sc01-sh010').state.status, 'generating');

  // A failed take, then a successful retake that changes the prompt.
  await ok(repo, ['generate', 'sc01-sh010', '--prompt', '[mock:fail] lifts the kettle']);
  await ok(repo, ['jobs', 'poll']);
  assert.equal(takeYaml(repo, 'scenes/sc01/shots/sh010/takes/t001').status, 'failed');
  await ok(repo, ['generate', 'sc01-sh010', '--prompt', 'lifts the kettle with the right hand']);
  const polled = await ok(repo, ['jobs', 'poll']);
  assert.match(polled, /completed\s+scenes\/sc01\/shots\/sh010\/takes\/t002\s+output-1\.mp4/);
  const t2 = takeYaml(repo, 'scenes/sc01/shots/sh010/takes/t002');
  assert.equal(t2.attempt, 2);
  assert.equal(t2.outputs[0].duration_s, 2);
  assert.equal(shotYaml(repo, 'sc01-sh010').state.status, 'in-review');

  // Attempt limit (2) reached: refused by the tooling.
  const third = await studio(repo, ['generate', 'sc01-sh010', '--prompt', 'another']);
  assert.equal(third.code, 1);
  assert.match(third.out, /attempt limit reached \(2\/2 for spec v1\)/);

  // Review: bound to the take; a take request needs a finished review.
  assert.match((await studio(repo, ['request', 'take', 'sc01-sh010', 't002'])).out, /no continuity review yet/);
  await ok(repo, ['frames', 'sc01-sh010', 't002']);
  assert.ok(existsSync(join(repo, 'production/scenes/sc01/shots/sh010/reviews/evidence/t002/contact-sheet.png')));
  await ok(repo, ['review', 'init', 'sc01-sh010', 't002', '--model', 'reviewer-model']);
  const review = 'production/scenes/sc01/shots/sh010/reviews/t002-r1.yaml';
  assert.match((await studio(repo, ['request', 'take', 'sc01-sh010', 't002'])).out, /not finished \(recommendation: pending\)/);
  passReview(repo, review);
  await ok(repo, ['request', 'take', 'sc01-sh010', 't002']);
  await ok(repo, ['approve', 'R-0004', '--yes']);
  const shot = shotYaml(repo, 'sc01-sh010');
  assert.equal(shot.state.status, 'approved');
  assert.equal(shot.state.approved_take, 't002');

  // Edit: the draft cut, then the locked cut and the final export.
  editYaml(repo, 'production/edits/main.yaml', (d) => {
    d.output.resolution = '320x180';
    d.video = [{ shot: 'sc01-sh010', in_s: 0, out_s: 1.5 }, { shot: 'sc01-sh010', take: 'approved', in_s: 0.5, out_s: 2, transition: { type: 'crossfade', duration_s: 0.5 } }];
  });
  assert.match(await ok(repo, ['render', 'main']), /wrote exports\/main\/main-cut\/main-cut\.mp4/);
  await ok(repo, ['request', 'timeline', 'main']);
  await ok(repo, ['approve', 'R-0005', '--yes']);
  const final = await ok(repo, ['render', 'main']);
  assert.match(final, /from the cut locked by R-0005/);
  const manifest = JSON.parse(readFileSync(join(repo, 'production/exports/main/main/render.json'), 'utf8'));
  assert.equal(manifest.draft, false);
  assert.equal(manifest.locked_by, 'R-0005');
  assert.ok(Math.abs(manifest.output.duration_s - 2.5) < 0.1, `duration ${manifest.output.duration_s}`);
  assert.ok(manifest.clips.every((c: any) => c.approved && c.take === 't002'));
  assert.equal(shotYaml(repo, 'sc01-sh010').state.status, 'edited');
  // Exports are never overwritten.
  assert.match((await studio(repo, ['render', 'main'])).out, /exports are never overwritten/);

  // Everything validates; the budget adds up.
  assert.match(await ok(repo, ['check']), /0 error\(s\)/);
  const cost = JSON.parse(await ok(repo, ['cost', '--json']));
  assert.equal(cost.granted_usd, 2);
  assert.equal(cost.charged_usd, 0.02 + 0.01 + 0 + 0.1);
  assert.equal(cost.shots['sc01-sh010'].committed_usd, 0.1);
  await ok(repo, ['animatic', 'sc01']);
  assert.match(await ok(repo, ['status', '--write']), /wrote production\/STATUS\.md/);
  assert.match(readFileSync(join(repo, 'production/STATUS.md'), 'utf8'), /\| sc01-sh010 \| Kettle \| edited \| v1 \| t002 \|/);
});

// A production with one approved shot spec ready to generate (text-to-video, no keyframes).
async function readyShot(settings: (p: any) => void = live, spec: (s: any) => void = () => {}, budget = '5') {
  const repo = production(settings);
  await ok(repo, ['request', 'budget', '--usd', budget, '--reason', 'video']);
  await ok(repo, ['approve', 'R-0001', '--yes']);
  await ok(repo, ['new', 'scene', 'sc01', '--title', 'S']);
  await ok(repo, ['new', 'shot', 'sc01-sh010', '--title', 'T', '--duration', '2']);
  fillShot(repo, 'sc01-sh010', spec);
  await ok(repo, ['shot', 'status', 'sc01-sh010', 'storyboarded']);
  await ok(repo, ['request', 'spec', 'sc01-sh010']);
  await ok(repo, ['approve', 'R-0002', '--yes']);
  return repo;
}

test('budget limits are enforced by the tooling: production budget, shot budget, loose-job limit, unpriced models', video, async () => {
  // Shot budget $0.15 at $0.05/s for 2 s = $0.10 per take: the second take would exceed it.
  const repo = await readyShot(live, (s) => {
    s.limits = { max_attempts: 5, budget_usd: 0.15 };
  });
  await ok(repo, ['generate', 'sc01-sh010', '--prompt', 'a']);
  const over = await studio(repo, ['generate', 'sc01-sh010', '--prompt', 'b']);
  assert.equal(over.code, 1);
  assert.match(over.out, /exceeds the shot's approved limit \$0\.15/);
  assert.equal(mockSubmissions(repo), 1);
  // The in-flight take's reservation counts against the budget before it is charged.
  const c = JSON.parse(await ok(repo, ['cost', '--json']));
  assert.equal(c.reserved_usd, 0.1);
  // Loose jobs: limited per job.
  const big = await studio(repo, ['generate-media', 'assets/characters', '--model', 'mock-image', '--prompt', 'x']);
  assert.match(big.out, /not a generation directory/);
  const many = await studio(repo, ['generate-media', 'audio/music', '--model', 'mock-image', '--prompt', 'x', '--count', '30']);
  assert.match(many.out, /exceeds budget\.loose_job_limit_usd/);
  // Unpriced models are refused unless the owner set a reserve.
  editYaml(repo, 'production/providers.yaml', (d) => {
    d.models['mock-video'].pricing = { per: 'unknown', usd: null };
  });
  await ok(repo, ['jobs', 'poll']);
  const unpriced = await studio(repo, ['generate', 'sc01-sh010', '--prompt', 'c']);
  assert.match(unpriced.out, /no price in the registry and budget\.unknown_cost_reserve_usd is null/);
});

test('a budget request does nothing until approved; the production budget caps everything', video, async () => {
  const repo = await readyShot(live, (s) => {
    s.limits = { max_attempts: 9, budget_usd: 9 };
  }, '0.25');
  await ok(repo, ['generate', 'sc01-sh010', '--prompt', 'a']);
  await ok(repo, ['generate', 'sc01-sh010', '--prompt', 'b']);
  await ok(repo, ['request', 'budget', '--usd', '10', '--reason', 'more']);
  const r = await studio(repo, ['generate', 'sc01-sh010', '--prompt', 'c']);
  assert.match(r.out, /exceeds the remaining approved budget \$0\.05 \(granted \$0\.25/);
  assert.equal(mockSubmissions(repo), 2);
});

test('owner-only actions: approvals need a terminal unless allow_flag is set; agents get no terminal', async () => {
  const repo = production((p) => {
    p.generation.mode = 'live';
  });
  await ok(repo, ['request', 'budget', '--usd', '5', '--reason', 'x']);
  const noTty = await studio(repo, ['approve', 'R-0001']);
  assert.equal(noTty.code, 2);
  assert.match(noTty.out, /no terminal to confirm on/);
  const flag = await studio(repo, ['approve', 'R-0001', '--yes']);
  assert.equal(flag.code, 2);
  assert.match(flag.out, /approvals\.allow_flag is false/);
  assert.equal(readYaml(repo, 'production/approvals/R-0001.yaml').state, 'pending');
  assert.equal(ledger(repo).length, 0, 'no grant');
  const deny = await studio(repo, ['deny', 'R-0001', '--note', 'no', '--yes']);
  assert.match(deny.out, /allow_flag is false/);
});

test('config changes go through an approved request that pins both files', async () => {
  const repo = production(live);
  mkdirSync(join(repo, 'production/proposals'), { recursive: true });
  const proposed = readFileSync(join(repo, 'production/production.yaml'), 'utf8').replace('loose_job_limit_usd: 0.25', 'loose_job_limit_usd: 1');
  writeFileSync(join(repo, 'production/proposals/production.yaml'), proposed);
  const req = await ok(repo, ['request', 'config', 'production', '--file', 'proposals/production.yaml', '--reason', 'bigger design jobs']);
  assert.match(req, /budget\.loose_job_limit_usd: 0\.25 -> 1/);
  await ok(repo, ['approve', 'R-0001', '--yes']);
  assert.equal(readYaml(repo, 'production/production.yaml').budget.loose_job_limit_usd, 1);
  // A stale request (the live file changed afterwards) is refused at approval time.
  writeFileSync(join(repo, 'production/proposals/production.yaml'), proposed.replace('loose_job_limit_usd: 1', 'loose_job_limit_usd: 2'));
  await ok(repo, ['request', 'config', 'production', '--file', 'proposals/production.yaml', '--reason', 'more']);
  editYaml(repo, 'production/production.yaml', (d) => {
    d.logline = 'changed by hand';
  });
  assert.match((await studio(repo, ['approve', 'R-0002', '--yes'])).out, /changed after R-0002 was requested/);
  // Invalid proposals are refused.
  writeFileSync(join(repo, 'production/proposals/bad.yaml'), 'schema: animation-studio/production@1\nid: x\n');
  assert.match((await studio(repo, ['request', 'config', 'production', '--file', 'proposals/bad.yaml', '--reason', 'x'])).out, /is not a valid production\.yaml/);
});

test('an interrupted submission is never resubmitted; reconcile resolves it; another machine resumes from git', video, async () => {
  const repo = await readyShot();
  const crash = await studio(repo, ['generate', 'sc01-sh010', '--prompt', 'a'], { STUDIO_TEST_CRASH: 'after-submit' });
  assert.equal(crash.code, 99);
  assert.equal(mockSubmissions(repo), 1, 'the provider received it');
  const t = takeYaml(repo, 'scenes/sc01/shots/sh010/takes/t001');
  assert.equal(t.status, 'submitting');
  assert.equal(t.job.id, null);
  // Re-running the same command does not submit again.
  const again = await studio(repo, ['generate', 'sc01-sh010', '--prompt', 'a']);
  assert.equal(again.code, 1);
  assert.match(again.out, /is 'submitting' \(its submission outcome is unknown\)/);
  assert.equal(mockSubmissions(repo), 1);
  assert.match(await ok(repo, ['status']), /resolve the unknown submission of scenes\/sc01\/shots\/sh010\/takes\/t001/);
  assert.match(await ok(repo, ['check']), /submission outcome unknown/);
  // An agent cannot release the reservation; recording the provider's job id is safe.
  assert.match((await studio(repo, ['jobs', 'reconcile', 'sc01-sh010/t001', '--not-submitted'])).out, /no terminal to confirm on|allow_flag/);
  await ok(repo, ['jobs', 'reconcile', 'sc01-sh010/t001', '--job-id', 'mock-0001']);

  // Commit the records (media and caches are ignored) and resume on another machine.
  execFileSync('git', ['-C', repo, 'add', '-A']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=o@example.invalid', 'commit', '-qm', 'records']);
  const tracked = execFileSync('git', ['-C', repo, 'ls-files'], { encoding: 'utf8' });
  assert.doesNotMatch(tracked, /\.mp4|\.studio-cache|ledger\/\.lock/);
  const other = join(tmp('studio-laptop-'), 'film');
  execFileSync('git', ['clone', '-q', repo, other]);
  // The provider's state is not on this machine; copy it to stand in for the remote service.
  cpSync(join(repo, '.studio-cache'), join(other, '.studio-cache'), { recursive: true });
  const status = await ok(other, ['status']);
  assert.match(status, /scenes\/sc01\/shots\/sh010\/takes\/t001 queued mock-video job mock-0001/);
  assert.match(await ok(other, ['jobs', 'poll']), /completed\s+scenes\/sc01\/shots\/sh010\/takes\/t001/);
  assert.equal(mockSubmissions(other), 1, 'collected, not resubmitted');
  assert.match(await ok(other, ['check']), /0 error\(s\)/);
});

test('lost submissions are charged as unknown; owners can adjust; unknown provider costs stay visible', video, async () => {
  const repo = await readyShot();
  await studio(repo, ['generate', 'sc01-sh010', '--prompt', 'a'], { STUDIO_TEST_CRASH: 'after-submit' });
  await ok(repo, ['jobs', 'reconcile', 'sc01-sh010/t001', '--lost']);
  assert.equal(takeYaml(repo, 'scenes/sc01/shots/sh010/takes/t001').status, 'lost');
  await ok(repo, ['generate', 'sc01-sh010', '--prompt', '[mock:unknown-cost] b']);
  await ok(repo, ['jobs', 'poll']);
  const cost = JSON.parse(await ok(repo, ['cost', '--json']));
  assert.equal(cost.unknown_cost_jobs, 2);
  assert.equal(cost.unknown_cost_usd, 0.2);
  assert.equal(cost.remaining_usd, 4.8);
  assert.match((await studio(repo, ['ledger', 'adjust', 'sc01-sh010/t002', '--usd', '0.07', '--note', 'invoice'])).out, /no terminal to confirm on/);
});

test('rejected takes stay on disk; approved media is immutable; tampering is detected', video, async () => {
  const repo = await readyShot(live, (s) => {
    s.limits = { max_attempts: 3, budget_usd: 1 };
  });
  await ok(repo, ['generate', 'sc01-sh010', '--prompt', 'a', '--takes', '2']);
  await ok(repo, ['jobs', 'poll']);
  await ok(repo, ['take', 'reject', 'sc01-sh010/t001', '--reason', 'wrong hand']);
  await ok(repo, ['review', 'init', 'sc01-sh010', 't002']);
  passReview(repo, 'production/scenes/sc01/shots/sh010/reviews/t002-r1.yaml');
  await ok(repo, ['request', 'take', 'sc01-sh010', 't002']);
  await ok(repo, ['approve', 'R-0003', '--yes']);
  // A new take after approval (a spec revision) never touches the approved one.
  await ok(repo, ['spec', 'bump', 'sc01-sh010', '--note', 'closer framing']);
  assert.equal(shotYaml(repo, 'sc01-sh010').state.approved_take, null);
  const approvedMedia = join(repo, 'production/scenes/sc01/shots/sh010/takes/t002/output-1.mp4');
  const before = readFileSync(approvedMedia);
  editYaml(repo, 'production/scenes/sc01/shots/sh010/shot.yaml', (d) => {
    d.spec.camera.framing = 'close-up';
  });
  await ok(repo, ['request', 'spec', 'sc01-sh010']);
  await ok(repo, ['approve', 'R-0004', '--yes']);
  await ok(repo, ['generate', 'sc01-sh010', '--prompt', 'c']);
  await ok(repo, ['jobs', 'poll']);
  assert.ok(existsSync(join(repo, 'production/scenes/sc01/shots/sh010/takes/t003/take.yaml')));
  assert.deepEqual(readFileSync(approvedMedia), before);
  assert.equal(takeYaml(repo, 'scenes/sc01/shots/sh010/takes/t001').status, 'rejected');
  assert.equal(takeYaml(repo, 'scenes/sc01/shots/sh010/takes/t002').status, 'approved');
  assert.match(await ok(repo, ['check']), /0 error\(s\)/);

  // Tampering: changed media, an edited approved spec, and a hand-made budget grant.
  appendFileSync(approvedMedia, 'x');
  editYaml(repo, 'production/scenes/sc01/shots/sh010/shot.yaml', (d) => {
    d.spec.lighting = 'changed after approval';
  });
  appendFileSync(join(repo, 'production/ledger/ledger.jsonl'), JSON.stringify({ seq: 99, at: '2026-01-01T00:00:00Z', type: 'grant', usd: 100, take: null, shot: null, approval: 'R-0099', source: 'approval', by: 'agent', note: null }) + '\n');
  const r = await studio(repo, ['check']);
  assert.equal(r.code, 1);
  assert.match(r.out, /takes\/t002: scenes\/sc01\/shots\/sh010\/takes\/t002\/output-1\.mp4 changed since it was recorded/);
  assert.match(r.out, /spec v2 was approved by R-0004 and has changed since/);
  assert.match(r.out, /grant of \$100 without a matching approved budget request/);
  assert.match(r.out, /ledger seq 99: expected \d+/);
  // Generation refuses a spec that changed after approval.
  assert.match((await studio(repo, ['generate', 'sc01-sh010', '--prompt', 'd'])).out, /the spec changed after R-0004 approved it/);
});

test('render never substitutes unapproved footage; drafts are labelled', video, async () => {
  const repo = await readyShot();
  await ok(repo, ['generate', 'sc01-sh010', '--prompt', 'a']);
  await ok(repo, ['jobs', 'poll']);
  editYaml(repo, 'production/edits/main.yaml', (d) => {
    d.output.resolution = '320x180';
    d.video = [{ shot: 'sc01-sh010', in_s: 0 }];
  });
  assert.match((await studio(repo, ['render', 'main'])).out, /has no approved take; nothing is substituted/);
  editYaml(repo, 'production/edits/main.yaml', (d) => {
    d.video = [{ shot: 'sc01-sh010', take: 't001', in_s: 0 }];
  });
  assert.match((await studio(repo, ['render', 'main'])).out, /not the shot's approved take; unapproved footage renders only with --draft/);
  const draft = await ok(repo, ['render', 'main', '--draft']);
  assert.match(draft, /main-DRAFT\.mp4.*as DRAFT/s);
  assert.match(draft, /NOT APPROVED/);
  assert.equal(JSON.parse(readFileSync(join(repo, 'production/exports/main/main-DRAFT/render.json'), 'utf8')).draft, true);
  assert.match((await studio(repo, ['request', 'timeline', 'main'])).out, /not the shot's approved take/);
});

test('dry-run mode records the request and contacts nobody', async () => {
  const repo = production((p) => {
    p.approvals.allow_flag = true;
  });
  await ok(repo, ['request', 'budget', '--usd', '1', '--reason', 'x']);
  await ok(repo, ['approve', 'R-0001', '--yes']);
  const r = await ok(repo, ['generate-media', 'audio/dialogue', '--model', 'mock-voice', '--text', 'Hello there']);
  assert.match(r, /dry-run\s+audio\/dialogue\/takes\/a001\s+mock-voice/);
  assert.equal(mockSubmissions(repo), 0);
  assert.equal(takeYaml(repo, 'audio/dialogue/takes/a001').status, 'dry-run');
  assert.equal(JSON.parse(await ok(repo, ['cost', '--json'])).remaining_usd, 1);
  assert.match(await ok(repo, ['check']), /0 error\(s\)/);
});

test('credentials: never stored, missing keys stop before submission, leaked keys fail check', async () => {
  const repo = production(live);
  editYaml(repo, 'production/production.yaml', (p) => {
    p.generation.allowed_providers = ['mock', 'fal'];
  });
  editYaml(repo, 'production/providers.yaml', (d) => {
    d.models['fal-img'] = { provider: 'fal', endpoint: 'some/model', kind: 'image', capabilities: ['text-to-image'], pricing: { per: 'image', usd: 0.01 } };
  });
  await ok(repo, ['request', 'budget', '--usd', '1', '--reason', 'x']);
  await ok(repo, ['approve', 'R-0001', '--yes']);
  const r = await studio(repo, ['generate-media', 'audio/music', '--model', 'fal-img', '--prompt', 'x'], { FAL_KEY: '' });
  assert.match(r.out, /the FAL_KEY environment variable is not set; nothing was submitted/);
  assert.equal(takeYaml(repo, 'audio/music/takes/i001').status, 'cancelled');
  assert.equal(JSON.parse(await ok(repo, ['cost', '--json'])).remaining_usd, 1, 'reservation released');
  assert.match(await ok(repo, ['providers']), /FAL_KEY is NOT set/);
  writeFileSync(join(repo, 'production/decisions/D-0001-x.md'), 'FAL_KEY=0123456789abcdef0123456789\n');
  assert.match((await studio(repo, ['check'])).out, /looks like it contains a credential assignment/);
  // Disallowed providers are refused even with a key.
  editYaml(repo, 'production/production.yaml', (p) => {
    p.generation.allowed_providers = ['mock'];
  });
  assert.match((await studio(repo, ['generate-media', 'audio/music', '--model', 'fal-img', '--prompt', 'x'], { FAL_KEY: 'k' })).out, /provider 'fal' is not in generation\.allowed_providers/);
});

test('capability registry: a model must support the shot capability, inputs and limits', async () => {
  const repo = await readyShot(live, (s) => {
    s.strategy = { capability: 'image-to-video', model: 'mock-video', notes: '' };
  });
  // image-to-video without a first frame.
  assert.match((await studio(repo, ['generate', 'sc01-sh010', '--prompt', 'a'])).out, /capability 'image-to-video' needs a 'first_frame' input/);
  assert.match((await studio(repo, ['generate', 'sc01-sh010', '--prompt', 'a', '--model', 'mock-image'])).out, /does not list capability 'image-to-video'/);
  assert.match((await studio(repo, ['generate', 'sc01-sh010', '--prompt', 'a', '--duration', '30'])).out, /exceeds the model's maximum 10s/);
  assert.match((await studio(repo, ['generate', 'sc01-sh010', '--prompt', 'a', '--model', 'nope'])).out, /unknown model 'nope'/);
});

test('parallel job limit: no new submissions while defaults.max_parallel_jobs are in flight', video, async () => {
  const repo = await readyShot((p) => {
    live(p);
    p.defaults.max_parallel_jobs = 1;
  }, (s) => {
    s.limits = { max_attempts: 5, budget_usd: 2 };
  });
  await ok(repo, ['generate', 'sc01-sh010', '--prompt', '[mock:polls=3] a']);
  const busy = await studio(repo, ['generate', 'sc01-sh010', '--prompt', 'b']);
  assert.equal(busy.code, 1);
  assert.match(busy.out, /1 job\(s\) are already in flight \(defaults\.max_parallel_jobs is 1\)/);
  assert.equal(mockSubmissions(repo), 1);
  await ok(repo, ['jobs', 'poll', '--wait', '--interval', '0']);
  await ok(repo, ['generate', 'sc01-sh010', '--prompt', 'b']);
  assert.equal(mockSubmissions(repo), 2);
});
