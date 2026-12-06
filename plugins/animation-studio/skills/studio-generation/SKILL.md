---
name: studio-generation
description: Generate and manage paid video, image and audio jobs for an animated production through scripts/studio - authorization by approved shot specs, estimates and reservations, attempts, dry runs, polling and downloads, failed and rejected takes, cancellations, and resuming interrupted jobs without duplicate submissions. Use when generating takes, collecting results, retrying after a failure, or recovering jobs after a crash or a machine switch.
---

# Video generation and job management

Every paid job goes through `scripts/studio`. Never call a provider API or an MCP generation tool
directly: it would bypass the budget, the attempt limits and the records.

## Shot takes

Prerequisites (the tooling checks all of them):

- the shot's spec version is approved (`scripts/studio request spec` → the owner approves) and
  unchanged since (its sha256 matches the approval);
- status `generating`, `in-review` or `revision`;
- every keyframe and reference exists and matches its recorded sha256;
- the model has the spec's capability and accepts its inputs, duration and ratio;
- attempts used for this spec version < the approved `max_attempts`;
- the estimate fits the shot's approved spend and the production's remaining budget;
- the provider is in `generation.allowed_providers`;
- no earlier take of the shot has an unknown submission outcome;
- for fal, the inputs upload (a failed upload uses no attempt and no budget).

```bash
# keep the prompt with the shot
$EDITOR production/scenes/sc01/shots/sh010/prompts/t003.md
scripts/studio generate sc01-sh010 --prompt-file production/scenes/sc01/shots/sh010/prompts/t003.md --dry-run
scripts/studio generate sc01-sh010 --prompt-file production/scenes/sc01/shots/sh010/prompts/t003.md
scripts/studio jobs poll            # or: jobs poll --wait
```

Each take is `takes/tNNN/take.yaml` plus `output-N.*`: provider, model, endpoint, the exact
request (prompt, parameters, inputs with hashes), idempotency key, estimate, provider job id,
status, outputs with sha256 and ffprobe facts, and the cost with its source. Takes are written
only by the tooling and never edited, overwritten or deleted.

`--dry-run` (or `generation.mode: dry-run`) records a `dry-run` take without contacting anyone.
`--duration`, `--resolution`, `--seed`, `--negative`, `--param key=value` and
`--ignore-role <role>` adjust one job; `--takes N` submits N takes in sequence (each checked).

## Image and audio jobs (designs, keyframes, storyboards, sound)

```bash
scripts/studio generate-media <dir> --model <model> --prompt-file <file> [--count N] [--ref role=path]...
scripts/studio generate-media audio/dialogue --model <tts model> --text "..." --voice <voice>
```

`<dir>` is an asset directory, a shot's `keyframes/`, `references/` or `motion/`, a scene's
`storyboard/`, or `audio/dialogue|music|effects`. Each job is limited by
`budget.loose_job_limit_usd` and the remaining budget.

## When a take fails or is rejected

1. Read the error in `take.yaml` or the continuity review's findings.
2. Change one specific thing and say why: clearer action wording, a closer framing, a better
   keyframe, a shorter duration, a last frame, a different model, or splitting the action.
3. Never repeat an identical request. An identical request still in flight is refused; `--again`
   is for a deliberate extra take of the same request.
4. When attempts or money run out, the tooling refuses. Report what you learned and recommend: a
   revised spec (`scripts/studio spec bump`, new approval), more attempts, or another approach.

A failed job is charged what the provider reports (often nothing); without a report it is charged
at its estimate as `unknown` until the owner corrects it from the invoice.

## Interrupted jobs and resuming on another machine

The provider job id is written to `take.yaml` immediately after submission, and takes and the
ledger are in git, so any machine can collect results: `git pull`, then `scripts/studio jobs poll`.

If a session died between submission and recording the job id, the take is left `submitting`
without one. The tooling never resubmits it, and blocks new takes of that shot until it is resolved:

- the provider's dashboard shows the job: `scripts/studio jobs reconcile <take> --job-id <id>`, then poll;
- it shows nothing: the owner releases the reservation (`--not-submitted`, owner-only);
- nobody can tell: `scripts/studio jobs reconcile <take> --lost` charges the estimate as unknown.

`scripts/studio jobs cancel <take>` asks the provider to cancel an in-flight job (where it can);
the next poll records the outcome and any charge.
