import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { guard, integrity } from "./errors.ts";
import { foldEvents } from "./reduce.ts";
import { deriveViews } from "./render.ts";
import {
  DEFAULT_CONFIG,
  type NewTicketEvent,
  type TicketEvent,
  type TicketState,
  type TranceConfig,
} from "./types.ts";
import {
  ensureDir,
  nowDate,
  readTextIfExists,
  sleepSync,
  writeAtomic,
} from "./util.ts";

export interface Workspace {
  readonly root: string;
  readonly progressDir: string;
  readonly compDir: string;
  readonly tranceDir: string;
  readonly config: TranceConfig;
}

export interface LogRead {
  readonly events: TicketEvent[];
  readonly trailingPartial: { readonly line: number; readonly text: string } | null;
}

export interface LoadedWorkspace extends Workspace {
  readonly events: readonly TicketEvent[];
  readonly states: ReadonlyMap<string, TicketState>;
  readonly trailingPartial: { readonly line: number; readonly text: string } | null;
}

export function loadConfig(root: string): TranceConfig {
  const configPath = join(root, ".trance", "config.json");
  const raw = readTextIfExists(configPath);
  if (!raw) return DEFAULT_CONFIG;
  try {
    const parsed = JSON.parse(raw) as Partial<TranceConfig>;
    return { ...DEFAULT_CONFIG, ...parsed, schemaVersion: 1 };
  } catch (error) {
    throw integrity("bad-config", `cannot parse .trance/config.json: ${(error as Error).message}`, "Fix or delete .trance/config.json (defaults will be recreated).");
  }
}

export function workspaceAt(root: string, config: TranceConfig = loadConfig(root)): Workspace {
  return {
    root,
    progressDir: join(root, "progress"),
    compDir: join(root, "comp-tickets"),
    tranceDir: join(root, ".trance"),
    config,
  };
}

export function ensureWorkspace(root: string): Workspace {
  const configPath = join(root, ".trance", "config.json");
  ensureDir(join(root, ".trance"));
  ensureDir(join(root, ".trance", "activity"));
  ensureDir(join(root, "progress"));
  ensureDir(join(root, "progress", "leases"));
  ensureDir(join(root, "progress", "ingested"));
  ensureDir(join(root, "comp-tickets"));
  ensureDir(join(root, "comp-tickets", "logs"));
  ensureDir(join(root, "comp-tickets", "ingested"));
  ensureDir(join(root, "comp-tickets", "archive"));
  ensureDir(join(root, "comp-tickets", "orphans"));
  if (!existsSync(configPath)) {
    writeAtomic(configPath, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);
  }
  return workspaceAt(root, loadConfig(root));
}

function isEventShape(value: unknown): value is TicketEvent {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.type === "string" &&
    typeof record.eventId === "string" &&
    typeof record.ticketId === "string" &&
    typeof record.at === "string" &&
    typeof record.seq === "number"
  );
}

export function readLog(root: string): LogRead {
  const logPath = join(root, "progress", "log.jsonl");
  if (!existsSync(logPath)) return { events: [], trailingPartial: null };
  const raw = readFileSync(logPath, "utf8");
  if (raw === "") return { events: [], trailingPartial: null };
  const lines = raw.split("\n");
  let trailingPartial: { line: number; text: string } | null = null;
  if (lines[lines.length - 1] !== "") {
    const text = lines[lines.length - 1] ?? "";
    trailingPartial = { line: lines.length, text };
    lines.pop();
  } else {
    lines.pop();
  }
  const events: TicketEvent[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (line.trim() === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw integrity("corrupt-log", `progress/log.jsonl line ${i + 1} is not valid JSON`, "Restore the log from backup; events before this line are still valid.");
    }
    if (!isEventShape(parsed)) {
      throw integrity("corrupt-log", `progress/log.jsonl line ${i + 1} is not a ticket event`, "Restore the log from backup; events before this line are still valid.");
    }
    events.push(parsed);
  }
  return { events, trailingPartial };
}

function foldOrThrow(events: readonly TicketEvent[]): Map<string, TicketState> {
  try {
    return foldEvents(events);
  } catch (error) {
    throw integrity("corrupt-log", (error as Error).message, "Inspect progress/log.jsonl around the failing event; restore from backup if needed.");
  }
}

export function loadWorkspace(root: string): LoadedWorkspace {
  const ws = workspaceAt(root);
  const { events, trailingPartial } = readLog(root);
  const states = foldOrThrow(events);
  return { ...ws, events, states, trailingPartial };
}

function viewHintOptions(): { nowMs: number; leaseTtlSeconds: number } {
  // Persisted views must be deterministic: no wall-clock-dependent hints.
  return { nowMs: 0, leaseTtlSeconds: DEFAULT_CONFIG.leaseTtlSeconds };
}

export function computeViews(
  root: string,
  states: ReadonlyMap<string, TicketState>,
  events: readonly TicketEvent[],
): Map<string, string> {
  const config = loadConfig(root);
  const views = deriveViews(states, events, {
    ...viewHintOptions(),
    leaseTtlSeconds: config.leaseTtlSeconds,
  });
  return views;
}

export function writeAllViews(
  root: string,
  states: ReadonlyMap<string, TicketState>,
  events: readonly TicketEvent[],
): void {
  const views = computeViews(root, states, events);
  for (const [relativePath, content] of views) {
    writeAtomic(join(root, relativePath), content);
  }
  if (process.env.TRANCE_CRASH_AT === "after-views") {
    process.exit(99);
  }
}

export interface LockHandle {
  readonly release: () => void;
}

interface LockMetadata {
  readonly pid: number;
  readonly host: string;
  readonly at: string;
}

/**
 * A lock is abandoned when it is older than the stale timeout, or when its recorded owner is a
 * dead process on this machine (a crashed CLI exits without releasing the lock).
 */
function lockIsAbandoned(lockDir: string, nowMs: number, staleSeconds: number): boolean {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(lockDir).mtimeMs;
  } catch {
    return false; // already removed — the caller retries
  }
  if (nowMs - mtimeMs > staleSeconds * 1000) return true;
  const raw = readTextIfExists(join(lockDir, "owner.json"));
  if (!raw) return false; // owner file not written yet; the stale timeout is the backstop
  try {
    const owner = JSON.parse(raw) as Partial<LockMetadata>;
    if (typeof owner.pid !== "number" || owner.host !== hostname() || owner.pid === process.pid) return false;
    try {
      process.kill(owner.pid, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "EPERM";
    }
  } catch {
    return false;
  }
}

/** Move an abandoned lock out of the way before deleting it so two waiters cannot both win. */
function breakLock(lockDir: string): void {
  const graveyard = `${lockDir}.stale-${process.pid}-${randomBytes(4).toString("hex")}`;
  try {
    renameSync(lockDir, graveyard);
  } catch {
    return; // another process cleared or replaced it first
  }
  try {
    rmSync(graveyard, { recursive: true, force: true });
  } catch {
    // Best effort; the graveyard directory is ignored by trance.
  }
}

export function acquireLock(root: string): LockHandle {
  const config = loadConfig(root);
  const lockDir = join(root, "progress", ".lock");
  ensureDir(join(root, "progress"));
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let created = false;
    try {
      mkdirSync(lockDir);
      created = true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw error;
      if (lockIsAbandoned(lockDir, nowDate().getTime(), config.lockStaleSeconds)) {
        breakLock(lockDir);
        continue;
      }
      sleepSync(40 * (attempt + 1));
    }
    if (!created) continue;
    const owner: LockMetadata = { pid: process.pid, host: hostname(), at: new Date().toISOString() };
    writeAtomic(join(lockDir, "owner.json"), `${JSON.stringify(owner)}\n`);
    return {
      release: () => {
        try {
          rmSync(lockDir, { recursive: true, force: true });
        } catch {
          // A leftover lock is cleared by the stale-lock timeout.
        }
      },
    };
  }
  throw guard(
    "workspace-locked",
    "progress/.lock is held by another trance process",
    "Wait a moment and retry; a dead lock is cleared automatically after 10s.",
  );
}

export interface CommitResult {
  readonly appended: boolean;
  readonly event: TicketEvent | null;
  readonly events: TicketEvent[];
  readonly states: Map<string, TicketState>;
}

export function commitEvent(root: string, newEvent: NewTicketEvent): CommitResult {
  ensureWorkspace(root);
  const lock = acquireLock(root);
  try {
    const logPath = join(root, "progress", "log.jsonl");
    let { events } = readLog(root);
    // Repair a torn tail left by a crash before appending a new line.
    const raw = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
    if (raw !== "" && !raw.endsWith("\n")) {
      const repaired = `${raw.slice(0, raw.lastIndexOf("\n") + 1)}`;
      writeAtomic(logPath, repaired);
      events = readLog(root).events;
    }
    const existing = events.find((event) => event.eventId === newEvent.eventId) ?? null;
    if (existing) {
      return { appended: false, event: existing, events, states: foldOrThrow(events) };
    }
    const seq = events.reduce((max, event) => Math.max(max, event.seq), 0) + 1;
    const fullEvent = { ...newEvent, seq } as TicketEvent;
    const nextEvents = [...events, fullEvent];
    const states = foldOrThrow(nextEvents);
    const fd = openSync(logPath, "a");
    try {
      writeSync(fd, `${JSON.stringify(fullEvent)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (process.env.TRANCE_CRASH_AT === "after-log") {
      process.exit(99);
    }
    writeAllViews(root, states, nextEvents);
    return { appended: true, event: fullEvent, events: nextEvents, states };
  } finally {
    lock.release();
  }
}

export interface DriftReport {
  readonly drift: readonly string[];
  readonly extra: readonly string[];
  readonly trailingPartial: { readonly line: number; readonly text: string } | null;
}

function extraTicketFiles(root: string, states: ReadonlyMap<string, TicketState>): string[] {
  const progressDir = join(root, "progress");
  if (!existsSync(progressDir)) return [];
  const extra: string[] = [];
  for (const name of readdirSync(progressDir)) {
    if (!/^[A-Za-z][A-Za-z0-9]*-\d+\.md$/.test(name)) continue;
    const id = name.slice(0, -".md".length);
    if (!states.has(id)) extra.push(`progress/${name}`);
  }
  return extra.sort();
}

export function checkViews(
  root: string,
  states: ReadonlyMap<string, TicketState>,
  events: readonly TicketEvent[],
  trailingPartial: LogRead["trailingPartial"],
): DriftReport {
  const views = computeViews(root, states, events);
  const drift: string[] = [];
  for (const [relativePath, expected] of views) {
    const actual = readTextIfExists(join(root, relativePath));
    if (actual !== expected) drift.push(relativePath);
  }
  return { drift, extra: extraTicketFiles(root, states), trailingPartial };
}

export function rebuildWorkspace(root: string, options: { check: boolean }): DriftReport {
  const ws = ensureWorkspace(root);
  const { events, trailingPartial } = readLog(root);
  const states = foldOrThrow(events);
  const views = computeViews(root, states, events);
  const drift: string[] = [];
  for (const [relativePath, expected] of views) {
    const actual = readTextIfExists(join(root, relativePath));
    if (actual !== expected) drift.push(relativePath);
  }
  const extra = extraTicketFiles(root, states);
  if (options.check) {
    return { drift, extra, trailingPartial };
  }
  if (trailingPartial) {
    const logPath = join(ws.progressDir, "log.jsonl");
    const raw = readFileSync(logPath, "utf8");
    writeAtomic(logPath, raw.slice(0, raw.lastIndexOf("\n") + 1));
  }
  for (const relativePath of extra) {
    rmSync(join(root, relativePath), { force: true });
  }
  for (const [relativePath, content] of views) {
    writeAtomic(join(root, relativePath), content);
  }
  return { drift, extra, trailingPartial };
}

export function requireTicket(
  states: ReadonlyMap<string, TicketState>,
  id: string,
): TicketState {
  const state = states.get(id);
  if (!state) {
    throw guard(
      "unknown-ticket",
      `no progress/${id}.md — ticket ${id} is not open`,
      `trance ticket open ${id} --title "..." --spec "docs/PRD.md — section ..." --start <paths> --done "cmd: <command>"`,
    );
  }
  return state;
}
