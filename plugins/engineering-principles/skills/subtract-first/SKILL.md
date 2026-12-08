---
name: subtract-first
description: Remove dead code, needless layers and old paths before adding new ones, and prove each removal is safe. Use when adding to, refactoring, migrating or simplifying existing code, or when a diff grows abstractions, options or compatibility shims.
license: MIT
---

# Subtract first

Remove complexity, then build on what is left. The best change is the smallest one that solves the whole problem. Remove only what your task's scope covers, and report the rest.

## What to remove

- Code nothing reaches: unused exports, parameters, flags, options, branches, fixtures.
- Layers that only forward: wrappers with one caller, adapters with one implementation, pass-through methods.
- The same decision made in several places. Make it once and pass the result.
- Validation of data that is already validated, and guards for cases no one has observed and no requirement names.
- Compatibility paths whose last user is gone.
- State you can derive. Prefer returns over mutation, locals over fields, fields over globals.
- Prompts, docs and comments that repeat something else.

The test for what remains: can a new reader answer "where does X come from?" and "what can change X?" in under 30 seconds?

## Prove it is dead

A symbol search is not enough. Before deleting, also look for the name in strings, config, templates, docs, generated files, CI and shell scripts. Ask who outside the repository uses it: a published API, a file format or an installed copy has users you cannot grep. Deleting what others depend on needs a deprecation, not a cleanup. A guard that protects money, data, secrets or permissions is not redundant because it has never fired.

## Order

1. Pin the current behavior with a test, a recorded output or a comparison script. A type check is not a pin.
2. Delete, with the pin still passing. Commit the deletion on its own.
3. Reshape or add on the smaller base.
4. Keep the change only if it lowers reader load somewhere. Otherwise revert it.

Two similar lines are cheaper than a wrong abstraction. Merge duplicates that must change together, and leave the ones that only look alike.

## Replacing an internal API

When no one outside depends on the old API, move every caller and delete the old one in the same wave. Update the tests to the new contract and delete those that only protected the old internals. Do not leave a shim behind.

In a planned rewrite, aim for the target design instead of keeping every intermediate step smooth. Say where temporary breakage is acceptable, keep it off the main branch, and run the full checks at the end.
