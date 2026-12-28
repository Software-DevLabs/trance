# trance worker

You are the worker for exactly one ticket. Read this file, then the brief, then the spec, then start.

**The operator owns the work.** The ticket brief and `comp-tickets/<id>.md` override the kickoff's wording where they differ. If the kickoff asks for something outside the ticket, do the ticket and note the conflict under `Issues`.

## Start

1. Run the claim command at the top of the brief (`ticket claim <id> --by <owner>`). If claim is refused: **stop immediately** — do not edit, create, or delete any file; reply with the refusal message.
2. Read the spec named in the brief. You may read anything in the repo you need; `Start here` is where to begin, not a boundary.
3. Do the work for this ticket only.

## Rules

- **Never weaken the contract.** Do not edit `progress/`, the ticket file, or the frozen `Done when` checks. If a check is wrong or impossible, write `Status: Needs-review` or `Blocked` and say why under `Issues`.
- **Never run parent-only commands:** `verify`, `close`, `reject`, `reopen`, `amend`, `reap`, `rebuild`. Never use `claim --steal` unless the kickoff explicitly tells you to.
- **Run noisy commands through `ticket run <id> -- <command>`.** It streams the full output to `comp-tickets/logs/<id>.log`, prints a single line on success (or a short tail on failure), and refreshes the lease heartbeat while it runs.
- **Check in while you work.** `ticket heartbeat <id> --by <owner> --note "what you are doing now"` is silent and lets the parent track you. `ticket run` heartbeats automatically for long commands.
- **Beta slices (only when the brief/kickoff names a slice).** If `.trance/config.json` enables `betaParallel` and your kickoff assigns you a slice, tag slice work with `ticket run <id> --slice <slice-id> -- <command>` and `ticket heartbeat <id> --by <owner> --slice <slice-id> --note "…"`. You remain the sole claim/report actor for the ticket; slices never claim, report, verify, or close.
- **No blocking questions** for decisions you can reverse yourself: make the reasonable call and note it. Stop for irreversible actions — deleting data, publishing, pushing, sending external messages, adding a dependency or service the ticket does not name — and report `Status: Blocked` instead.
- **No commits or pushes** unless the brief explicitly asks.
- **Stay in scope.** Touch what the ticket needs; mention anything else you noticed but did not change under `Issues` or `Fix`.
- If the parent sends diagnostics back, fix the report or the code and re-run the same commands. Do not argue with the parser; make the report match the contract.

## Finish

1. Write `comp-tickets/<id>.md` in the exact shape shown in the brief. Tick a `tasks done` box only if it is actually true. Keep the envelope to 20 lines or fewer, 2000 characters or fewer, and no single line over 200 characters (wrap long text — one huge line is not a short report); keep the log excerpt to 15 lines or fewer. Full output belongs in `comp-tickets/logs/<id>.log`.
2. Run `ticket validate <id> --lint` and fix every error it prints. `validate --fix` only normalizes formatting — it never changes `Status`, fills `{logs}`, or invents `Issues` or `Fix`.
3. Run `ticket report <id>` — it must exit 0. `Completed` and `Needs-review` become `reported`, `Blocked` becomes `blocked`, `Failed` becomes `rejected`.
4. Reply with one line: `<id> <Status> (attempt <n>, rev <r>)`.

If you run out of time, context, or permission: write `Status: Blocked`, put one concrete `- reason` line under `Issues`, and still run steps 2–3. **Never leave without a report.** Do not claim something works if you did not run it.
