import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { sha256Hex } from "./util.ts";

/** Top-level workspace folders owned by trance — never part of a ticket's code diff. */
export const TRANCE_OWNED_DIRS: readonly string[] = [".trance", "progress", "comp-tickets"];

/** Derived index files that live at the workspace root. */
export const TRANCE_OWNED_FILES: readonly string[] = ["progress.md"];

/** True when a workspace-relative (forward-slash) path is trance's own bookkeeping. */
export function isTranceOwnedPath(path: string): boolean {
  const clean = path.replace(/\\/g, "/").replace(/^\.\//, "");
  if (TRANCE_OWNED_FILES.includes(clean)) return true;
  return TRANCE_OWNED_DIRS.some((dir) => clean === dir || clean.startsWith(`${dir}/`));
}

/** Git pathspecs limiting a command to cwd and excluding trance's own folders. */
const TRANCE_PATHSPECS: readonly string[] = [
  ".",
  ...TRANCE_OWNED_DIRS.flatMap((dir) => [`:(exclude)${dir}`, `:(exclude)${dir}/**`]),
  ...TRANCE_OWNED_FILES.map((file) => `:(exclude)${file}`),
];

interface GitResult {
  readonly ok: boolean;
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runGit(cwd: string, args: readonly string[]): GitResult {
  const result = spawnSync("git", ["-c", "core.quotepath=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) {
    return { ok: false, status: null, stdout: "", stderr: String(result.error.message ?? result.error) };
  }
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

export interface GitInfo {
  readonly isRepo: boolean;
  readonly head: string | null;
  readonly prefix: string;
  readonly topLevel: string | null;
}

export function gitInfo(cwd: string): GitInfo {
  const inside = runGit(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok || inside.stdout.trim() !== "true") {
    return { isRepo: false, head: null, prefix: "", topLevel: null };
  }
  const head = runGit(cwd, ["rev-parse", "--verify", "HEAD"]);
  const top = runGit(cwd, ["rev-parse", "--show-toplevel"]);
  const prefix = runGit(cwd, ["rev-parse", "--show-prefix"]);
  return {
    isRepo: true,
    head: head.ok ? head.stdout.trim() || null : null,
    prefix: prefix.ok ? prefix.stdout.trim().replace(/\\/g, "/") : "",
    topLevel: top.ok ? top.stdout.trim() || null : null,
  };
}

export function headCommit(cwd: string): string | null {
  return gitInfo(cwd).head;
}

/**
 * Git status/diff print paths relative to the repository top level; ticket touches are relative to
 * the workspace root (cwd). Strip the cwd prefix so both sides speak the same language. Paths outside
 * the cwd subtree keep their top-level-relative form (they are outside the workspace either way).
 */
function toCwdRelative(prefix: string, path: string): string {
  const clean = path.replace(/\\/g, "/");
  if (prefix !== "" && clean.startsWith(prefix)) return clean.slice(prefix.length);
  return clean;
}

export function statusChangedPaths(cwd: string): string[] {
  const info = gitInfo(cwd);
  if (!info.isRepo) return [];
  const result = runGit(cwd, ["status", "--porcelain=v1", "-uall", "-z", "--", ...TRANCE_PATHSPECS]);
  if (!result.ok) return [];
  const records = result.stdout.split("\0");
  const paths = new Set<string>();
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i] ?? "";
    if (record.length < 4) continue;
    const x = record[0] ?? " ";
    const y = record[1] ?? " ";
    const path = toCwdRelative(info.prefix, record.slice(3));
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      // In -z mode a rename/copy entry is followed by the original path.
      i += 1;
    }
    if (path !== "" && !isTranceOwnedPath(path)) paths.add(path);
  }
  return [...paths].sort();
}

export function collectChangedPaths(cwd: string, baseCommit: string | null): string[] {
  const info = gitInfo(cwd);
  if (!info.isRepo) return [];
  const paths = new Set<string>(statusChangedPaths(cwd));
  if (baseCommit) {
    const diff = runGit(cwd, ["diff", "--name-only", "-z", baseCommit, "HEAD", "--", ...TRANCE_PATHSPECS]);
    if (diff.ok) {
      for (const entry of diff.stdout.split("\0")) {
        if (entry === "") continue;
        const path = toCwdRelative(info.prefix, entry);
        if (!isTranceOwnedPath(path)) paths.add(path);
      }
    }
  }
  return [...paths].sort();
}

export function baseDirtyPaths(cwd: string): string[] {
  return statusChangedPaths(cwd);
}

export function diffHashAt(cwd: string, baseCommit: string | null): string {
  const info = gitInfo(cwd);
  if (!info.isRepo) return sha256Hex("trance:no-git");
  const parts: string[] = [];
  if (baseCommit) {
    const diff = runGit(cwd, ["diff", "--binary", baseCommit, "--", ...TRANCE_PATHSPECS]);
    parts.push(`# git diff --binary ${baseCommit}\n${diff.ok ? diff.stdout : ""}`);
  } else {
    const cached = runGit(cwd, ["diff", "--binary", "--cached", "--", ...TRANCE_PATHSPECS]);
    const unstaged = runGit(cwd, ["diff", "--binary", "--", ...TRANCE_PATHSPECS]);
    parts.push(`# git diff --binary --cached\n${cached.ok ? cached.stdout : ""}`);
    parts.push(`# git diff --binary\n${unstaged.ok ? unstaged.stdout : ""}`);
  }
  const untracked = runGit(cwd, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...TRANCE_PATHSPECS]);
  const files = untracked.ok
    ? untracked.stdout
        .split("\0")
        .filter((entry) => entry !== "" && !isTranceOwnedPath(entry))
        .sort()
    : [];
  const top = info.topLevel ?? cwd;
  parts.push("# untracked");
  for (const file of files) {
    const abs = resolve(cwd, file);
    let sha = "unreadable";
    try {
      if (existsSync(abs) && statSync(abs).isFile()) sha = sha256Hex(readFileSync(abs));
    } catch {
      sha = "unreadable";
    }
    parts.push(`${file}\0${sha}`);
  }
  return sha256Hex(parts.join("\n"));
}

/** Content hash per changed path ("deleted" when the file is gone), keyed by cwd-relative path. */
export function hashesForPaths(cwd: string, paths: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const path of paths) {
    if (isTranceOwnedPath(path)) continue;
    const abs = resolve(cwd, path);
    try {
      out[path] = existsSync(abs) && statSync(abs).isFile() ? sha256Hex(readFileSync(abs)) : "deleted";
    } catch {
      out[path] = "unreadable";
    }
  }
  return out;
}

export function dirtyHashesAt(cwd: string, baseCommit: string | null): Record<string, string> {
  return hashesForPaths(cwd, collectChangedPaths(cwd, baseCommit));
}

export interface DeltaResult {
  /** Paths whose content changed since claim (added, modified or deleted). */
  readonly deltaPaths: readonly string[];
  /** Paths dirty at claim whose content is unchanged since claim. */
  readonly unchangedDirtyPaths: readonly string[];
  /** Current content hashes restricted to the delta paths (cache key material). */
  readonly deltaHashes: Readonly<Record<string, string>>;
}

/**
 * Worker delta since claim. With claim-time hashes, a path counts only when its content
 * hash differs from claim time — pre-existing dirty files the worker never touched are
 * unchanged, and files the worker edited are delta even if they were dirty at claim.
 * Without hashes (older leases), falls back to excluding baseDirty by path.
 */
export function deltaSinceClaim(
  currentHashes: Readonly<Record<string, string>>,
  baseHashes: Readonly<Record<string, string>> | undefined,
  baseDirty: readonly string[],
): DeltaResult {
  if (baseHashes && Object.keys(baseHashes).length > 0) {
    const delta: string[] = [];
    const unchanged: string[] = [];
    const keys = new Set([...Object.keys(baseHashes), ...Object.keys(currentHashes)]);
    for (const key of keys) {
      if (currentHashes[key] === baseHashes[key] && key in currentHashes) unchanged.push(key);
      else delta.push(key);
    }
    delta.sort();
    unchanged.sort();
    const deltaHashes: Record<string, string> = {};
    for (const key of delta) {
      if (key in currentHashes) deltaHashes[key] = currentHashes[key] as string;
    }
    return { deltaPaths: delta, unchangedDirtyPaths: unchanged, deltaHashes };
  }
  const dirty = new Set(baseDirty);
  const delta = Object.keys(currentHashes).filter((key) => !dirty.has(key)).sort();
  const unchanged = Object.keys(currentHashes).filter((key) => dirty.has(key)).sort();
  const deltaHashes: Record<string, string> = {};
  for (const key of delta) deltaHashes[key] = currentHashes[key] as string;
  return { deltaPaths: delta, unchangedDirtyPaths: unchanged, deltaHashes };
}

export function hashOfRecord(record: Readonly<Record<string, string>>): string {
  const entries = Object.keys(record).sort().map((key) => `${key}\0${record[key] ?? ""}`);
  return sha256Hex(entries.join("\n"));
}

export interface CommitResult {
  readonly ok: boolean;
  readonly sha: string | null;
  readonly error: string | null;
}

/** Stage exactly `paths` and commit them; returns the new HEAD sha. */
export function commitPaths(cwd: string, paths: readonly string[], message: string): CommitResult {
  const clean = paths.filter((path) => path !== "" && !isTranceOwnedPath(path));
  if (clean.length === 0) return { ok: false, sha: null, error: "no paths to commit" };
  const add = runGit(cwd, ["add", "-A", "--", ...clean]);
  if (!add.ok) return { ok: false, sha: null, error: (add.stderr || add.stdout || "git add failed").trim() };
  const identity = runGit(cwd, ["config", "user.email"]);
  const identityArgs =
    identity.ok && identity.stdout.trim() !== "" ? [] : ["-c", "user.name=trance", "-c", "user.email=trance@localhost"];
  const commit = runGit(cwd, [...identityArgs, "commit", "-m", message, "--", ...clean]);
  if (!commit.ok) return { ok: false, sha: null, error: (commit.stderr || commit.stdout || "git commit failed").trim() };
  const head = runGit(cwd, ["rev-parse", "HEAD"]);
  return { ok: true, sha: head.ok ? head.stdout.trim() || null : null, error: null };
}
