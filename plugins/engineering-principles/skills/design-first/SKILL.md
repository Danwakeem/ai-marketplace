---
name: design-first
description: Settle types, state ownership and module boundaries before writing logic. Use before code that crosses a function boundary, introduces or changes a core type, adds stateful or heavily branching logic, or fits a new requirement into an existing design.
license: MIT
---

# Design first

Get the shape right and the code that follows is obvious. Skip this for a local change whose shape is already clear.

## Steps

1. **Trace** every system the change touches: who calls it, who owns each piece of state, what crosses a process, network or file boundary.
2. **Redesign instead of bolting on.** Ask what you would build if this requirement had been there from the first day. Design the whole, then deliver it in increments.
3. **Sketch two different shapes**: types, signatures, module boundaries. Pick the one where each piece of state has one owner, each task has one way to do it, and callers need to know least.
4. **With no precedent to copy**, build two or three throwaway prototypes and compare what you observe. Do not settle by argument what an experiment can settle.
5. **Report** the chosen shape, the one you rejected and why, what gets deleted, and any choice that belongs to the project's owner. A design is a proposal until whoever holds that decision accepts it.

## Rules for the shape

**Data before logic.** Define the core types, trace how each is read and written, and choose structures that fit the dominant paths.

**Model the domain.** Replace scattered conditionals with a structure: a state machine for phases, a discriminated union for variants, a table or registry for cases. The warning signs are an `if` chain that grows by one branch per feature, and a second boolean that must agree with the first. Keep boring code when the shape is clear and unlikely to grow. An abstraction that adds indirection without removing a branch or an invalid state has not earned its place.

**Guard the boundary, trust the inside.** Parse CLI arguments, config, files, network responses and environment variables once, where they enter, into domain types. Do not validate them again inside. Keep business logic in functions that do not know about the framework or the transport.

**Make the type checker do the work.** Make illegal states impossible to write. Give two values that share a primitive type but mean different things their own types. Handle every variant, so that adding one is a compile error. When a schema owns a shape, derive the type from it. Without a type checker, get the same effect from one parse function per shape.

**Make state changes safe to repeat.** Ask what happens if the operation runs twice, and if the last run died at any point. Read the current state, compare it with the goal, and apply the difference. Write to a temporary path and rename. Anything a run can leave behind must be recognizable as stale.

**Separate before you lock.** When several actors might write the same file, branch or key, first give each its own and merge where it is read. Serialize only when one shared target is a real requirement, and then with a mechanism. An instruction to take turns is not concurrency control.
