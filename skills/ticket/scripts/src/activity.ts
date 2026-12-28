import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { LoadedWorkspace } from "./store.ts";
import { ensureDir, nowDate, nowIso } from "./util.ts";
import { formatAge } from "./lease.ts";

export interface ActivityEntry {
  readonly at: string;
  readonly kind: "claim" | "run" | "heartbeat" | "report" | "note";
  readonly owner: string | null;
  readonly note?: string;
  readonly command?: string;
  readonly exitCode?: number;
  readonly durationMs?: number;
  readonly attempt?: number;
  /** Hash of the worker-delta inputs when this run started (verify cache key). */
  readonly inputHash?: string;
  /** BETA parallel lanes: slice id tagging runs/heartbeats under the single lease owner. Telemetry only — never ticket state. */
  readonly sliceId?: string;
}

export function activityPath(root: string, ticketId: string): string {
  return join(root, ".trance", "activity", `${ticketId}.jsonl`);
}

export function appendActivity(root: string, ticketId: string, entry: ActivityEntry): void {
  const path = activityPath(root, ticketId);
  ensureDir(join(root, ".trance", "activity"));
  appendFileSync(path, `${JSON.stringify(entry)}\n`, "utf8");
}

export function readActivity(root: string, ticketId: string): ActivityEntry[] {
  const path = activityPath(root, ticketId);
  if (!existsSync(path)) return [];
  const out: ActivityEntry[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const parsed = JSON.parse(line) as ActivityEntry;
      if (typeof parsed.kind === "string" && typeof parsed.at === "string") out.push(parsed);
    } catch {
      // Activity telemetry is best-effort; a torn line never blocks anything.
    }
  }
  return out;
}

export function describeActivity(entry: ActivityEntry, nowMs: number): string {
  const parsed = Date.parse(entry.at);
  const age = Number.isNaN(parsed) ? 0 : Math.max(0, Math.floor((nowMs - parsed) / 1000));
  const ago = `${formatAge(age)} ago`;
  const slice = entry.sliceId ? ` [slice ${entry.sliceId}]` : "";
  switch (entry.kind) {
    case "run": {
      const secs = entry.durationMs !== undefined ? ` (${(entry.durationMs / 1000).toFixed(1)}s)` : "";
      return `run $ ${entry.command ?? "?"} → exit ${entry.exitCode ?? "?"}${secs}${slice} — ${ago}`;
    }
    case "heartbeat":
      return entry.note ? `note: ${entry.note}${slice} — ${ago}` : `heartbeat${slice} — ${ago}`;
    case "note":
      return `note: ${entry.note ?? ""} — ${ago}`;
    case "claim":
      return `claimed by ${entry.owner ?? "?"} — ${ago}`;
    case "report":
      return `report: ${entry.note ?? "ingested"} — ${ago}`;
    default: {
      const exhaustive: never = entry.kind;
      return exhaustive;
    }
  }
}

/** BETA: per-slice run counts/failures, keyed by sliceId (slice-tagged runs only). */
export function sliceStats(entries: readonly ActivityEntry[]): ReadonlyMap<string, { commands: number; failures: number }> {
  const out = new Map<string, { commands: number; failures: number }>();
  for (const entry of entries) {
    if (entry.kind !== "run" || !entry.sliceId) continue;
    const stats = out.get(entry.sliceId) ?? { commands: 0, failures: 0 };
    stats.commands += 1;
    if (entry.exitCode !== 0) stats.failures += 1;
    out.set(entry.sliceId, stats);
  }
  return out;
}

export function runStats(entries: readonly ActivityEntry[]): { commands: number; failures: number } {
  let commands = 0;
  let failures = 0;
  for (const entry of entries) {
    if (entry.kind !== "run") continue;
    commands += 1;
    if (entry.exitCode !== 0) failures += 1;
  }
  return { commands, failures };
}

function normalizeCommand(command: string): string {
  return command.replace(/["'`]/g, "").replace(/\s+/g, " ").trim();
}

/** Last successful run of the same command on the same attempt whose input hash still matches. */
export function findCachedRun(
  entries: readonly ActivityEntry[],
  command: string,
  inputHash: string,
  attempt: number,
): ActivityEntry | null {
  const wanted = normalizeCommand(command);
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (!entry || entry.kind !== "run" || entry.exitCode !== 0) continue;
    if (entry.inputHash === undefined || entry.inputHash !== inputHash) continue;
    if (entry.attempt !== undefined && entry.attempt !== attempt) continue;
    if (normalizeCommand(entry.command ?? "") !== wanted) continue;
    return entry;
  }
  return null;
}

export function trackingLines(ws: LoadedWorkspace, ticketId: string): string[] {
  const entries = readActivity(ws.root, ticketId);
  const nowMs = nowDate().getTime();
  const stats = runStats(entries);
  const lines: string[] = [];
  const last = entries.length > 0 ? entries[entries.length - 1] ?? null : null;
  if (last) {
    lines.push(`Last activity: ${describeActivity(last, nowMs)}   (${stats.commands} command(s), ${stats.failures} failed)`);
  } else {
    lines.push("Last activity: none recorded yet");
  }
  const slices = sliceStats(entries);
  if (slices.size > 0) {
    const parts = [...slices.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([id, stats]) => `${id} (${stats.commands} run(s), ${stats.failures} failed)`);
    lines.push(`Slices (beta): ${parts.join(", ")}`);
  }
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const failed = entries[i];
    if (failed && failed.kind === "run" && failed.exitCode !== 0) {
      lines.push(`Last failed: run $ ${failed.command ?? "?"} → exit ${failed.exitCode} — ${describeActivity(failed, nowMs).split("— ").pop() ?? ""} (see comp-tickets/logs/${ticketId}.log)`);
      break;
    }
  }
  return lines;
}
