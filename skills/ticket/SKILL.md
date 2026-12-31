---
name: ticket
description: Run one ticket end to end through a fresh subagent — freeze a brief, dispatch exactly one worker, track it, ingest its fixed-form completion report, verify it independently, close it, then start the next ticket in the same session. Use when the user invokes /ticket or /trance-mode, asks to work a ticket or the next ticket from the queue, or wants one ticket followed through to a verified close.
---

# /ticket

This skill is the trance ticket factory: a playbook plus a deterministic CLI. Claude Code shows it as `/trance:ticket`, OpenCode as `@ticket`, Codex and Cursor as the `ticket` skill. A global `/trance-mode` slash command (OpenCode, Claude Code, Cursor) also loads this skill and starts the loop. Whatever the invocation, follow **`playbooks/ticket.md`** step by step — it is the operating loop.

## The CLI

Everything below runs through the trance CLI that ships next to this file: `scripts/ticket` (POSIX sh, Git Bash / macOS / Linux) and `scripts/ticket.cmd` (Windows). Where the playbook says `ticket <cmd>`, run that shim with the absolute path to this skill folder, or add the folder to `PATH`:

```text
sh  <skill-dir>/scripts/ticket --help
<skill-dir>\scripts\ticket.cmd --help
```

The CLI needs Bun or Node.js ≥ 22.18 on `PATH`. It finds the project from `--root <dir>`, `TRANCE_ROOT`, or by walking up from the current directory to the nearest `.trance/` folder.

## The one rule

**One ticket in flight at a time, one fresh subagent per ticket.** While any ticket is `in-progress`, `reported`, or `verified`, `ticket claim`, `ticket brief`, and `ticket next` refuse another ticket with exit 3 `busy`. That is the policy working — never try to work around it. Finish the ticket (or `ticket reap` a dead lease, or `reject` / `reopen` it) before you dispatch anything else.

**Beta (unconfirmed): parallel lanes inside the one ticket.** Opt-in per workspace via `"betaParallel": true` in `.trance/config.json` (default off). Read-only scout lanes before `brief`, slice-tagged runs (`ticket run <id> --slice <id> -- …`) under the single lease owner during the attempt, and evidence-only verify lanes the parent attaches with `--evidence`. The `brief` parent-only block prints the lane contract when beta is on. Parallel tickets and parallel arena attempts are **not** beta. Details: the Beta section in [`playbooks/ticket.md`](playbooks/ticket.md) and [`docs/recovery.md`](../../docs/recovery.md).

## What the parent may and may not do

- You (the parent) plan, open tickets, spawn the worker, track, ingest, verify, close, reopen, amend, reject, reap. You never implement the ticket yourself while a worker owns it.
- Your spawn prompt is **exactly** the two lines from `ticket dispatch <id>`. Never paste `ticket brief`, `worker.md`, the spec, or frozen check text into a subagent prompt, and never hand-write the ticket/report form — the worker fetches `ticket worker-brief <id>` itself, writes the short report, and the CLI compiles both forms from the frozen ticket.
- The worker writes `comp-tickets/<id>.md`. You never write or hand-edit it; you ingest it with `ticket report <id>` or refuse it with diagnostics.
- `ticket verify <id>` is yours alone. Attest an `observe:` check only after you confirmed it with your own eyes.
- Never weaken a frozen check to make verify pass. `ticket amend <id> … --reason "…"` (plus `--reopen` while an attempt is active) is the only way to change a brief, and it prints the check diff.
- After `ticket close <id>`, keep this session and its context — do not clear. Before `ticket next`, re-read state from the CLI (`ticket list` / `ticket show`); `progress/log.jsonl` is the source of truth, not memory.

## Files

| File | Purpose |
| --- | --- |
| `playbooks/ticket.md` | The numbered `/ticket` loop and the reply contract — read this before acting |
| `worker.md` | Worker constitution; the first line of every kickoff points here |
| `references/report-format.md` | The fixed completion-report shape and its rules |
| `references/brief-format.md` | What `ticket brief` prints and how to paste it |
| `../../docs/report-contract.md` | Full report grammar, diagnostics `R001`–`R070` / `R100`, caps |
| `../../docs/recovery.md` | Mistake-tolerance matrix: every parent error and its one-command recovery |

When a command exits non-zero it prints `error[<code>]: …` and a `Run:` line naming the next command. Follow that line instead of guessing.
