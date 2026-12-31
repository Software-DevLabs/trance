# Completion report format

Write exactly one file per ticket: **`comp-tickets/<ticket-id>.md`** (for example `comp-tickets/T-12.md`). The ticket brief prints the same shape with the ticket's title, spec, start pointers, commands and frozen checks already filled in.

The full grammar, every diagnostic code and the ingestion rules live in [`docs/report-contract.md`](../../../docs/report-contract.md). This page is the short version.

## The owner's form

This is the shape the owner asked for. It is accepted as written once `{logs}` is replaced with real output:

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

Two placeholders in that sketch are **flagged, not silently accepted**:

- `Issues : - discription` on a `Completed` report → warning `R031` ("Issues contains only placeholder text"). Write `- none` or list real issues.
- `Fix : .......` on a `Completed` report → warning `R070` ("Fix section still has placeholder text"). Write one line describing the change, or `- none`.

`{logs}` left in a `Completed` report is an **error** (`R031`): replace it with the decisive output lines (at most 15 lines / 1500 chars) or with `see comp-tickets/logs/T-12.log`.

## The canonical template

`ticket brief` emits this version, with the ticket's values filled in:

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

## Short worker form (preferred — the CLI compiles the full form)

Workers write only:

```text
# <ID> — <title>
Status: Completed
Done: c1, c2        (optional; omit on Completed = all done)
Issues:
- none
Fix: <one line>
log: see comp-tickets/logs/<ID>.log
```

`ticket validate <id> --lint` validates it against the CLI-compiled full form; `ticket report <id>` writes the compiled full form (title, `Spec`, `Start here`, `Commands`, checked `tasks done` from the frozen checks) back to `comp-tickets/<id>.md` and ingests it. `Blocked`/`Failed` shorts stay minimal as-is. A full-form report written directly is still accepted unchanged. The rules below describe the compiled artifact.

## Field rules

| Field | Rule |
| --- | --- |
| Title | First non-empty line: `# <ID> — <title>`. `—`, `–` or `-` all work. The id must match the ticket (`R001` if missing, `R010` if it names another ticket). |
| `Status` | One of `Completed`, `Needs-review`, `Blocked`, `Failed` (case-insensitive; `Needs_review` and `needs review` are accepted). Missing or anything else → `R002`. |
| `Spec` | Required non-empty on `Completed` and `Needs-review` (`R011`). Copy it from the brief. |
| `Start here` | Required non-empty on `Completed` and `Needs-review` (`R012`). Comma- or semicolon-separated. |
| `Commands` | Required non-empty on `Completed` (`R013`). Copy the frozen command(s) you ran. |
| `tasks done :` | Bullets `- [x] <task>` / `- [ ] <task>`. Copy the frozen check texts verbatim. On `Completed` every frozen check must be present and checked (`R020`); on `Needs-review` missing or unchecked checks are allowed. Reworded text → `R021` warning; extra tasks → `R022` warning. |
| `Issues :` | `- none` (or `- no issues`, `- n/a`, `-`) when there is nothing to report. `Blocked` and `Failed` need at least one concrete issue (`R030`). |
| `log` | A fenced block (`log:` then ```` ```text ```` … ```` ``` ````), the one-line form `log ```…``` `, or `log: <text>`. On `Completed`/`Needs-review` it must not be empty unless the report points at `comp-tickets/logs/` (`R041`). An unclosed fence is `R040`. |
| `Fix :` | One line describing what changed (or `- none`). Missing, empty or placeholder (`.......`, `todo`, `tbd`, `description`) on `Completed` → `R070` warning. |

## Status meanings

| `Status` | Meaning | Ticket state after `ticket report` |
| --- | --- | --- |
| `Completed` | Every frozen check is done and verified by you. | `reported` (the parent still has to run `ticket verify`) |
| `Needs-review` | Work is done but something needs the parent's judgement; explain it under `Issues`. | `reported` |
| `Blocked` | You could not finish; one concrete `- reason` under `Issues` is required. | `blocked` |
| `Failed` | You tried and the approach failed; one concrete `- reason` under `Issues` is required. | `rejected` |

`Blocked` and `Failed` reports only need the title, `Status`, and at least one concrete issue. Everything else is optional for them.

## Caps

| What | Target | Warning |
| --- | --- | --- |
| Report envelope (all lines except the log block) | ≤ 20 lines, ≤ 2000 chars, ≤ 200 chars per line | `R050` per limit — one enormous single line is flagged, and the line cap cannot be gamed by cramming a paragraph onto one line |
| Log block | ≤ 15 non-empty lines and ≤ 1500 chars | `R050` |

Full output belongs in `comp-tickets/logs/<id>.log` (written automatically by `ticket run`), not in the report. Possible secrets (`sk-…`, `ghp_…`, private keys, `TOKEN=…`) trigger `R060` and are masked in displays — remove them and rotate the value.

## Diagnostics at a glance

| Code | Severity | Meaning |
| --- | --- | --- |
| `R001` | error | Report is empty or has no `# <id> — <title>` title line |
| `R002` | error | `Status` missing or not one of the four values |
| `R003` | warning | Duplicate `Status` line; the last one wins |
| `R010` | error | Heading id does not match the ticket |
| `R011` | error | Missing `Spec` (Completed / Needs-review) |
| `R012` | error | Missing `Start here` (Completed / Needs-review) |
| `R013` | error | Missing `Commands` (Completed) |
| `R020` | error | A frozen check is missing from `tasks done` or not checked (Completed) |
| `R021` | warning | Task text differs from the frozen check |
| `R022` | warning | Extra task that is not one of the frozen checks |
| `R023` | warning | Duplicate `tasks done` section; the first one wins |
| `R030` | error | `Blocked` / `Failed` without a concrete issue |
| `R031` | error / warning | Error: `{logs}` still in the log of a `Completed` report. Warning: `Issues` contains only placeholder text |
| `R040` | error | Log fence is never closed |
| `R041` | error | Empty log on `Completed` / `Needs-review` with no pointer to `comp-tickets/logs/` |
| `R050` | warning | Log block or report envelope over its cap |
| `R060` | warning | Possible secret in the report |
| `R070` | warning | `Fix` missing, empty or placeholder on `Completed` |
| `R100` | info | Unrecognised line (reported only with `--lint`) |

Errors exit 2 and **nothing moves**: the ticket stays `in-progress` and the lease stays with you. Warnings do not block ingestion.

## `--fix` is mechanical only

`ticket validate <id> --fix` and `ticket report <id> --fix` normalize formatting before validating: BOM and CRLF, header spelling and spacing (`Status : completed` → `Status: Completed`, `Start Here:` → `Start here:`, `tasks done :`, `Issues :`, `log:`, `Fix :`), the one-line `log ```…``` ` form into a fenced block, task bullets, and trailing whitespace.

`--fix` **never** changes what `Status` means, never replaces `{logs}`, and never invents `Issues` or `Fix` content. If errors remain after `--fix`, the command still exits 2.

## Before you return

1. `ticket validate <id> --lint` — fix every error, repeat until exit 0.
2. `ticket report <id>` — must exit 0.
3. Reply with one line: `<id> <Status> (attempt <n>, rev <r>)`.

If you cannot finish, write `Status: Blocked` with one `- reason` line under `Issues` and still run steps 1–2. Never leave without a report.
