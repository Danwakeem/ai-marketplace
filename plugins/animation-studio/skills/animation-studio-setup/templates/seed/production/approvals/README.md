# Approvals

`R-NNNN.yaml` files are written only by `scripts/studio`:

- agents create requests (`scripts/studio request budget|spec|take|asset|timeline`);
- the owner decides in a terminal (`scripts/studio approve R-NNNN`, `scripts/studio deny R-NNNN --note ...`).

Each request pins exactly what it approves (spec version and hash, media hashes, amounts), and
`scripts/studio check` verifies the production against them. Never edit these files by hand.
