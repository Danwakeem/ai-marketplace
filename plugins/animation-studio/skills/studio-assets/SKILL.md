---
name: studio-assets
description: Manage an animated production's versioned asset catalog - adding characters, environments, props and style references, creating immutable versions from takes or files, canonical promotion through owner approval, references from shots, hashes and verification. Use when adding or revising an asset, promoting a design to canonical, checking which version a shot uses, or verifying media.
---

# Asset management and versioning

`production/assets/catalog.yaml` (schema `animation-studio/catalog@1`) lists every asset:

```yaml
assets:
  mina:
    type: character            # character | environment | prop | style
    name: Mina
    description: ...
    canonical: 2               # the approved version, or null
    versions:
      - version: 1
        status: superseded     # draft | candidate | canonical | superseded | retired
        created_at: ...
        files:
          - {path: assets/characters/mina/v001/turnaround.png, role: turnaround, sha256: ..., from_take: assets/characters/mina/takes/i002}
        approval: R-NNNN
      - version: 2
        status: canonical
        ...
```

## Rules the tooling enforces

- **Immutable versions.** `scripts/studio asset version` copies files into a new `vNNN/`
  directory and refuses to overwrite anything. `scripts/studio check` fails when a recorded file's
  sha256 changes.
- **Canonical needs the owner.** Only an approved `asset` request makes a version canonical (and
  supersedes the previous one); check fails on a canonical version without one, or whose files
  differ from what was approved.
- **Shots use canonical assets.** Shots past keyframes must reference canonical (or, once
  approved, superseded) versions; check fails otherwise and warns when a shot still uses a
  superseded version.

## Commands

```bash
scripts/studio asset add <id> --type character --name "Name" [--description "..."]
scripts/studio asset version <id> --from-take "<take ref>#<output>:<role>" [--file <path>:<role>]... [--notes "..."]
scripts/studio request asset <id> <version>     # the director files it; the owner approves
scripts/studio promote <take> --to <new path>   # copy any take output to a new file
scripts/studio media verify                     # every recorded file present here, hash checked
scripts/studio media missing                    # recorded files not on this machine
```

Takes (`…/takes/<id>/`) are generation records: never edit or delete them; a rejected take stays
on disk with its decision. Use the catalog, not take outputs, as references in shots.

## Referencing assets from shots

In `shot.yaml`: `characters: [{asset: mina, version: 2}]`, `environment: {asset: kitchen,
version: 1}`, `props: [...]`. Use the canonical file paths (`assets/<type>/<id>/vNNN/<role>.png`)
as `reference_image` inputs or keyframe references so generation sees the approved design.
