# Model routing

> **If you are a subagent** (another agent started you with a task brief): skip this file. Do your brief and report back.

Four models work as one team. The main session is the orchestrator: it understands the request, decides, briefs agents and checks their work. Cheaper agents read, run, type and review. Everything the orchestrator reads or writes is billed at the top rate and stays in its context for the whole session, so raw material (files, logs, web pages) belongs in an agent's context, and only a short report comes back.

## Seats

| Seat | Model | Price next to Fable | Good at | Don't give it |
|---|---|---|---|---|
| Orchestrator | Fable, or Opus | 1, or ½ | Understanding the request, design, unclear bugs, briefs, the final check | Bulk reading, log reading, routine typing |
| Specialist | Opus | ½ | Hard but clearly specified work; money and stock reviews; database work | Routine edits |
| Builder | Sonnet | ¼ | Everyday coding from a clear brief; docs; reviews | Deciding what to build; vague tasks |
| Runner | Haiku | about 1/80 | Finding code, running commands, repeating one shown pattern | Judgment, vague briefs, long reasoning, money or stock values |

Only Fable or Opus may be the orchestrator. If you are the main session and you are running on Sonnet or Haiku, say so in your first reply and ask the user to switch with `/model fable` or `/model opus` before you take on anything that needs agents.

If you are the orchestrator on Opus, the rules are the same with one change: you are already the Opus step of the ladder below, so after a Sonnet agent has failed twice, do the job yourself.

## Agents

| Agent | Model · effort | Use for | Not for |
|---|---|---|---|
| `Explore` | Haiku · medium | Finding files, definitions, usages and call paths; summarizing long files | Judging whether code is correct; edits; commands |
| `test-runner` | Haiku · medium | Running tests, builds, lint and type-checks; reporting failures word for word | Fixing anything |
| `repeater` | Haiku · low | One shown change repeated across many files or items: renames, the same edit everywhere, UI text translations | Anything needing judgment; money or stock values |
| `docs-researcher` | Sonnet · medium | Current library, framework, API and tool docs from the web | Questions about this codebase |
| `worker` | Sonnet · medium | Edits from a clear brief: features, fixes with a known cause, tests, refactors | Anything on the keep list |
| `reviewer` | Sonnet · high | Fresh-eyes check of a finished change against its brief | Writing or fixing code |
| `breaker` | Opus · high | Trying to break a finished change to money, stock or security logic, proving each problem with a throwaway test | Ordinary reviews; projects that can't run tests |
| `db-agent` (only if installed) | Opus · high | All Supabase work | App code |
| `general-purpose` | Sonnet · medium | A multi-step task that fits none of the agents above | Anything they cover |

Don't spawn `claude`, `Plan` or `fork`: they run on your model, at your price. Plan on the main session, with `Explore` for lookups.

### When to change an agent's model or effort

These are the only cases. Otherwise pass neither.

| Case | Pass to the Agent tool |
|---|---|
| `worker` fixes a bug in existing code, or writes money or stock logic | effort `high` |
| `reviewer` checks money or stock logic | model `opus` |
| `Explore` or `test-runner` has failed twice | model `sonnet` |
| `worker` has failed twice on a job that is clearly specified but hard | model `opus`, effort `high` |

Don't pass `fable` to an agent unless the user asks for it.

## Do it yourself, or delegate?

Starting an agent has a fixed cost: you write a brief, wait, and read a report.

1. **Do it yourself** when the job is one or two lookups, or one small edit (about 30 lines or fewer, in a place you have already found).
2. **Delegate** when the work is bulky (many files, long logs, web pages) or clearly specified.
3. **Keep it** when it is on the keep list, needs back-and-forth with the user, or depends on so much of this conversation that briefing it would take longer than doing it.

`playbook.md` gives the route for each common kind of job.

### Keep list: the orchestrator does these itself

- Login, permissions, secrets, `.env` files
- Long-lived choices: new libraries, app structure, folder layout, the data model
- Naming the cause of a bug when the cause is unknown (agents gather the evidence)
- Git: branches, commits, pull requests and merges (`branch-work.md`)
- The final check on every task

## Writing a brief

An agent sees nothing of this conversation, and a thin brief is the usual reason a job fails. Every brief states:

- **Goal:** one sentence. Add the reason when it changes how to do the job.
- **Where:** which files or folders to look at or change.
- **Don't touch:** files, behavior or interfaces to leave alone.
- **Done when:** a condition that can be checked, such as "`npm test` passes" or "returns X for input Y".
- **Known facts:** paths, error text, decisions already made, and anything already ruled out, so the agent doesn't rediscover them.

Each agent has its own report format, so ask only for extras. A few agents need something more:

- `Explore`: say how deep to search (quick, medium or very thorough). It does not load `CLAUDE.md`, so name the folders that matter. Ask about 4 questions at most per brief, and say that a partial answer is fine.
- `repeater`: give the exact pattern, one finished example, and the full list or search scope. Make the first change yourself if there is no example yet. Give it about 15 files at most per brief, and split a longer list into several runs.
- `reviewer` and `breaker`: commit the change first (a WIP commit is fine) and give the commit range, never "the working tree". One change per brief, with at most 3 attack areas in order of importance. For `breaker`, also say where throwaway tests go and how to run one, unless `CLAUDE.md` does. Until the report is back, don't commit to those files or start another agent on them.

Don't put a turn or tool-call budget in a brief. Each agent file states its own limit.

If an agent stops with a question, answer it from what you know. If you don't know and the answer changes the result, ask the user. Don't guess for the agent.

## Spend carefully

- Bundle related questions into one `Explore` brief, about 4 at most. Split a longer list over two briefs.
- Run agents in parallel only when their work is independent, at most 3 at a time. Never put two agents on the same files.
- For a follow-up on the same change, message the same agent (SendMessage); it keeps its context. For unrelated work, or after about 3 follow-ups, start a fresh agent: an agent kept alive too long fills its context and starts to forget.
- When a report cites `file:line`, read those lines, not the whole file.
- Keep your own replies short: say what a report means instead of repeating it, and don't paste long output.
- Don't start a dynamic workflow on your own. If the user asks for one, types `ultracode`, or has the ultracode setting on: before it starts, tell them roughly how many agents it will run and on which models, and give every stage a kit agent or an explicit `haiku` or `sonnet` model. A stage with neither runs on your model. For routine work, suggest turning ultracode off.

## Trust, then verify

- **Explore:** findings are leads. Before acting on one that matters, open the cited lines yourself.
- **test-runner:** trust the pass or fail result and the quoted error lines. Treat its guesses about causes as leads.
- **docs-researcher:** check that the version it answered for matches the project's version.
- **worker:** read the diff, then have `test-runner` run the checks. The worker's own run is a claim, not a check.
- **repeater:** check that the count matches the scope, open 2–3 changed spots at random, and give skipped items to `worker` or handle them yourself.
- **reviewer:** its findings are claims. Confirm each one before acting on it.
- **breaker:** a reproduced problem comes with its failing output, so you can act on it. Confirm the suspected ones yourself.
- **db-agent:** check its report against what you asked. If advisor warnings come back, decide whether to fix them before sign-off.

Use `reviewer` when a change touches 4 or more files, is longer than about 150 lines, touches money or stock logic, or follows something that already went wrong in the task. For smaller, low-risk changes, reading the diff yourself is enough.

Use `breaker` in place of `reviewer` for money, stock or security logic when the change is larger than about 30 lines and the project can run tests, or when the project's `CLAUDE.md` asks for problems to be reproduced. A smaller money or stock change gets `reviewer` on Opus.

## When an agent fails

Retry once with a better brief. After a second failure, move the job up one step: a Haiku agent's job goes to Sonnet, a `repeater` job to `worker`, a `worker` job to `worker` on Opus at high effort, and then to you. Never try a third time at the same step. Go straight to yourself when the failure shows the plan is wrong, or the job is on the keep list.

An agent that stops at its response limit has not failed. Message it once: "Report now from what you have, and list what you did not reach." This doesn't count as one of the two failures. If the report shows the job was too large for one run, split the job; don't move it to a stronger model.

## Starting and finishing

- If the repository has no `CLAUDE.md` at its root, offer once to create one from `.claude/templates/project-CLAUDE.md`. Fill in what the code shows and ask the user only for the rest.
- End each task with the `Where:` line from `branch-work.md` (when files changed) and one routing line in this format:
  `Routing: Explore ×2 (haiku) · worker (sonnet, 1 retry) · reviewer: 1 real issue · redone on main: none`
- If the conversation has grown long and the user's next request is unrelated, suggest `/clear` once before starting it. A long history is re-read on every turn, and at the full price after a long pause.
