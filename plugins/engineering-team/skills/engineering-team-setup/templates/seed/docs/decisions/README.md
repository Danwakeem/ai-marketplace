# Owner decisions

Each file records one decision the owner made. Agents recommend; only the owner decides product direction, architecture, core technology, spending, security posture and anything `AGENTS.md` reserves.

- One file per decision: `D-NNNN-short-slug.md` (template: `work/templates/decision.md`). IDs are sequential and never reused.
- A decision changes only through a new decision: write a new file that says which one it replaces, and mark the old one `superseded by D-NNNN`.
- Undecided questions live in [`OPEN.md`](OPEN.md), with what each one blocks.
- Task contracts list the decisions they depend on in their `decisions:` field and quote the relevant part.

Facts in these files were checked on the date shown. Re-verify them before relying on them for new work.

| ID | Decision |
| --- | --- |
