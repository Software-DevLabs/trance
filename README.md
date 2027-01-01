# trance

Ticket factory for coding agents. One ticket, one fresh subagent, one verified completion report.

`trance` is a plugin with two skills, `/ticket` and `/design`, backed by real CLIs. The parent agent opens a ticket with frozen "Done when" checks, prints a 2-line dispatch kickoff, sends **one** fresh subagent (which fetches its own brief), tracks it while it works, compiles and ingests its report, re-runs the frozen checks itself, closes the ticket on exactly what it verified, and only then starts the next ticket in the same parent session.

The point is not the prompt — it is the separation between claim and fact:

- the worker writes a report in a fixed shape; a parser checks the shape;
- the parent (never the worker) runs `ticket verify`, which re-runs every frozen `cmd:` check and audits the diff;
- the diff audit is a **worker delta since claim** (content hashes stored at claim time) — pre-existing dirty files are reported separately and never blamed on the worker;
- `ticket close` re-hashes the brief, report, snapshot, spec, commit and diff before granting `done`; **closed is not shipped** — close warns `not-shipped` while changed files remain uncommitted, and `--commit` commits only the worker delta;
- all state lives in an append-only event log (`progress/log.jsonl`) with derived views that `ticket rebuild` can regenerate at any time.

Parent mistakes — forgetting to open a ticket, dispatching two workers, skipping verify, losing a lease, hand-editing a view, carrying stale context — are detected and fixed with one command. See [`docs/recovery.md`](docs/recovery.md).

## Requirements

- **Bun** or **Node.js ≥ 22.18** on `PATH`. The ticket CLI is TypeScript run directly by the runtime with **zero runtime dependencies** (Node built-ins only). The design CLI additionally needs `npm install` once in `skills/design/scripts/` (`pngjs` + `jpeg-js`, pure JS). `typescript` and `@types/node` are dev dependencies for type-checking only.
- On Windows, `skills/ticket/scripts/ticket.cmd`; on Git Bash, macOS and Linux, the POSIX `#!/bin/sh` shim `skills/ticket/scripts/ticket`. The design shims are `skills/design/scripts/design.cmd` / `skills/design/scripts/design`.

## Install

The plugin root is this folder (`trance/`). It carries three manifests with the same name and version:

| File | For |
| --- | --- |
| `plugin.json` | Agent Plugins 1.0.0 (`$schema`: `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`) |
| `.claude-plugin/plugin.json` | Claude Code |
| `.cursor-plugin/plugin.json` | Cursor (`skills: "./skills/"`) |

Local use without installing anything: call the shim directly with the absolute path to `skills/ticket/scripts/ticket` (or `ticket.cmd`). Platform install commands (for example `claude --plugin-dir ./trance`, copying to `~/.cursor/plugins/local/trance`, or placing `skills/ticket/` under `.agents/skills/`) were not exercised in the build environment because no agent CLIs were available there; the manifests and skill layout are validated by `node scripts/validate-plugins.mjs`.

The CLI finds the project from `--root <dir>`, `TRANCE_ROOT`, or by walking up from the current directory to the nearest `.trance/` folder. The first command creates `progress/`, `comp-tickets/` and `.trance/` in the project root.

## Quickstart

```sh
T="sh /abs/path/to/trance/skills/ticket/scripts/ticket"

$T open T-12 --title "login form validation" \
  --spec "docs/PRD.md — section Auth" \
  --start src/auth/,tests/auth/ --touches "src/auth/**,tests/auth/**" \
  --done "cmd: node --test tests/auth/login.test.ts" \
  --done "observe: invalid email shows the error message"

$T dispatch T-12       # prints a 2-line kickoff — the subagent's ENTIRE prompt.
                       # The worker fetches `ticket worker-brief T-12` itself (spec once,
                       # no template). Never paste `ticket brief`/worker.md/spec into a prompt.
                       # Long parent notes / scout findings: --context-file ctx.txt on dispatch
$T list                # track: lease owner, heartbeat age, last command + exit code, log path
$T report T-12         # no-op if the worker already ingested its report
$T verify T-12 --attest c2 --evidence c2=shot.png   # parent only: re-runs frozen cmd checks (or reuses an unchanged worker run), audits the worker delta, stores proof under comp-tickets/logs/T-12.evidence/
$T close T-12 --note "login validation shipped" --commit   # --commit: commit only the worker delta; without it close warns "not-shipped" while files are uncommitted
$T next                # same parent session — no context clear between tickets
```

`ticket open` accepts a hand-picked id or none at all (`ticket open --title …` / `--auto-id` assigns the next free `T-<n>`). `--spec` takes a file spec (hash-pinned) or free text such as a bug report (not pinned; brief says so). `ticket show T-12` is a compact summary; `--full` prints the report card, amendments and history. `ticket verify --attest c2:accept-fail` records "observed failing by parent — accepted" as a distinct state from `attested`.

The worker's side is in [`skills/ticket/worker.md`](skills/ticket/worker.md) and in its fetched brief: claim first (stop if refused), read anything in the repo, run noisy commands through `ticket run <id> -- <command>`, write the **short** report (Status/Issues/Fix/log pointer — `ticket report` compiles the full owner form from the frozen ticket), `ticket validate <id> --lint`, `ticket report <id>`, reply with one line.

## The `/design` playbook

Rebuild a UI from a screenshot image without the agent ever reading raw measurement JSON. `measure.py` (kept in `skills/design/resources/`) was ported to TypeScript with the same pipeline (quantized surfaces, bordered rectangles, text contours, icons, hierarchy, style/typography sampling); the TS output strips every `null` so the JSON stays small.

```sh
D="sh /abs/path/to/trance/skills/design/scripts/design"   # one-time: npm install in skills/design/scripts/
$D measure shot.png --json design.json        # image -> compact measurement
$D stages design.json --names                 # the stage chain (depth = stage)
$D stages design.json --stage 2               # build this stage only
$D element design.json el_0007                # full detail for one element, on demand
```

The agent works the chain stage by stage — containers first, leaves last — screenshotting its own build at the source size and re-measuring per stage. Design rules live in [`skills/design/references/DESIGN.md`](skills/design/references/DESIGN.md); the chain is [`skills/design/playbooks/design.md`](skills/design/playbooks/design.md).

## The one rule: single flight

**One ticket in flight at a time, one fresh subagent per ticket.** While any ticket is `in-progress`, `reported`, or `verified`, `ticket claim` (for another ticket), `ticket brief` (for another ticket) and `ticket next` refuse with exit 3 `busy`, naming the in-flight ticket and its next step. `ticket open` is still allowed for planning. There is no parallel-ticket mode and no `--worktree` flag in v1; the `touches` overlap guard stays as defence in depth.

**Beta (unconfirmed): parallel lanes inside the one ticket.** Opt-in per workspace with `"betaParallel": true` in `.trance/config.json`. Lanes parallelize *around* the single writer, never the writers: read-only scout lanes before `brief` (findings folded in via `--context-file`), slice-tagged runs (`ticket run <id> --slice <id> -- …`, telemetry summarized by `ticket show`) under the one lease owner, and evidence-only verify lanes the parent attaches with `--evidence`. Each lane declares its write surface, aggregation rule, and stuck-after runtime before spawning. Parallel tickets and parallel arena attempts are later phases, not beta. See the Beta section in [`skills/ticket/playbooks/ticket.md`](skills/ticket/playbooks/ticket.md).

## Commands

| Command | Actor | Purpose |
| --- | --- | --- |
| `open [<id> \| --auto-id] --title … --spec … --start … --done "cmd: …" [--done "observe: …"]… [--touches …] [--commands …] [--blocked-by T-1] [--allow-missing-spec]` | parent | Freeze a ticket brief (`todo`); omitted id / `--auto-id` assigns the next free `T-<n>`; `--spec` may be a file spec (hash-pinned) or free text like a bug report (not pinned) |
| `dispatch <id> [--owner …] [--include-failures] [--context "…"] [--context-file <path>]` | parent | Print the 2-line kickoff — the subagent's entire prompt (preferred route) |
| `worker-brief <id> [--owner …] [--include-failures] [--context …] [--context-file …]` | worker | Worker-only brief fetched by the subagent itself: spec/checks once, short-report form, no parent-only part |
| `brief <id> [--owner …] [--include-failures] [--context "…"] [--context-file <path\|->]` | parent | Legacy full preview + parent-only checklist — never paste into a spawn prompt |
| `next` / `list [--status s] [--json]` / `show <id> [--summary] [--full] [--json]` | anyone | Pick the next ticket; inspect state; `show` is a compact summary by default, `--full` adds report card, amendments and history |
| `claim <id> --by <owner> [--steal [--force] --reason "…"]` | worker | Take the lease (atomic `mkdir`); attempt = previous + 1 |
| `heartbeat <id> --by <owner> [--note "…"] [--slice <id>]` | worker | Refresh the lease; silent on success (`--slice` is beta lane tagging) |
| `run <id> [--by <owner>] [--timeout 10m] [--slice <id>] -- <command …>` | worker | Stream full output to `comp-tickets/logs/<id>.log`, print one line or a short tail, heartbeat; returns the command's exit code (`--slice` needs `"betaParallel": true`) |
| `validate <id> [--file <path>] [--lint] [--fix] [--json]` | worker | Check the report; never changes state |
| `report <id> [--by <owner>] [--fix] [--allow-identical]` | worker (or parent) | Validate, snapshot, ingest; idempotent |
| `verify <id> [--attest cN[:pass\|:accept-fail]]… [--evidence cN=<path>]… [--accept-spec-change] [--allow-outside]` | parent only | Re-run frozen `cmd:` checks (or reuse an unchanged worker run), attest `observe:` checks (`attested` vs `accepted-fail`), copy evidence durably, audit the worker delta |
| `close <id> [--note "…"] [--commit]` | parent only | Re-check all hashes, then `done`; warns `not-shipped` while changed files are uncommitted; `--commit` commits only the worker delta |
| `reject <id> --reason "…"` | parent | Abandon a `reported`/`verified`/`blocked` ticket |
| `reopen <id> --reason "…" [--force]` | parent | Archive the report, clear lease/verify, back to `todo` |
| `amend <id> … --reason "…" [--reopen]` | parent | Change a brief; prints the check diff; active attempts need `--reopen` |
| `reap [--older-than 30m]` | parent | Expire dead leases and remove orphan lease directories |
| `rebuild [--check]` | anyone | Regenerate derived views from `progress/log.jsonl`; `--check` only reports drift |
| `doctor [--json]` | parent | Check 9 invariant groups; exit 5 on any finding |
| `logs <id> [--verify] [--tail n]` | anyone | Show log paths and tails |

Exit codes: `0` ok/no-op · `1` usage · `2` invalid report · `3` guard refusal · `4` verify checks failed · `5` integrity/stale/drift · other = exit code of the command wrapped by `run`.

## The report

`comp-tickets/<ticket-id>.md`, in the owner's shape (the canonical template printed by `ticket brief` is the same, cleaner):

````markdown
# T-12 — login form validation
Status: Completed
Spec: docs/PRD.md — section "Auth"
Start here: src/auth/, tests/auth/
Commands: pnpm test tests/auth/login.test.ts
tasks done :
- [x] invalid email shows the error message
- [x] test command passes

Issues :
- none

log:
```text
<decisive output, <= 15 lines>
```

Fix :
<one line describing the change>
````

`Status` is one of `Completed`, `Needs-review`, `Blocked`, `Failed`. `{logs}` left in a `Completed` report is an error; placeholder `Issues` (`discription`) and placeholder `Fix` (`.......`) are flagged. `--fix` only normalizes formatting — it never changes `Status`, fills `{logs}`, or invents content. Full grammar, diagnostics `R001`–`R070` / `R100`, caps and ingestion rules: [`docs/report-contract.md`](docs/report-contract.md).

## Layout

```text
trance/
├── plugin.json                      Agent Plugins 1.0.0 manifest
├── .claude-plugin/plugin.json       Claude Code manifest
├── .cursor-plugin/plugin.json       Cursor manifest
├── LICENSE                          MIT
├── README.md
├── docs/
│   ├── report-contract.md           Full report grammar, diagnostics, ingestion, evidence
│   └── recovery.md                  Mistake matrix, tracking, guards, doctor, crash recovery
├── scripts/
│   └── validate-plugins.mjs         Zero-dependency manifest/skill validator
└── skills/ticket/
    ├── SKILL.md                     Skill router (frontmatter name: ticket)
    ├── worker.md                    Worker constitution (first line of every kickoff)
    ├── playbooks/ticket.md          The numbered /ticket loop and reply contract
    ├── references/
    │   ├── report-format.md         Worker-facing report shape and rules
    │   └── brief-format.md          What `ticket brief` prints and how to paste it
    └── scripts/
        ├── ticket                   POSIX sh shim (bun, then node >= 22.18)
        ├── ticket.cmd               Windows shim
        ├── package.json             devDependencies only
        ├── tsconfig.json
        └── src/
            ├── cli.ts               Commands, guards, exit codes
            ├── parser.ts            Report parser, diagnostics, --fix
            ├── reduce.ts            Pure reducer, briefHash, verifyId
            ├── store.ts             Log, views, lock, rebuild, config
            ├── lease.ts             Leases, TTL, durations
            ├── verify.ts            Check runner, diff audit, verify log
            ├── runner.ts            `ticket run` streaming + last-failure
            ├── activity.ts          Worker activity + tracking lines
            ├── git.ts               Base/head/diff snapshots (trance paths excluded)
            ├── scope.ts             Touch globs and overlap
            ├── render.ts            Views, brief, report template
            ├── types.ts             Types, defaults, event union
            ├── util.ts              Hashing, atomic writes, masking, env
            ├── errors.ts            CliError + exit codes
            ├── parser.test.ts       15 parser tests
            └── lifecycle.test.ts    14 end-to-end lifecycle tests
```

Workspace data created in the project being worked on:

```text
progress/log.jsonl                   append-only event log (source of truth)
progress.md, progress/INDEX.md, progress/index.json, progress/<id>.md, progress/run.json
progress/leases/<id>.lock/owner.json lease directory (atomic mkdir)
progress/.lock/owner.json            short-lived global write lock
comp-tickets/<id>.md                 the worker's report
comp-tickets/ingested/<id>/aA-rR.md  immutable snapshot of every ingested revision
comp-tickets/archive/                reports archived by reopen / amend --reopen
comp-tickets/orphans/                reports refused by `ticket report`
comp-tickets/logs/<id>.log           full output of `ticket run`
comp-tickets/logs/<id>.verify.log    full output of `ticket verify`
comp-tickets/logs/<id>.last-failure.json
.trance/config.json                  optional overrides (caps, timers)
.trance/diagnostics.jsonl            validation diagnostics telemetry
.trance/activity/<id>.jsonl          worker activity (claim, run, heartbeat, report, note)
```

## Checks

From `skills/ticket/scripts/`:

```sh
npm install                                   # devDependencies only (typescript, @types/node)
npx tsc --noEmit -p tsconfig.json             # typecheck
node --test src/parser.test.ts src/lifecycle.test.ts   # 29 tests
node src/cli.ts --help                        # smoke
```

From the plugin root:

```sh
node scripts/validate-plugins.mjs             # manifests, SKILL.md, referenced files, zero runtime deps, shim
```

The lifecycle tests create temporary git and non-git workspaces under the OS temp directory and drive the real CLI as a subprocess (open → brief → claim → run → validate → report → verify → close, plus busy guard, double-spawn, malformed reports, verify failure and retry, stale verification, spec drift, amend/reopen/reject, crash injection and rebuild, doctor findings, lease reap/steal).

## Limits (v1)

- **Single flight only.** No parallel tickets, no worktrees. Parallel *lanes inside one ticket* exist as unconfirmed beta (`"betaParallel": true`); parallel tickets/arena remain future phases.
- **Trust boundary is social, not cryptographic.** The CLI cannot tell parent from subagent on the same machine; enforcement rests on lease ownership, actor tags in the log, recorded amendments and visible evidence. A ticket still cannot be closed without a matching `verify.passed` record, and any change after verification is caught at `close`.
- **No hooks, no platform-specific integrations.** The skill and playbook are plain Markdown; the CLI is the only executable surface.
- **Platform installs were not exercised** in the build environment (no agent CLIs installed there); the shims, manifests and skill layout were validated directly.

## License

MIT — see [`LICENSE`](LICENSE).
