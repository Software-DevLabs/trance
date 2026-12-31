# Brief format

**Dispatch is the route; `ticket brief` is only a preview.** `ticket dispatch <id>` prints a two-line kickoff — that is the subagent's entire prompt. The worker's first tool call is `ticket worker-brief <id>`, which renders the worker brief from the frozen ticket in `progress/log.jsonl` (never from memory) with each fact exactly once and no report template to copy. `ticket brief <id>` renders the legacy full brief plus a parent-only block for preview; **never paste it** into a spawn prompt.

## What the command checks first

`ticket brief <id>` refuses with exit 3 and a `Run:` line when:

| Code | When |
| --- | --- |
| `invalid-transition` | The ticket is not `todo` (already in progress, reported, verified, blocked, rejected or done) |
| `busy` | Another ticket is `in-progress`, `reported` or `verified` — one ticket in flight at a time |
| `blockers-open` | A ticket listed in `--blocked-by` is not `done` |
| `lease-exists` | A leftover lease directory exists for this ticket (`ticket reap` first) |
| `overlap` | Another in-progress ticket has overlapping `touches` (defence in depth) |

Options: `--owner <run-id>` (default `run-<id lowercase>-a<attempt+1>`, must match `^[A-Za-z0-9._:-]{2,64}$`), `--include-failures`, `--context "text"` (short note), `--context-file <path>` or `--context-file -` (read the note from a file or stdin — use this for long notes with stack traces and quotes; `--context` and `--context-file` can be combined).

With `"betaParallel": true` in `.trance/config.json` (BETA, unconfirmed, default off), the parent-only block gains a line 6 with the beta lane contract (see the Beta section in [`../playbooks/ticket.md`](../playbooks/ticket.md)). The worker brief itself is unchanged.

## Legacy preview brief (`ticket brief`) — do not paste

The exact output, in order:

1. **Kickoff line** — `Read <absolute path to skills/ticket/worker.md> before anything else.`
2. **Claim instruction** — `You are working on exactly one ticket in repo <root>. Start by running:` followed by the absolute CLI command `… claim <id> --by <owner>`, then `If claim is refused: STOP. Do not edit any file. Reply with the refusal message.`
3. **`## Ticket <id> — <title>`** — `Goal:`, `Spec: <spec>   <pin note>`, `Start here: <paths>`, and the fixed line `Reading anything you need in this repo is allowed. Start here is where to start, not a boundary.` The pin note tells the truth: `(read it; hash-pinned at open)` only for a file spec whose sha256 was recorded at open; `(read it; not pinned - spec file was missing at open)` for a missing file spec; `(free-text spec - not a file, no hash pin)` for an ad-hoc bug report.
4. **`## Done when (frozen — do not edit, do not weaken; if a check is wrong, say so under Issues)`** — one line per check: `- [ ] c1 (cmd): <command>` or `- [ ] c2 (observe): <what to see>`.
5. **`## Commands`** — each command followed by `  run through: <cli> run <id> -- <command>`, or a note that none are listed; then `Full logs go to comp-tickets/logs/<id>.log automatically; do not paste them whole.`
6. **Optional `## Parent context`** — the text passed with `--context` and/or read from `--context-file`, secrets masked.
7. **Optional `Blocked by (must be done before claiming): T-11`** — present when the ticket lists blockers (all of which are already `done`, or the brief would have been refused).
8. **Optional `## Previous verification failure (tail)`** — only with `--include-failures`: the failing check blocks from the last verify log (stack frames collapsed, 40-line budget) and, when present, the tail of the last failed `ticket run` command.
9. **`## Report (write to comp-tickets/<id>.md, exactly this shape, <= 20 lines, <= 2000 chars, lines <= 200 chars)`** — the canonical report template with the ticket's title, spec, start pointers, commands and frozen checks filled in. See [`report-format.md`](report-format.md).
10. **`## Before you return`** — the three closing commands (`validate <id> --lint`, `report <id>`, the one-line reply), the `Status: Blocked` fallback, the do-not-edit list, and the heartbeat reminder.

The brief never contains reading limits: no "read only these files", no "do not explore". `Start here` is a pointer, not a boundary.

## Parent-only block (never paste)

After the worker brief the CLI prints:

```text
--- parent only (do not paste) ---
1. Spawn ONE fresh subagent whose ENTIRE prompt is the 2-line output of: ticket dispatch <id>  (never paste this preview)
2. Do not brief or claim another ticket until <id> is closed — trance runs one subagent at a time.
3. While it works, track it with: ticket list   (or: ticket show <id>) — lease heartbeat age, last command and exit code, log path.
4. If its lease goes stale: ticket reap, then ticket brief <id> (or hand the same brief to a new subagent with: ticket claim <id> --by <owner> --steal --reason "stale lease").
5. When it returns: ticket verify <id>[ --attest cN]  →  ticket close <id>  →  ticket next (same parent session)
```

If a ticket was closed earlier in the workspace, a `Last closed <id> (<age> ago). This parent session continues — trust ticket list/show over memory, then ticket next.` line follows.

## How to dispatch

- **Kickoff = `ticket dispatch <id>` output, nothing else:** two lines (one instruction + the `worker-brief` command). No `Read worker.md` line — the worker brief's first lines are the compact constitution, fetched by the worker itself.
- Do **not** add your own summary, hints, or reading restrictions, and never paste the preview brief, the spec, or frozen check text: every fact the worker needs is rendered once by `worker-brief` from the frozen ticket.
- Do not spawn a second worker for the same ticket.
- The CLI paths inside the dispatch output are absolute (runtime + `cli.ts` + `--root <root>`), so the worker can run them from any working directory.
- `ticket dispatch` and `ticket worker-brief` accept the same guards as `ticket brief` (exit 3 `busy` / `blockers-open` / `lease-exists` / `overlap` / `invalid-transition`) and the same `--owner`, `--include-failures`, `--context`, `--context-file` options (`dispatch --context-file -` is refused; the worker would read its own stdin).

## Example (abridged)

```text
Read D:/work/trance/skills/ticket/worker.md before anything else.

You are working on exactly one ticket in repo C:/work/app. Start by running:
  "C:/Program Files/nodejs/node.exe" "D:/work/trance/skills/ticket/scripts/src/cli.ts" --root "C:/work/app" claim T-12 --by run-t-12-a1
If claim is refused: STOP. Do not edit any file. Reply with the refusal message.

## Ticket T-12 — login form validation
Goal: login form validation
Spec: docs/PRD.md — section "Auth"   (read it; hash-pinned at open)
Start here: src/auth, tests/auth
Reading anything you need in this repo is allowed. Start here is where to start, not a boundary.

## Done when (frozen — do not edit, do not weaken; if a check is wrong, say so under Issues)
- [ ] c1 (cmd): node --test tests/auth/login.test.ts
- [ ] c2 (observe): invalid email shows the error message

## Commands
node --test tests/auth/login.test.ts
  run through: "C:/Program Files/nodejs/node.exe" "D:/work/trance/skills/ticket/scripts/src/cli.ts" --root "C:/work/app" run T-12 -- node --test tests/auth/login.test.ts
Full logs go to comp-tickets/logs/T-12.log automatically; do not paste them whole.

## Report (write to comp-tickets/T-12.md, exactly this shape, <= 20 lines)
# T-12 — login form validation
Status: Completed
...
```
