# Recovery: tolerating parent mistakes

trance assumes the parent agent will make mistakes: forget to open a ticket, dispatch two workers, skip verify, lose a lease, hand-edit a view, or carry stale context into the next ticket. Every one of those has a **detection point** (a guard, a hash, `ticket doctor`, or a derived view) and a **one-command recovery**. Nothing is stored only in the parent's context.

## 1. How tolerance works

- **Append-only log is the source of truth.** `progress/log.jsonl` holds every event. `progress.md`, `progress/INDEX.md`, `progress/index.json`, `progress/<id>.md` and `progress/run.json` are derived views; `ticket rebuild` regenerates them at any time.
- **Idempotent commands.** Re-running an interrupted or repeated command is a no-op when the effect is already recorded (`eventId` / `verifyId` keys).
- **Guards refuse with a recovery line.** Every refusal prints `error[<code>]: …` and `Run: <the next command>`. Follow the `Run:` line instead of guessing.
- **Hashes pin what was verified.** The brief, the report, the ingested snapshot, the spec file, the base commit, the head commit and the diff are all hashed. `ticket close` re-checks them, so a ticket can only be closed on exactly what `ticket verify` ran against.
- **Evidence is never overwritten.** Ingested reports are snapshotted under `comp-tickets/ingested/`; refused reports are copied to `comp-tickets/orphans/`; archived reports go to `comp-tickets/archive/`; full command output goes to `comp-tickets/logs/`.

## 2. Single-flight policy

**One ticket in flight at a time, one fresh subagent per ticket.**

- A ticket is *in flight* while its status is `in-progress`, `reported`, or `verified`.
- While any ticket is in flight, `ticket claim` (for another ticket), `ticket brief` (for another ticket) and `ticket next` refuse with exit 3 `busy`, naming the in-flight ticket, its lease and the next step for it.
- `ticket open` is still allowed while a ticket is in flight — you can plan the queue.
- `list`, `show`, `doctor`, `reap`, `reopen`, `reject`, `amend`, `verify`, `close`, `logs` and `run` keep working.
- The overlap guard on `touches` stays as defence in depth (and `doctor` reports `overlap` if two `in-progress` tickets ever overlap), but it is no longer the primary mechanism.
- There is no `--worktree` flag and no parallel mode in v1; `Lease.worktree` is always `null`.

To clear a `busy` refusal, finish the in-flight ticket (`report` → `verify` → `close`), or take it out of flight: `ticket reap` (dead lease), `ticket reject <id> --reason "…"` (from `reported`/`verified`/`blocked`), or `ticket reopen <id> --reason "…"` (back to `todo`).

## 3. Tracking a worker

The parent dispatches one worker and watches it through the CLI, not by guessing.

| Command | What it shows |
| --- | --- |
| `ticket list` | Status table for every ticket, then `Active <id> (<status>, lease by <owner> (attempt N, <age> old, live\|stale))` and `  Last activity: <description> — <age> ago   (N command(s), M failed)`. Adds `Hint: comp-tickets/<id>.md exists and is newer than the ingested report — run: ticket report <id>` when a report is waiting, and `Last closed <id> (<age> ago). This parent session continues — trust ticket list/show over memory, then ticket next.` |
| `ticket show <id>` | Compact summary by default: status and reason, `Next:`, spec (with honest pin state), frozen checks marked `[pass]`/`[fail]`/`[attested]`/`[accepted-fail]` plus evidence path once verified, lease, tracking lines, last failed command name, report line, verify line (changed files and worker delta), drift warning. `--full` adds start pointers, touches, blockers, commands, amendments, recent activity, log paths, the report card (≤ 26 lines, secrets masked) and history; `--json` includes `activity`, `lastVerifyFailure`, `reportFile`. |
| `ticket logs <id> [--verify] [--tail n]` | Path and tail of `comp-tickets/logs/<id>.log` (default 20 lines, `--tail 0` for the path only), the last failing command summary, and the verify log with `--verify`. |

What the worker does that shows up here:

- `ticket claim <id> --by <owner>` — records the lease and an activity entry.
- `ticket heartbeat <id> --by <owner> [--note "…"]` — silent on success; refreshes the lease heartbeat and appends an activity entry (with the note when given).
- `ticket run <id> [--by <owner>] [--timeout 10m] [--slice <id>] -- <command …>` — runs the command in the workspace, streams full output to `comp-tickets/logs/<id>.log`, prints `ok: <id> exit 0 (Xs) — log: …` or `fail: <id> exit N (Xs) — last K lines (log: …)`, heartbeats every 15 s and at the end, appends an activity entry (command, exit code, duration, attempt, `inputHash` = hash of the worker-delta contents at run start), and on failure writes `comp-tickets/logs/<id>.last-failure.json`. It returns the wrapped command's exit code. `verify` reuses a worker run as a pass only when the command, attempt and `inputHash` still match — i.e. the worker-delta files are byte-identical to when the worker ran it. `--slice` is BETA (needs `"betaParallel": true`): it tags the activity entry with a slice id; `ticket show` then summarizes `Slices (beta): …`.
- `ticket report <id>` — appends a `report` activity entry.

Reading the tracking lines:

- `in-progress` + live lease → the worker is alive; leave it alone and look again later.
- `in-progress` + `stale` lease (heartbeat older than `leaseTtlSeconds`, default 30 min) → `ticket reap`, then `ticket brief <id>` and dispatch a fresh worker.
- `reported` → the worker finished; run `ticket verify`.
- `blocked` → read the Issues in `ticket show <id>`, fix the blocker, then `ticket reopen <id> --reason "…"`.

## 4. Mistake matrix

| Mistake / situation | What happens and when it is detected | Recovery |
| --- | --- | --- |
| **Forgot to open the ticket** and dispatched a worker | The brief's first command, `ticket claim T-12 --by …`, fails immediately with exit 3 `unknown-ticket` (`no progress/T-12.md — ticket T-12 is not open`); the brief tells the worker to stop without editing. If a report is written anyway, `ticket report T-12` copies it to `comp-tickets/orphans/T-12-<sha8>.md`, records `report.orphaned`, exits 3 `unknown-ticket`, and prints a draft `ticket open` command built from the report's title, spec and start pointers (checks are never taken from a report). | Run the drafted `ticket open T-12 …` (add real `--done` checks), then `ticket brief T-12` and dispatch fresh. Or, to keep the worker's work: `ticket claim T-12 --by <owner>`, copy the orphan back to `comp-tickets/T-12.md`, then `ticket report T-12`. |
| **Forgot "Done when"** or froze a weak/wrong check | `ticket open` refuses without at least one `--done` check, and each value must start with `cmd:` or `observe:` (exit 1). Warnings: `vague-observe` (observe text under 3 words), `many-checks` (more than 5), `many-start-points` (more than 5). The worker cannot edit frozen checks; it reports `Needs-review` or `Blocked` with the reason under `Issues`. `verify` only runs the frozen checks. | `ticket show T-12` to see the frozen checks; `ticket amend T-12 --remove-done c2 --add-done "cmd: …" --reason "…"` (add `--reopen` while an attempt is active). The amend prints the `-`/`+` check diff and invalidates the attempt. Then `ticket brief T-12`. |
| **Dispatched two workers for the same ticket** (double-spawn) | The first `claim` wins through an atomic `mkdir`; the second gets exit 3 `already-claimed` with the holder's lease description, and `claim.conflict` is recorded. The brief tells the second worker to stop without editing. A report that carries a different `--by` is refused with `lease-mismatch` and saved to `orphans/`; a report without `--by` is attributed to the lease owner, so pass `--by <owner>` when in doubt. | Track the holder (`ticket show T-12`). If it is alive, wait. If it is gone: `ticket reap`, then `ticket brief T-12` and dispatch fresh. To hand the same brief to a new worker while the old lease is still live: `ticket claim T-12 --by <new-owner> --steal --reason "…"` (needs `--force` while the lease is alive; `already-owner` if the same owner steals from itself). |
| **Dispatched a second ticket while one is in flight** | `ticket claim`, `ticket brief` and `ticket next` refuse with exit 3 `busy`, naming the in-flight ticket, its lease and the next step, plus the queued todo ids (`Queued todo: T-4, T-5 — ticket next picks one after T-3 closes.`). | Finish the in-flight ticket (`report` → `verify` → `close`), or take it out of flight with `reap` / `reject` / `reopen`. `ticket open` still works for planning; omit the id (or pass `--auto-id`) to let trance assign the next free `T-<n>`. |
| **Worker's report is malformed** (missing field, bad `Status`, unclosed fence, `{logs}` left) | `ticket validate` / `ticket report` exit 2 with line-numbered diagnostics (`R001`–`R070`). **State does not change** (the ticket stays `in-progress`, the lease stays with the worker) and no snapshot is created. Diagnostics are appended to `.trance/diagnostics.jsonl`. | The worker fixes `comp-tickets/T-12.md`, runs `ticket validate T-12 --lint` until exit 0, then `ticket report T-12`. `--fix` only normalizes formatting. After two failed lint rounds: `ticket reopen T-12 --reason "report malformed twice"` and dispatch a fresh worker. |
| **Parent pasted the full brief / worker.md / spec into the spawn prompt** (cost blow-up, duplicated facts, drift) | Nothing refuses it — that is the bug this repeats. Every fact enters two contexts and can diverge between parent copy and frozen ticket. | Never do it: the spawn prompt is exactly the two lines from `ticket dispatch T-12`. The worker fetches `ticket worker-brief T-12` itself (spec and checks once, no template). `ticket brief` is a preview only. |
| **Worker wrote the short report** (Status/Done/Issues/Fix/log pointer only) | `ticket validate` compiles it in memory and prints `short report: validated against the CLI-compiled full form`; `ticket report` prints `compiled short report to full form …` and rewrites `comp-tickets/T-12.md`. Missing `Fix:` still warns `R070`; `{logs}` compiles to the log pointer, never invented content. | Nothing to recover — that is the intended route. Full-form reports written directly are still accepted unchanged. |
| **Worker wrote a false success** (`Status: Completed` without verification) | The index shows `reported — claim unverified`. `ticket verify` re-runs every frozen `cmd:` check itself and does not trust `Commands:` or the log block; the only shortcut is a worker `ticket run` of the same command on the same attempt whose delta `inputHash` still matches (then it is logged as `pass (cached worker run …)`, and any edit re-runs it). Failure → `verify.failed`, status `rejected` with reason `verify-failed:<ids>`, exit 4, and `comp-tickets/logs/T-12.verify.log`. `observe:` checks pass only with the parent's explicit `--attest cN` (`:pass` → `attested`, `:accept-fail` → `accepted-fail`, recorded as distinct outcomes; `--evidence cN=<path>` copies proof to `comp-tickets/logs/T-12.evidence/`). | `ticket reopen T-12 --reason "verify-failed:c1"`, then `ticket brief T-12 --include-failures` (includes the failing check tail and the last failed `run` tail) and dispatch a **fresh** worker. Never send the ticket back to the failed worker. |
| **Worker edited `progress/` or the report after ingest** | `doctor` reports `view-drift` or `report-edited-after-ingest`; `verify` and `close` refuse with exit 5 `stale-report` when `comp-tickets/T-12.md` no longer matches the ingested sha. | `ticket rebuild` restores derived views. For an edited report: `ticket report T-12` re-ingests it as `report.revised` (invalidating any verification), or restore the snapshot from `comp-tickets/ingested/T-12/aA-rR.md`. |
| **Worker changed scope** (files outside `touches`) | `ticket verify` computes the **worker delta since claim** — content hashes of every dirty path at claim time are stored on the lease, so a path counts only if its hash changed since claim. Pre-existing dirty files left untouched are reported separately (`pre-existing dirty unchanged since claim`) and never flagged; a pre-existing dirty file the worker did edit is delta and is audited. Outside touches fail with `outside touches: FAIL — …` (exit 4, `verify-failed:outside-touches`). The pinned spec file is excluded from this audit and handled by the spec hash instead. | Inspect the listed paths yourself. If they legitimately belong to the ticket, `ticket reopen T-12 --reason "…"` and re-run verify with `--allow-outside` (recorded as accepted). Otherwise reopen and send a fresh worker with a narrower brief. |
| **Skipped `verify` and went to `close`** | `ticket close` on `reported` exits 3 `invalid-transition` ("a report is not a verified result") with `Run: ticket verify T-12 …`. | `ticket verify T-12 [--attest cN]`, then `ticket close T-12`. |
| **Believed `closed` meant shipped** | `ticket close` marks the ticket done but does not commit or push. When the working tree still has changed files it warns `not-shipped` ("closed in trance != committed/pushed") and lists them; a clean tree prints `working tree clean`. `ticket close --commit` commits **only the worker delta** (never pre-existing dirty files), does not push, and exits 5 `commit-failed` if git refuses (the ticket is already closed). | Commit or open a PR with the repo's workflow and tell the user what is still uncommitted, or use `ticket close T-12 --commit` next time. |
| **Ad-hoc spec `--spec "user error report: …"`** | Not a file spec: no `spec-not-found` warning, no hash pin, brief says `(free-text spec - not a file, no hash pin)`. A file spec is hash-pinned at open and the brief says `(read it; hash-pinned at open)` only when the hash was really recorded. Prefix `file:` or `text:` to force the kind. | Nothing to recover — `ticket show T-12 --full` shows the spec and its pin state. |
| **Long parent context breaks shell quoting** | `--context "…"` is one shell string; long text with stack traces and quotes gets mangled or shortened. | Write it to a file and use `ticket brief T-12 --context-file ctx.txt` (or `--context-file -` to pipe stdin); the text is included verbatim under `## Parent context`. |
| **Spec file changed during the ticket** | `ticket verify` recomputes the spec sha and exits 5 `spec-changed` (pinned hash vs current hash). | Substantive change: `ticket amend T-12 --spec "docs/PRD.md — section Auth" --reopen --reason "spec updated"` (invalidates the attempt and archives the report). Not substantive: `ticket verify T-12 --accept-spec-change` (warning `spec-change-accepted`; the new hash is recorded in the verify record). |
| **Lease is stale after a worker crash or hang** | Heartbeats stop; after `leaseTtlSeconds` (default 1800 s) the lease is stale. `ticket list` / `ticket show` show `stale`; `ticket doctor` reports `lease-dead`. | `ticket reap` records `lease.expired`, removes the lease directory and returns the ticket to `todo` (next claim is attempt N+1). Then `ticket brief T-12` and dispatch fresh. Or `ticket claim T-12 --by <owner> --steal --reason "…"` (needs `--force` while the lease is still alive). `ticket reap --older-than 30m` overrides the TTL for one run. |
| **Report written for the wrong ticket or wrong path** | Heading id mismatch → `R010` error (exit 2, nothing ingested). A report for an id that is not open → `unknown-ticket` orphan. A report for another ticket that is open → `lease-mismatch` (with `--by`) or `invalid-transition` (wrong state), saved to `orphans/`. `doctor` reports `orphan-report` for any `comp-tickets/<ID>.md` with no open ticket or no ingested report on a `todo`/`blocked`/`rejected` ticket. | Rewrite `comp-tickets/T-12.md` with `# T-12 — …`, run `ticket validate T-12 --lint`, then `ticket report T-12`. Always read state through `ticket show` / `progress/INDEX.md`, never from raw files. |
| **Interrupted write / crash** (during append or view update) | Either a torn trailing line in `progress/log.jsonl` (no newline) which is ignored and reported with its line number, or stale/extra derived views. `ticket doctor` reports `torn-log-tail`, `view-drift` or `extra-view`; `ticket rebuild --check` lists `drift:`, `extra:`, `torn-log-tail:`. | `ticket rebuild` drops the torn tail, removes stray `progress/<ID>.md` files and rewrites every view from the log. Then re-run the interrupted command — events are idempotent by `eventId`. |
| **Global lock left behind** (`progress/.lock`) | A later command would otherwise fail with `workspace-locked`. The lock is reclaimed automatically when its mtime is older than `lockStaleSeconds` (default 10 s) or when the recorded owner pid is dead on the same host; the old lock is moved aside before deletion. | Nothing to do — just re-run the command. If a live process holds the lock, wait for it. |
| **Forgot to dispatch the worker at all** | The ticket stays `todo`; `ticket list` shows it; `ticket doctor` reports `stale-todo` after `staleTicketHours` (default 24 h). | `ticket brief T-12` and dispatch; or `ticket amend` / open a different ticket if it is no longer relevant. |
| **Forgot to ingest the report** after the worker returned | The ticket stays `in-progress`; `ticket list` prints `Hint: comp-tickets/T-12.md exists and is newer than the ingested report — run: ticket report T-12`. The brief asks the worker to run `ticket report` itself, so this is rare. | `ticket report T-12` (no-op if already ingested), then `ticket verify T-12`. |
| **Read the wrong report / mixed up an old attempt** | The raw `comp-tickets/T-12.md` may be a newer draft; earlier attempts live in `comp-tickets/ingested/` and `comp-tickets/archive/`. `ticket show T-12` prints the canonical state, attempt, revision, sha and snapshot. | Read `ticket show T-12` or `progress/INDEX.md`. If the report was edited after ingest, `stale-report` (exit 5) is fixed by `ticket report T-12` (creates `report.revised`, invalidates verification) or by restoring the snapshot. |
| **Hand-edited `progress/T-12.md`** | `ticket doctor` reports `view-drift`; `ticket rebuild --check` reports drift; `ticket show` still reads the reducer, not the file. | `ticket rebuild`. |
| **Code or commit changed between `verify` and `close`** | `ticket close` recomputes `briefHash`, `reportSha` (file and snapshot), `specSha256`, `headCommit` and `diffHash` and exits 5 `stale-verification`, naming the fields that differ. | `ticket verify T-12 [--attest cN]` again (re-runs the checks), then `ticket close T-12`. |
| **Parent loses the thread between tickets** (long session, many tickets) | The parent session intentionally continues across tickets — context is kept, not cleared. `ticket close` prints `Next: ticket next`, and `ticket brief`, `ticket next` and `ticket list` print `Last closed <id> (<age> ago). This parent session continues — trust ticket list/show over memory, then ticket next.` | Never work from memory: `ticket list` / `ticket show T-12` for state, then `ticket brief T-12` (regenerated from `progress/log.jsonl` every time). |
| **Worker died or returned without a report** | The ticket stays `in-progress` with a lease that goes stale. | `ticket reap` (if the lease is stale) or `ticket reopen T-12 --reason "no report"` (archives any report, removes the lease, back to `todo`), then `ticket brief T-12` and a fresh worker. |
| **Worker reported `Blocked`** | Status becomes `blocked`; the lease directory is removed; the Issues are in `ticket show T-12`. | Fix the blocker, then `ticket reopen T-12 --reason "…"`. If the ticket needs a new dependency instead: `ticket amend T-12 --blocked-by T-11 --reason "…"` (then reopen). |
| **Worker reported `Failed`** | Status becomes `rejected` with the reason; the lease directory is removed. | `ticket reopen T-12 --reason "…"`, then `ticket brief T-12 --include-failures` and a fresh worker. After two attempts, split the ticket. |
| **Parent wants to abandon a ticket** | — | `ticket reject T-12 --reason "…"` (allowed from `reported`, `verified` or `blocked`; idempotent when already rejected; removes the lease). |
| **Parent amended a ticket while an attempt is active** | `ticket amend` exits 3 `reopen-required` when the status is `in-progress`, `reported` or `verified`. Amending a `done` ticket exits 5 `ticket-done`. An amend that computes the same brief is a no-op (exit 0). | Re-run the amend with `--reopen`: the report is archived, the lease and any verification are cleared, the attempt is invalidated and the ticket returns to `todo`. Then `ticket brief T-12`. |
| **Report file deleted after ingest** | `ticket verify` / `ticket close` exit 5 `stale-report`; `doctor` reports `report-file-missing`. | Copy `comp-tickets/ingested/T-12/aA-rR.md` back to `comp-tickets/T-12.md`, then re-run verify. |
| **Ingested snapshot tampered with** | `ticket verify` exits 5 `snapshot-tampered`; `doctor` reports `snapshot-tampered`. | Restore `comp-tickets/ingested/` from backup or `comp-tickets/archive/`, or open a new ticket. Never hand-edit snapshots. |
| **Two `in-progress` tickets overlap** (should be impossible through the CLI) | `ticket doctor` reports `overlap`. | Finish one (or `ticket reap` a dead lease). |
| **`done` ticket without a `verify.passed` event** (hand-edited log) | `ticket doctor` reports `done-without-verify`. | Restore `progress/log.jsonl` from backup, or `ticket reopen T-12 --force --reason "missing verification"` and redo. |
| **Corrupt or hand-edited log** | A corrupt line stops loading with exit 5 `corrupt-log` naming the line; `ticket doctor` reports `corrupt-log`. Duplicate `eventId`s or non-increasing `seq` are reported as `duplicate-event-id` / `seq-nonmonotonic`. | Restore `progress/log.jsonl` from backup. Never hand-edit the log. |

## 5. Command guards at a glance

| Command | Refuses with | When |
| --- | --- | --- |
| `open` | exit 3 `already-open` | Same id exists with a different brief (`ticket amend` instead) |
| `open` | exit 3 `unknown-blocker` | `--blocked-by` names a ticket that is not open |
| `open` | exit 3 `missing-spec` | The spec file does not exist (use `--allow-missing-spec` to open unpinned) |
| `brief` | exit 3 `invalid-transition` / `busy` / `blockers-open` / `lease-exists` / `overlap` | See [`skills/ticket/references/brief-format.md`](../skills/ticket/references/brief-format.md) |
| `claim` | exit 3 `busy` | Another ticket is in flight |
| `claim` | exit 3 `already-claimed` | The ticket is already claimed (live or stale lease; `claim.conflict` recorded) |
| `claim` | exit 3 `invalid-transition` | The ticket is not `todo` (and not `in-progress` with `--steal`) |
| `claim` | exit 3 `blockers-open` / `overlap` / `claim-in-progress` | Open blocker, overlapping touches, or a concurrent claim being written |
| `claim --steal` | exit 3 `lease-alive` / `already-owner` | The lease is still alive without `--force`, or the same owner tries to steal from itself |
| `heartbeat` | exit 3 `no-lease` / `not-lease-owner` | No lease on disk, or `--by` is not the lease owner |
| `report` | exit 2 | Report missing or invalid (state unchanged) |
| `report` | exit 3 `unknown-ticket` / `no-lease` / `lease-mismatch` / `invalid-transition` | Report orphaned to `comp-tickets/orphans/` |
| `report` | exit 5 `duplicate-of-previous-attempt` | Exact sha already ingested in an earlier attempt (override with `--allow-identical`) |
| `verify` | exit 3 `invalid-transition` / `attest-required` / `unknown-attest` / `unknown-evidence` | Not `reported`/`verified`, missing or invalid `--attest`, or `--evidence` for a check that is not an observe check |
| `verify` | exit 1 | `--evidence cN=<path>` file not found |
| `verify` | exit 5 `stale-report` / `snapshot-tampered` / `spec-changed` | Report or snapshot changed, or spec hash moved |
| `verify` | exit 4 | A `cmd:` check failed or changed paths fall outside `touches` → `verify.failed`, status `rejected`, lease cleared |
| `close` | exit 3 `invalid-transition` | Not `verified` |
| `close` | exit 5 `stale-verification` | Brief, report, snapshot, spec, head commit or diff changed after verify |
| `close --commit` | exit 5 `commit-failed` | Ticket is closed, but git refused the commit (the delta paths are printed to commit manually) |
| `reject` | exit 3 `invalid-transition` | Not `reported`, `verified` or `blocked` |
| `reopen` | exit 3 `ticket-done` | Ticket is `done` without `--force` |
| `amend` | exit 3 `reopen-required` | Active attempt without `--reopen` |
| `amend` | exit 5 `ticket-done` | Ticket is `done` (final) |
| `rebuild --check` | exit 5 `view-drift` | Derived views differ from the log |
| `doctor` | exit 5 | Any finding (see below) |

## 6. `ticket doctor` findings

`ticket doctor [--json]` exits 0 with `doctor: clean — N ticket(s), M event(s)`, or exits 5 listing each finding with a `Run:` line. `--json` prints `{ok, tickets, events, findings}` (or `{ok:false, findings}` for a corrupt log).

| Code | Meaning | Recovery |
| --- | --- | --- |
| `duplicate-event-id` | `progress/log.jsonl` repeats an `eventId` | `ticket rebuild`; investigate how the log was edited |
| `seq-nonmonotonic` | A `seq` does not increase | Restore the log from backup |
| `view-drift` | A derived view differs from what the log implies | `ticket rebuild` |
| `extra-view` | `progress/<ID>.md` has no ticket in the log | `ticket rebuild` (removes it) |
| `torn-log-tail` | The last log line has no trailing newline (interrupted write) | `ticket rebuild`, then re-run the interrupted command |
| `stale-todo` | A `todo` ticket has been idle longer than `staleTicketHours` | `ticket brief <id>` or leave it queued |
| `stale-reported` | A `reported`/`verified` ticket has been idle longer than `staleTicketHours` | Run the `Next:` command |
| `lease-missing` | `in-progress` without a readable lease directory, or `reported`/`verified` whose lease directory disappeared | `ticket reap` (in-progress) or run the next step / reopen |
| `lease-dead` | The lease heartbeat is older than the TTL | `ticket reap`, or `ticket claim <id> --by <owner> --steal --reason "…"` |
| `lease-orphan` | A lease directory exists for a ticket that is not in an active lease state | `ticket reap` |
| `report-file-missing` | `comp-tickets/<id>.md` is missing but a report was ingested | Copy the snapshot back |
| `report-edited-after-ingest` | The report file differs from the ingested sha | Re-ingest (`ticket report <id>`) or restore the snapshot |
| `orphan-report` | `comp-tickets/<ID>.md` exists without an open ticket, or without an ingested report on a `todo`/`blocked`/`rejected` ticket | Open the ticket or move the file to `comp-tickets/orphans/`; or reopen and brief |
| `snapshot-tampered` | An ingested snapshot is missing or modified | Restore from backup/archive, or open a new ticket |
| `overlap` | Two `in-progress` tickets have overlapping `touches` | Finish one, or reap a dead lease |
| `done-without-verify` | A `done` ticket has no matching `verify.passed` event | Restore the log, or `reopen --force` and redo |
| `corrupt-log` | A line in `progress/log.jsonl` cannot be parsed | Restore the log from backup |

## 7. Crash and lock recovery

- **Torn log tail.** If the process dies mid-append, the last line of `progress/log.jsonl` has no newline. Loading ignores it and records its line number; `ticket doctor` reports `torn-log-tail`; `ticket rebuild` prints `dropped torn trailing line N` and rewrites the views. Re-run the interrupted command afterwards — events are idempotent by `eventId`.
- **Stale views.** If the process dies after the event was appended but before the views were rewritten, `ticket doctor` reports `view-drift` and `ticket rebuild` fixes it. `ticket rebuild --check` only reports (`drift:`, `extra:`, `torn-log-tail:`) and exits 5.
- **Global lock.** Mutating commands take `progress/.lock` (with `owner.json`: pid, host, time). A lock whose mtime is older than `lockStaleSeconds` (default 10 s), or whose owner pid is dead on the same host, is reclaimed automatically: the old lock directory is moved to a graveyard before deletion. If a live process holds it, wait and retry.
- **Crash injection for tests.** `TRANCE_CRASH_AT=after-log` exits 99 right after appending an event (before views are rewritten); `TRANCE_CRASH_AT=after-views` exits 99 after the views are written. `TRANCE_NOW=<ISO time>` overrides the clock. `TRANCE_DEBUG=1` prints stack traces for unexpected errors. `TRANCE_ROOT=<dir>` sets the workspace root (same as `--root`).

## 8. Environment and configuration

| Variable | Effect |
| --- | --- |
| `TRANCE_ROOT` | Workspace root when `--root` is not passed; otherwise the CLI walks up from the current directory to the nearest `.trance/` folder |
| `TRANCE_NOW` | Test clock override (ISO timestamp) |
| `TRANCE_CRASH_AT` | Test crash injection: `after-log` or `after-views` (exit 99) |
| `TRANCE_DEBUG` | Print stack traces for unexpected errors |

`.trance/config.json` (optional, partial JSON merged over defaults; invalid JSON → exit 5 `bad-config`):

| Key | Default |
| --- | --- |
| `leaseTtlSeconds` | `1800` |
| `heartbeatSeconds` | `60` |
| `tailLines` | `40` |
| `lockStaleSeconds` | `10` |
| `staleTicketHours` | `24` |
| `maxReportLines` | `20` |
| `maxReportChars` | `2000` |
| `maxLogLines` | `15` |
| `maxLogChars` | `1500` |
| `betaParallel` | `false` | BETA (unconfirmed, opt-in): enables `--slice` tagging on `run`/`heartbeat` and the beta lane contract in `brief`'s parent-only block. Never enables parallel tickets or arena attempts |

Child commands started by `ticket run` and `ticket verify` get `FORCE_COLOR=0`, `NO_COLOR=1`, `CI=1` (unless `CI` is already set) and no `NODE_TEST_CONTEXT`, so nested test runners behave.

## 9. Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success or idempotent no-op |
| `1` | Usage error |
| `2` | Invalid report (or missing report file) |
| `3` | Guard refusal (state, busy, lease, blockers, overlap, unknown ticket) |
| `4` | `ticket verify` checks failed |
| `5` | Integrity / stale / drift (`stale-report`, `stale-verification`, `spec-changed`, `snapshot-tampered`, `duplicate-of-previous-attempt`, `bad-config`, `doctor` findings, `rebuild --check` drift) |
| other | Exit code of the command wrapped by `ticket run` |

## 10. Trust boundary

The CLI cannot cryptographically tell "parent" from "subagent" on the same machine. Enforcement rests on lease ownership, actor tags in the log, mandatory recorded amendments, and visible evidence. Real enforcement needs a human outside the loop or separate credentials. What the CLI does guarantee: a ticket cannot be closed without a matching `verify.passed` record, a report cannot be ingested while malformed, and any change after verification is detected at `close`.
