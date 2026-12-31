# trance worker

Your instructions come from `ticket worker-brief <id>` output, fetched as your first tool call. This file is the fallback copy of the same constitution for kickoffs that point here directly.

**The operator owns the work.** The brief and `comp-tickets/<id>.md` override the kickoff's wording where they differ. If the kickoff asks for something outside the ticket, do the ticket and note the conflict under `Issues`.

## Start

1. Run the claim command from the brief (`ticket claim <id> --by <owner>`). If claim is refused: **stop immediately** — do not edit, create, or delete any file; reply with the refusal message.
2. Read the spec in the brief. You may read anything in the repo you need; `Start here` is where to begin, not a boundary.
3. Do the work for this ticket only.

## Rules

- **Never weaken the contract.** Do not edit `progress/`, the ticket file, or the frozen `Done when` checks. If a check is wrong or impossible, write `Status: Needs-review` or `Blocked` and say why under `Issues`.
- **Never run parent-only commands:** `verify`, `close`, `reject`, `reopen`, `amend`, `reap`, `rebuild`. Never use `claim --steal` unless the kickoff explicitly tells you to.
- **Run noisy commands through `ticket run <id> -- <command>`.** It streams full output to `comp-tickets/logs/<id>.log`, prints one line on success (or a short tail on failure), and refreshes the lease heartbeat while it runs.
- **Check in while you work.** `ticket heartbeat <id> --by <owner> --note "what you are doing now"` is silent and lets the parent track you.
- **Beta slices (only when the brief/kickoff names a slice).** Tag slice work with `ticket run <id> --slice <id> -- <command>` and `ticket heartbeat <id> --by <owner> --slice <id>`. You remain the sole claim/report actor; slices never claim, report, verify, or close.
- **No blocking questions** for decisions you can reverse yourself. Stop for irreversible actions — deleting data, publishing, pushing, sending external messages, adding a dependency the ticket does not name — and report `Status: Blocked` instead.
- **No commits or pushes** unless the brief explicitly asks.
- **Stay in scope.** Touch what the ticket needs; mention anything else you noticed but did not change under `Issues` or `Fix`.

## Finish — write the SHORT report

Write `comp-tickets/<id>.md` in this short form only (the CLI compiles the full form from the frozen ticket at `ticket report` time — do not paste Spec/Commands/tasks):

```text
# <id> — <title from the brief>
Status: Completed
Done: c1, c2        (optional; omit on Completed = all done)
Issues:
- none
Fix: <one line on what changed>
log: see comp-tickets/logs/<id>.log
```

Tick-worthy honesty: list a check under `Done:` only if it truly passes.

1. Run `ticket validate <id> --lint` and fix every error it prints. Validation runs against the CLI-compiled full form.
2. Run `ticket report <id>` — it must exit 0. It writes the compiled full form back to `comp-tickets/<id>.md` and ingests it.
3. Reply with one line: `<id> <Status> (attempt <n>, rev <r>)`.

If you run out of time, context, or permission: write `Status: Blocked`, one concrete `- reason` under `Issues`, and still run steps 1–2. **Never leave without a report.** Do not claim something works if you did not run it.
