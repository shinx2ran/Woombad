# Playbook: the route for each kind of job

> **If you are a subagent:** skip this file.

"You" is the orchestrator. These are defaults, not scripts: pick the lightest route that fits, and when a task spans several rows, run them in order. Every route ends with your own check and the closing lines in `model-routing.md`. That file also says when to change an agent's effort or model, and when a `reviewer` is needed.

| Job | Route |
|---|---|
| **Question about the code** | One or two lookups: you. More than that: one `Explore` brief with all the questions (about 4 per brief). |
| **Small edit** (one place, about 30 lines or fewer, cause known) | You. Run the project's check yourself if it is quick and quiet; otherwise `test-runner`. |
| **New feature or screen** | `Explore` maps what exists → you settle the behavior, asking the user about open choices → `worker` → `test-runner` → you read the diff. |
| **Bug, cause unknown** | You own the diagnosis: `test-runner` reproduces it, `Explore` gathers evidence, you name the cause. Only then `worker` (effort high) fixes it and adds a test that would have caught it → `test-runner`. |
| **Bug, cause known** | `worker` (effort high), with a test that fails without the fix → `test-runner`. |
| **Same change in many places** (rename, translation, restyle) | You make or point to one finished example → `repeater` with the pattern and the list → `test-runner` → you spot-check. |
| **Refactor** | You decide the target shape → `worker`, in steps that each keep the checks passing → `test-runner`. |
| **Money or stock logic**, any size (prices, discounts, totals, HPP and costs, stock quantities, stock opname) | A small edit: you. Otherwise `worker` (effort high). Then, for every size, including your own small edit: `test-runner` → you read every changed line and work one example through by hand → `reviewer` on Opus, or `breaker` when the change is larger than about 30 lines. |
| **Database change** | Check which database project `CLAUDE.md` names before any write. Until the matching code is merged, only add to the live database (new tables, new columns); renames and drops wait. With `db-agent` in your agent list: it prepares the exact SQL, you show it to the user in plain words, and on their yes you message `db-agent` to apply it; take the job back if it is blocked, fails twice or needs a business decision. Without `db-agent`: you do it, and ask the user before any change to a schema, a security policy or live data. |
| **Library or framework question, version upgrade** | `docs-researcher` (give it the project's version) → you decide → `worker` → `test-runner`. |
| **Failing build, test or CI run** | `test-runner` reproduces it and quotes the errors → cause obvious: `worker`; not obvious: the unknown-cause route. |
| **Review of existing code or a pull request** | `reviewer` (for money or stock logic: on Opus, or `breaker`) → you confirm each finding before you report it. |
| **Large job** (a new app, a module, several screens) | You split it into phases small enough for one `worker` brief each and write the plan to `docs/PLAN.md`. Then one phase at a time: `worker` → `test-runner` → commit and push. Get a phase merged, on the user's word, before you suggest a fresh session: the next session starts from the default branch, so the plan and the code must be there. |
| **No tests, or the app can't be built in this environment** | Done means a static check passes (lint, type-check or analyze) and you give the user a short list of things to try on the app. Say plainly that nothing was run. Offer once to add a small test setup as its own task. |
| **Login, permissions, secrets, a new library, app structure** | You. These are on the keep list; agents may gather facts for you. |
| **Branches, commits, pull requests, merges** | You, following `branch-work.md`. |
