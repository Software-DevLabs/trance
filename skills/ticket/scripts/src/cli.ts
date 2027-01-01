import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { CliError, guard, integrity, usage } from "./errors.ts";
import { compileShortReport, formatDiagnostic, isShortReport, validateReport, fixReport } from "./parser.ts";
import { briefHashOf, verifyIdOf } from "./reduce.ts";
import {
  deriveViews,
  nextHint,
  openBlockers,
  naturalCompare,
  renderBrief,
  renderIndexMarkdown,
  renderWorkerBrief,
  statusLabel,
  suggestedOwner,
} from "./render.ts";
import { findOverlap, normalizeGlob, splitSpec, touchesOverlap } from "./scope.ts";
import {
  checkViews,
  commitEvent,
  loadWorkspace,
  rebuildWorkspace,
  requireTicket,
  type LoadedWorkspace,
} from "./store.ts";
import {
  ageSecondsSince,
  createLeaseDir,
  describeLease,
  formatAge,
  isLeaseDead,
  leaseConflictError,
  leaseDirExists,
  leaseDirPath,
  listLeaseTicketIds,
  parseDurationSeconds,
  readLeaseOwner,
  removeLeaseDir,
  touchLease,
} from "./lease.ts";
import { readLastFailure, runAndLog } from "./runner.ts";
import { appendActivity, describeActivity, findCachedRun, readActivity, trackingLines } from "./activity.ts";
import { commitPaths, hashOfRecord } from "./git.ts";
import {
  baseAtClaim,
  copyEvidence,
  currentSpecSha,
  evidenceRelPath,
  failureTailFromLog,
  outsideTouches,
  renderVerifyLog,
  runCmdCheck,
  snapshotWorkspace,
  tailLines,
  workerDelta,
  writeVerifyLog,
  type VerifyLogCheck,
} from "./verify.ts";
import type {
  Actor,
  Diagnostic,
  DoneWhenCheck,
  Lease,
  NewTicketEvent,
  ReportStatus,
  TicketBrief,
  TicketEvent,
  TicketState,
  TicketStatus,
  VerifyCheckRecord,
  VerifyRecord,
} from "./types.ts";
import {
  findProjectRoot,
  flagBool,
  flagList,
  flagString,
  maskSecrets,
  nowDate,
  nowIso,
  parseFlags,
  sha256File,
  sha256Hex,
  splitList,
  truncateText,
  writeAtomic,
} from "./util.ts";

const CLI_PATH = fileURLToPath(import.meta.url);
const TICKET_SKILL_DIR = resolve(dirname(CLI_PATH), "..", "..");
const WORKER_PATH = resolve(TICKET_SKILL_DIR, "worker.md");
const VERSION = "0.3.0";
const ALL_STATUSES: readonly TicketStatus[] = [
  "todo",
  "in-progress",
  "reported",
  "verified",
  "done",
  "blocked",
  "rejected",
];

const HELP = `trance ticket — ticket factory CLI (v${VERSION})

Usage: ticket [--root <dir>] <command> [options]
       ticket run <id> [--by <owner>] [--timeout 10m] -- <command ...>

Policy: ONE ticket in flight at a time. The parent dispatches one fresh subagent for the
briefed ticket, tracks it with "ticket list" / "ticket show", verifies, closes, then
opens the next ticket in the same parent session. claim refuses a second ticket while another is in flight.

Lifecycle (parent):
  open [<id> | --auto-id] --title "..." --spec "docs/PRD.md — section ..." --start <a,b>
       --done "cmd: <command>" [--done "observe: <what to see>"]...
       [--touches "glob,..."] [--commands "cmd"]... [--blocked-by T-1]... [--allow-missing-spec]
       (id omitted or --auto-id assigns the next free T-<n>; --spec may be a file spec (hash-pinned),
        a file: prefix, or free text such as a bug report - free text is not pinned)
  dispatch <id> [--owner run-...] [--include-failures] [--context "text"] [--context-file <path>]
       (prints the 2-line kickoff — the parent's ENTIRE prompt for the subagent;
        the worker then fetches its own brief with worker-brief. Preferred route)
  brief <id> [--owner run-...] [--include-failures] [--context "text"] [--context-file <path|->]
       (parent preview only — do not paste it; use dispatch)
  worker-brief <id> [--owner run-...] [--include-failures] [--context ...] [--context-file ...]
       (worker-only brief fetched by the subagent itself, in tool order)
  next | list [--status <s>] [--json] | show <id> [--summary] [--full] [--json]
  verify <id> [--attest c2[:pass|:accept-fail]]... [--evidence c2=<path>]...
       [--accept-spec-change] [--allow-outside]
  close <id> [--note "..."] [--commit]   (closed in trance != committed; --commit commits the worker delta)
  reject <id> --reason "..." | reopen <id> --reason "..." [--force]
  amend <id> [--title/--spec/--start/--touches/--commands/--blocked-by/--add-blocked-by/--remove-blocked-by]
       [--add-done "cmd: ..."]... [--remove-done c2]... --reason "..." [--reopen]
  reap [--older-than 30m] | doctor [--json] | rebuild [--check] | logs <id> [--verify] [--tail n]

Worker (one subagent per ticket):
  claim <id> --by <owner> [--steal [--force] --reason "..."]
  heartbeat <id> --by <owner> [--note "what you are doing now"] [--slice <id>]
  run <id> [--slice <id>] -- <command ...>
         (--slice is BETA parallel-lane tagging; needs "betaParallel": true in
          .trance/config.json — unconfirmed, one ticket still in flight)
  validate <id> [--file <path>] [--lint] [--fix] [--json]
  report <id> [--by <owner>] [--fix] [--allow-identical]

Exit codes: 0 ok/no-op · 1 usage · 2 invalid report · 3 guard refusal · 4 verify checks failed
            5 integrity/stale/drift · other = exit code of the command wrapped by "run"
Global options: --root <dir> (or TRANCE_ROOT; default: nearest folder with .trance)

Examples:
  ticket open T-12 --title "login form validation" --spec "docs/PRD.md — section Auth" \\
    --start src/auth/,tests/auth/ --touches "src/auth/**,tests/auth/**" \\
    --done "cmd: pnpm test tests/auth/login.test.ts" \\
    --done "observe: invalid email shows the error message"
  ticket brief T-12            # paste into ONE fresh subagent; do not start another ticket yet
  ticket list                  # watch: lease owner, heartbeat age, last command + exit code
  ticket verify T-12 --attest c1
  ticket close T-12 --note "login validation shipped"
  ticket next                  # only after the active ticket is closed

More: docs/report-contract.md and docs/recovery.md in the trance plugin.
`;

// ---------------------------------------------------------------------------
// Small output / argument helpers
// ---------------------------------------------------------------------------

function print(line = ""): void {
  console.log(line);
}

function warn(code: string, message: string): void {
  console.error(`warning[${code}]: ${message}`);
}

function warnList(warnings: readonly { code: string; message: string }[]): void {
  for (const item of warnings) warn(item.code, item.message);
}

function formatState(states: ReadonlyMap<string, TicketState>, id: string): string {
  return states.get(id)?.status ?? "missing";
}

function normalizeTicketId(raw: string | undefined): string {
  const text = (raw ?? "").trim();
  const match = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/.exec(text);
  if (!match) {
    throw usage(`invalid or missing ticket id "${text}"`, `Use an id like T-12. Example: ticket list`);
  }
  return `${(match[1] ?? "T").toUpperCase()}-${match[2]}`;
}

/**
 * BETA parallel lanes (unconfirmed, opt-in): a slice id tags runs/heartbeats made
 * under the ticket's single lease owner. Refused unless .trance/config.json sets
 * "betaParallel": true. Telemetry only — slices never claim, report, attest, or close.
 */
const SLICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function sliceFlag(ws: LoadedWorkspace, flags: Parameters<typeof flagString>[0]): string | null {
  const raw = flagString(flags, "slice");
  if (raw === null) return null;
  if (ws.config.betaParallel !== true) {
    throw usage(
      `--slice is a beta-only parallel-lane tag and betaParallel is off`,
      `Enable it per workspace: set "betaParallel": true in .trance/config.json (unconfirmed beta; one ticket stays in flight)`,
    );
  }
  const slice = raw.trim();
  if (!SLICE_ID_RE.test(slice)) {
    throw usage(`invalid --slice "${raw}"`, `Use a short slice id like auth-docs (letters, digits, . _ -, up to 64 chars)`);
  }
  return slice;
}

function rel(root: string, abs: string): string {
  return relative(root, abs).replace(/\\/g, "/");
}

function toPosix(path: string): string {
  return path.replace(/\\/g, "/");
}

function quoteArg(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`;
}

function commandPrefix(root: string): string {
  return `${quoteArg(toPosix(process.execPath))} ${quoteArg(toPosix(CLI_PATH))} --root ${quoteArg(toPosix(root))}`;
}

function liveHints(ws: LoadedWorkspace): { nowMs: number; leaseTtlSeconds: number } {
  return { nowMs: nowDate().getTime(), leaseTtlSeconds: ws.config.leaseTtlSeconds };
}

function liveNext(ws: LoadedWorkspace, state: TicketState): string {
  return nextHint(state, ws.states, liveHints(ws));
}

function blockOpen(state: TicketState, states: ReadonlyMap<string, TicketState>): string[] {
  return openBlockers(state, states);
}

function mainTreeInProgress(
  ws: LoadedWorkspace,
  excludeId: string,
): { readonly id: string; readonly touches: readonly string[] }[] {
  return [...ws.states.values()]
    .filter((other) => other.id !== excludeId && other.status === "in-progress")
    .map((other) => ({ id: other.id, touches: other.brief.touches }));
}

/** Single-flight policy: anything in progress/reported/verified blocks dispatching another ticket. */
function otherInFlight(ws: LoadedWorkspace, excludeId: string): TicketState[] {
  return [...ws.states.values()].filter(
    (other) =>
      other.id !== excludeId &&
      (other.status === "in-progress" || other.status === "reported" || other.status === "verified"),
  );
}

/** Next free T-<n> id above every ticket ever opened in this workspace. */
function nextFreeTicketId(states: ReadonlyMap<string, TicketState>): string {
  let max = 0;
  for (const id of states.keys()) {
    const match = /^T-(\d+)$/.exec(id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `T-${max + 1}`;
}

function queuedTodoIds(ws: LoadedWorkspace, excludeId?: string): string[] {
  return [...ws.states.values()]
    .filter((state) => state.status === "todo" && state.id !== excludeId)
    .sort((a, b) => naturalCompare(a.id, b.id))
    .map((state) => state.id);
}

function inFlightError(ws: LoadedWorkspace, other: TicketState, wantedId: string): CliError {
  const owner = other.lease ? describeLease(other.lease, ws.config.leaseTtlSeconds, nowDate().getTime()) : "no live worker";
  const queued = queuedTodoIds(ws, other.id);
  const queuedText = queued.length > 0 ? ` Queued todo: ${queued.join(", ")} — ticket next picks one after ${other.id} closes.` : "";
  return guard(
    "busy",
    `${other.id} is still ${other.status} (${owner}) — trance runs ONE subagent and ONE ticket at a time, so ${wantedId} must wait`,
    `Track ${other.id}: ticket show ${other.id} / Finish it first — Next: ${liveNext(ws, other)}${queuedText}`,
  );
}

function hasDrift(ws: LoadedWorkspace, states: ReadonlyMap<string, TicketState>, events: readonly TicketEvent[]): string[] {
  return [...checkViews(ws.root, states, events, null).drift];
}

const PARENT: Actor = { role: "parent", owner: "parent" };
const CLI_ACTOR: Actor = { role: "parent", owner: "cli" };

interface Warning {
  readonly code: string;
  readonly message: string;
}

// ---------------------------------------------------------------------------
// Brief helpers
// ---------------------------------------------------------------------------

function splitStartHere(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    for (const part of value.split(",")) {
      const trimmed = part.trim().replace(/\\/g, "/").replace(/\/+$/, "");
      if (trimmed !== "") out.push(trimmed);
    }
  }
  return out;
}

function parseDoneSpecs(
  values: readonly string[],
  startNumber: number,
): { readonly checks: DoneWhenCheck[]; readonly warnings: Warning[] } {
  const warnings: Warning[] = [];
  const checks: DoneWhenCheck[] = [];
  let next = startNumber;
  for (const raw of values) {
    const text = raw.trim();
    const match = /^(cmd|observe)\s*:\s*(.+)$/i.exec(text);
    if (!match) {
      throw usage(
        `invalid --done value "${raw}"`,
        `Prefix each check with "cmd: " or "observe: ". Example: --done "cmd: pnpm test" --done "observe: error message appears"`,
      );
    }
    const kind = (match[1] ?? "").toLowerCase() === "cmd" ? "cmd" : "observe";
    const body = (match[2] ?? "").trim();
    if (body === "") throw usage(`--done "${kind}:" needs a check text`);
    if (kind === "observe") {
      const words = body.split(/\s+/).filter((word) => word !== "");
      if (words.length < 3) {
        warnings.push({
          code: "vague-observe",
          message: `observe check "${body}" is very short; describe what the parent should actually see`,
        });
      }
    }
    checks.push({ checkId: `c${next}`, kind, text: body });
    next += 1;
  }
  if (checks.length > 5) {
    warnings.push({ code: "many-checks", message: `${checks.length} done-when checks is a lot; consider splitting the ticket` });
  }
  return { checks, warnings };
}

function deriveCommands(checks: readonly DoneWhenCheck[]): string[] {
  return checks
    .filter((check) => check.kind === "cmd")
    .map((check) => check.text.replace(/\s+exits?\s+0\s*$/i, "").trim())
    .filter((command) => command !== "");
}

interface BriefFields {
  readonly title: string;
  readonly spec: string;
  readonly startHere: readonly string[];
  readonly touches: readonly string[];
  readonly commands: readonly string[];
  readonly doneWhen: readonly DoneWhenCheck[];
  readonly blockedBy: readonly string[];
}

function resolveSpecPin(
  root: string,
  spec: string,
  allowMissing: boolean,
): { readonly specPath: string | null; readonly specSha256: string | null; readonly warnings: Warning[] } {
  const warnings: Warning[] = [];
  const { path } = splitSpec(spec);
  if (!path) return { specPath: null, specSha256: null, warnings };
  const abs = resolve(root, path);
  let isFile = false;
  try {
    isFile = existsSync(abs) && statSync(abs).isFile();
  } catch {
    isFile = false;
  }
  if (!isFile) {
    if (!allowMissing) {
      throw guard(
        "missing-spec",
        `spec file "${path}" does not exist under ${root}`,
        `Point --spec at an existing file ("docs/PRD.md — section Auth"), or add --allow-missing-spec to open an unpinned spec.`,
      );
    }
    warnings.push({ code: "spec-not-found", message: `spec file "${path}" was not found; the spec is not hash-pinned` });
    return { specPath: path, specSha256: null, warnings };
  }
  return { specPath: path, specSha256: sha256File(abs), warnings };
}

function validateTitle(raw: string | null): string {
  const title = (raw ?? "").trim();
  if (title === "") throw usage("--title is required", `ticket open T-12 --title "login form validation" ...`);
  if (/[\r\n]/.test(title)) throw usage("--title must be a single line");
  return title.replace(/\s+/g, " ");
}

function normalizeBlockedBy(values: readonly string[], selfId: string): string[] {
  const out: string[] = [];
  for (const value of values) {
    for (const part of splitList(value)) {
      const id = normalizeTicketId(part);
      if (id === selfId) throw usage(`ticket ${selfId} cannot be blocked by itself`);
      if (!out.includes(id)) out.push(id);
    }
  }
  return out;
}

function makeBrief(
  root: string,
  id: string,
  fields: BriefFields,
  revision: number,
  allowMissingSpec: boolean,
): { readonly brief: TicketBrief; readonly warnings: Warning[] } {
  const warnings: Warning[] = [];
  if (fields.startHere.length === 0) {
    throw usage("--start is required", `Add starting pointers: --start src/auth/,tests/auth/`);
  }
  if (fields.startHere.length > 5) {
    warnings.push({ code: "many-start-points", message: `${fields.startHere.length} start pointers; 1-5 is easier for a fresh worker to use` });
  }
  if (fields.doneWhen.length === 0) {
    throw usage("at least one --done check is required", `Add --done "cmd: pnpm test ..." and/or --done "observe: ..."`);
  }
  const specPin = resolveSpecPin(root, fields.spec, allowMissingSpec);
  warnings.push(...specPin.warnings);
  const touches = (fields.touches.length > 0 ? fields.touches : fields.startHere).map(normalizeGlob).filter((t) => t !== "");
  if (touches.length === 0) throw usage("--touches resolved to an empty list", `Pass --touches "src/auth/**"`);
  const commands = fields.commands.length > 0 ? [...fields.commands] : deriveCommands(fields.doneWhen);
  const brief: TicketBrief = {
    schemaVersion: 1,
    id,
    title: fields.title,
    spec: fields.spec,
    specPath: specPin.specPath,
    specSha256: specPin.specSha256,
    startHere: [...fields.startHere],
    touches,
    commands,
    doneWhen: [...fields.doneWhen],
    blockedBy: [...fields.blockedBy],
    briefRevision: revision,
  };
  return { brief, warnings };
}

// ---------------------------------------------------------------------------
// open / list / show / next
// ---------------------------------------------------------------------------

function cmdOpen(root: string, args: readonly string[]): number {
  const { flags, positional } = parseFlags(args, {
    title: "value",
    spec: "value",
    start: "multi",
    touches: "multi",
    done: "multi",
    commands: "multi",
    "blocked-by": "multi",
    "allow-missing-spec": "bool",
    "auto-id": "bool",
  });
  const ws = loadWorkspace(root);
  const autoId = flagBool(flags, "auto-id") || positional[0] === undefined;
  if (autoId && positional[0] !== undefined) {
    throw usage("--auto-id cannot be combined with an explicit ticket id", `ticket open --auto-id --title "..." ...`);
  }
  const id = autoId ? nextFreeTicketId(ws.states) : normalizeTicketId(positional[0]);
  const title = validateTitle(flagString(flags, "title"));
  const spec = (flagString(flags, "spec") ?? "").trim();
  if (spec === "") {
    throw usage("--spec is required", `Pass --spec "docs/PRD.md — section Auth"`);
  }
  const startHere = splitStartHere(flagList(flags, "start"));
  const touchesRaw = flagList(flags, "touches").flatMap((value) => splitList(value));
  const commands = flagList(flags, "commands").map((value) => value.trim()).filter((value) => value !== "");
  const doneRaw = flagList(flags, "done");
  if (doneRaw.length === 0) {
    throw usage(
      "at least one --done check is required (a ticket with no Done when is not a ticket)",
      `ticket open ${id} --title "..." --spec "..." --start <paths> --done "cmd: <command>"`,
    );
  }
  const { checks, warnings: doneWarnings } = parseDoneSpecs(doneRaw, 1);
  const blockedBy = normalizeBlockedBy(flagList(flags, "blocked-by"), id);
  const allowMissing = flagBool(flags, "allow-missing-spec");

  for (const blocker of blockedBy) {
    if (!ws.states.has(blocker)) {
      throw guard(
        "unknown-blocker",
        `blocked-by ${blocker} is not an open ticket`,
        `Open ${blocker} first, or drop --blocked-by ${blocker}.`,
      );
    }
  }
  const { brief, warnings } = makeBrief(
    root,
    id,
    { title, spec, startHere, touches: touchesRaw, commands, doneWhen: checks, blockedBy },
    1,
    allowMissing,
  );
  const briefHash = briefHashOf(brief);
  const existing = ws.states.get(id);
  if (existing) {
    if (existing.briefHash === briefHash) {
      print(`${id} already open (identical brief) — status: ${existing.status}`);
      print(`Next: ${liveNext(ws, existing)}`);
      return 0;
    }
    throw guard(
      "already-open",
      `${id} is already open with a different brief (status ${existing.status}, brief revision ${existing.brief.briefRevision}, hash ${existing.briefHash.slice(0, 12)})`,
      `Inspect: ticket show ${id} / Change it: ticket amend ${id} --reason "..." (add --reopen when an attempt is active)`,
    );
  }
  warnList([...doneWarnings, ...warnings]);
  const reportFile = join(root, "comp-tickets", `${id}.md`);
  if (existsSync(reportFile)) {
    warn(
      "orphan-report",
      `comp-tickets/${id}.md already exists without an open ticket; it will be moved to comp-tickets/orphans/ on the next ticket report ${id}`,
    );
  }
  const event: NewTicketEvent = {
    type: "ticket.opened",
    eventId: sha256Hex(`opened|${id}|${briefHash}`),
    at: nowIso(),
    actor: PARENT,
    ticketId: id,
    brief,
  };
  commitEvent(root, event);
  print(`Opened ${id} — ${title}  (todo, brief rev ${brief.briefRevision}, hash ${briefHash.slice(0, 12)})`);
  print("Done when (frozen):");
  for (const check of brief.doneWhen) print(`  ${check.checkId} (${check.kind}): ${check.text}`);
  print(`Next: ticket brief ${id}   (then spawn ONE fresh subagent and paste the brief verbatim)`);
  return 0;
}

interface IndexEntryWithHints {
  readonly id: string;
  readonly title: string;
  readonly status: TicketStatus;
  readonly statusReason: string | null;
  readonly attempt: number;
  readonly updatedAt: string;
  readonly briefHash: string;
  readonly reportSha: string | null;
  readonly verifyId: string | null;
  readonly next: string;
}

function liveEntries(ws: LoadedWorkspace): IndexEntryWithHints[] {
  const views = deriveViews(ws.states, ws.events, liveHints(ws));
  const raw = views.get("progress/index.json") ?? "{}";
  const parsed = JSON.parse(raw) as { tickets?: IndexEntryWithHints[] };
  return parsed.tickets ?? [];
}

function pendingIngestHints(ws: LoadedWorkspace): string[] {
  const hints: string[] = [];
  for (const state of ws.states.values()) {
    if (state.status !== "in-progress") continue;
    const reportPath = join(ws.root, "comp-tickets", `${state.id}.md`);
    if (!existsSync(reportPath)) continue;
    const sha = sha256File(reportPath);
    if (state.report && state.report.reportSha === sha) continue;
    hints.push(`Hint: comp-tickets/${state.id}.md exists and is newer than the ingested report — run: ticket report ${state.id}`);
  }
  return hints;
}

function lastClosedReminder(ws: LoadedWorkspace): string | null {
  let last: { ticketId: string; at: string } | null = null;
  for (const event of ws.events) {
    if (event.type === "ticket.closed") last = { ticketId: event.ticketId, at: event.at };
  }
  if (!last) return null;
  const age = formatAge(ageSecondsSince(last.at, nowDate().getTime()));
  return `Last closed ${last.ticketId} (${age} ago). This parent session continues — trust ticket list/show over memory, then ticket next.`;
}

function cmdList(root: string, args: readonly string[]): number {
  const { flags } = parseFlags(args, { status: "value", json: "bool" });
  const statusFilter = flagString(flags, "status");
  if (statusFilter !== null && !ALL_STATUSES.includes(statusFilter as TicketStatus)) {
    throw usage(`unknown --status "${statusFilter}"`, `Use one of: ${ALL_STATUSES.join(", ")}`);
  }
  const ws = loadWorkspace(root);
  const entries = liveEntries(ws).filter((entry) => statusFilter === null || entry.status === statusFilter);
  if (flagBool(flags, "json")) {
    print(JSON.stringify({ tickets: entries }, null, 2));
    return 0;
  }
  if (ws.states.size === 0) {
    const suggested = nextFreeTicketId(ws.states);
    print("No tickets yet. Open one:");
    print(`  ticket open ${suggested} --title "login form validation" --spec "docs/PRD.md — section Auth" \\`);
    print(`    --start src/auth/,tests/auth/ --done "cmd: pnpm test" --done "observe: the flow works end to end"`);
    print(`  (or omit the id: ticket open --title "..." ... auto-assigns ${suggested})`);
    return 0;
  }
  print(renderIndexMarkdown(entries));
  const activeStates = [...ws.states.values()]
    .filter((state) => state.status === "in-progress" || state.status === "reported" || state.status === "verified")
    .sort((a, b) => naturalCompare(a.id, b.id));
  for (const state of activeStates) {
    const leaseText = state.lease
      ? describeLease(state.lease, ws.config.leaseTtlSeconds, nowDate().getTime())
      : "no lease";
    print(`Active ${state.id} (${state.status}, lease ${leaseText})`);
    for (const line of trackingLines(ws, state.id)) print(`  ${line}`);
  }
  for (const line of pendingIngestHints(ws)) print(line);
  const reminder = lastClosedReminder(ws);
  if (reminder) print(reminder);
  return 0;
}

function amendmentSummary(events: readonly TicketEvent[], ticketId: string): string[] {
  const lines: string[] = [];
  for (const event of events) {
    if (event.ticketId !== ticketId || event.type !== "ticket.amended") continue;
    const parts: string[] = [];
    if (event.checksAdded.length > 0) parts.push(`+ ${event.checksAdded.join(", ")}`);
    if (event.checksRemoved.length > 0) parts.push(`- ${event.checksRemoved.join(", ")}`);
    const rev = event.brief.briefRevision;
    lines.push(`rev ${rev}: "${event.reason}"${parts.length > 0 ? ` (${parts.join("; ")})` : ""}`);
  }
  return lines;
}

function cmdShow(root: string, args: readonly string[]): number {
  const { flags, positional } = parseFlags(args, { json: "bool", summary: "bool", full: "bool" });
  const id = normalizeTicketId(positional[0]);
  const ws = loadWorkspace(root);
  const state = requireTicket(ws.states, id);
  const hints = liveHints(ws);
  const next = nextHint(state, ws.states, hints);
  const reportPath = join(root, "comp-tickets", `${id}.md`);
  const reportFileSha = existsSync(reportPath) ? sha256File(reportPath) : null;
  const reportFileMatches = reportFileSha !== null && state.report !== null && reportFileSha === state.report.reportSha;
  const drift = hasDrift(ws, ws.states, ws.events);
  const leaseDead = state.lease ? isLeaseDead(state.lease, ws.config.leaseTtlSeconds, hints.nowMs) : false;
  const amendments = amendmentSummary(ws.events, id);
  const activity = readActivity(root, id);
  const allVerifyEvents = ws.events.filter(
    (event): event is Extract<TicketEvent, { type: "verify.failed" }> => event.type === "verify.failed" && event.ticketId === id,
  );
  const lastVerifyFailure = allVerifyEvents.length > 0 ? allVerifyEvents[allVerifyEvents.length - 1] ?? null : null;

  if (flagBool(flags, "json")) {
    print(
      JSON.stringify(
        {
          id: state.id,
          title: state.brief.title,
          status: state.status,
          statusReason: state.statusReason,
          next,
          attempt: state.attempt,
          brief: state.brief,
          briefHash: state.briefHash,
          amendments,
          lease: state.lease,
          leaseDead,
          activity,
          report: state.report,
          reportFile: { path: `comp-tickets/${id}.md`, sha256: reportFileSha, matchesIngested: reportFileMatches },
          verify: state.verify,
          lastVerifyFailure,
          drift,
          history: state.history,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  // Default is the compact summary; --full prints the report card, amendments and history.
  if (!flagBool(flags, "full")) {
    const summaryBrief = state.brief;
    print(`${state.id} — ${summaryBrief.title}`);
    print(`Status: ${statusLabel(state)}   (attempt ${state.attempt}, brief rev ${summaryBrief.briefRevision}, hash ${state.briefHash.slice(0, 12)})`);
    print(`Next: ${next}`);
    print(`Spec: ${summaryBrief.spec}${summaryBrief.specSha256 ? `   (pinned sha256 ${summaryBrief.specSha256.slice(0, 12)})` : summaryBrief.specPath ? "   (not hash-pinned)" : "   (free-text spec, no hash pin)"}`);
    print("Done when (frozen):");
    for (const check of summaryBrief.doneWhen) {
      const vc = state.verify?.checks.find((item) => item.checkId === check.checkId);
      const mark = vc ? `  [${vc.outcome}${vc.evidencePath ? ` evidence ${vc.evidencePath}` : ""}]` : "";
      print(`  ${check.checkId} (${check.kind}): ${check.text}${mark}`);
    }
    print(`Lease: ${state.lease ? describeLease(state.lease, ws.config.leaseTtlSeconds, hints.nowMs) : "none"}`);
    for (const line of trackingLines(ws, id)) print(line);
    print(`Report: ${state.report ? `a${state.report.attempt}-r${state.report.revision} ${state.report.status} — snapshot ${state.report.snapshotPath}` : "none"}`);
    if (state.verify) {
      const checks = state.verify.checks.map((check) => `${check.checkId} ${check.outcome}`).join(", ");
      print(`Verify: ${state.verify.verifyId.slice(0, 12)} — ${checks} — diff ${state.verify.changedPaths.length} file(s)${state.verify.workerDeltaPaths ? ` (worker delta ${state.verify.workerDeltaPaths.length})` : ""} — ${state.verify.verifiedAt}`);
    } else if (lastVerifyFailure) {
      print(`Last verify failure: ${lastVerifyFailure.reason} — log ${lastVerifyFailure.verifyLogPath}`);
    } else {
      print("Verify: none");
    }
    if (drift.length > 0) print(`Warning: derived views drifted (${drift.join(", ")}) — run: ticket rebuild`);
    print(`(summary — run: ticket show ${id} --full for the report card, amendments and history)`);
    return 0;
  }

  const brief = state.brief;
  print(`${state.id} — ${brief.title}`);
  print(`Status: ${statusLabel(state)}   (attempt ${state.attempt}, brief rev ${brief.briefRevision}, hash ${state.briefHash.slice(0, 12)})`);
  print(`Next: ${next}`);
  print(`Spec: ${brief.spec}${brief.specSha256 ? `   (pinned sha256 ${brief.specSha256.slice(0, 12)})` : brief.specPath ? "   (not hash-pinned)" : "   (free-text spec, no hash pin)"}`);
  print(`Start here: ${brief.startHere.join(", ") || "—"}`);
  print(`Touches: ${brief.touches.join(", ") || "—"}`);
  if (brief.blockedBy.length > 0) {
    const open = blockOpen(state, ws.states);
    print(`Blocked by: ${brief.blockedBy.map((b) => `${b} (${formatState(ws.states, b)})`).join(", ")}${open.length === 0 ? " — open blockers: none" : ""}`);
  }
  print("Done when (frozen):");
  for (const check of brief.doneWhen) {
    const vc = state.verify?.checks.find((item) => item.checkId === check.checkId);
    const mark = vc ? `  [${vc.outcome}${vc.evidencePath ? ` evidence ${vc.evidencePath}` : ""}]` : "";
    print(`  ${check.checkId} (${check.kind}): ${check.text}${mark}`);
  }
  if (brief.commands.length > 0) {
    print("Commands:");
    for (const command of brief.commands) print(`  ${command}`);
  }
  if (amendments.length > 0) {
    print(`Amendments (${amendments.length}):`);
    for (const line of amendments) print(`  ${line}`);
  }
  if (state.lease) {
    print(`Lease: ${describeLease(state.lease, ws.config.leaseTtlSeconds, hints.nowMs)}`);
  } else {
    print("Lease: none");
  }
  for (const line of trackingLines(ws, id)) print(line);
  const recentActivity = activity.slice(-5);
  if (recentActivity.length > 0) {
    print("Recent activity:");
    for (const entry of recentActivity) print(`  - ${describeActivity(entry, hints.nowMs)}`);
  }
  print(`Logs: comp-tickets/logs/${id}.log${existsSync(join(root, "comp-tickets", "logs", `${id}.verify.log`)) ? ` · comp-tickets/logs/${id}.verify.log` : ""}   (ticket logs ${id})`);
  if (state.report) {
    print(
      `Report: a${state.report.attempt}-r${state.report.revision} ${state.report.status} — sha ${state.report.reportSha.slice(0, 12)} — snapshot ${state.report.snapshotPath}`,
    );
    print(`Report file: ${reportFileSha === null ? "missing" : reportFileMatches ? "matches ingested snapshot" : `DIFFERS from ingested snapshot (sha ${reportFileSha.slice(0, 12)}) — run: ticket report ${id}`}`);
    const snapshotAbs = join(root, state.report.snapshotPath);
    if (existsSync(snapshotAbs)) {
      const lines = readFileSync(snapshotAbs, "utf8").replace(/\r\n?/g, "\n").split("\n");
      const shown = lines.slice(0, 26);
      print(`Report card (${state.report.snapshotPath}${lines.length > shown.length ? `, first ${shown.length} of ${lines.length} lines` : ""}):`);
      for (const line of shown) print(`  | ${maskSecrets(line)}`);
    }
  } else {
    print("Report: none");
  }
  if (state.verify) {
    const checks = state.verify.checks.map((check) => `${check.checkId} ${check.outcome}`).join(", ");
    print(`Verify: ${state.verify.verifyId.slice(0, 12)} — ${checks} — diff ${state.verify.changedPaths.length} file(s) — ${state.verify.verifiedAt}`);
    if (state.verify.changedPaths.length > 0) print(`  changed: ${state.verify.changedPaths.join(", ")}`);
  } else if (lastVerifyFailure) {
    print(`Last verify failure: ${lastVerifyFailure.reason} — log ${lastVerifyFailure.verifyLogPath}`);
  } else {
    print("Verify: none");
  }
  if (reportFileSha !== null && state.report === null && (state.status === "todo" || state.status === "blocked" || state.status === "rejected")) {
    print(`Notice: comp-tickets/${id}.md exists but no report is ingested (orphan; see ticket doctor).`);
  }
  if (drift.length > 0) print(`Warning: derived views drifted (${drift.join(", ")}) — run: ticket rebuild`);
  print("History:");
  for (const item of state.history.slice(-10)) print(`  ${item.at} — ${item.summary}`);
  return 0;
}

function cmdNext(root: string): number {
  const ws = loadWorkspace(root);
  const active = [...ws.states.values()].filter(
    (state) => state.status === "in-progress" || state.status === "reported" || state.status === "verified",
  );
  if (active.length > 0) {
    const current = active.sort((a, b) => naturalCompare(a.id, b.id))[0];
    if (current) throw inFlightError(ws, current, "the next ticket");
  }
  const todos = [...ws.states.values()]
    .filter((state) => state.status === "todo")
    .sort((a, b) => naturalCompare(a.id, b.id));
  if (todos.length === 0) {
    const active = [...ws.states.values()].filter((state) => state.status !== "done");
    const detail =
      active.length === 0
        ? "no open tickets"
        : active.map((state) => `${state.id}=${state.status}`).join(", ");
    throw guard("no-next", `no todo ticket is ready (${detail})`, `See: ticket list — or open a ticket: ticket open ${nextFreeTicketId(ws.states)} --title "..." --spec "..." --start <paths> --done "cmd: ..."`);
  }
  const blocked: string[] = [];
  const overlapping: string[] = [];
  for (const candidate of todos) {
    const open = blockOpen(candidate, ws.states);
    if (open.length > 0) {
      blocked.push(`${candidate.id} (waiting on ${open.join(", ")})`);
      continue;
    }
    const overlap = findOverlap(candidate.brief.touches, mainTreeInProgress(ws, candidate.id));
    if (overlap) {
      overlapping.push(`${candidate.id} (overlaps ${overlap.id} on ${overlap.a})`);
      continue;
    }
    print(`${candidate.id} — ${candidate.brief.title}`);
    print(`Next: ticket brief ${candidate.id}`);
    const reminder = lastClosedReminder(ws);
    if (reminder) print(reminder);
    return 0;
  }
  const parts: string[] = [];
  if (blocked.length > 0) parts.push(`blocked: ${blocked.join("; ")}`);
  if (overlapping.length > 0) parts.push(`overlapping: ${overlapping.join("; ")}`);
  const recovery =
    overlapping.length > 0 && blocked.length === 0
      ? `One ticket at a time: run ticket reap if the lease is dead, or: ticket claim <id> --steal --reason "..." — see: ticket list`
      : `Resolve blockers first (finish the blocking ticket), or amend: ticket amend <id> --blocked-by ... --reason "..." — see: ticket list`;
  throw guard("no-next", `no todo ticket is ready right now — ${parts.join(" · ")}`, recovery);
}

// ---------------------------------------------------------------------------
// brief / claim / heartbeat / validate / report
// ---------------------------------------------------------------------------

function briefRecovery(ws: LoadedWorkspace, state: TicketState): string {
  switch (state.status) {
    case "todo":
      return `ticket brief ${state.id}`;
    case "in-progress":
      return `Track it: ticket show ${state.id} / If the worker is gone: ticket reap, then brief again`;
    case "reported":
      return `Next: ${liveNext(ws, state)}`;
    case "verified":
      return `Next: ticket close ${state.id}`;
    case "blocked":
      return `Read the blocker: ticket show ${state.id} / Then: ticket reopen ${state.id} --reason "..." (or amend --blocked-by <done-ticket> --reason "...")`;
    case "rejected":
      return `ticket reopen ${state.id} --reason "retry"`;
    case "done":
      return `Pick the next ticket: ticket next`;
    default: {
      const exhaustive: never = state.status;
      return exhaustive;
    }
  }
}

function observeAttestHint(brief: TicketBrief): string {
  return brief.doneWhen
    .filter((check) => check.kind === "observe")
    .map((check) => ` --attest ${check.checkId}`)
    .join("");
}

function cmdBrief(root: string, args: readonly string[]): number {
  const { flags, positional } = parseFlags(args, {
    owner: "value",
    "include-failures": "bool",
    context: "value",
    "context-file": "value",
    "for-worker": "bool",
  });
  const id = normalizeTicketId(positional[0]);
  const ws = loadWorkspace(root);
  const state = requireTicket(ws.states, id);
  if (state.status !== "todo") {
    throw guard(
      "invalid-transition",
      `cannot brief ${id} while status is "${state.status}"`,
      briefRecovery(ws, state),
    );
  }
  const active = otherInFlight(ws, id);
  if (active.length > 0) throw inFlightError(ws, active[0] as TicketState, id);
  const open = blockOpen(state, ws.states);
  if (open.length > 0) {
    throw guard(
      "blockers-open",
      `${id} is blocked by ${open.join(", ")} (not done yet)`,
      `Finish ${open.join(", ")} first; or remove the dependency: ticket amend ${id} --remove-blocked-by ${open[0]} --reason "..."`,
    );
  }
  if (leaseDirExists(root, id)) {
    throw guard(
      "lease-exists",
      `a lease directory exists for ${id} even though the ticket is todo (leftover from an interrupted run)`,
      `ticket reap, then ticket brief ${id}`,
    );
  }
  const overlap = findOverlap(state.brief.touches, mainTreeInProgress(ws, id));
  if (overlap) {
    throw guard(
      "overlap",
      `overlap: ${id} and ${overlap.id} both touch ${overlap.a} / ${overlap.b}`,
      `One ticket at a time: finish ${overlap.id} first (or ticket reap if its lease is dead)`,
    );
  }
  const ownerRaw = flagString(flags, "owner");
  const owner = ownerRaw !== null ? ownerRaw.trim() : suggestedOwner(id, state.attempt + 1);
  if (!/^[A-Za-z0-9._:-]{2,64}$/.test(owner)) {
    throw usage(`invalid --owner "${ownerRaw ?? ""}"`, `Use a short run id like ${suggestedOwner(id, state.attempt + 1)}`);
  }
  let failureTail: string | null = null;
  if (flagBool(flags, "include-failures")) {
    const lastVerifyFail = [...ws.events]
      .reverse()
      .find((event): event is Extract<TicketEvent, { type: "verify.failed" }> => event.ticketId === id && event.type === "verify.failed");
    if (lastVerifyFail) {
      failureTail =
        failureTailFromLog(root, lastVerifyFail.verifyLogPath, 40) ??
        `previous verification failed: ${lastVerifyFail.reason}`;
    }
    const lastRunFail = readLastFailure(root, id);
    if (lastRunFail && lastRunFail.tail.trim() !== "") {
      const runTail = `$ ${lastRunFail.command} → exit ${lastRunFail.exitCode}\n${lastRunFail.tail}`;
      failureTail = failureTail ? `${failureTail}\n\n${runTail}` : runTail;
    }
  }
  const contextFlag = flagString(flags, "context");
  let extraContext: string | null = contextFlag;
  const contextFile = flagString(flags, "context-file");
  if (contextFile !== null) {
    let fileText: string;
    if (contextFile === "-") {
      fileText = readFileSync(0, "utf8");
    } else {
      const contextPath = resolve(process.cwd(), contextFile);
      if (!existsSync(contextPath)) {
        throw usage(`--context-file not found: ${contextFile}`, `Write the parent context to a file and pass it: ticket brief ${id} --context-file <path> (or --context-file - to read stdin)`);
      }
      try {
        fileText = readFileSync(contextPath, "utf8");
      } catch (error) {
        throw usage(`cannot read --context-file ${contextFile}: ${(error as Error).message}`, `Use a readable text file path`);
      }
    }
    extraContext = [contextFlag, fileText.trim()].filter((part) => part !== null && part.trim() !== "").join("\n\n") || null;
  }
  if (flagBool(flags, "for-worker")) {
    print(
      renderWorkerBrief(state, {
        root,
        commandPrefix: commandPrefix(root),
        workerPath: WORKER_PATH,
        owner,
        hints: liveHints(ws),
        failureTail,
        extraContext,
        betaParallel: ws.config.betaParallel === true,
      }),
    );
    return 0;
  }
  const briefText = renderBrief(state, {
    root,
    commandPrefix: commandPrefix(root),
    workerPath: WORKER_PATH,
    owner,
    hints: liveHints(ws),
    failureTail,
    extraContext,
  });
  print(briefText);
  print("--- parent only (do not paste) ---");
  print(`1. Spawn ONE fresh subagent whose ENTIRE prompt is the 2-line output of: ticket dispatch ${id}  (the worker fetches ticket worker-brief ${id} itself — never paste this preview, worker.md, the spec, or check text into a spawn prompt).`);
  print(`2. Do not brief or claim another ticket until ${id} is closed — trance runs one subagent at a time.`);
  print(`3. While it works, track it with: ticket list   (or: ticket show ${id}) — lease heartbeat age, last command and exit code, log path.`);
  print(`4. If its lease goes stale: ticket reap, then ticket dispatch ${id} for a fresh worker (or hand the same ticket to a new subagent with: ticket claim ${id} --by ${owner} --steal --reason "stale lease").`);
  print(`5. When it returns: ticket verify ${id}${observeAttestHint(state.brief)}  →  ticket close ${id}  →  ticket next (same parent session)`);
  if (ws.config.betaParallel === true) {
    print(`6. BETA parallel lanes (UNCONFIRMED, opt-in): before spawning, declare each lane's id/role, write surface (none | evidence | own slices under the one lease owner), aggregation rule, and stuck-after runtime; spawn one wave in a single message where the platform supports it. Scouts are read-only (write nothing; fold findings in via --context-file). Slice lanes run commands only as ticket run ${id} --slice <id> -- ... under this lease — they never claim, heartbeat, report, attest, or close. Verify lanes only produce evidence files you attach with --evidence. Parallel tickets and parallel arena attempts are NOT beta.`);
  }
  const reminder = lastClosedReminder(ws);
  if (reminder) print(reminder);
  return 0;
}

/**
 * The parent's ENTIRE prompt for the fresh subagent: two lines. The worker
 * fetches its own brief (ticket worker-brief) as its first tool call, so the
 * spec/checks enter the worker's context exactly once and never pass through
 * the parent's context or prompt at all.
 */
function cmdDispatch(root: string, args: readonly string[]): number {
  const { flags, positional } = parseFlags(args, {
    owner: "value",
    "include-failures": "bool",
    context: "value",
    "context-file": "value",
  });
  const id = normalizeTicketId(positional[0]);
  const ws = loadWorkspace(root);
  const state = requireTicket(ws.states, id);
  if (state.status !== "todo") {
    throw guard("invalid-transition", `cannot dispatch ${id} while status is "${state.status}"`, briefRecovery(ws, state));
  }
  const active = otherInFlight(ws, id);
  if (active.length > 0) throw inFlightError(ws, active[0] as TicketState, id);
  const open = blockOpen(state, ws.states);
  if (open.length > 0) {
    throw guard(
      "blockers-open",
      `${id} is blocked by ${open.join(", ")} (not done yet)`,
      `Finish ${open.join(", ")} first; or remove the dependency: ticket amend ${id} --remove-blocked-by ${open[0]} --reason "..."`,
    );
  }
  if (leaseDirExists(root, id)) {
    throw guard(
      "lease-exists",
      `a lease directory exists for ${id} even though the ticket is todo (leftover from an interrupted run)`,
      `ticket reap, then ticket dispatch ${id}`,
    );
  }
  const overlap = findOverlap(state.brief.touches, mainTreeInProgress(ws, id));
  if (overlap) {
    throw guard(
      "overlap",
      `overlap: ${id} and ${overlap.id} both touch ${overlap.a} / ${overlap.b}`,
      `One ticket at a time: finish ${overlap.id} first (or ticket reap if its lease is dead)`,
    );
  }
  const ownerRaw = flagString(flags, "owner");
  const owner = ownerRaw !== null ? ownerRaw.trim() : suggestedOwner(id, state.attempt + 1);
  if (!/^[A-Za-z0-9._:-]{2,64}$/.test(owner)) {
    throw usage(`invalid --owner "${ownerRaw ?? ""}"`, `Use a short run id like ${suggestedOwner(id, state.attempt + 1)}`);
  }
  const parts: string[] = [`worker-brief ${id} --owner ${owner}`];
  if (flagBool(flags, "include-failures")) parts.push("--include-failures");
  const contextFile = flagString(flags, "context-file");
  if (contextFile !== null) {
    if (contextFile === "-") {
      throw usage(`dispatch --context-file cannot be "-" (the worker would read its stdin)`, `Write the context to a file and pass its path: ticket dispatch ${id} --context-file <path>`);
    }
    const contextPath = resolve(process.cwd(), contextFile);
    if (!existsSync(contextPath)) {
      throw usage(`--context-file not found: ${contextFile}`, `Write the parent context to a file first (e.g. under .trance/scouts/), then: ticket dispatch ${id} --context-file <path>`);
    }
    parts.push(`--context-file ${quoteArg(toPosix(contextPath))}`);
  }
  const contextFlag = flagString(flags, "context");
  if (contextFlag !== null && contextFlag.trim() !== "") parts.push(`--context ${quoteArg(contextFlag)}`);
  print(`Ticket ${id}. Run the next line first, then follow its output exactly in order. Do not edit any file before claiming.`);
  print(`${commandPrefix(root)} ${parts.join(" ")}`);
  return 0;
}

function recordClaimConflict(root: string, id: string, by: string, holder: string, holderAttempt: number): void {
  try {
    commitEvent(root, {
      type: "claim.conflict",
      eventId: randomUUID(),
      at: nowIso(),
      actor: { role: "subagent", owner: by },
      ticketId: id,
      owner: by,
      holder,
      holderAttempt,
    });
  } catch {
    // Conflict telemetry is best-effort; the refusal itself is what matters.
  }
}

function claimRecovery(ws: LoadedWorkspace, state: TicketState): string {
  switch (state.status) {
    case "todo":
      return `ticket brief ${state.id}`;
    case "in-progress":
      return `Track it: ticket show ${state.id} / If the holder is gone: ticket reap — or override: ticket claim ${state.id} --by <owner> --steal --reason "why"`;
    case "reported":
      return `Next: ${liveNext(ws, state)} (one ticket at a time)`;
    case "verified":
      return `Next: ticket close ${state.id} (one ticket at a time)`;
    case "blocked":
      return `The previous worker reported a blocker — read: ticket show ${state.id}; then: ticket reopen ${state.id} --reason "..."`;
    case "rejected":
      return `ticket reopen ${state.id} --reason "retry"`;
    case "done":
      return `Pick the next ticket: ticket next`;
    default: {
      const exhaustive: never = state.status;
      return exhaustive;
    }
  }
}

function newLeaseFor(root: string, id: string, attempt: number, owner: string, at: string): Lease {
  const base = baseAtClaim(root);
  return {
    ticketId: id,
    attempt,
    owner,
    host: hostname(),
    pid: process.pid,
    claimedAt: at,
    heartbeatAt: at,
    baseCommit: base.baseCommit,
    baseDirty: base.baseDirty,
    baseDirtyHashes: base.baseDirtyHashes,
    worktree: null,
  };
}

function cmdClaim(root: string, args: readonly string[]): number {
  const { flags, positional } = parseFlags(args, {
    by: "value",
    steal: "bool",
    force: "bool",
    reason: "value",
  });
  const id = normalizeTicketId(positional[0]);
  const by = (flagString(flags, "by") ?? "").trim();
  if (by === "") {
    throw usage("claim needs --by <owner>", `ticket claim ${id} --by ${suggestedOwner(id, 1)}`);
  }
  if (!/^[A-Za-z0-9._:-]{2,64}$/.test(by)) {
    throw usage(`invalid --by "${by}"`, `Use 2-64 chars: letters, digits, . _ : - (e.g. run-${id.toLowerCase()}-a1)`);
  }
  const steal = flagBool(flags, "steal");
  const force = flagBool(flags, "force");
  const reason = (flagString(flags, "reason") ?? "").trim();
  if (force && !steal) throw usage("--force only applies together with --steal");
  if (steal && reason.length < 3) {
    throw usage('--steal needs --reason "..."', `ticket claim ${id} --by ${by} --steal --reason "previous worker died"`);
  }
  const ws = loadWorkspace(root);
  const state = requireTicket(ws.states, id);
  const nowMs = nowDate().getTime();
  const ttl = ws.config.leaseTtlSeconds;

  if (steal) {
    if (state.status !== "in-progress") {
      throw usage(
        `--steal only applies while ${id} is in-progress (it is "${state.status}")`,
        claimRecovery(ws, state),
      );
    }
    const oldLease = state.lease ?? readLeaseOwner(root, id);
    if (oldLease && oldLease.owner === by) {
      throw guard("already-owner", `${by} already holds the lease for ${id} (attempt ${oldLease.attempt})`, `Continue working; finish with: ticket validate ${id} --lint && ticket report ${id}`);
    }
    if (oldLease && !isLeaseDead(oldLease, ttl, nowMs) && !force) {
      throw guard(
        "lease-alive",
        `the lease for ${id} is still alive ${describeLease(oldLease, ttl, nowMs)}; refusing to steal without --force`,
        `Wait for ${oldLease.owner} to finish, or override: ticket claim ${id} --by ${by} --steal --force --reason "why the holder is gone"`,
      );
    }
    const attempt = state.attempt + 1;
    const at = nowIso();
    const lease = newLeaseFor(root, id, attempt, by, at);
    removeLeaseDir(root, id);
    if (!createLeaseDir(root, lease)) {
      const holder = readLeaseOwner(root, id);
      throw guard("already-claimed", `${id} was claimed concurrently${holder ? ` by ${holder.owner}` : ""}`, `ticket show ${id}`);
    }
    const prevOwner = oldLease?.owner ?? "unknown";
    const prevAttempt = oldLease?.attempt ?? state.attempt;
    try {
      commitEvent(root, {
        type: "lease.stolen",
        eventId: randomUUID(),
        at,
        actor: { role: "subagent", owner: by },
        ticketId: id,
        attempt,
        lease,
        prevOwner,
        prevAttempt,
        reason,
      });
    } catch (error) {
      removeLeaseDir(root, id);
      throw error;
    }
    appendActivity(root, id, { at, kind: "claim", owner: by, note: `stole from ${prevOwner}` });
    print(`Stole ${id} from ${prevOwner} (attempt ${prevAttempt}) → claimed by ${by} (attempt ${attempt})`);
    print(`Reason: ${reason}`);
    print(`Next: work on ${id}; run commands through: ${commandPrefix(root)} ticket run ${id} -- <command>`);
    return 0;
  }

  if (state.status === "in-progress") {
    const lease = state.lease ?? readLeaseOwner(root, id);
    if (!lease) {
      throw guard(
        "no-lease",
        `${id} is in-progress but has no readable lease`,
        `ticket reap, then ticket brief ${id} and dispatch fresh`,
      );
    }
    recordClaimConflict(root, id, by, lease.owner, lease.attempt);
    throw leaseConflictError(id, lease, ttl, nowMs);
  }
  if (state.status !== "todo") {
    throw guard(
      "invalid-transition",
      `cannot claim ${id} while status is "${state.status}"`,
      claimRecovery(ws, state),
    );
  }
  const active = otherInFlight(ws, id);
  if (active.length > 0) throw inFlightError(ws, active[0] as TicketState, id);
  const open = blockOpen(state, ws.states);
  if (open.length > 0) {
    throw guard(
      "blockers-open",
      `${id} is blocked by ${open.join(", ")} (not done yet)`,
      `Finish ${open.join(", ")} first, then: ticket brief ${id}`,
    );
  }
  const overlap = findOverlap(state.brief.touches, mainTreeInProgress(ws, id));
  if (overlap) {
    throw guard(
      "overlap",
      `overlap: ${id} and ${overlap.id} both touch ${overlap.a} / ${overlap.b}`,
      `One ticket at a time: finish ${overlap.id} first, or ticket reap if its lease is dead`,
    );
  }
  if (leaseDirExists(root, id)) {
    const dirAgeMs = (() => {
      try {
        return nowMs - statSync(leaseDirPath(root, id)).mtimeMs;
      } catch {
        return 0;
      }
    })();
    const dirOwner = readLeaseOwner(root, id);
    if (dirOwner && !isLeaseDead(dirOwner, ttl, nowMs)) {
      recordClaimConflict(root, id, by, dirOwner.owner, dirOwner.attempt);
      throw leaseConflictError(id, dirOwner, ttl, nowMs);
    }
    if (dirAgeMs < 5000) {
      throw guard("claim-in-progress", `another claim for ${id} is being recorded right now`, `Retry in a moment: ticket claim ${id} --by ${by}`);
    }
    removeLeaseDir(root, id);
  }
  const attempt = state.attempt + 1;
  const at = nowIso();
  const lease = newLeaseFor(root, id, attempt, by, at);
  if (!createLeaseDir(root, lease)) {
    const holder = readLeaseOwner(root, id);
    if (holder) recordClaimConflict(root, id, by, holder.owner, holder.attempt);
    throw guard(
      "already-claimed",
      `${id} was claimed concurrently${holder ? ` by ${holder.owner} (attempt ${holder.attempt})` : ""}`,
      `Track it: ticket show ${id}`,
    );
  }
  try {
    commitEvent(root, {
      type: "ticket.claimed",
      eventId: randomUUID(),
      at,
      actor: { role: "subagent", owner: by },
      ticketId: id,
      attempt,
      lease,
    });
  } catch (error) {
    removeLeaseDir(root, id);
    throw error;
  }
  appendActivity(root, id, { at, kind: "claim", owner: by });
  print(`Claimed ${id} by ${by} (attempt ${attempt})`);
  print(`Spec: ${state.brief.spec}`);
  print("Done when (frozen):");
  for (const check of state.brief.doneWhen) print(`  ${check.checkId} (${check.kind}): ${check.text}`);
  print(`Next: do the work; run noisy commands through: ticket run ${id} -- <command>`);
  print(`      track/announce progress: ticket heartbeat ${id} --by ${by} --note "..."`);
  print(`      finish: ticket validate ${id} --lint  →  ticket report ${id}`);
  return 0;
}

function cmdHeartbeat(root: string, args: readonly string[]): number {
  const { flags, positional } = parseFlags(args, { by: "value", note: "value", slice: "value" });
  const id = normalizeTicketId(positional[0]);
  const by = (flagString(flags, "by") ?? "").trim();
  if (by === "") throw usage("heartbeat needs --by <owner>", `ticket heartbeat ${id} --by run-${id.toLowerCase()}-a1`);
  const ws = loadWorkspace(root);
  const state = requireTicket(ws.states, id);
  if (!leaseDirExists(root, id) && !state.lease) {
    throw guard("no-lease", `${id} has no lease to heartbeat (status ${state.status})`, `Claim first: ticket claim ${id} --by ${by}`);
  }
  const before = readLeaseOwner(root, id);
  if (before && before.owner !== by) {
    throw guard(
      "not-lease-owner",
      `the lease for ${id} belongs to ${before.owner} (attempt ${before.attempt}), not ${by}`,
      `If ${before.owner} is gone: ticket claim ${id} --by ${by} --steal --reason "previous worker gone"`,
    );
  }
  const touched = touchLease(root, id, by);
  if (!touched.ok) {
    throw guard(
      touched.reason === "mismatch" ? "not-lease-owner" : "no-lease",
      touched.reason === "mismatch"
        ? `the lease for ${id} belongs to ${touched.lease?.owner ?? "another worker"}, not ${by}`
        : `${id} has no lease on disk (status ${state.status})`,
      `ticket show ${id} / ticket reap, then ticket brief ${id}`,
    );
  }
  const sliceId = sliceFlag(ws, flags);
  const note = flagString(flags, "note");
  appendActivity(root, id, {
    at: nowIso(),
    kind: "heartbeat",
    owner: by,
    ...(note !== null ? { note } : {}),
    ...(sliceId !== null ? { sliceId } : {}),
  });
  return 0;
}

// ---------------------------------------------------------------------------
// validate / report
// ---------------------------------------------------------------------------

function validationContext(ws: LoadedWorkspace, state: TicketState, strict: boolean) {
  return {
    ticketId: state.id,
    checks: state.brief.doneWhen,
    strict,
    maxReportLines: ws.config.maxReportLines,
    maxReportChars: ws.config.maxReportChars,
    maxLogLines: ws.config.maxLogLines,
    maxLogChars: ws.config.maxLogChars,
  };
}

/** Short worker report -> full owner form compiled from the frozen ticket (see parser.ts). */
function compileIfShort(text: string, state: TicketState): string {
  if (!isShortReport(text)) return text;
  const compiled = compileShortReport(text, {
    ticketId: state.id,
    title: state.brief.title,
    spec: state.brief.spec,
    startHere: state.brief.startHere,
    checks: state.brief.doneWhen,
  });
  return compiled ?? text;
}

function reportFilePath(root: string, id: string): string {
  return join(root, "comp-tickets", `${id}.md`);
}

function printDiagnostics(diagnostics: readonly Diagnostic[], warnings = false): void {
  for (const diagnostic of diagnostics) {
    if (!warnings && diagnostic.severity !== "error") continue;
    print(formatDiagnostic(diagnostic));
  }
}

function writeDiagnosticsTelemetry(root: string, id: string, command: string, diagnostics: readonly Diagnostic[]): void {
  if (diagnostics.length === 0) return;
  try {
    const path = join(root, ".trance", "diagnostics.jsonl");
    const entry = {
      at: nowIso(),
      command,
      ticketId: id,
      errors: diagnostics.filter((d) => d.severity === "error").map((d) => d.code),
      warnings: diagnostics.filter((d) => d.severity === "warning").map((d) => d.code),
    };
    const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
    writeAtomic(path, `${existing}${JSON.stringify(entry)}\n`);
  } catch {
    // Telemetry must never break validation.
  }
}

function cmdValidate(root: string, args: readonly string[]): number {
  const { flags, positional } = parseFlags(args, {
    file: "value",
    lint: "bool",
    fix: "bool",
    json: "bool",
  });
  const id = normalizeTicketId(positional[0]);
  const ws = loadWorkspace(root);
  const state = requireTicket(ws.states, id);
  const fileFlag = flagString(flags, "file");
  const path = fileFlag !== null ? resolve(process.cwd(), fileFlag) : reportFilePath(root, id);
  const display = fileFlag !== null ? fileFlag : rel(root, path);
  if (!existsSync(path)) {
    throw new CliError(
      "report-missing",
      `report file not found: ${display}`,
      2,
      `Write the SHORT report to comp-tickets/${id}.md (see ticket worker-brief ${id}; ticket report compiles the full form), then run: ticket validate ${id} --lint`,
    );
  }
  let text = readFileSync(path, "utf8");
  const doFix = flagBool(flags, "fix");
  let fixed = false;
  if (doFix) {
    const normalized = fixReport(text);
    if (normalized !== text) {
      writeAtomic(path, normalized);
      text = normalized;
      fixed = true;
    }
  }
  const compiledText = compileIfShort(text, state);
  const wasShortReport = compiledText !== text;
  text = compiledText;
  const validation = validateReport(text, validationContext(ws, state, flagBool(flags, "lint")));
  const { diagnostics, errorCount, warningCount, report } = validation;
  if (flagBool(flags, "json")) {
    print(
      JSON.stringify(
        {
          ok: errorCount === 0,
          ticketId: report.ticketId,
          status: report.status,
          errorCount,
          warningCount,
          envelopeLines: report.envelopeLineCount,
          logLines: report.logLines.filter((line) => line.trim() !== "").length,
          logChars: report.log.length,
          fixed,
          diagnostics,
        },
        null,
        2,
      ),
    );
    return errorCount === 0 ? 0 : 2;
  }
  if (fixed) print(`fixed: normalized mechanical formatting in ${display}`);
  printDiagnostics(diagnostics, true);
  if (errorCount > 0) {
    writeDiagnosticsTelemetry(root, id, "validate", diagnostics);
    print(`invalid: ${id} — ${errorCount} error(s), ${warningCount} warning(s)`);
    print(`Next: fix the report at ${display} (mechanical normalization only: ticket validate ${id} --fix --lint); Status and {logs} are never auto-filled.`);
    return 2;
  }
  print(`valid: ${id} — 0 errors, ${warningCount} warning(s)`);
  if (wasShortReport) print(`short report: validated against the CLI-compiled full form — ticket report ${id} writes it to comp-tickets/${id}.md`);
  if (state.status === "in-progress") {
    print(`Next: ticket report ${id}`);
  } else if (state.status === "reported" || state.status === "verified") {
    print(`Next: ticket report ${id}   (ingests this as a revised report and invalidates any verification)`);
  } else {
    print(`Note: ${id} is "${state.status}"; a report can only be ingested while it is in-progress, reported, or verified.`);
  }
  return 0;
}

function orphanReport(root: string, id: string, text: string, reason: string, actor: Actor): string {
  const sha = sha256Hex(text);
  const relPath = `comp-tickets/orphans/${id}-${sha.slice(0, 8)}.md`;
  try {
    writeAtomic(join(root, relPath), text);
  } catch {
    return relPath;
  }
  try {
    commitEvent(root, {
      type: "report.orphaned",
      eventId: randomUUID(),
      at: nowIso(),
      actor,
      ticketId: id,
      reportSha: sha,
      orphanPath: relPath,
      reason,
    });
  } catch {
    // The copy itself is the evidence; the audit event is best-effort.
  }
  return relPath;
}

function draftOpenFromReport(id: string, text: string): string {
  const parsed = validateReport(text, { ticketId: id }).report;
  const title = parsed.title ? parsed.title.replace(/"/g, '\\"') : "<title>";
  const spec = parsed.spec ? parsed.spec.replace(/"/g, '\\"') : "docs/PRD.md — section <name>";
  const start = parsed.startHere.length > 0 ? parsed.startHere.join(",") : "<paths>";
  return `ticket open ${id} --title "${title}" --spec "${spec}" --start ${start} --done "cmd: <command>"`;
}

function reportNextLine(ws: LoadedWorkspace, state: TicketState): string {
  return `Next: ${liveNext(ws, state)}`;
}

function afterReportLines(ws: LoadedWorkspace, state: TicketState, reportStatus: ReportStatus, attempt: number): void {
  if (reportStatus === "Completed" || reportStatus === "Needs-review") {
    print(`Next: ticket verify ${state.id}${observeAttestHint(state.brief)}   (parent only; re-runs frozen cmd checks)`);
    return;
  }
  if (reportStatus === "Blocked") {
    print(`Next: read Issues in ticket show ${state.id}; fix the blocker, then: ticket reopen ${state.id} --reason "..."`);
    print(`      if the ticket needs a new dependency instead: ticket amend ${state.id} --blocked-by <open-ticket> --reason "..."`);
    return;
  }
  print(`Next: read Issues in ticket show ${state.id}; then: ticket reopen ${state.id} --reason "subagent failed"`);
  if (attempt >= 2) {
    print(`      attempt ${attempt} also failed — consider splitting ${state.id} into smaller tickets (ticket amend ... or ticket open ...).`);
  }
}

function cmdReport(root: string, args: readonly string[]): number {
  const { flags, positional } = parseFlags(args, {
    by: "value",
    fix: "bool",
    "allow-identical": "bool",
  });
  const id = normalizeTicketId(positional[0]);
  const ws = loadWorkspace(root);
  const stateMaybe = ws.states.get(id);
  const path = reportFilePath(root, id);
  if (!existsSync(path)) {
    throw new CliError(
      "report-missing",
      `comp-tickets/${id}.md does not exist — nothing to ingest`,
      2,
      `Write the SHORT report to comp-tickets/${id}.md (see ticket worker-brief ${id}), then run: ticket report ${id}`,
    );
  }
  let text = readFileSync(path, "utf8");
  if (flagBool(flags, "fix")) {
    const normalized = fixReport(text);
    if (normalized !== text) {
      writeAtomic(path, normalized);
      text = normalized;
      print(`fixed: normalized mechanical formatting in comp-tickets/${id}.md`);
    }
  }
  if (!stateMaybe) {
    let relPath = "";
    try {
      relPath = orphanReport(root, id, text, "unknown-ticket", CLI_ACTOR);
    } catch {
      relPath = `comp-tickets/orphans/${id}-${sha256Hex(text).slice(0, 8)}.md`;
    }
    throw guard(
      "unknown-ticket",
      `no ticket ${id} is open; the report was saved to ${relPath} (no state changed)`,
      `${draftOpenFromReport(id, text)} / Then: ticket claim ${id} --by <owner> && ticket report ${id}`,
    );
  }
  const state = stateMaybe;

  // Short worker report: compile the full owner form from the frozen ticket
  // and write it back, so comp-tickets/<id>.md always holds the exact form.
  const compiledText = compileIfShort(text, state);
  if (compiledText !== text) {
    text = compiledText;
    writeAtomic(path, text);
    print(`compiled short report to full form in comp-tickets/${id}.md (Spec/Commands/tasks filled from the frozen ticket)`);
  }

  // Validate before touching state: a malformed report never moves the ticket.
  const validation = validateReport(text, validationContext(ws, state, false));
  if (validation.errorCount > 0) {
    printDiagnostics(validation.diagnostics, true);
    writeDiagnosticsTelemetry(root, id, "report", validation.diagnostics);
    print(`invalid report: ${id} — ${validation.errorCount} error(s), ${validation.warningCount} warning(s). State unchanged (${state.status}).`);
    print(`Next: fix comp-tickets/${id}.md and re-run: ticket validate ${id} --lint, then ticket report ${id}`);
    return 2;
  }
  const reportStatus = validation.report.status;
  if (reportStatus === null) {
    throw new CliError("invalid-report", "report has no readable Status", 2, `Fix comp-tickets/${id}.md and re-run: ticket report ${id}`);
  }
  const sha = sha256Hex(text);
  const byFlag = flagString(flags, "by");
  const allowIdentical = flagBool(flags, "allow-identical");

  const mismatchOrphan = (lease: Lease): never => {
    const actor: Actor = { role: "subagent", owner: byFlag ?? "unknown" };
    const relPath = orphanReport(root, id, text, "lease-mismatch", actor);
    throw guard(
      "lease-mismatch",
      `report for ${id} carries --by ${byFlag}, but the live lease belongs to ${lease.owner} (attempt ${lease.attempt}); saved to ${relPath}, nothing ingested`,
      `If ${lease.owner} wrote it: ticket report ${id} --by ${lease.owner}. If this was a stray second worker: stop it — only ${lease.owner} may report.`,
    );
  };

  switch (state.status) {
    case "in-progress": {
      const lease = state.lease;
      if (!lease || lease.attempt !== state.attempt) {
        const relPath = orphanReport(root, id, text, "no-lease", CLI_ACTOR);
        throw guard(
          "no-lease",
          `${id} is in-progress but has no live lease to attribute the report to; saved to ${relPath}`,
          `ticket reap, then ticket brief ${id} and dispatch fresh (or: ticket reopen ${id} --reason "lost lease")`,
        );
      }
      if (byFlag !== null && byFlag.trim() !== lease.owner) mismatchOrphan(lease);
      if (state.seenReportShas.includes(sha) && !allowIdentical) {
        throw new CliError(
          "duplicate-of-previous-attempt",
          `this exact report (sha ${sha.slice(0, 12)}) was already ingested for ${id} in an earlier attempt`,
          5,
          `If the identical retry is intentional: ticket report ${id} --allow-identical. Otherwise reopen with a reason that tells the new worker what to do differently.`,
        );
      }
      const snapshotPath = `comp-tickets/ingested/${id}/a${state.attempt}-r1.md`;
      writeAtomic(join(root, snapshotPath), text);
      try {
        commitEvent(root, {
          type: "report.ingested",
          eventId: sha256Hex(`report|${id}|a${state.attempt}|${sha}`),
          at: nowIso(),
          actor: { role: "subagent", owner: lease.owner },
          ticketId: id,
          attempt: state.attempt,
          revision: 1,
          reportSha: sha,
          snapshotPath,
          reportStatus,
        });
      } catch (error) {
        rmSync(join(root, snapshotPath), { force: true });
        throw error;
      }
      if (reportStatus === "Blocked" || reportStatus === "Failed") removeLeaseDir(root, id);
      appendActivity(root, id, {
        at: nowIso(),
        kind: "report",
        owner: lease.owner,
        note: `a${state.attempt}-r1 ${reportStatus}`,
      });
      const updated = loadWorkspace(root).states.get(id) ?? state;
      print(`ingested ${id} as a${state.attempt}-r1 (${reportStatus}) — sha ${sha.slice(0, 12)} — snapshot ${snapshotPath}`);
      afterReportLines(ws, updated, reportStatus, state.attempt);
      return 0;
    }
    case "reported":
    case "verified": {
      const existingReport = state.report;
      if (existingReport && existingReport.reportSha === sha) {
        print(`${id} already ingested as a${existingReport.attempt}-r${existingReport.revision}; no change`);
        print(reportNextLine(ws, state));
        return 0;
      }
      const lease = state.lease;
      if (!lease) {
        const relPath = orphanReport(root, id, text, "no-lease", CLI_ACTOR);
        throw guard(
          "no-lease",
          `${id} is ${state.status} without a live lease, so a revised report cannot be attributed; saved to ${relPath}`,
          state.status === "verified" ? `Next: ticket close ${id} — or reopen to send a new worker: ticket reopen ${id} --reason "..."` : `ticket reopen ${id} --reason "..."`,
        );
      }
      if (byFlag !== null && byFlag.trim() !== lease.owner) mismatchOrphan(lease);
      const revision = (existingReport?.revision ?? 1) + 1;
      const attempt = state.attempt;
      const snapshotPath = `comp-tickets/ingested/${id}/a${attempt}-r${revision}.md`;
      writeAtomic(join(root, snapshotPath), text);
      const invalidatedFor = state.verify;
      try {
        commitEvent(root, {
          type: "report.revised",
          eventId: sha256Hex(`report|${id}|a${attempt}|r${revision}|${sha}`),
          at: nowIso(),
          actor: { role: "subagent", owner: lease.owner },
          ticketId: id,
          attempt,
          revision,
          reportSha: sha,
          snapshotPath,
          reportStatus,
          invalidatedVerifyId: invalidatedFor?.verifyId ?? null,
        });
      } catch (error) {
        rmSync(join(root, snapshotPath), { force: true });
        throw error;
      }
      if (reportStatus === "Blocked" || reportStatus === "Failed") removeLeaseDir(root, id);
      appendActivity(root, id, {
        at: nowIso(),
        kind: "report",
        owner: lease.owner,
        note: `a${attempt}-r${revision} ${reportStatus}`,
      });
      const updated = loadWorkspace(root).states.get(id) ?? state;
      print(`revised ${id}: a${attempt}-r${existingReport?.revision ?? 1} → a${attempt}-r${revision} (${reportStatus}) — sha ${sha.slice(0, 12)} — snapshot ${snapshotPath}`);
      if (invalidatedFor) {
        print(`note: verification ${invalidatedFor.verifyId.slice(0, 12)} was invalidated — the revised report must be verified again`);
      }
      if (state.status === "verified" && (reportStatus === "Completed" || reportStatus === "Needs-review")) {
        print(`Status: reported — claim unverified`);
      }
      afterReportLines(ws, updated, reportStatus, attempt);
      return 0;
    }
    case "todo": {
      const relPath = orphanReport(root, id, text, "ticket-todo", CLI_ACTOR);
      throw guard(
        "invalid-transition",
        `${id} is todo (not claimed), so a report cannot be ingested; saved to ${relPath}, state unchanged`,
        `Next: ticket brief ${id} and let the worker claim first — or: ticket claim ${id} --by <owner>, then copy ${relPath} back to comp-tickets/${id}.md and run ticket report ${id}`,
      );
    }
    case "blocked":
    case "rejected": {
      const existingReport = state.report;
      if (existingReport && existingReport.reportSha === sha) {
        print(`${id} already ingested as a${existingReport.attempt}-r${existingReport.revision} (${state.status}); no change`);
        print(reportNextLine(ws, state));
        return 0;
      }
      const relPath = orphanReport(root, id, text, `ticket-${state.status}`, CLI_ACTOR);
      throw guard(
        "invalid-transition",
        `${id} is ${state.status}; a new report cannot be ingested (saved to ${relPath})`,
        `ticket reopen ${id} --reason "..." (archives the old report), then ticket brief ${id} and dispatch fresh`,
      );
    }
    case "done": {
      const existingReport = state.report;
      if (existingReport && existingReport.reportSha === sha) {
        print(`${id} is already closed (report a${existingReport.attempt}-r${existingReport.revision}); no change`);
        print("Next: ticket next");
        return 0;
      }
      const relPath = orphanReport(root, id, text, "ticket-done", CLI_ACTOR);
      throw guard(
        "invalid-transition",
        `${id} is done (final); its report cannot be replaced (saved to ${relPath})`,
        `Work on a new ticket: ticket open ... — or explicitly reopen the closed ticket: ticket reopen ${id} --force --reason "..."`,
      );
    }
    default: {
      const exhaustive: never = state.status;
      return exhaustive;
    }
  }
}

// ---------------------------------------------------------------------------
// verify / close / reject / reopen / amend / reap
// ---------------------------------------------------------------------------

function verifyRecovery(ws: LoadedWorkspace, state: TicketState): string {
  switch (state.status) {
    case "todo":
      return `No report yet — ticket brief ${state.id}, dispatch one worker, then: ticket report ${state.id}`;
    case "in-progress":
      return `Waiting on ${state.lease?.owner ?? "the worker"} — when it returns: ticket report ${state.id} / If the worker is gone: ticket reap`;
    case "reported":
      return `Next: ticket verify ${state.id}${observeAttestHint(state.brief)}`;
    case "verified":
      return `Next: ticket close ${state.id}`;
    case "blocked":
      return `ticket reopen ${state.id} --reason "..." (ticket show ${state.id} explains the blocker)`;
    case "rejected":
      return `ticket reopen ${state.id} --reason "${state.statusReason ?? "retry"}"`;
    case "done":
      return `Already done — ticket next (or, as an explicit exception: ticket reopen ${state.id} --force --reason "...")`;
    default: {
      const exhaustive: never = state.status;
      return exhaustive;
    }
  }
}

function cmdVerify(root: string, args: readonly string[]): number {
  const { flags, positional } = parseFlags(args, {
    attest: "multi",
    evidence: "multi",
    "accept-spec-change": "bool",
    "allow-outside": "bool",
  });
  const id = normalizeTicketId(positional[0]);
  const attestMap = new Map<string, "attested" | "accepted-fail">();
  for (const token of flagList(flags, "attest").flatMap((value) => splitList(value)).map((v) => v.trim()).filter((v) => v !== "")) {
    const match = /^([A-Za-z][A-Za-z0-9]*-\d+|c\d+)(?::(pass|accept-fail))?$/i.exec(token);
    if (!match) {
      throw usage(`invalid --attest "${token}"`, `Use --attest c2, --attest c2:pass, or --attest c2:accept-fail`);
    }
    const rawId = (match[1] ?? "").trim();
    const checkKey = /^c\d+$/i.test(rawId) ? `c${rawId.slice(1)}` : rawId;
    const outcome: "attested" | "accepted-fail" = (match[2] ?? "").toLowerCase() === "accept-fail" ? "accepted-fail" : "attested";
    const previous = attestMap.get(checkKey);
    if (previous && previous !== outcome) {
      throw usage(`conflicting --attest outcomes for ${checkKey}`, `Pass each observe check once: --attest ${checkKey}:pass or --attest ${checkKey}:accept-fail`);
    }
    attestMap.set(checkKey, outcome);
  }
  const evidenceMap = new Map<string, string>();
  for (const token of flagList(flags, "evidence").flatMap((value) => splitList(value)).map((v) => v.trim()).filter((v) => v !== "")) {
    const eq = token.indexOf("=");
    const rawKey = eq > 0 ? token.slice(0, eq).trim() : "";
    const rawPath = eq > 0 ? token.slice(eq + 1).trim() : "";
    if (!/^c\d+$/i.test(rawKey) || rawPath === "") {
      throw usage(`invalid --evidence "${token}"`, `Use --evidence c2=<screenshot-or-log-path>`);
    }
    evidenceMap.set(`c${rawKey.slice(1)}`, rawPath);
  }
  const acceptSpecChange = flagBool(flags, "accept-spec-change");
  const allowOutside = flagBool(flags, "allow-outside");
  const ws = loadWorkspace(root);
  const state = requireTicket(ws.states, id);
  if (state.status !== "reported" && state.status !== "verified") {
    throw guard("invalid-transition", `cannot verify ${id} while status is "${state.status}"`, verifyRecovery(ws, state));
  }
  const report = state.report;
  if (!report) {
    throw guard("invalid-transition", `${id} has no ingested report to verify`, `ticket report ${id} first`);
  }
  const filePath = reportFilePath(root, id);
  if (!existsSync(filePath)) {
    throw integrity(
      "stale-report",
      `comp-tickets/${id}.md is missing but ${id} was ingested as a${report.attempt}-r${report.revision} (sha ${report.reportSha.slice(0, 12)})`,
      `Restore it: copy ${report.snapshotPath} to comp-tickets/${id}.md, then re-run: ticket verify ${id}${observeAttestHint(state.brief)}`,
    );
  }
  const fileSha = sha256File(filePath);
  if (fileSha !== report.reportSha) {
    throw integrity(
      "stale-report",
      `comp-tickets/${id}.md changed on disk (sha ${fileSha.slice(0, 12)}) after it was ingested as a${report.attempt}-r${report.revision} (sha ${report.reportSha.slice(0, 12)})`,
      `Re-ingest the revision: ticket report ${id} — or restore the ingested snapshot from ${report.snapshotPath}`,
    );
  }
  const snapshotAbs = join(root, report.snapshotPath);
  if (!existsSync(snapshotAbs) || sha256File(snapshotAbs) !== report.reportSha) {
    throw integrity(
      "snapshot-tampered",
      `ingested snapshot ${report.snapshotPath} is missing or no longer matches sha ${report.reportSha.slice(0, 12)}`,
      `Restore comp-tickets/ingested/ from backup or open a new ticket; never hand-edit ingested snapshots`,
    );
  }

  // Spec pin: changing the spec mid-ticket is either substantive (amend --reopen) or explicitly accepted.
  const specNow = currentSpecSha(root, state.brief);
  let specAccepted = false;
  if (state.brief.specSha256 !== null && state.brief.specSha256 !== specNow) {
    if (!acceptSpecChange) {
      throw integrity(
        "spec-changed",
        `spec "${state.brief.specPath ?? state.brief.spec}" changed since ${id} was opened (pinned ${state.brief.specSha256.slice(0, 12)}, now ${specNow ? specNow.slice(0, 12) : "missing"})`,
        `If substantive: ticket amend ${id} --spec "${state.brief.spec}" --reopen --reason "spec updated" / If not: ticket verify ${id} --accept-spec-change${observeAttestHint(state.brief)}`,
      );
    }
    specAccepted = true;
    warn(
      "spec-change-accepted",
      `spec hash changed ${state.brief.specSha256.slice(0, 12)} → ${specNow ? specNow.slice(0, 12) : "missing"}; accepting and recording the new hash in VerifyRecord`,
    );
  }

  // Observe checks need the parent's explicit attestation.
  const observeChecks = state.brief.doneWhen.filter((check) => check.kind === "observe");
  const observeIds = new Set(observeChecks.map((check) => check.checkId));
  const attestSet = new Set(attestMap.keys());
  for (const value of attestSet) {
    if (!observeIds.has(value)) {
      throw guard(
        "unknown-attest",
        `--attest ${value} is not an observe check of ${id}`,
        `Observe checks: ${observeChecks.length > 0 ? observeChecks.map((c) => `${c.checkId} (${c.text})`).join("; ") : "none"} — run: ticket verify ${id}${observeAttestHint(state.brief)}`,
      );
    }
  }
  const missingAttest = observeChecks.filter((check) => !attestSet.has(check.checkId)).map((check) => check.checkId);
  if (missingAttest.length > 0) {
    throw guard(
      "attest-required",
      `observe check(s) ${missingAttest.join(", ")} need the parent's explicit --attest (confirm them yourself first)`,
      `Re-run: ticket verify ${id}${observeAttestHint(state.brief)}`,
    );
  }
  for (const value of evidenceMap.keys()) {
    if (!observeIds.has(value)) {
      throw guard(
        "unknown-evidence",
        `--evidence ${value} is not an observe check of ${id}`,
        `Observe checks: ${observeChecks.length > 0 ? observeChecks.map((c) => `${c.checkId} (${c.text})`).join("; ") : "none"} — example: ticket verify ${id}${observeAttestHint(state.brief)} --evidence c2=<screenshot-or-log-path>`,
      );
    }
  }
  const evidenceAbs = new Map<string, string>();
  for (const [checkId, evidencePath] of evidenceMap) {
    const abs = resolve(process.cwd(), evidencePath);
    if (!existsSync(abs)) {
      throw usage(`--evidence ${checkId}=${evidencePath}: file not found`, `Attach durable proof (screenshot/log) from a path that exists, e.g. --evidence ${checkId}=./shot.png`);
    }
    evidenceAbs.set(checkId, abs);
  }

  // Idempotent re-run: already verified and nothing changed since.
  const pre = snapshotWorkspace(root, state.lease);
  const deltaPre = workerDelta(pre, state.lease);
  const inputHashPre = hashOfRecord(deltaPre.deltaHashes);
  if (state.status === "verified" && state.verify && !specAccepted) {
    const v = state.verify;
    const specForRecord = state.brief.specSha256 !== null ? specNow : null;
    const storedOutcomes = new Map(
      v.checks.filter((check) => check.kind === "observe").map((check) => [check.checkId, check.outcome]),
    );
    const attestMatches = observeChecks.every((check) => storedOutcomes.get(check.checkId) === attestMap.get(check.checkId));
    const evidenceMatches = [...evidenceMap.entries()].every(([checkId, sourcePath]) => {
      const stored = v.checks.find((check) => check.checkId === checkId);
      return stored?.evidencePath === evidenceRelPath(id, checkId, sourcePath);
    });
    if (
      v.reportSha === report.reportSha &&
      v.briefHash === state.briefHash &&
      v.specHash === specForRecord &&
      v.headCommit === pre.headCommit &&
      v.diffHash === pre.diffHash &&
      attestMatches &&
      evidenceMatches
    ) {
      print(`already verified ${id} (${v.verifyId.slice(0, 12)}) — nothing changed since`);
      print(`Next: ticket close ${id}`);
      return 0;
    }
  }

  // Durable evidence: copy each attested check's proof under comp-tickets/logs/<id>.evidence/.
  const evidenceCopied = new Map<string, string>();
  for (const [checkId, abs] of evidenceAbs) {
    evidenceCopied.set(checkId, copyEvidence(root, id, checkId, abs));
  }
  for (const check of observeChecks) {
    if (!evidenceCopied.has(check.checkId)) {
      warn("attest-no-evidence", `${check.checkId} attested without --evidence — the attestation is recorded but no durable proof is attached (example: --evidence ${check.checkId}=<screenshot-or-log-path>)`);
    }
  }

  print(`verify ${id} — attempt ${state.attempt}, report a${report.attempt}-r${report.revision} (sha ${report.reportSha.slice(0, 12)})`);
  const checksLog: VerifyLogCheck[] = [];
  const recordChecks: VerifyCheckRecord[] = [];
  const failed: string[] = [];
  const activityEntries = readActivity(root, id);
  for (const check of state.brief.doneWhen) {
    if (check.kind === "observe") {
      const outcome = attestMap.get(check.checkId) ?? "attested";
      const evidencePath = evidenceCopied.get(check.checkId);
      recordChecks.push({
        checkId: check.checkId,
        kind: "observe",
        outcome,
        ...(evidencePath ? { evidencePath } : {}),
      });
      checksLog.push({
        checkId: check.checkId,
        kind: "observe",
        text: check.text,
        outcome,
        ...(evidencePath ? { evidencePath } : {}),
      });
      const evidenceText = evidencePath ? ` — evidence ${evidencePath}` : "";
      print(
        outcome === "accepted-fail"
          ? `  ${check.checkId} (observe): observed FAILING by parent — accepted${evidenceText}`
          : `  ${check.checkId} (observe): attested by parent${evidenceText}`,
      );
      continue;
    }
    const cachedRun = findCachedRun(activityEntries, check.text.replace(/\s+exits?\s+0\s*$/i, "").trim(), inputHashPre, state.attempt);
    if (cachedRun) {
      recordChecks.push({ checkId: check.checkId, kind: "cmd", outcome: "pass", exitCode: 0, durationMs: cachedRun.durationMs ?? 0 });
      checksLog.push({
        checkId: check.checkId,
        kind: "cmd",
        text: check.text,
        outcome: "pass",
        command: cachedRun.command ?? check.text,
        exitCode: 0,
        durationMs: cachedRun.durationMs ?? 0,
        output: `(cached worker run at ${cachedRun.at} — the same command exited 0 and its delta inputs are unchanged since)`,
      });
      print(`  ${check.checkId} (cmd): pass (cached worker run — inputs unchanged, ${cachedRun.durationMs ?? 0} ms originally)  $ ${cachedRun.command ?? check.text}`);
      continue;
    }
    const result = runCmdCheck(check.checkId, check.text, pre.cwd);
    const ok = result.exitCode === 0;
    recordChecks.push(
      ok
        ? { checkId: check.checkId, kind: "cmd", outcome: "pass", exitCode: 0, durationMs: result.durationMs }
        : { checkId: check.checkId, kind: "cmd", outcome: "fail", exitCode: result.exitCode, durationMs: result.durationMs },
    );
    checksLog.push({
      checkId: check.checkId,
      kind: "cmd",
      text: check.text,
      outcome: ok ? "pass" : "fail",
      command: result.command,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      output: result.output,
    });
    if (ok) {
      print(`  ${check.checkId} (cmd): pass (${result.durationMs} ms)  $ ${result.command}`);
    } else {
      failed.push(check.checkId);
      print(`  ${check.checkId} (cmd): FAIL — exit ${result.exitCode} (${result.durationMs} ms)  $ ${result.command}`);
      for (const line of tailLines(result.output, Math.min(ws.config.tailLines, 25))) {
        print(`      ${truncateText(maskSecrets(line), 300)}`);
      }
    }
  }

  // Audit the worker's diff (the snapshot taken before the checks ran, so artifacts the checks
  // themselves create do not count against the ticket). The recorded snapshot is taken after the
  // checks, so close re-checks the same state that verify ran against.
  const after = snapshotWorkspace(root, state.lease);
  // The pinned spec file is governed by the spec-hash check above (refused, or explicitly accepted
  // by the parent via --accept-spec-change), so it is not also reported as an outside touch.
  const specRel = state.brief.specPath ? state.brief.specPath.replace(/\\/g, "/").replace(/^\.\//, "") : null;
  const outside = outsideTouches(deltaPre.deltaPaths, [], state.brief.touches).filter(
    (path) => specRel === null || path.replace(/^\.\//, "") !== specRel,
  );
  if (outside.length > 0) {
    if (allowOutside) {
      warn("outside-touches", `changed path(s) outside touches: ${outside.join(", ")} — accepted via --allow-outside`);
    } else {
      failed.push("outside-touches");
      print(`  outside touches: FAIL — ${outside.length} changed path(s) not matched by touches: ${outside.slice(0, 8).join(", ")}${outside.length > 8 ? ", …" : ""}`);
    }
  }
  const extras: string[] = [
    `# verification: ticket ${id}, attempt ${state.attempt}, report a${report.attempt}-r${report.revision} sha ${report.reportSha}`,
    `# cwd: ${after.cwd}${after.isRepo ? ` (git repo, base ${after.baseCommit ?? "none"}, head ${after.headCommit ?? "none"})` : " (not a git repo: diff audit skipped)"}`,
    `# changed paths: ${after.changedPaths.length === 0 ? "none" : after.changedPaths.join(", ")}`,
    `# worker delta since claim: ${deltaPre.deltaPaths.length === 0 ? "none" : deltaPre.deltaPaths.join(", ")}`,
    `# pre-existing dirty unchanged since claim: ${deltaPre.unchangedDirtyPaths.length === 0 ? "none" : deltaPre.unchangedDirtyPaths.join(", ")}`,
    `# outside touches: ${outside.length === 0 ? "none" : `${outside.join(", ")}${allowOutside ? " (accepted)" : ""}`}`,
    ...[...evidenceCopied.entries()].map(([checkId, rel]) => `# evidence ${checkId}: ${rel}`),
  ];
  if (specAccepted) extras.push(`# spec change accepted: ${state.brief.specSha256?.slice(0, 12)} → ${specNow ? specNow.slice(0, 12) : "missing"}`);
  const verifyLogRel = writeVerifyLog(root, id, renderVerifyLog(id, state.attempt, checksLog, extras));
  const failuresAreChecks = failed.some((item) => /^c\d+$/.test(item));

  if (failed.length > 0) {
    const reason = `verify-failed:${failed.join(",")}`;
    const at = nowIso();
    commitEvent(root, {
      type: "verify.failed",
      eventId: randomUUID(),
      at,
      actor: PARENT,
      ticketId: id,
      attempt: state.attempt,
      reason,
      failedCheckIds: failed,
      verifyLogPath: verifyLogRel,
    });
    removeLeaseDir(root, id);
    const updated = loadWorkspace(root).states.get(id);
    appendActivity(root, id, { at, kind: "report", owner: "parent", note: reason });
    print(`verify FAILED ${id} — ${reason}`);
    print(`verify log: ${verifyLogRel}`);
    print(`status: rejected (${updated?.statusReason ?? reason})`);
    print(`Next: ticket reopen ${id} --reason "${reason.replace(/"/g, '\\"')}"`);
    print(`      ticket brief ${id} --include-failures   (spawn ONE fresh worker with the failure tail)`);
    if (!failuresAreChecks) {
      print(`      if the outside changes are legitimate: confirm them yourself, reopen, and re-run verify with --allow-outside`);
    }
    return 4;
  }

  const verifiedAt = nowIso();
  const recordBase: Omit<VerifyRecord, "verifyId"> = {
    ticketId: id,
    attempt: state.attempt,
    reportSha: report.reportSha,
    briefHash: state.briefHash,
    specHash: state.brief.specSha256 !== null ? specNow : null,
    baseCommit: state.lease?.baseCommit ?? null,
    headCommit: after.headCommit,
    diffHash: after.diffHash,
    changedPaths: after.changedPaths,
    workerDeltaPaths: deltaPre.deltaPaths,
    checks: recordChecks,
    verifiedAt,
  };
  const verifyId = verifyIdOf(recordBase);
  const verify: VerifyRecord = { verifyId, ...recordBase };
  const committed = commitEvent(root, {
    type: "verify.passed",
    eventId: sha256Hex(`verified|${id}|${verifyId}`),
    at: verifiedAt,
    actor: PARENT,
    ticketId: id,
    attempt: state.attempt,
    verify,
  });
  print(`${committed.appended ? "Verified" : "Already verified"} ${id} — ${verifyId.slice(0, 12)} (attempt ${state.attempt})`);
  print(`  checks: ${recordChecks.map((check) => `${check.checkId} ${check.outcome}`).join(", ")}`);
  print(
    `  diff: ${after.isRepo ? `${after.changedPaths.length} changed file(s) (worker delta ${deltaPre.deltaPaths.length}, ${deltaPre.unchangedDirtyPaths.length} pre-existing dirty unchanged)${outside.length > 0 ? `, ${outside.length} outside touches (accepted)` : ""}` : "not a git repo (diff audit skipped)"}`,
  );
  print(`  verify log: ${verifyLogRel}`);
  print(`Next: ticket close ${id} [--note "..."]   (parent only)`);
  return 0;
}

function cmdClose(root: string, args: readonly string[]): number {
  const { flags, positional } = parseFlags(args, { note: "value", commit: "bool" });
  const wantCommit = flagBool(flags, "commit");
  const id = normalizeTicketId(positional[0]);
  const ws = loadWorkspace(root);
  const state = requireTicket(ws.states, id);
  if (state.status === "done") {
    print(`${id} is already closed (done)`);
    print("Next: ticket next");
    return 0;
  }
  if (state.status !== "verified" || !state.verify) {
    throw guard(
      "invalid-transition",
      `cannot close ${id} while status is "${state.status}"${state.status === "reported" ? " — a report is not a verified result" : ""}`,
      verifyRecovery(ws, state),
    );
  }
  const verify = state.verify;
  const report = state.report;
  if (!report) {
    throw guard("invalid-transition", `${id} has no ingested report`, `ticket show ${id}`);
  }
  const drifted: string[] = [];
  if (briefHashOf(state.brief) !== verify.briefHash) drifted.push("briefHash");
  const filePath = reportFilePath(root, id);
  if (!existsSync(filePath) || sha256File(filePath) !== verify.reportSha) drifted.push("reportSha");
  else if (report.reportSha !== verify.reportSha) drifted.push("reportSha");
  const snapshotAbs = join(root, report.snapshotPath);
  if (!existsSync(snapshotAbs) || sha256File(snapshotAbs) !== report.reportSha) drifted.push("snapshot");
  if (state.brief.specSha256 !== null) {
    if (currentSpecSha(root, state.brief) !== verify.specHash) drifted.push("specSha256");
  }
  const snap = snapshotWorkspace(root, state.lease);
  if (snap.headCommit !== verify.headCommit) drifted.push("headCommit");
  if (snap.diffHash !== verify.diffHash) drifted.push("diffHash");
  if (drifted.length > 0) {
    throw integrity(
      "stale-verification",
      `${id} changed after it was verified (${drifted.join(", ")} differ from verify ${verify.verifyId.slice(0, 12)}) — the checks did not run on what you are closing`,
      `Re-run the checks: ticket verify ${id}${observeAttestHint(state.brief)} / Then: ticket close ${id}`,
    );
  }
  const note = flagString(flags, "note");
  const at = nowIso();
  commitEvent(root, {
    type: "ticket.closed",
    eventId: sha256Hex(`closed|${id}|a${state.attempt}|${verify.verifyId}`),
    at,
    actor: PARENT,
    ticketId: id,
    attempt: state.attempt,
    verifyId: verify.verifyId,
    note: note !== null ? note.trim() || null : null,
  });
  removeLeaseDir(root, id);
  appendActivity(root, id, { at, kind: "note", owner: "parent", note: note ? `closed: ${note}` : "closed" });
  print(`Closed ${id} — ${state.brief.title} (done)`);
  print(`  verify ${verify.verifyId.slice(0, 12)} · report a${report.attempt}-r${report.revision} · attempt ${state.attempt}`);
  if (note) print(`  note: ${note}`);

  // Closed in trance is not shipped: the code is still whatever the working tree holds.
  const nowSnap = snapshotWorkspace(root, state.lease);
  let exitCode = 0;
  if (nowSnap.isRepo) {
    const deltaNow = workerDelta(nowSnap, state.lease);
    let uncommitted: readonly string[] = nowSnap.changedPaths;
    if (wantCommit) {
      if (deltaNow.deltaPaths.length === 0) {
        print(`  commit: nothing in the worker delta to commit`);
      } else {
        const message = note && note.trim() !== "" ? `trance: close ${id} — ${note.trim()}` : `trance: close ${id} — ${state.brief.title}`;
        const committed = commitPaths(nowSnap.cwd, deltaNow.deltaPaths, message);
        if (committed.ok) {
          print(`  committed: ${(committed.sha ?? "").slice(0, 12)} — ${message} (${deltaNow.deltaPaths.length} file(s))`);
          appendActivity(root, id, { at: nowIso(), kind: "note", owner: "parent", note: `committed worker delta: ${committed.sha ?? ""}` });
          uncommitted = snapshotWorkspace(root, state.lease).changedPaths;
        } else {
          warn("commit-failed", `${id} is closed but --commit failed: ${committed.error ?? "unknown error"}`);
          print(`  Run: commit the worker delta manually: git add -- ${deltaNow.deltaPaths.join(" ")} && git commit -m "..."`);
          exitCode = 5;
        }
      }
    }
    if (exitCode === 0 && uncommitted.length > 0) {
      warn(
        "not-shipped",
        `closed in trance != committed/pushed — ${uncommitted.length} changed file(s) are still uncommitted in the working tree: ${uncommitted.join(", ")}`,
      );
      print(`  commit them yourself (worker delta first), e.g.: git add -- ${uncommitted.join(" ")} && git commit -m "trance: close ${id} — ${state.brief.title}" — or push/PR per repo workflow`);
      if (!wantCommit) print(`  (or close future tickets with --commit to commit the worker delta automatically)`);
    }
    if (exitCode === 0 && uncommitted.length === 0) {
      print(`  working tree clean — nothing left uncommitted`);
    }
  }
  print("Next: ticket next");
  return exitCode;
}

function cmdReject(root: string, args: readonly string[]): number {
  const { flags, positional } = parseFlags(args, { reason: "value" });
  const id = normalizeTicketId(positional[0]);
  const reason = (flagString(flags, "reason") ?? "").trim();
  if (reason === "") throw usage('reject needs --reason "..."', `ticket reject ${id} --reason "superseded by new spec"`);
  const ws = loadWorkspace(root);
  const state = requireTicket(ws.states, id);
  if (state.status === "rejected") {
    print(`${id} is already rejected (${state.statusReason ?? "no reason"}); no change`);
    print(`Next: ticket next   (or retry: ticket reopen ${id} --reason "...")`);
    return 0;
  }
  if (state.status !== "reported" && state.status !== "verified" && state.status !== "blocked") {
    throw guard(
      "invalid-transition",
      `cannot reject ${id} while status is "${state.status}"`,
      state.status === "done" ? "Already done — work on a new ticket: ticket next" : verifyRecovery(ws, state),
    );
  }
  const at = nowIso();
  commitEvent(root, {
    type: "ticket.rejected",
    eventId: sha256Hex(`rejected|${id}|a${state.attempt}|${sha256Hex(reason).slice(0, 12)}|${state.updatedAt}`),
    at,
    actor: PARENT,
    ticketId: id,
    reason,
    manual: true,
  });
  removeLeaseDir(root, id);
  appendActivity(root, id, { at, kind: "note", owner: "parent", note: `rejected: ${reason}` });
  print(`Rejected ${id} — ${reason}`);
  print(`Next: ticket next   (retry later with: ticket reopen ${id} --reason "...")`);
  return 0;
}

function archiveReport(root: string, id: string, attempt: number): string | null {
  const src = reportFilePath(root, id);
  if (!existsSync(src)) return null;
  const text = readFileSync(src, "utf8");
  let relPath = `comp-tickets/archive/${id}-a${attempt}.md`;
  const dst = join(root, relPath);
  if (existsSync(dst)) {
    let existing: string | null = null;
    try {
      existing = readFileSync(dst, "utf8");
    } catch {
      existing = null;
    }
    if (existing !== text) relPath = `comp-tickets/archive/${id}-a${attempt}-${sha256Hex(text).slice(0, 8)}.md`;
  }
  writeAtomic(join(root, relPath), text);
  rmSync(src, { force: true });
  return relPath;
}

function cmdReopen(root: string, args: readonly string[]): number {
  const { flags, positional } = parseFlags(args, { reason: "value", force: "bool" });
  const id = normalizeTicketId(positional[0]);
  const reason = (flagString(flags, "reason") ?? "").trim();
  if (reason === "") {
    throw usage('reopen needs --reason "..."', `ticket reopen ${id} --reason "verify failed: c2"`);
  }
  const ws = loadWorkspace(root);
  const state = requireTicket(ws.states, id);
  if (state.status === "todo") {
    print(`${id} is already todo — nothing to reopen`);
    print(`Next: ticket brief ${id}`);
    return 0;
  }
  const force = flagBool(flags, "force");
  if (state.status === "done" && !force) {
    throw guard(
      "ticket-done",
      `${id} is done (final); reopening a closed ticket needs an explicit exception`,
      `If you really must: ticket reopen ${id} --force --reason "why" / Otherwise: ticket next`,
    );
  }
  const archived = archiveReport(root, id, state.attempt);
  removeLeaseDir(root, id);
  const at = nowIso();
  commitEvent(root, {
    type: "ticket.reopened",
    eventId: sha256Hex(`reopen|${id}|a${state.attempt}|${sha256Hex(reason).slice(0, 12)}|${state.updatedAt}`),
    at,
    actor: PARENT,
    ticketId: id,
    reason,
    from: state.status,
    archivedReportPath: archived,
  });
  appendActivity(root, id, { at, kind: "note", owner: "parent", note: `reopened from ${state.status}: ${reason}` });
  print(`Reopened ${id} (was ${state.status}) → todo — reason: ${reason}`);
  if (archived) print(`  archived report → ${archived}`);
  if (state.attempt >= 2) {
    print(`  note: ${state.attempt} attempts used — if ${id} keeps failing, split it into smaller tickets (ticket amend or ticket open) instead of retrying again`);
  }
  print(`Next: ticket brief ${id}`);
  return 0;
}

function maxCheckNumber(events: readonly TicketEvent[], id: string): number {
  let max = 0;
  const eat = (checkId: string): void => {
    const match = /^c(\d+)$/.exec(checkId);
    if (match) max = Math.max(max, Number(match[1]));
  };
  for (const event of events) {
    if (event.ticketId !== id) continue;
    if (event.type === "ticket.opened" || event.type === "ticket.amended") {
      for (const check of event.brief.doneWhen) eat(check.checkId);
    }
    if (event.type === "ticket.amended") {
      for (const removed of event.checksRemoved) eat(removed.split(" ")[0] ?? "");
    }
  }
  return max;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function cmdAmend(root: string, args: readonly string[]): number {
  const { flags, positional } = parseFlags(args, {
    title: "value",
    spec: "value",
    start: "multi",
    touches: "multi",
    commands: "multi",
    "blocked-by": "multi",
    "add-blocked-by": "multi",
    "remove-blocked-by": "multi",
    "add-done": "multi",
    "remove-done": "multi",
    "allow-missing-spec": "bool",
    reason: "value",
    reopen: "bool",
  });
  const id = normalizeTicketId(positional[0]);
  const reason = (flagString(flags, "reason") ?? "").trim();
  if (reason.length < 10) {
    throw usage('amend needs --reason "..." with at least 10 characters', `ticket amend ${id} --remove-done c2 --add-done "cmd: ..." --reason "c2 tested the wrong file" [--reopen]`);
  }
  const ws = loadWorkspace(root);
  const state = requireTicket(ws.states, id);
  if (state.status === "done") {
    throw new CliError(
      "ticket-done",
      `${id} is done (final) and cannot be amended`,
      5,
      `Open a new ticket instead: ticket open ... — a closed ticket is only reopened with: ticket reopen ${id} --force --reason "..."`,
    );
  }
  const old = state.brief;
  const titleFlag = flagString(flags, "title");
  const newTitle = titleFlag !== null ? validateTitle(titleFlag) : old.title;
  const specFlag = flagString(flags, "spec");
  const specValue = specFlag !== null ? specFlag.trim() : old.spec;
  if (specValue === "") throw usage("--spec cannot be empty");
  const warnings: Warning[] = [];
  let specPath = old.specPath;
  let specSha256 = old.specSha256;
  if (specFlag !== null) {
    const pin = resolveSpecPin(root, specValue, flagBool(flags, "allow-missing-spec"));
    specPath = pin.specPath;
    specSha256 = pin.specSha256;
    warnings.push(...pin.warnings);
  }
  const startFlag = flagList(flags, "start");
  let startHere = [...old.startHere];
  if (startFlag.length > 0) {
    startHere = splitStartHere(startFlag);
    if (startHere.length === 0) throw usage("--start needs at least one path");
  }
  const touchesFlag = flagList(flags, "touches").flatMap((value) => splitList(value));
  let touches = [...old.touches];
  if (touchesFlag.length > 0) {
    touches = touchesFlag.map(normalizeGlob).filter((item) => item !== "");
  } else if (startFlag.length > 0 && arraysEqual(old.touches, old.startHere.map(normalizeGlob))) {
    touches = startHere.map(normalizeGlob);
  }
  if (touches.length === 0) throw usage("--touches cannot be empty");

  const removeIds = flagList(flags, "remove-done")
    .flatMap((value) => splitList(value))
    .map((value) => value.trim())
    .filter((value) => value !== "");
  const removeSet = new Set<string>();
  for (const checkId of removeIds) {
    if (!old.doneWhen.some((check) => check.checkId === checkId)) {
      throw usage(
        `--remove-done ${checkId}: no such check on ${id} (current checks: ${old.doneWhen.map((check) => check.checkId).join(", ")})`,
        `ticket show ${id}`,
      );
    }
    removeSet.add(checkId);
  }
  const removedChecks = old.doneWhen.filter((check) => removeSet.has(check.checkId));
  const keptChecks = old.doneWhen.filter((check) => !removeSet.has(check.checkId));
  const addRaw = flagList(flags, "add-done");
  const { checks: addedChecks, warnings: addWarnings } = parseDoneSpecs(addRaw, maxCheckNumber(ws.events, id) + 1);
  warnings.push(...addWarnings);
  const newDone = [...keptChecks, ...addedChecks];
  if (newDone.length === 0) {
    throw usage(`amend would leave ${id} with no done-when checks`, `Add a replacement: --add-done "cmd: <command>"`);
  }

  let blockedBy = [...old.blockedBy];
  if (flagList(flags, "blocked-by").length > 0) blockedBy = normalizeBlockedBy(flagList(flags, "blocked-by"), id);
  for (const raw of flagList(flags, "add-blocked-by")) {
    for (const part of splitList(raw)) {
      const blocker = normalizeTicketId(part);
      if (blocker !== id && !blockedBy.includes(blocker)) blockedBy.push(blocker);
    }
  }
  for (const raw of flagList(flags, "remove-blocked-by")) {
    for (const part of splitList(raw)) {
      const blocker = normalizeTicketId(part);
      blockedBy = blockedBy.filter((item) => item !== blocker);
    }
  }
  for (const blocker of blockedBy) {
    if (!ws.states.has(blocker)) {
      throw usage(`blocked-by ${blocker} is not an open ticket`, `Open ${blocker} first, or drop it from the amend`);
    }
  }

  let commands = [...old.commands];
  const commandsFlag = flagList(flags, "commands").map((value) => value.trim()).filter((value) => value !== "");
  if (commandsFlag.length > 0) commands = commandsFlag;
  else if (arraysEqual(old.commands, deriveCommands(old.doneWhen))) commands = deriveCommands(newDone);

  const changedFields: string[] = [];
  if (newTitle !== old.title) changedFields.push("title");
  if (specValue !== old.spec || specSha256 !== old.specSha256) changedFields.push("spec");
  if (!arraysEqual(startHere, old.startHere)) changedFields.push("startHere");
  if (!arraysEqual(touches, old.touches)) changedFields.push("touches");
  if (!arraysEqual(commands, old.commands)) changedFields.push("commands");
  if (!arraysEqual(blockedBy, old.blockedBy)) changedFields.push("blockedBy");
  if (removedChecks.length > 0 || addedChecks.length > 0) changedFields.push("doneWhen");
  if (changedFields.length === 0) {
    print(`${id} already has this brief — no change`);
    return 0;
  }

  const activeStatus = state.status === "in-progress" || state.status === "reported" || state.status === "verified";
  const reopenFlag = flagBool(flags, "reopen");
  if (activeStatus && !reopenFlag) {
    throw guard(
      "reopen-required",
      `${id} is ${state.status}; amending its brief would invalidate the active attempt (attempt ${state.attempt})`,
      `Re-run with --reopen (archives the report, clears the lease and any verification): ticket amend ${id} <same flags> --reason "..." --reopen`,
    );
  }
  const effectiveReopen = reopenFlag && state.status !== "todo";
  const newBrief: TicketBrief = {
    schemaVersion: 1,
    id,
    title: newTitle,
    spec: specValue,
    specPath,
    specSha256,
    startHere,
    touches,
    commands,
    doneWhen: newDone,
    blockedBy,
    briefRevision: old.briefRevision + 1,
  };
  const newHash = briefHashOf(newBrief);
  const archived = effectiveReopen ? archiveReport(root, id, state.attempt) : null;
  if (effectiveReopen) removeLeaseDir(root, id);
  const formatCheck = (check: DoneWhenCheck): string => `${check.checkId} (${check.kind}): ${check.text}`;
  const at = nowIso();
  commitEvent(root, {
    type: "ticket.amended",
    eventId: sha256Hex(`amend|${id}|${newHash}|${reason}`),
    at,
    actor: PARENT,
    ticketId: id,
    brief: newBrief,
    prevBriefHash: state.briefHash,
    reason,
    checksAdded: addedChecks.map(formatCheck),
    checksRemoved: removedChecks.map(formatCheck),
    invalidatedAttempt: activeStatus ? state.attempt : null,
    prevStatus: state.status,
    reopen: effectiveReopen,
    archivedReportPath: archived,
  });
  appendActivity(root, id, { at, kind: "note", owner: "parent", note: `amended to brief rev ${newBrief.briefRevision}: ${reason}` });
  warnList(warnings);
  print(`Amended ${id} → brief revision ${newBrief.briefRevision} (hash ${newHash.slice(0, 12)}) — reason: ${reason}`);
  print(`  changed: ${changedFields.join(", ")}`);
  for (const check of removedChecks) print(`  - ${formatCheck(check)}`);
  for (const check of addedChecks) print(`  + ${formatCheck(check)}`);
  if (effectiveReopen) {
    print(`  reopened: was ${state.status} → todo (attempt ${state.attempt} invalidated${archived ? `; report archived → ${archived}` : ""}${state.verify ? `; verification ${state.verify.verifyId.slice(0, 12)} cleared` : ""})`);
  } else if (state.status === "blocked" || state.status === "rejected") {
    print(`  note: status is still "${state.status}" — run: ticket reopen ${id} --reason "..." to make it todo and brief a worker`);
  }
  const ws2 = loadWorkspace(root);
  const after = ws2.states.get(id) ?? state;
  print(`Next: ${liveNext(ws2, after)}`);
  return 0;
}

function cmdReap(root: string, args: readonly string[]): number {
  const { flags } = parseFlags(args, { "older-than": "value" });
  const olderThanFlag = flagString(flags, "older-than");
  let overrideSeconds: number | null = null;
  if (olderThanFlag !== null) {
    overrideSeconds = parseDurationSeconds(olderThanFlag);
    if (overrideSeconds === null || overrideSeconds <= 0) {
      throw usage(`invalid --older-than "${olderThanFlag}"`, `Use a duration like 30s, 30m, 2h`);
    }
  }
  const ws = loadWorkspace(root);
  const nowMs = nowDate().getTime();
  const threshold = overrideSeconds ?? ws.config.leaseTtlSeconds;
  let actions = 0;
  for (const state of [...ws.states.values()].sort((a, b) => naturalCompare(a.id, b.id))) {
    if (state.status !== "in-progress" || !state.lease) continue;
    const lease = state.lease;
    const dirMissing = !leaseDirExists(root, state.id);
    const age = ageSecondsSince(lease.heartbeatAt, nowMs);
    if (!dirMissing && age <= threshold) continue;
    const at = nowIso();
    commitEvent(root, {
      type: "lease.expired",
      eventId: randomUUID(),
      at,
      actor: PARENT,
      ticketId: state.id,
      attempt: lease.attempt,
      prevOwner: lease.owner,
    });
    removeLeaseDir(root, state.id);
    appendActivity(root, state.id, { at, kind: "note", owner: "parent", note: `lease expired for ${lease.owner}` });
    actions += 1;
    print(
      `reaped ${state.id}: lease of ${lease.owner} (attempt ${lease.attempt}) ${dirMissing ? "had no lease directory" : `expired after ${formatAge(age)}`} → todo (next claim is attempt ${lease.attempt + 1})`,
    );
  }
  // Orphan lease directories (no active in-progress lease in state). Skip very fresh ones: a claim may be mid-write.
  for (const leaseTicket of listLeaseTicketIds(root)) {
    const state = ws.states.get(leaseTicket);
    if (state && state.status === "in-progress" && state.lease) continue;
    const dir = leaseDirPath(root, leaseTicket);
    let dirAgeMs = 0;
    try {
      dirAgeMs = nowMs - statSync(dir).mtimeMs;
    } catch {
      dirAgeMs = Number.MAX_SAFE_INTEGER;
    }
    const owner = readLeaseOwner(root, leaseTicket);
    if (dirAgeMs < 5000 && !(owner && isLeaseDead(owner, threshold, nowMs))) continue;
    removeLeaseDir(root, leaseTicket);
    actions += 1;
    print(`reaped ${leaseTicket}: removed orphan lease directory${owner ? ` (was ${owner.owner})` : ""} — no active attempt`);
  }
  if (actions === 0) print("reap: nothing to do (no stale leases)");
  return 0;
}

// ---------------------------------------------------------------------------
// rebuild / doctor / logs / run
// ---------------------------------------------------------------------------

function cmdRebuild(root: string, args: readonly string[]): number {
  const { flags } = parseFlags(args, { check: "bool" });
  const check = flagBool(flags, "check");
  const result = rebuildWorkspace(root, { check });
  if (check) {
    const findings: string[] = [
      ...result.drift.map((path) => `drift: ${path} (differs from what progress/log.jsonl implies)`),
      ...result.extra.map((path) => `extra: ${path} (no ticket in progress/log.jsonl)`),
      ...(result.trailingPartial
        ? [`torn-log-tail: progress/log.jsonl line ${result.trailingPartial.line} has no trailing newline`]
        : []),
    ];
    if (findings.length === 0) {
      print("rebuild --check: derived views match progress/log.jsonl");
      return 0;
    }
    for (const finding of findings) print(finding);
    throw integrity("view-drift", `${findings.length} derived-file finding(s)`, "ticket rebuild   (rewrites every view from progress/log.jsonl)");
  }
  const after = loadWorkspace(root);
  print(
    `rebuilt views from progress/log.jsonl: ${after.states.size} ticket(s), ${after.events.length} event(s)` +
      `${result.trailingPartial ? ` — dropped torn trailing line ${result.trailingPartial.line} (re-run the interrupted command; events are idempotent)` : ""}`,
  );
  return 0;
}

interface Finding {
  readonly code: string;
  readonly ticketId: string | null;
  readonly message: string;
  readonly recovery: string;
}

function cmdDoctor(root: string, args: readonly string[]): number {
  const { flags } = parseFlags(args, { json: "bool" });
  const asJson = flagBool(flags, "json");
  let ws: LoadedWorkspace;
  try {
    ws = loadWorkspace(root);
  } catch (error) {
    if (error instanceof CliError && error.code === "corrupt-log") {
      const finding: Finding = {
        code: "corrupt-log",
        ticketId: null,
        message: error.message,
        recovery: error.recovery ?? "Restore progress/log.jsonl from backup",
      };
      if (asJson) {
        print(JSON.stringify({ ok: false, findings: [finding] }, null, 2));
      } else {
        print(`corrupt-log: ${finding.message}`);
        print(`  Run: ${finding.recovery}`);
        print("doctor: 1 finding — exit 5");
      }
      return 5;
    }
    throw error;
  }
  const findings: Finding[] = [];
  const add = (code: string, ticketId: string | null, message: string, recovery: string): void => {
    findings.push({ code, ticketId, message, recovery });
  };
  const nowMs = nowDate().getTime();
  const ttl = ws.config.leaseTtlSeconds;
  const states = [...ws.states.values()].sort((a, b) => naturalCompare(a.id, b.id));

  // 8. Log structure: duplicate eventIds, non-monotonic seq.
  const seenEvents = new Set<string>();
  let prevSeq = 0;
  for (const event of ws.events) {
    if (seenEvents.has(event.eventId)) {
      add(
        "duplicate-event-id",
        event.ticketId,
        `progress/log.jsonl repeats eventId ${event.eventId.slice(0, 12)} (seq ${event.seq})`,
        "ticket rebuild   (the reducer ignores duplicates; investigate how the log was edited)",
      );
    }
    seenEvents.add(event.eventId);
    if (event.seq <= prevSeq) {
      add(
        "seq-nonmonotonic",
        event.ticketId,
        `progress/log.jsonl seq ${event.seq} does not increase (previous ${prevSeq})`,
        "Restore progress/log.jsonl from backup; never hand-edit the log",
      );
    }
    prevSeq = Math.max(prevSeq, event.seq);
  }

  // 1 + 8. Derived view drift and torn trailing line.
  const views = checkViews(root, ws.states, ws.events, ws.trailingPartial);
  for (const path of views.drift) {
    add("view-drift", null, `${path} differs from what progress/log.jsonl implies (hand-edited or stale)`, "ticket rebuild");
  }
  for (const path of views.extra) {
    add("extra-view", null, `${path} has no ticket in progress/log.jsonl`, "ticket rebuild   (removes the stray derived file)");
  }
  if (ws.trailingPartial) {
    add(
      "torn-log-tail",
      null,
      `progress/log.jsonl has a torn trailing line (line ${ws.trailingPartial.line}, no newline) — an interrupted write`,
      "ticket rebuild   (drops the torn tail; then re-run the interrupted command — events are idempotent)",
    );
  }

  // 2. Stale tickets.
  const staleMs = ws.config.staleTicketHours * 3600 * 1000;
  for (const state of states) {
    const idleMs = nowMs - Date.parse(state.updatedAt);
    if (Number.isNaN(idleMs) || idleMs <= staleMs) continue;
    const idle = formatAge(Math.floor(idleMs / 1000));
    if (state.status === "todo") {
      add("stale-todo", state.id, `${state.id} has been todo for ${idle} without being dispatched`, `ticket brief ${state.id}   (or leave it queued if it is intentionally later)`);
    } else if (state.status === "reported" || state.status === "verified") {
      add("stale-reported", state.id, `${state.id} has been ${state.status} for ${idle} without action`, `Next: ${liveNext(ws, state)}`);
    }
  }

  // 3. Leases.
  for (const state of states) {
    const dirExists = leaseDirExists(root, state.id);
    const dirOwner = dirExists ? readLeaseOwner(root, state.id) : null;
    if (state.status === "in-progress") {
      if (!state.lease) {
        add("lease-missing", state.id, `${state.id} is in-progress but the log records no lease`, `ticket reap, then ticket brief ${state.id}`);
        continue;
      }
      if (!dirExists || !dirOwner) {
        add(
          "lease-missing",
          state.id,
          `${state.id} is in-progress (owner ${state.lease.owner}) but its lease directory ${dirExists ? "has no readable owner.json" : "is missing"}`,
          `ticket reap   (returns ${state.id} to todo; next claim is attempt ${state.attempt + 1})`,
        );
      } else if (isLeaseDead(dirOwner, ttl, nowMs) || isLeaseDead(state.lease, ttl, nowMs)) {
        const age = formatAge(ageSecondsSince(state.lease.heartbeatAt, nowMs));
        add(
          "lease-dead",
          state.id,
          `${state.id} lease of ${state.lease.owner} is stale (last heartbeat ${age} ago; TTL ${formatAge(ttl)})`,
          `ticket reap   (or: ticket claim ${state.id} --by <owner> --steal --reason "stale lease")`,
        );
      }
    } else if (state.lease && (state.status === "reported" || state.status === "verified")) {
      // A reported/verified ticket keeps its worker's lease so a revision by the same owner is accepted.
      if (!dirExists || !dirOwner) {
        add(
          "lease-missing",
          state.id,
          `${state.id} is ${state.status} but its lease directory ${dirExists ? "has no readable owner.json" : "is missing"} — a revision by the same worker would be refused`,
          `Next: ${liveNext(ws, state)}   (or reopen to send a fresh worker)`,
        );
      }
    } else if (dirExists) {
      add(
        "lease-orphan",
        state.id,
        `lease directory progress/leases/${state.id}.lock exists but ${state.id} is ${state.status} with no active lease`,
        "ticket reap   (removes orphan lease directories)",
      );
    }
  }
  for (const leaseTicket of listLeaseTicketIds(root)) {
    if (!ws.states.has(leaseTicket)) {
      add("lease-orphan", leaseTicket, `lease directory progress/leases/${leaseTicket}.lock exists for unknown ticket ${leaseTicket}`, "ticket reap");
    }
  }

  // 4. Report file on disk vs last ingested revision.
  for (const state of states) {
    if (!state.report) continue;
    const report = state.report;
    const reportAbs = reportFilePath(root, state.id);
    if (!existsSync(reportAbs)) {
      add(
        "report-file-missing",
        state.id,
        `comp-tickets/${state.id}.md is missing but report a${report.attempt}-r${report.revision} was ingested`,
        `Restore it: copy ${report.snapshotPath} to comp-tickets/${state.id}.md`,
      );
      continue;
    }
    const sha = sha256File(reportAbs);
    if (sha !== report.reportSha) {
      const recovery =
        state.status === "reported" || state.status === "verified"
          ? `Re-ingest the revision: ticket report ${state.id}   (then verify again) — or restore ${report.snapshotPath}`
          : state.status === "done"
            ? `Restore the ingested snapshot ${report.snapshotPath} to comp-tickets/${state.id}.md, or: ticket reopen ${state.id} --force --reason "..."`
            : `ticket reopen ${state.id} --reason "..."   (archives the edited file; the ingested snapshot ${report.snapshotPath} stays canonical)`;
      add(
        "report-edited-after-ingest",
        state.id,
        `comp-tickets/${state.id}.md (sha ${sha.slice(0, 12)}) differs from the ingested report a${report.attempt}-r${report.revision} (sha ${report.reportSha.slice(0, 12)})`,
        recovery,
      );
    }
  }

  // 5. Orphan report files (top-level comp-tickets/<ID>.md).
  const compDir = join(root, "comp-tickets");
  if (existsSync(compDir)) {
    for (const name of readdirSync(compDir)) {
      const match = /^([A-Za-z][A-Za-z0-9]*-\d+)\.md$/.exec(name);
      if (!match) continue;
      const tid = normalizeTicketId(match[1]);
      const state = ws.states.get(tid);
      if (!state) {
        add(
          "orphan-report",
          tid,
          `comp-tickets/${name} exists but ticket ${tid} is not open`,
          `Open the ticket from it (ticket open ${tid} --title "..." --spec "..." --start <paths> --done "cmd: ...") or move the file to comp-tickets/orphans/`,
        );
        continue;
      }
      if (state.report === null && (state.status === "todo" || state.status === "blocked" || state.status === "rejected")) {
        add(
          "orphan-report",
          tid,
          `comp-tickets/${name} exists but no report is ingested for ${tid} (${state.status})`,
          state.status === "todo"
            ? `ticket brief ${tid} and let the worker claim + report — or move the file to comp-tickets/orphans/`
            : `ticket reopen ${tid} --reason "..." then ticket brief ${tid} (the file is archived on reopen)`,
        );
      }
    }
  }

  // 6. Ingested snapshot tampering.
  const checkedSnapshots = new Set<string>();
  for (const event of ws.events) {
    if (event.type !== "report.ingested" && event.type !== "report.revised") continue;
    if (checkedSnapshots.has(event.snapshotPath)) continue;
    checkedSnapshots.add(event.snapshotPath);
    const abs = join(root, event.snapshotPath);
    const ok = existsSync(abs) && sha256File(abs) === event.reportSha;
    if (!ok) {
      add(
        "snapshot-tampered",
        event.ticketId,
        `ingested snapshot ${event.snapshotPath} is ${existsSync(abs) ? "modified" : "missing"} (expected sha ${event.reportSha.slice(0, 12)})`,
        `Restore comp-tickets/ingested/ from backup or comp-tickets/archive/, or open a new ticket; never hand-edit snapshots`,
      );
    }
  }

  // 7. Overlap between in-progress tickets (one ticket at a time expected).
  const running = states.filter((state) => state.status === "in-progress");
  for (let i = 0; i < running.length; i += 1) {
    for (let j = i + 1; j < running.length; j += 1) {
      const left = running[i];
      const right = running[j];
      if (!left || !right) continue;
      if (touchesOverlap(left.brief.touches, right.brief.touches)) {
        add(
          "overlap",
          left.id,
          `${left.id} and ${right.id} are both in-progress with overlapping touches — trance expects one ticket in flight at a time`,
          `Finish ${left.id} (or ticket reap a dead lease); the claim guard should have refused the second worker`,
        );
      }
    }
  }

  // 9. Done tickets must have a matching verify.passed event.
  const passedVerifyIds = new Set<string>();
  for (const event of ws.events) {
    if (event.type === "verify.passed") passedVerifyIds.add(event.verify.verifyId);
  }
  for (const state of states) {
    if (state.status !== "done") continue;
    if (!state.verify || !passedVerifyIds.has(state.verify.verifyId)) {
      add(
        "done-without-verify",
        state.id,
        `${state.id} is done but has no matching verify.passed event in progress/log.jsonl`,
        `Restore progress/log.jsonl from backup — or reopen and redo: ticket reopen ${state.id} --force --reason "missing verification"`,
      );
    }
  }

  if (asJson) {
    print(JSON.stringify({ ok: findings.length === 0, tickets: ws.states.size, events: ws.events.length, findings }, null, 2));
    return findings.length === 0 ? 0 : 5;
  }
  if (findings.length === 0) {
    print(`doctor: clean — ${ws.states.size} ticket(s), ${ws.events.length} event(s)`);
    return 0;
  }
  for (const finding of findings) {
    print(`${finding.code}${finding.ticketId ? ` [${finding.ticketId}]` : ""}: ${finding.message}`);
    print(`  Run: ${finding.recovery}`);
  }
  print(`doctor: ${findings.length} finding(s) — exit 5`);
  return 5;
}

function cmdLogs(root: string, args: readonly string[]): number {
  const { flags, positional } = parseFlags(args, { verify: "bool", tail: "value" });
  const id = normalizeTicketId(positional[0]);
  const ws = loadWorkspace(root);
  requireTicket(ws.states, id);
  const tailFlag = flagString(flags, "tail");
  let tailCount = 20;
  if (tailFlag !== null) {
    const parsed = Number(tailFlag);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 2000) {
      throw usage(`invalid --tail "${tailFlag}"`, "Use a whole number between 0 and 2000");
    }
    tailCount = parsed;
  }
  const show = (relPath: string, label: string): void => {
    const abs = join(root, relPath);
    if (!existsSync(abs)) {
      print(`${relPath}: no ${label} yet`);
      return;
    }
    const text = readFileSync(abs, "utf8");
    const lines = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
    print(`${relPath} (${lines.length} line(s), ${text.length} chars)${tailCount > 0 ? ` — last ${Math.min(tailCount, lines.length)}:` : ""}`);
    if (tailCount === 0) return;
    for (const line of lines.slice(-tailCount)) print(maskSecrets(line));
  };
  if (flagBool(flags, "verify")) {
    show(`comp-tickets/logs/${id}.verify.log`, "verify log");
    return 0;
  }
  show(`comp-tickets/logs/${id}.log`, "run log");
  const lastFailure = readLastFailure(root, id);
  if (lastFailure) {
    print(`last failing command: $ ${lastFailure.command} → exit ${lastFailure.exitCode} (${lastFailure.at}) — details in comp-tickets/logs/${id}.last-failure.json`);
  }
  if (existsSync(join(root, `comp-tickets/logs/${id}.verify.log`))) {
    print(`verify log: comp-tickets/logs/${id}.verify.log   (ticket logs ${id} --verify)`);
  }
  return 0;
}

/** A single token is treated as a ready-made command line; several tokens are joined, quoting tokens with spaces. */
function joinCommandTokens(tokens: readonly string[]): string {
  if (tokens.length === 1) return (tokens[0] ?? "").trim();
  return tokens
    .map((token) => (/[\s"'&|<>^()]/.test(token) ? `"${token.replace(/"/g, '\\"')}"` : token))
    .join(" ")
    .trim();
}

async function cmdRun(root: string, argv: readonly string[]): Promise<number> {
  const sep = argv.indexOf("--");
  const head = sep >= 0 ? argv.slice(0, sep) : argv;
  const tail = sep >= 0 ? argv.slice(sep + 1) : [];
  const { flags, positional } = parseFlags(head, { by: "value", timeout: "value", slice: "value" });
  const id = normalizeTicketId(positional[0]);
  let command = sep >= 0 ? joinCommandTokens(tail) : joinCommandTokens(positional.slice(1));
  if (command === "") {
    throw usage(`run needs a command after --`, `ticket run ${id} -- pnpm test`);
  }
  const timeoutFlag = flagString(flags, "timeout");
  let timeoutSeconds: number | null = null;
  if (timeoutFlag !== null) {
    timeoutSeconds = parseDurationSeconds(timeoutFlag);
    if (timeoutSeconds === null || timeoutSeconds <= 0) {
      throw usage(`invalid --timeout "${timeoutFlag}"`, "Use a duration like 30s, 10m, 1h");
    }
  }
  const ws = loadWorkspace(root);
  const state = requireTicket(ws.states, id);
  const sliceId = sliceFlag(ws, flags);
  const by = flagString(flags, "by");
  const started = Date.now();
  const inputHash = hashOfRecord(workerDelta(snapshotWorkspace(root, state.lease), state.lease).deltaHashes);
  const code = await runAndLog({ workspace: ws, state, command, by, timeoutSeconds });
  appendActivity(root, id, {
    at: nowIso(),
    kind: "run",
    owner: state.lease?.owner ?? by,
    command,
    exitCode: code,
    durationMs: Date.now() - started,
    attempt: state.attempt,
    inputHash,
    ...(sliceId !== null ? { sliceId } : {}),
  });
  return code;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function extractRoot(argv: readonly string[]): { root: string; rest: string[] } {
  let rootFlag: string | null = null;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--") {
      rest.push(...argv.slice(i));
      break;
    }
    if (arg === "--root") {
      const value = argv[i + 1];
      if (value === undefined) throw usage("--root needs a directory", "ticket --root /path/to/project list");
      rootFlag = value;
      i += 1;
      continue;
    }
    if (arg.startsWith("--root=")) {
      rootFlag = arg.slice("--root=".length);
      continue;
    }
    rest.push(arg);
  }
  const envRoot = process.env.TRANCE_ROOT?.trim();
  const chosen = rootFlag ?? (envRoot && envRoot !== "" ? envRoot : findProjectRoot(process.cwd()));
  return { root: resolve(chosen), rest };
}

async function main(rawArgv: readonly string[]): Promise<number> {
  const { root, rest } = extractRoot(rawArgv);
  const argv = [...rest];
  if (argv.length === 0) {
    print(HELP);
    return 0;
  }
  if (argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    print(HELP);
    return 0;
  }
  if (argv[0] === "--version" || argv[0] === "version") {
    print(VERSION);
    return 0;
  }
  // Tolerate the "ticket ticket <cmd>" / "trance ticket <cmd>" spellings.
  while (argv.length > 1 && (argv[0] === "ticket" || argv[0] === "trance")) argv.shift();
  const command = argv[0] ?? "";
  const args = argv.slice(1);
  if (args.includes("--help") || args.includes("-h")) {
    print(HELP);
    return 0;
  }
  switch (command) {
    case "open":
      return cmdOpen(root, args);
    case "list":
      return cmdList(root, args);
    case "show":
      return cmdShow(root, args);
    case "next": {
      parseFlags(args, {});
      return cmdNext(root);
    }
    case "brief":
      return cmdBrief(root, args);
    case "worker-brief":
      return cmdBrief(root, [...args, "--for-worker"]);
    case "dispatch":
      return cmdDispatch(root, args);
    case "claim":
      return cmdClaim(root, args);
    case "heartbeat":
      return cmdHeartbeat(root, args);
    case "validate":
      return cmdValidate(root, args);
    case "report":
      return cmdReport(root, args);
    case "verify":
      return cmdVerify(root, args);
    case "close":
      return cmdClose(root, args);
    case "reject":
      return cmdReject(root, args);
    case "reopen":
      return cmdReopen(root, args);
    case "amend":
      return cmdAmend(root, args);
    case "reap":
      return cmdReap(root, args);
    case "rebuild":
      return cmdRebuild(root, args);
    case "doctor":
      return cmdDoctor(root, args);
    case "logs":
      return cmdLogs(root, args);
    case "run":
      return await cmdRun(root, args);
    default:
      throw usage(`unknown command "${command}"`, "ticket --help");
  }
}

async function entry(): Promise<void> {
  try {
    const code = await main(process.argv.slice(2));
    process.exitCode = code;
  } catch (error) {
    if (error instanceof CliError) {
      console.error(`error[${error.code}]: ${error.message}`);
      if (error.recovery) console.error(`Run: ${error.recovery}`);
      process.exitCode = error.exitCode;
      return;
    }
    const detail = error instanceof Error ? (process.env.TRANCE_DEBUG ? error.stack ?? error.message : error.message) : String(error);
    console.error(`error[internal]: ${detail}`);
    console.error("Run: re-run with TRANCE_DEBUG=1 to see the stack; state lives in progress/log.jsonl and is not lost");
    process.exitCode = 1;
  }
}

void entry();
