import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { CliError } from "./errors.ts";
import type { Lease } from "./types.ts";
import { ensureDir, nowDate, nowIso, readTextIfExists, writeAtomic } from "./util.ts";

export function leasesRoot(root: string): string {
  return join(root, "progress", "leases");
}

export function leaseDirPath(root: string, ticketId: string): string {
  return join(leasesRoot(root), `${ticketId}.lock`);
}

export function leaseOwnerPath(root: string, ticketId: string): string {
  return join(leaseDirPath(root, ticketId), "owner.json");
}

export function leaseDirExists(root: string, ticketId: string): boolean {
  return existsSync(leaseDirPath(root, ticketId));
}

export function readLeaseOwner(root: string, ticketId: string): Lease | null {
  const raw = readTextIfExists(leaseOwnerPath(root, ticketId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Lease;
    if (typeof parsed.ticketId !== "string" || typeof parsed.owner !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeLeaseOwner(root: string, lease: Lease): void {
  const dir = leaseDirPath(root, lease.ticketId);
  ensureDir(dir);
  writeAtomic(leaseOwnerPath(root, lease.ticketId), `${JSON.stringify(lease, null, 2)}\n`);
  const when = nowDate();
  try {
    utimesSync(dir, when, when);
  } catch {
    // Directory mtime is a best-effort fallback; heartbeatAt in owner.json is canonical.
  }
}

export function createLeaseDir(root: string, lease: Lease): boolean {
  ensureDir(leasesRoot(root));
  const dir = leaseDirPath(root, lease.ticketId);
  try {
    mkdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  writeLeaseOwner(root, lease);
  return true;
}

export function removeLeaseDir(root: string, ticketId: string): void {
  try {
    rmSync(leaseDirPath(root, ticketId), { recursive: true, force: true });
  } catch {
    // A leftover directory is reported by doctor and cleared by reap.
  }
}

export function listLeaseTicketIds(root: string): string[] {
  const dir = leasesRoot(root);
  if (!existsSync(dir)) return [];
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".lock"))
      .filter((name) => {
        try {
          return statSync(join(dir, name)).isDirectory();
        } catch {
          return false;
        }
      })
      .map((name) => name.slice(0, -".lock".length));
  } catch {
    return [];
  }
}

export function leaseCwd(root: string, lease: Pick<Lease, "worktree"> | null): string {
  if (lease?.worktree) return resolve(root, lease.worktree);
  return root;
}

export function ageSecondsSince(iso: string, nowMs: number): number {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return 0;
  return Math.max(0, Math.floor((nowMs - parsed) / 1000));
}

export function isLeaseDead(
  lease: Pick<Lease, "heartbeatAt">,
  ttlSeconds: number,
  nowMs: number,
): boolean {
  return ageSecondsSince(lease.heartbeatAt, nowMs) > ttlSeconds;
}

export function formatAge(totalSeconds: number): string {
  if (totalSeconds < 60) return `${totalSeconds}s`;
  if (totalSeconds < 3600) return `${Math.floor(totalSeconds / 60)} min`;
  if (totalSeconds < 86400) return `${Math.floor(totalSeconds / 3600)} h`;
  return `${Math.floor(totalSeconds / 86400)} d`;
}

export function describeLease(lease: Lease, ttlSeconds: number, nowMs: number): string {
  const age = ageSecondsSince(lease.heartbeatAt, nowMs);
  const state = isLeaseDead(lease, ttlSeconds, nowMs) ? "stale" : "live";
  const where = lease.worktree ? ` in worktree ${lease.worktree}` : "";
  return `by ${lease.owner} (attempt ${lease.attempt}, ${formatAge(age)} old, ${state}${where})`;
}

export type TouchResult =
  | { readonly ok: true; readonly lease: Lease }
  | { readonly ok: false; readonly reason: "missing" | "mismatch"; readonly lease: Lease | null };

export function touchLease(root: string, ticketId: string, by: string | null): TouchResult {
  const lease = readLeaseOwner(root, ticketId);
  if (!lease || !existsSync(leaseDirPath(root, ticketId))) {
    return { ok: false, reason: "missing", lease };
  }
  if (by !== null && lease.owner !== by) {
    return { ok: false, reason: "mismatch", lease };
  }
  const updated: Lease = { ...lease, heartbeatAt: nowIso() };
  writeLeaseOwner(root, updated);
  return { ok: true, lease: updated };
}

export function parseDurationSeconds(text: string): number | null {
  const match = /^\s*(\d+)\s*([smhd]?)\s*$/i.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  const unit = (match[2] ?? "s").toLowerCase();
  const factor = unit === "s" ? 1 : unit === "m" ? 60 : unit === "h" ? 3600 : 86400;
  return value * factor;
}

export function leaseConflictError(
  ticketId: string,
  lease: Lease,
  ttlSeconds: number,
  nowMs: number,
  deadHint = true,
): CliError {
  const dead = isLeaseDead(lease, ttlSeconds, nowMs);
  const tail = dead
    ? deadHint
      ? `It looks stale — run: ticket reap, or: ticket claim ${ticketId} --by <owner> --steal --reason "stale lease"`
      : ""
    : `Wait for it to finish, or override with: ticket claim ${ticketId} --by <owner> --steal --force --reason "why"`;
  return new CliError(
    "already-claimed",
    `${ticketId} is already claimed ${describeLease(lease, ttlSeconds, nowMs)}`,
    3,
    tail,
  );
}
