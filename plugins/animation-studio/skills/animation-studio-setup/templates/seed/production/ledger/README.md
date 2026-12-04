# Budget ledger

`ledger.jsonl` is appended only by `scripts/studio`: grants (approved budget requests),
reservations (before every paid job), charges (provider-reported, estimated or unknown) and
owner adjustments. Never edit it; `scripts/studio check` verifies its sequence and its grants.
