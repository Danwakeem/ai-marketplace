---
name: studio-providers
description: Choose and configure media providers and models for an animated production through the capability registry (production/providers.yaml) - image, video, audio and lip-sync capabilities, accepted inputs, duration and resolution limits, prices, credentials by environment variable name, and which existing integrations (fal, OpenRouter, ComfyUI, MCP servers) to reuse. Use when selecting a model for a shot, adding a model or provider, or checking what a provider supports.
---

# Media provider and model selection

## The registry

`production/providers.yaml` (schema `animation-studio/providers@1`) is the only place model ids
live. Agents read it (`scripts/studio providers`); the owner changes it (agents propose with
`scripts/studio request config providers --file <proposal> --reason ...`).

```yaml
providers:
  fal: {type: fal, credential_env: FAL_KEY, billing_credential_env: null, base_url: https://queue.fal.run, upload_expires_s: 3600}
models:
  <key>:                         # the name shots and commands use
    provider: fal
    endpoint: <the provider's model id>
    kind: video                  # image | video | audio
    capabilities: [image-to-video, first-last-frame]
    inputs:                      # input roles the model accepts; fal needs the request field
      first_frame: {field: start_image_url}
      last_frame: {field: end_image_url}
    params: {duration_s: "duration:string", aspect_ratio: aspect_ratio, resolution: resolution}
    fixed: {}                    # constant request fields
    output_paths: [video.url]    # where the result's media URLs are (fal); optional
    limits: {durations_s: [5, 10], aspect_ratios: ["16:9", "9:16", "1:1"]}
    pricing: {per: second, usd: 0.1, source: "<where the price came from>"}
    verified: "YYYY-MM-DD <what was checked and where>"
```

Capabilities: `text-to-image`, `image-edit`, `text-to-video`, `image-to-video`,
`first-last-frame`, `multi-reference`, `reference-video`, `motion-transfer`, `video-to-video`,
`pose-conditioning`, `depth-conditioning`, `text-to-speech`, `music`, `sound-effects`, `lip-sync`.
Input roles: `first_frame`, `last_frame`, `intermediate_frame`, `reference_image`,
`reference_video`, `motion_reference`, `pose`, `depth`, `audio`, `source_video`, `source_image`.
`params` maps normalized names (`prompt`, `negative_prompt`, `duration_s`, `aspect_ratio`,
`resolution`, `seed`, `count`, `text`, `voice`) to request fields; `field:int`, `field:string`
and `field:number` cast the value. The prompt goes to `prompt` unless `params.prompt` names another
field; `prompt: null` says the model has none (the default for models that only do lip-sync), and
`generate` then needs no prompt. `--param key=value` on a command adds a raw field for one job.

Never assume a provider can do something it does not list. `scripts/studio generate` refuses a
model without the shot's capability, inputs it does not accept, more inputs than `max`, or
durations, ratios and resolutions outside `limits`.

`references/registry-examples.yaml` has entries checked on the date shown. Capabilities, field
names and especially prices change: re-verify on the provider's model page before adding one,
and record what you checked in `verified` and `pricing.source`.

## Choosing a model for a shot

1. The capability the shot needs (from the storyboard and the cinematographer's frames).
2. Inputs it must accept (first/last frame, references, motion or source video, audio).
3. Duration, aspect ratio and resolution limits.
4. Price per take × expected attempts against the shot's budget (`scripts/studio estimate`).
5. What earlier takes taught (reviews): some models hold a style or identity better.

Write the choice and the reason in `spec.strategy` (`model`, `notes`).

## Adapters shipped with the tooling

| Type | Jobs | Cost recorded | Status |
| --- | --- | --- | --- |
| `mock` | image, video (FFmpeg test pattern), audio (tone) | the registry price | offline; used by the tests and for rehearsals |
| `fal` | any queue model: submit, status, result, cancel | estimate; the billed cost when `billing_credential_env` names an admin key (billing events API) | follows fal's queue API docs; not exercised against the live service by the test suite |
| `openrouter` | video (async) and images (sync) | `usage.cost` from the response | follows OpenRouter's video and image API docs; not exercised live |

Local inputs:

- **fal**: uploaded to fal storage just before the job, which gets their URLs (every fal model
  accepts those). Anyone with such a URL can read the file until it expires, so the files delete
  themselves after `upload_expires_s` (default 3600, from 600 to 86400; there is no "forever"), and
  the URLs are never recorded or printed: records keep the local path and sha256. A job that no
  runner has started within three quarters of that time is dropped by fal. Raise the setting for a
  model with long queues. Up to 90 MB per file.
- **OpenRouter**: sent inside the request as data URIs.

A failed upload uses no attempt and no budget: run the command again. A job the model rejects after
it was queued (for example HTTP 422 for an input) counts as an attempt and at its estimate,
because fal may bill it; with `billing_credential_env` the billed cost is used once fal reports it,
otherwise the owner corrects it with `scripts/studio ledger adjust`.

Untrusted data: output URLs must be https (or localhost), the credential is sent only to the
provider's own host, downloads are size-limited (`media.max_download_mb`), and output file names
never come from the provider.

## Reusing existing integrations

- **fal MCP server** and **OpenRouter MCP server**: good for discovering models, reading their
  schemas and prices. **Do not generate through them**: calls through an MCP tool bypass the
  budget ledger, attempt limits and records. Deny their generation tools to studio agents in the
  harness configuration (OpenCode `permissions`, Claude Code `permissions.deny`), or do not enable
  those servers for the production.
- **ElevenLabs** (TTS, sound effects, music) is reachable through fal (`elevenlabs/...` endpoints)
  with the same queue adapter, so it is budget-checked. Its own MCP server has the same caveat.
- **ComfyUI** (local or Comfy Cloud): not an adapter in this release. Its workflows need a
  per-workflow mapping of inputs to nodes, and custom nodes run arbitrary code on the ComfyUI
  server. Use it by hand and attach results with `--file`; never install custom nodes or run
  downloaded workflows on the owner's behalf.
- **Blender** and **FFmpeg**: local tools used directly (skills `studio-motion-blocking`,
  `studio-editing`).

## Credentials

Each provider names its environment variable (`credential_env`). The owner sets it in their
shell or in the git-ignored `.env`. Never write, print or paste a key; `scripts/studio providers`
only says whether it is set. `scripts/studio check` fails when a production file looks like it
contains a credential.
