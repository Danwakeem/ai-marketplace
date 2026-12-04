---
name: studio-budget
description: Plan, request and track spending on an animated production - estimates from the provider registry, budget requests, per-shot limits and attempts, reservations, unknown costs and reconciliation, all enforced by scripts/studio and its ledger. Use when proposing a budget, estimating a shot, explaining what was spent, or when generation is refused for budget or attempt limits.
---

# Production budgets and cost tracking

Money is the owner's. The tooling, not agent judgment, decides whether a paid job may start.

## What is enforced, by whom

| Control | Enforced by |
| --- | --- |
| Spending only from approved budget | `scripts/studio generate*` refuses when an estimate exceeds the ledger's remaining approved budget |
| Per-shot spend and attempts | the approved spec request's `budget_usd` and `max_attempts`; `generate` refuses beyond them |
| Small jobs outside shots | `budget.loose_job_limit_usd` per image or audio job |
| Unpriced models | refused unless the owner set `budget.unknown_cost_reserve_usd` |
| Allowed providers | `generation.allowed_providers` |
| Dry run | `generation.mode: dry-run` or `--dry-run`: takes are recorded, nothing is sent |
| Duplicates after interruptions | a take whose submission outcome is unknown blocks new takes for that shot until reconciled; identical in-flight requests are refused without `--again` |
| Approvals | `scripts/studio approve` confirms on the owner's terminal (`approvals.allow_flag: false`) |

Agents never edit `production/production.yaml`, `production/providers.yaml`, the ledger or
approvals; their permission rules deny it (enforced in OpenCode and Claude Code; instructions in
Codex), and `scripts/studio check` flags ledger and approval inconsistencies.

## Proposing a budget

1. Count the work: shots × expected attempts × price per take (`scripts/studio estimate <shot>`
   uses the registry), plus design and keyframe images, audio, and a contingency.
2. Present it itemized, with the assumptions (attempts per shot, models, prices and the date
   they were checked), and a recommendation to approve in stages: development first, then video
   per sequence.
3. File it: `scripts/studio request budget --usd <amount> --reason "<what it covers>"`.

## The ledger

`production/ledger/ledger.jsonl` (append-only, written by the tooling):

- `grant` when the owner approves a budget request;
- `reserve` before every job (the estimate, or the unknown-cost reserve);
- `charge` when the job ends: the provider-reported cost when the provider returns one, the
  estimate when it does not (source `estimate`), or the estimate flagged `unknown`;
- `release` when nothing was submitted (dry run, refused request, missing key);
- `adjust` when the owner corrects a charge from an invoice (`scripts/studio ledger adjust`).

`scripts/studio cost` shows approved, reserved, charged, remaining, unknown costs and per-shot
use. Remaining can go negative only when providers charge more than their estimates; check
reports it.

## Cost discipline

- Prove ideas with storyboards, animatics, blocking and stills before video.
- Generate one take, review it, then decide; do not batch many takes of an unproven prompt.
- Prefer shorter durations and lower resolutions while exploring when the model supports them.
- When a shot's attempts run out, stop and change the approach; asking for more attempts is a
  decision for the owner, with a reason.
- Record provider prices in the registry with `pricing.source` and the `verified` date; stale
  prices make every estimate wrong.
