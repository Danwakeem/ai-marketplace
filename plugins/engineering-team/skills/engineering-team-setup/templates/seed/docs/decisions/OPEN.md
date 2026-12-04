# Open decisions

Questions the owner has not decided yet. Before planning work, the executive checks this list, names the items the work depends on, and asks the owner about them. Agents recommend; they do not decide.

| Question | Blocks | Notes |
| --- | --- | --- |
| Merge policy: may agents merge their own PRs once CI is green and the independent review passes? | Agents merging (`merge_policy` in `.engineering-team/config`, currently `owner`) | Recommended once branch protection requires CI and the agents' GitHub identity has no admin rights. |
