# Report contract

The completion report is the only thing a worker hands back. It lives at **`comp-tickets/<ticket-id>.md`** and is checked by a lenient line parser with strict semantics: small formatting differences are tolerated, missing or false content is not.

- Worker-facing summary: [`skills/ticket/references/report-format.md`](../skills/ticket/references/report-format.md)
- Parser: `skills/ticket/scripts/src/parser.ts` (`validateReport`, `fixReport`)
- Commands: `ticket validate <id> [--file <path>] [--lint] [--fix] [--json]` and `ticket report <id> [--by <owner>] [--fix] [--allow-identical]`

## 1. The shape

The owner's form, accepted as written once `{logs}` is replaced with real output:

```markdown
# T-12 — login form validation
Status: Completed
Spec: docs/PRD.md — section "Auth"
Start here: src/auth/, tests/auth/
Commands: pnpm test tests/auth/login.test.ts
tasks done :
- [x] invalid email shows the error message
- [x] test command passes

Issues :
- discription

log ```{logs}```

Fix :
.......
```

The canonical template printed by `ticket brief`:

````markdown
# T-12 — login form validation
Status: Completed
Spec: docs/PRD.md — section "Auth"
Start here: src/auth, tests/auth
Commands: node --test tests/auth/login.test.ts
tasks done :
- [ ] node --test tests/auth/login.test.ts
- [ ] invalid email shows the error message

Issues :
- none

log:
```text
{logs}
```

Fix :
.......
````

Placeholders are flagged, never silently accepted:

| Placeholder | Where | Result |
| --- | --- | --- |
| `{logs}` | log block of a `Completed` report | error `R031` |
| `- discription` (or `description`, `...`, `todo`, `tbd`) | `Issues` of a `Completed` / `Needs-review` report with no real issue | warning `R031` |
| `.......` (or empty, `todo`, `tbd`, `description`, `...`) | `Fix` of a `Completed` report | warning `R070` |

`- none`, `- no issues`, `- n/a`, `- na` and `-` under `Issues` are accepted silently on `Completed` and `Needs-review`.

## 2. Grammar

Input is normalized before parsing: a leading BOM is stripped, CRLF/CR become LF, and lines are numbered from 1. Header matching is case-insensitive and tolerates surrounding whitespace and a space before the colon.

| Element | Accepted forms |
| --- | --- |
| Title | First non-empty line: `# <ID> — <title>`. The dash may be `—`, `–` or `-`. `<ID>` matches `[A-Za-z]+-\d+`. |
| Status | `Status: <value>` (also `Status :`). Value normalized by lowercasing and turning spaces/underscores into `-`: `completed`, `needs-review`, `blocked`, `failed`. |
| Spec | `Spec: <text>` |
| Start here | `Start here: <text>` (also `Start_here:`, `Start-here:`). Items split on `,` or `;`. |
| Commands | `Commands: <text>` (also `Command:`) |
| Tasks | `tasks done :` / `tasks done:` / `task done` (colon optional). Items: `- [x] <text>`, `- [ ] <text>`, `* [X] <text>`. |
| Issues | `Issues:` / `Issue:` with optional inline text, or bare `Issues` / `Issue`. Items: bullets (`-`, `*`, `1.`, `1)`) or plain lines. |
| Log | Fenced: `log:` / `log` / `log: ```lang` then lines until a line that is only ```` ``` ````. Inline: `log ```…``` ` on one line. Header: `log:` followed by plain lines. |
| Fix | `Fix: <text>` / `Fix :` / bare `Fix`, with inline text and/or following lines. |

Parsing rules:

- A recognised header always ends the previous section.
- A duplicate `Status` line is a warning (`R003`); the last value wins.
- A duplicate `tasks done` section is a warning (`R023`); the first one wins.
- An unclosed log fence is an error (`R040`) at the opening line; the lines collected so far are still treated as the log.
- Lines after an inline log are ignored (reported as `R100` with `--lint`).
- Lines inside `tasks done` that are not task bullets are ignored (`R100` with `--lint`).
- Unknown lines outside any section are ignored; `--lint` reports each as `R100` info. Without `--lint`, unknown lines never fail a report.

## 3. Status semantics

| `Status` | Required content | Ticket state after `ticket report` |
| --- | --- | --- |
| `Completed` | Title, `Spec`, `Start here`, `Commands`, every frozen check present and checked under `tasks done`, non-empty log (or a `comp-tickets/logs/` pointer), no `{logs}` | `reported` |
| `Needs-review` | Title, `Spec`, `Start here`, non-empty log (or a `comp-tickets/logs/` pointer). Frozen checks may be missing or unchecked; explain why under `Issues`. | `reported` |
| `Blocked` | Title, `Status`, at least one concrete (non-placeholder) issue | `blocked` |
| `Failed` | Title, `Status`, at least one concrete (non-placeholder) issue | `rejected` |

`Completed` and `Needs-review` are the "full shape" statuses. `Blocked` and `Failed` are minimal reports: only the title, status and a concrete issue are required. Caps (`R050`) and secret warnings (`R060`) apply to every report.

## 4. Field rules

### Title

- Missing or empty report → `R001` error.
- First non-empty line not matching `# <ID> — <title>` → `R001` error.
- Heading id different from the ticket being validated → `R010` error.

### Frozen check coverage

Applies when the ticket has frozen checks and the status is `Completed` or `Needs-review`.

- Task text is normalized before comparison: a leading `cN (cmd):` / `cN (observe):` is stripped, whitespace is collapsed, trailing periods are removed.
- Exact normalized match → matched.
- For a `cmd` check, a task equal to `<text> exits 0` or starting with `<text> ` also matches, but is reported as `R021` warning (copy the frozen text verbatim).
- Missing from `tasks done` → `R020` error on `Completed`; silent on `Needs-review`.
- Present but unchecked → `R020` error on `Completed`; allowed on `Needs-review`.
- A task that matches no frozen check → `R022` warning (kept in the snapshot, not counted toward Done when).

### Issues

- Placeholder set: `discription`, `description`, `...`, `....`, `......`, `.......`, `-`, `none`, `no issues`, `n/a`, `na`, `todo`, `tbd` (case-insensitive, trailing dots normalized).
- No-issue markers accepted silently on `Completed` / `Needs-review`: `none`, `no issues`, `-`, `n/a`, `na`.
- `Blocked` / `Failed` with no meaningful (non-placeholder) issue → `R030` error.
- `Completed` / `Needs-review` with only junk placeholders and no real issue → `R031` warning.

### Log

- On `Completed`, `{logs}` anywhere in the log text → `R031` error.
- On `Completed` / `Needs-review`, an empty log → `R041` error unless the report text mentions `comp-tickets/logs/` (case-insensitive), e.g. `see comp-tickets/logs/T-12.log`.
- Caps: more than `maxLogLines` non-empty log lines or more than `maxLogChars` characters → `R050` warning.
- Envelope caps: more than `maxReportLines` envelope lines, more than `maxReportChars` envelope characters, or any envelope line longer than 200 characters → `R050` warning. The char and per-line caps stop a one-line paragraph from satisfying the line cap.

### Fix

- Missing, empty, only dots, or one of `todo`, `tbd`, `discription`, `description`, `...` on a `Completed` report → `R070` warning.

### Secrets

Lines matching `sk-…`, `ghp_…`, `-----BEGIN … PRIVATE KEY-----`, or `(PASSWORD|PASSWD|SECRET|TOKEN)=…` produce `R060` warnings. Displays mask the value; the report itself still contains it, so remove it and rotate the secret.

## 5. Caps and configuration

Defaults live in `skills/ticket/scripts/src/types.ts` (`DEFAULT_CONFIG`) and can be overridden per workspace in `.trance/config.json` (a partial JSON object merged over the defaults; invalid JSON → exit 5 `bad-config`).

| Key | Default | Effect |
| --- | --- | --- |
| `maxReportLines` | `20` | Envelope lines (all lines except the log block) above this → `R050` warning; above 60 adds "far over" |
| `maxReportChars` | `2000` | Envelope characters (all lines except the log block) above this → `R050` warning; single envelope lines over 200 chars also warn |
| `maxLogLines` | `15` | Non-empty log lines above this → `R050` warning |
| `maxLogChars` | `1500` | Log characters above this → `R050` warning |
| `leaseTtlSeconds` | `1800` | Lease TTL for `reap`, `doctor`, `list` hints |
| `heartbeatSeconds` | `60` | Suggested heartbeat cadence |
| `tailLines` | `40` | Tail lines shown by `ticket run` on failure and by verify |
| `lockStaleSeconds` | `10` | Age after which an abandoned global lock is reclaimed |
| `staleTicketHours` | `24` | Age after which `doctor` reports `stale-todo` / `stale-reported` |
| `betaParallel` | `false` | BETA (unconfirmed, opt-in): `--slice` lane tagging on `run`/`heartbeat` and the lane contract in `brief`; never parallel tickets/arena |

The log block line count for the envelope is the collected log lines plus 2 for a fenced block, or 1 for an inline log.

## 6. Diagnostics

Format: `severity[CODE] line N: message — fix: suggestion` (line omitted when 0).

| Code | Severity | Message | Fix suggestion |
| --- | --- | --- | --- |
| `R001` | error | report is empty / missing title `# <id> — <title>` | Write the report in the shape shown by `ticket brief` |
| `R002` | error | missing `Status` / `Status "…"` is not one of Completed, Blocked, Failed, Needs-review | Use exactly one of the four values |
| `R003` | warning | duplicate `Status` line; the last value wins | — |
| `R010` | error | heading id does not match the ticket | Write the report for the right ticket |
| `R011` | error | missing `Spec` line | Copy `Spec: <path> — <section>` from the ticket |
| `R012` | error | missing `Start here` line | Copy `Start here: <paths>` from `ticket brief` |
| `R013` | error | missing `Commands` line (Completed) | Copy the frozen command you ran |
| `R020` | error | frozen check `cN` is missing from `tasks done` / is not checked | Add `- [x] <text>` only if it truly passes, or use `Needs-review` / `Blocked` |
| `R021` | warning | task text differs from frozen check `cN` | Copy it verbatim |
| `R022` | warning | extra task is not one of the frozen checks | Kept in the snapshot, not counted toward Done when |
| `R023` | warning | duplicate `tasks done` section ignored; the first one wins | — |
| `R030` | error | `Status Blocked/Failed` needs at least one concrete issue | Add `- <what blocks you>` under Issues |
| `R031` | error | log still contains the placeholder `{logs}` | Paste decisive lines (≤ 15) or `see comp-tickets/logs/<id>.log` |
| `R031` | warning | `Issues` contains only placeholder text | Write `- none` or list real issues |
| `R040` | error | log fence opened here is never closed | Add a closing ```` ``` ```` on its own line |
| `R041` | error | status needs a non-empty log block or a pointer to `comp-tickets/logs/` | Paste decisive lines or add the pointer |
| `R050` | warning | log block is N lines / M chars over cap | Move full output to the log file |
| `R050` | warning | report envelope is N lines / M chars over target, or a single line is over 200 chars | Keep the report ≤ 20 lines, ≤ 2000 chars, lines ≤ 200 chars |
| `R060` | warning | possible secret in the report (masked in display) | Remove the value and rotate it |
| `R070` | warning | `Fix` section is missing or empty / still has placeholder text | Add `Fix :` with a one-line description (or `- none`) |
| `R100` | info | unrecognised line (only with `--lint`) | Known headers: Status, Spec, Start here, Commands, tasks done, Issues, log, Fix |

Errors exit 2. Warnings and infos do not block ingestion.

## 7. `--fix` (mechanical only)

`ticket validate <id> --fix` and `ticket report <id> --fix` rewrite the report file before validating. The transformation is purely mechanical:

- strips a BOM, normalizes CRLF/CR to LF, trims trailing whitespace on every line, ends with one newline;
- `Status` → `Status: <normalized value>` (unknown values are kept as written, so they still fail `R002`);
- `Spec:`, `Start here:`, `Commands:` → canonical spelling and trimmed value;
- `tasks done` → `tasks done :`; task bullets → `- [x] text` / `- [ ] text`;
- `Issues` → `Issues :` or `Issues : <inline>`;
- inline `log ```…``` ` → `log:` + ```` ```text ```` + body + ```` ``` ````; fence openers → `log:` or `log: ```lang`; `log` header → `log:`; `log: text` → `log: text`;
- `Fix` → `Fix : <text>` or `Fix :`;
- every other line is left untouched.

It **never** changes what `Status` means, never replaces `{logs}`, and never invents `Issues` or `Fix` content. If errors remain after `--fix`, the command still exits 2.

## 7b. Short worker report (compiled by the CLI)

Workers normally write only the short form — a title line, `Status:`, an optional `Done: c1,c2` line, `Issues:`, `Fix:`, and a `log:` pointer to `comp-tickets/logs/<id>.log` (or a fenced log block). A report is *short* when it has a valid `Status` and no `Spec:` line.

- `ticket validate` compiles the short form in memory from the frozen ticket (title, `Spec`, `Start here`, frozen `cmd:` checks as `Commands:`, tasks checked per `Status`/`Done:`) and validates the compiled text; the file on disk is unchanged.
- `ticket report` compiles the same way, writes the full form back to `comp-tickets/<id>.md`, prints `compiled short report to full form …`, then validates and ingests exactly as a full-form report.
- `Completed` checks every frozen task; `Needs-review` checks only ids listed on `Done:`; `Blocked`/`Failed` shorts are never compiled (minimal shape as-is).
- A missing `Issues:` compiles to `- none`; a missing `Fix:` stays missing (so `R070` still warns); a `{logs}` placeholder fence compiles to the log pointer, never to invented log content.
- A full-form report (with `Spec:`) is accepted unchanged — compilation never rewrites it.

## 8. Validation and ingestion

### `ticket validate <id> [--file <path>] [--lint] [--fix] [--json]`

- Never changes ticket state.
- Missing file → exit 2 `report-missing`.
- `--lint` enables `R100` info diagnostics for unrecognised lines.
- `--json` prints `{ok, ticketId, status, errorCount, warningCount, envelopeLines, logLines, logChars, fixed, diagnostics}`.
- Exit 0 when there are no errors (`valid: <id> — 0 errors, N warning(s)`), exit 2 otherwise (`invalid: <id> — N error(s), M warning(s)`).
- When errors are present, a telemetry row is appended to `.trance/diagnostics.jsonl`.

### `ticket report <id> [--by <owner>] [--fix] [--allow-identical]`

1. Missing `comp-tickets/<id>.md` → exit 2 `report-missing`.
2. `--fix` normalizes the file in place first.
3. Unknown ticket → the report is copied to `comp-tickets/orphans/<id>-<sha8>.md`, `report.orphaned` is recorded (best effort), and the command exits 3 `unknown-ticket` with a draft `ticket open` command built from the report's title, spec and start pointers (frozen checks are never taken from a report).
4. Validation runs **before** any state change. Errors → diagnostics printed, telemetry appended, exit 2, state unchanged (the ticket stays `in-progress` and the lease stays with the worker).
5. State transitions:

| Current state | Report status | Result |
| --- | --- | --- |
| `in-progress` | any valid | Snapshot `comp-tickets/ingested/<id>/a<attempt>-r1.md`; event `report.ingested`; state becomes `reported` (`Completed`/`Needs-review`), `blocked` (`Blocked`) or `rejected` (`Failed`). `Blocked`/`Failed` remove the lease directory. |
| `reported` / `verified` | any valid, new sha | Snapshot `a<attempt>-r<revision+1>.md`; event `report.revised`; any verification is invalidated; a `verified` ticket goes back to `reported` for `Completed`/`Needs-review`. |
| `reported` / `verified` | same sha as ingested | No-op, exit 0 (`already ingested as aA-rR; no change`). |
| `todo` | any | Orphan copy + exit 3 `invalid-transition` (claim first). |
| `blocked` / `rejected` | same sha as ingested | No-op, exit 0. |
| `blocked` / `rejected` | new sha | Orphan copy + exit 3 `invalid-transition` (`ticket reopen` first). |
| `done` | same sha as ingested | No-op, exit 0. |
| `done` | new sha | Orphan copy + exit 3 `invalid-transition` (final; `reopen --force` is the explicit exception). |

Additional guards while `in-progress` (and for revisions while `reported`/`verified`):

- No live lease → orphan copy + exit 3 `no-lease`.
- `--by <owner>` given and different from the lease owner → orphan copy + exit 3 `lease-mismatch`.
- The exact report sha was already ingested in an earlier attempt → exit 5 `duplicate-of-previous-attempt` unless `--allow-identical`.

Orphan copies are written to `comp-tickets/orphans/<id>-<sha8>.md` and recorded as `report.orphaned` events with a reason (`unknown-ticket`, `lease-mismatch`, `no-lease`, `ticket-todo`, `ticket-blocked`, `ticket-rejected`, `ticket-done`).

### Idempotency keys

| Command | `eventId` | Same input again |
| --- | --- | --- |
| `ticket open` | `sha256("opened\|<id>\|<briefHash>")` | exit 0, "already open (identical brief)", no new event |
| `ticket claim` | random UUID per claim | while a live lease exists: exit 3 with the holder's name; `claim.conflict` recorded |
| `ticket report` (first) | `sha256("report\|<id>\|a<attempt>\|<sha>")` | exit 0, no new event or snapshot |
| `ticket report` (revision) | `sha256("report\|<id>\|a<attempt>\|r<revision>\|<sha>")` | exit 0, no new event |
| `ticket verify` | `verifyId` (see [`recovery.md`](recovery.md)) | exit 0, "already verified … nothing changed since" |
| `ticket close` | `sha256("closed\|<id>\|a<attempt>\|<verifyId>")` | exit 0, "already closed (done)" |
| `ticket reopen` / `reject` / `amend` | `sha256(type\|id\|attempt\|payloadHash)` | state already reflects the action → exit 0 |

## 9. Evidence locations

| Path | What it is |
| --- | --- |
| `comp-tickets/<id>.md` | The live report. The worker writes it; the parent never hand-edits it. |
| `comp-tickets/ingested/<id>/a<attempt>-r<revision>.md` | Immutable snapshot of every ingested revision. Never edit. |
| `comp-tickets/archive/<id>-a<attempt>.md` | Report archived by `reopen` or `amend --reopen` (if a different file already occupies the name, a `-<sha8>` suffix is added). |
| `comp-tickets/orphans/<id>-<sha8>.md` | Reports refused by `ticket report`. |
| `comp-tickets/logs/<id>.log` | Full output of every `ticket run` command for the ticket. |
| `comp-tickets/logs/<id>.verify.log` | Full output of the last `ticket verify` run. |
| `comp-tickets/logs/<id>.last-failure.json` | Tail of the last failed `ticket run` command (used by `brief --include-failures`). |
| `progress/log.jsonl` | Append-only event log — the single source of truth. |
| `progress.md`, `progress/INDEX.md`, `progress/index.json`, `progress/<id>.md`, `progress/run.json` | Derived views; `ticket rebuild` regenerates them from the log. |
| `.trance/diagnostics.jsonl` | Telemetry rows for validation failures (`command`, `ticketId`, error/warning codes). |
| `.trance/activity/<id>.jsonl` | Worker activity: claim, run, heartbeat, report, notes. |
| `.trance/config.json` | Optional overrides for the caps and timers above. |

## 10. Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success or idempotent no-op |
| `1` | Usage error (bad flags, missing required option) |
| `2` | Invalid report (parser errors, missing report file) |
| `3` | Guard refusal (wrong state, busy, lease, blockers, overlap, unknown ticket) |
| `4` | `ticket verify` checks failed |
| `5` | Integrity / stale / drift (`stale-report`, `stale-verification`, `spec-changed`, `snapshot-tampered`, `duplicate-of-previous-attempt`, `bad-config`, `doctor` findings, `rebuild --check` drift) |
| other | Exit code of the command wrapped by `ticket run` |
