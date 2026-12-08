---
name: no-comments
description: Review the comments and lint or type suppressions in a diff or file set as evidence of code that should be clearer, through an independent reviewer (Comment Sicko), then fix the code instead of the comment. Use before sending a change for review, when asked to strip or review comments, or when a change adds a suppression, a workaround or a "do not remove" note.
license: MIT
---

# No comments

A comment that explains code is evidence that the code does not explain itself. Fix the code and the comment has nothing left to say. The goal is better code, not a lower comment count: a diff that deletes comments and leaves the confusion is worse than the one you started with.

## What dies

- Narration: comments that restate the next line, the signature or the file name. Section banners. Change history that git already holds.
- Commented-out code.
- Workaround sermons. A long justification for strange code is a confession. Remove the workaround, or redesign what forces it.
- Surprises in code we own. Rename, extract, introduce the domain type, or restructure until the behavior is obvious.
- Constraints that a type, test, lint or runtime check can hold. Encode the constraint, then delete the comment.

## What lives

- License and copyright notices.
- Public API contracts, and documentation that the language, a tool or the project requires.
- Non-obvious behavior forced by a platform, vendor, protocol or dependency we cannot reshape.
- Business, security or regulatory reasons that code can enforce but cannot explain.
- Links to an issue, RFC or specification that explain a constraint a reader could not otherwise discover.
- Directives that tools read, when the suppression rules below allow them.

A comment that lives must be true today. `IMPORTANT`, `do not remove` and a confident tone prove nothing. Read the code it describes, trace the symbol, and check the history (`git log -S`, `git blame`) before you believe or condemn it.

## Suppressions

Look up the rule behind every `eslint-disable`, `@ts-ignore`, `# noqa`, `# type: ignore`, `shellcheck disable` and the like.

- The rule catches real bugs, or protects correctness or safety: the suppression dies and the code it hides gets fixed.
- The rule is style-only, or wrong about this line: it lives, at the narrowest scope, with the rule named and the reason beside it.
- It no longer suppresses anything: it dies. Delete it and run the tool to prove it.

## Workflow

The reviewer finds. The implementer fixes. They are not the same agent, because authors defend their own comments.

1. **Scope.** The files or diff you were given. Otherwise the current diff against the base branch, including the working tree. Skip generated and vendored files. A finding there belongs to the generator or its source.
2. **Review independently.** Delegate to the `comment-sicko` agent (`engineering-principles:comment-sicko` in the Claude Code plugin) with the scope and nothing else. Do not defend the code in the brief. Without that agent, give a fresh read-only subagent the scope and tell it to apply this skill's lists. If you cannot delegate, apply the lists yourself and say in your report that the review was not independent.
3. **Judge the report.** Check each finding against the code. Reject one that misstates what the code does, leaves the scope, or kills something on the "What lives" list. Accept the rest, including the ones that are inconvenient. `PROVE IT` marks a business, security, regulatory or platform reason that the reviewer could not check: find its source, or leave the comment and report it as unproven.
4. **Fix the code**, in this order of preference: delete the code that needed explaining, use the real API, rename, give the concept a type or a name in the domain, then restructure. Make the smallest change that removes the reason for the comment. Do not extract a helper only to turn a comment into a function name: the helper must also make the caller easier to follow.
5. **Encode constraints.** For a claim such as "must stay in sync with X", add the cheapest check that fails when the claim is broken, and watch it fail once. Delete the comment only after the check works. If the check is out of scope, leave the comment and report the constraint as unenforced.
6. **Verify.** Run the project's checks. Deleting comments must not change behavior, and fixing code must not change it by accident.

Report the comments deleted, the code redesigned, the constraints encoded, the findings you rejected with the reason, and the constraints still held only by prose.

If your role is to review rather than implement, stop after step 3 and report the findings.
