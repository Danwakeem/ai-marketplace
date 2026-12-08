---
name: unslop
description: Edit prose so that a busy reader understands it once, by removing AI writing patterns, filler, repetition and ambiguity without losing facts. Use when writing or reviewing documentation, agent instructions, pull request descriptions, commit messages or reports.
license: MIT
---

# Unslop

Rewrite for a tired reader who will read it once. Keep the meaning, the tone, and every condition, limit, warning and operational requirement. If a rule here makes a sentence worse, fix the sentence another way. Do not edit quoted output, code, identifiers or legal text.

## Cut

- Filler and announcements: "in order to", "it is important to note that", "this section describes".
- Text that repeats what the reader just read, or what another document owns. Link to it.
- Trailing "-ing" clauses that add no fact ("ensuring reliability").
- Generic conclusions, praise, chatbot phrases and decorative emoji.
- Vague authority ("experts recommend"). Name the source or delete the claim.
- Adverbs and claims of quality ("robust", "seamless", "powerful"). Give the mechanism or the number.
- Any sentence that could appear unchanged in another project's documentation.

## Replace

- Inflated words with plain ones: "use" for "utilize" and "leverage", "is" for "serves as", "has" for "boasts".
- Stock AI vocabulary: additionally, crucial, delve, enhance, foster, landscape, pivotal, showcase, testament, underscore.
- Abstract metaphors with the concrete thing, unless the word is a real term in this project.
- "Not just X, but Y" with the point. Groups of three with however many there are.
- Several hedges with one, or with what you verified.
- Dashes and parentheses that join two thoughts with two sentences.

## Make it unambiguous

- One idea per sentence, and one instruction per step. Put the condition before the instruction.
- One name per thing, repeated. Use the real file, flag or command name.
- Name the actor. Use active voice unless the actor does not matter.
- Every "it", "this" and "they" points at one obvious thing. Keep "only" and "not" next to the word they change.
- Write whole sentences with their articles and verbs. Use numbered lists for sequences and bullets for sets.
- Headings in sentence case that say what is under them. Use bold sparingly.

Then read the result against the original and confirm that nothing a reader must do, or must not do, has gone missing.
