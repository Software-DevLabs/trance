### /ticket — one ticket, one fresh subagent, one verified report

**You own the loop. The worker owns the change; you own the gate.** Pick the ticket, freeze the brief, spawn ONE fresh subagent, track it while it works, verify the result yourself, close it, and only then move to the next ticket. The parent session and its context continue across tickets — state always comes from the CLI, never from memory.

`ticket` below is the trance CLI next to this skill: `sh <skill-dir>/scripts/ticket …` (Git Bash, macOS, Linux) or `<skill-dir>\scripts\ticket.cmd …` (Windows). Pass `--root <project>` once if your cwd is outside the project, or export `TRANCE_ROOT`.

Work the steps in order. When a command prints `Run: …`, run that command.

1. **Look before you dispatch.**
   - `ticket list` — status of every ticket, the active one, and the last-closed checkpoint line.
   - `ticket doctor` — if it reports `view-drift`, a torn log tail, or lease problems, run `ticket rebuild` / `ticket reap` first. Exit 5 means fix the finding before going on.

2. **Pick the next ticket.**
   - `ticket next` prints the lowest-id `todo` ticket whose blockers are done. Exit 3 `busy` means another ticket is still in flight — go to step 5 and track it; do not start a second one. Exit 3 `no-next` means nothing is ready: open a ticket or resolve blockers.
   - To open a ticket from the user's request (or the PRD):
     `ticket open T-12 --title "<one line>" --spec "docs/PRD.md — section <name>" --start <paths> --touches "<globs>" --done "cmd: <command>" --done "observe: <what you will see>"`
     Omit the id (`ticket open --title …`) or pass `--auto-id` to get the next free `T-<n>` assigned. The output prints the id — use it from then on.
   - `--spec` is either a file spec (`docs/PRD.md — section Auth`, hash-pinned so verify catches spec edits) or free text such as an ad-hoc bug report (`--spec "user error report: login crashes on empty email"`). Free-text specs are first-class and are never pinned; the brief says `free-text spec - not a file, no hash pin`. Force the kind with a `file:` or `text:` prefix when a path/word is ambiguous.
   - One ticket is one vertical slice a fresh worker can finish in one context: 1–5 checks, each one command or one concrete observation, with at least one `observe:` or a `cmd:` that fails before and passes after.
   - `--start` is where the worker begins — it is never a reading limit. `--touches` is what the change may write (defaults to `--start`) and feeds the diff audit in `verify`.
   - The diff audit is by **worker delta since claim**: files already dirty in the tree at claim time that the worker never changed are reported separately and do not count as touches; a pre-existing dirty file the worker did edit does count.
   - Change an existing ticket only with `ticket amend T-12 … --reason "…"` (add `--reopen` while an attempt is active). Retry a `blocked` or `rejected` ticket with `ticket reopen T-12 --reason "…"`. Add a dependency with `ticket amend T-12 --blocked-by T-11 --reason "…"`.

3. **Print the kickoff — exactly two lines.**
   - `ticket dispatch T-12` prints the subagent's **entire** prompt: one instruction line plus the `worker-brief` command. That output is all you ever write into a spawn prompt.
   - For a retry after a failed verify add `--include-failures`. For parent context (including scout findings) write it to a file and add `--context-file <path>` — never paste long text yourself.
   - `ticket brief T-12` still exists as a **preview only** (what the worker will fetch, plus your checklist). Never paste it, never paste `worker.md`, and never copy spec/check text into a prompt: pasting is how the same facts enter contexts repeatedly and drift apart.
   - Exit 3 → read the recovery line (wrong status, open blocker, live lease, or another ticket in flight) and follow it.

4. **Spawn ONE fresh subagent with exactly the dispatch output.**
   - The spawn prompt is step 3's two lines, nothing added: no `Read worker.md` line (the first lines of `worker-brief` output are the compact worker constitution, fetched by the worker itself as its first tool call), no summary of yours, no reading limits ("only read these files", "do not explore"). `Start here` is a pointer; the brief already says reading anything in the repo is allowed.
   - The worker runs `worker-brief` → claims → works → writes the **short** report → `validate` → `report` → one-line reply. The CLI compiles the full owner form (Spec/Commands/tasks) from the frozen ticket at `report` time.
   - Do not spawn a second worker for this ticket. Do not open or brief another ticket while this one runs. (BETA exception: the parallel lanes below — scouts, slices, verify lanes — are not a second ticket worker; the one worker remains the sole claim/heartbeat/report actor.)
   - Keep this parent session across tickets. Never dispatch from memory: `ticket dispatch` regenerates the kickoff from `progress/log.jsonl` every time.

5. **Track it while it works.**
   - `ticket list` or `ticket show T-12` shows a compact summary (status, checks, lease, last activity, last failed command name, verify line). `ticket show T-12 --full` adds the report card, amendments and history when you actually need them.
   - `in-progress` with a live lease → leave it alone; look again later, don't spin.
   - `reported` → the worker finished; go to step 6.
   - Lease stale or the worker is gone → `ticket reap` returns the ticket to `todo`; then `ticket brief T-12` and spawn a fresh worker. Use `ticket claim T-12 --by <owner> --steal --reason "…"` only when a new worker is already running the same brief and races you.
   - `blocked` → read the Issues in `ticket show T-12`; fix the blocker, then `ticket reopen T-12 --reason "…"` (or add a dependency with `ticket amend T-12 --blocked-by T-11 --reason "…"`).

6. **Ingest the report (a no-op when the worker already did).**
   - The worker writes the **short** form (Status, optional `Done: c1,c2`, Issues, Fix, log pointer). `ticket validate T-12 --lint` checks it against the CLI-compiled full form; `ticket report T-12` compiles that full form into `comp-tickets/T-12.md` and ingests it (add `--by <owner>` only when you need to attribute it explicitly). A worker that wrote the old full form directly is still accepted unchanged.
   - Already ingested → exit 0 "no change"; continue.
   - Exit 2 → the report is malformed and **nothing moved**. Send the diagnostics back to the worker to fix `comp-tickets/T-12.md`, then `validate --lint` and `report` again. After two failed rounds, `ticket reopen T-12 --reason "report malformed twice"` and start over with a fresh worker.
   - Exit 3 → the text was saved under `comp-tickets/orphans/…`; read the recovery line (usually a missing/invalid transition).
   - No report was written at all → `ticket reopen T-12 --reason "no report"` and spawn a fresh worker that is told to write the report even when blocked.

7. **Verify it yourself — parent only.**
   - Confirm every `observe:` check with your own eyes first; never attest on the worker's word. Then:
     `ticket verify T-12 --attest c2 --evidence c2=<screenshot-or-log-path>` (one `--attest cN` per observe check; `ticket show T-12` lists them, and the `report` output prints the exact command).
     - `--attest c2` / `--attest c2:pass` records `attested`. If you saw the check fail and accept that for this ticket, record it explicitly: `--attest c2:accept-fail` (shown as `observed FAILING by parent — accepted`, a different state from `attested`).
     - `--evidence c2=<path>` copies the proof (screenshot, log, capture) durably to `comp-tickets/logs/T-12.evidence/c2-<name>` and links it on the verify record and in the verify log. Attesting without evidence still works but warns `attest-no-evidence`; attach proof whenever you produced any.
   - `verify` re-runs every frozen `cmd:` check itself — except a command the worker already ran on this attempt with the same input hash (content of the worker-delta files unchanged since that run); that is reused and logged as `pass (cached worker run …)` with the original duration. Any edit to the delta re-runs it for real. It audits the worker delta against `--touches`, and writes `comp-tickets/logs/T-12.verify.log` (changed paths, worker delta, pre-existing dirty unchanged, outside touches, evidence).
   - Exit 3 `attest-required` / `unknown-attest` / `unknown-evidence` → pass exactly the observe check ids you confirmed (and evidence for them).
   - Exit 4 → checks failed; the ticket is `rejected` with reason `verify-failed:…`. Run `ticket reopen T-12 --reason "verify failed: cN"`, then `ticket brief T-12 --include-failures`, and spawn a **fresh** worker. Never send the same ticket back to the failed worker.
   - Exit 5 `spec-changed` → if the spec change is substantive: `ticket amend T-12 --spec "…" --reopen --reason "…"`; if not, re-run verify with `--accept-spec-change`.
   - `outside touches` failure → inspect the listed paths yourself; if they legitimately belong to this ticket, re-run verify with `--allow-outside` (recorded as accepted).
   - `already verified … nothing changed` → exit 0; continue.

8. **Close the ticket.**
   - `ticket close T-12 --note "one line of what shipped"`. Add `--commit` to commit the worker delta automatically (`git add` + `git commit` of only the delta paths, never pre-existing dirty files).
   - **Closed in trance is not shipped.** Close marks the ticket verified and done; the code is still whatever the working tree holds. When changed paths are uncommitted, close warns `not-shipped` and prints the files. Tell the user what is still uncommitted and run the repo's commit/PR workflow, or use `--commit` (it does not push).
   - `--commit` failing to commit (git error) exits 5 `commit-failed`; the ticket is already closed — commit the delta manually with the printed command.
   - Exit 5 `stale-verification` → something changed after verify (code, report, spec, brief). Re-run step 7, then close.
   - Exit 0 prints `Next: ticket next`.

9. **Next ticket — same parent session.**
   - Keep this session and its context. State does not live in your memory: before the next ticket, run `ticket list` / `ticket show` and generate the next brief fresh from the CLI (`ticket brief` rebuilds it from `progress/log.jsonl` every time).
   - Then `ticket next` again from step 1. The `Last closed <id> ...` line in `ticket list` / `ticket next` output is your checkpoint between tickets.

**Beta (unconfirmed): parallel lanes inside ONE ticket** — opt-in only

> Status: **beta, not confirmed.** Semantics may change or be removed without a major version bump. Enable per workspace by setting `"betaParallel": true` in `.trance/config.json`. With it off, `--slice` is refused (exit 1) and behavior is exactly v1.
> The 2025–2026 evidence (see `reports/Trance parallel subagent management.md` in the plugin workspace) does not justify parallel tickets; beta parallelizes *around* the single writer, never the writers themselves. Parallel tickets and parallel arena attempts are **not** beta — later phases needing per-ticket worktrees and per-attempt namespaces.

- **Lane contract before any spawn.** For each lane declare: lane id and role, write surface (`none` | `evidence-paths` | slice commands under the one lease owner), aggregation rule (who consumes the result and how), and a stuck-after runtime. Spawn one wave in a single message where the platform supports it (background subagents). A lane whose contract you cannot state does not spawn.
- **Scout lanes (read-only, before `brief`).** Fan out independent questions in parallel ("how does X work", "where is Y tested"). Scouts claim nothing and write nothing in the tree — findings return as text; write them under `.trance/scouts/<name>.md` (trance-owned, outside the diff) and fold them into the brief with `--context-file`. Scouts never run `verify`/`close`/`claim`.
- **Slice lanes (under the one lease owner, during the attempt).** Sub-work stays attributed to the sole worker: slice commands run as `ticket run <id> --slice <slice-id> -- <command>` (and `ticket heartbeat <id> --by <owner> --slice <slice-id>`). Slice tags are telemetry only — `ticket show` summarizes them as `Slices (beta): …`. Slice lanes never claim, heartbeat, report, attest, or close, and never write outside the ticket's `--touches`.
- **Verify lanes (evidence only, after `reported`).** Lanes may prepare evidence (screenshots, logs, diff audits) as files; you attach them yourself with `ticket verify <id> --attest cN --evidence cN=<path>`. A lane's `cmd:` result counts only through the same hash-keyed reuse `verify` already applies to worker runs (same command, attempt, unchanged delta `inputHash`) — a lane saying "it passes" counts for nothing.
- **Failure vocabulary.** Dropout → proceed and note the gap (a gap is never a pass). Stuck past its stuck-after runtime → replace with a fresh lane/worker carrying the original brief plus the lane's partial findings; never resume-and-hope by default. Uncommitted work is never a handoff medium.

**Hard rules**

- ONE ticket in flight at a time. `claim`, `brief`, `dispatch`, `worker-brief`, and `next` refuse with exit 3 `busy` while another ticket is `in-progress`, `reported`, or `verified`; the refusal lists the queued todo tickets and how to pick one after the current ticket closes. Never work around that refusal.
- The spawn prompt is ONLY the two lines from `ticket dispatch`. Never paste `ticket brief`, `worker.md`, the spec, or frozen check text into a subagent prompt, and never hand-write the ticket/report form for the worker — the CLI compiles both from the frozen ticket.
- The worker writes `comp-tickets/<id>.md`; you never write or hand-edit it. You ingest it with `ticket report` or refuse it.
- Never weaken a frozen check to make verify pass. `ticket amend` with a reason (and `--reopen` when needed) is the only way to change checks, and it prints the diff.
- Never hand-edit `progress/` or `comp-tickets/ingested/`. If something looks wrong: `ticket doctor`, then `ticket rebuild`.
- Two failed attempts on the same ticket is a sizing signal: split or narrow it (`ticket amend`, or open smaller tickets) instead of retrying a third time.

**Reply:** whenever a step returns control to the user, state the ticket, its current status, and the single next command — for example `T-12 reported — next: ticket verify T-12 --attest c2`, or after a close: `T-12 done (verify 469bfa…) — next: ticket next`. If you are blocked on the user, name the exact decision or value you need.
