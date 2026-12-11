# @@PROJECT@@: agent instructions

## Product intent

<What this project is for, who it serves, and how success is judged. The owner writes or confirms this.>

## What matters now

<The project's stage in a line (for example: one user, no outside users yet), then three short lists the reviewer judges against. Matters: what must work. Boundaries: the few security boundaries worth attacking (a task that changes one is `risk: boundary`). Doesn't block yet: what is only a suggestion at this stage, such as edge cases no real caller produces, hypothetical scale and hardening of the project's own tooling.>

## Project rules

<Safety, security, data and domain rules every agent must follow, for example what must never be committed, which environments or accounts agents may use, and what counts as sensitive. Delete this placeholder only once the owner confirms there are none.>

## Technology

<Decided languages, frameworks, runtimes and where they are recorded (decision IDs). Agents follow these and do not introduce competing patterns.>

## Checks

The project's own build, lint and test commands are in `scripts/ci-project`; CI runs it, with `scripts/work-check` for the task records. Before pushing, run only the tests for what you changed.

@@INCLUDE:snippets/agents-section.md@@
