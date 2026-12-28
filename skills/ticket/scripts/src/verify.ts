import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { baseDirtyPaths, collectChangedPaths, deltaSinceClaim, diffHashAt, gitInfo, hashesForPaths, headCommit, isTranceOwnedPath } from "./git.ts";
import { leaseCwd } from "./lease.ts";
import { pathMatchesTouches } from "./scope.ts";
import type { Lease, TicketBrief } from "./types.ts";
import { commandEnv, ensureDir, maskSecrets, sha256File, sha256Hex, writeAtomic } from "./util.ts";

export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

export function tailLines(text: string, count: number): string[] {
  const lines = stripAnsi(text)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((line) => line.trim() !== "");
  return count <= 0 ? [] : lines.slice(-count);
}

export interface CmdCheckResult {
  readonly checkId: string;
  readonly text: string;
  readonly command: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly output: string;
}

export function commandForCheck(text: string): string {
  return text.replace(/\s+exits?\s+0\s*$/i, "").trim();
}

export function runCmdCheck(checkId: string, text: string, cwd: string): CmdCheckResult {
  const command = commandForCheck(text);
  const started = Date.now();
  const result = spawnSync(command, {
    cwd,
    shell: true,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
    env: commandEnv(),
  });
  const durationMs = Math.max(0, Date.now() - started);
  let output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.error) output += `\n${String(result.error.message ?? result.error)}\n`;
  const exitCode = typeof result.status === "number" ? result.status : result.error ? 127 : 1;
  return { checkId, text, command, exitCode, durationMs, output };
}

export interface WorkspaceSnapshot {
  readonly cwd: string;
  readonly isRepo: boolean;
  readonly baseCommit: string | null;
  readonly baseDirty: readonly string[];
  readonly headCommit: string | null;
  readonly diffHash: string;
  readonly changedPaths: readonly string[];
  /** Content hash per changed path, for claim-delta auditing. */
  readonly changedHashes: Readonly<Record<string, string>>;
}

export interface WorkerDelta {
  readonly deltaPaths: readonly string[];
  readonly unchangedDirtyPaths: readonly string[];
  readonly deltaHashes: Readonly<Record<string, string>>;
}

/** Paths the worker actually changed since claim, vs pre-existing dirty files left untouched. */
export function workerDelta(
  snapshot: Pick<WorkspaceSnapshot, "changedHashes">,
  lease: Pick<Lease, "baseDirty" | "baseDirtyHashes"> | null,
): WorkerDelta {
  return deltaSinceClaim(snapshot.changedHashes, lease?.baseDirtyHashes, lease?.baseDirty ?? []);
}

export function snapshotWorkspace(
  root: string,
  lease: Pick<Lease, "worktree" | "baseCommit" | "baseDirty"> | null,
): WorkspaceSnapshot {
  const cwd = leaseCwd(root, lease);
  const info = gitInfo(cwd);
  const baseCommit = lease?.baseCommit ?? null;
  const baseDirty = lease?.baseDirty ?? [];
  if (!info.isRepo) {
    return {
      cwd,
      isRepo: false,
      baseCommit,
      baseDirty,
      headCommit: null,
      diffHash: sha256Hex("trance:no-git"),
      changedPaths: [],
      changedHashes: {},
    };
  }
  const changedPaths = collectChangedPaths(cwd, baseCommit);
  return {
    cwd,
    isRepo: true,
    baseCommit,
    baseDirty,
    headCommit: headCommit(cwd),
    diffHash: diffHashAt(cwd, baseCommit),
    changedPaths,
    changedHashes: hashesForPaths(cwd, changedPaths),
  };
}

export function baseAtClaim(cwd: string): {
  baseCommit: string | null;
  baseDirty: string[];
  baseDirtyHashes: Record<string, string>;
} {
  const info = gitInfo(cwd);
  if (!info.isRepo) return { baseCommit: null, baseDirty: [], baseDirtyHashes: {} };
  const baseDirty = baseDirtyPaths(cwd);
  return { baseCommit: info.head, baseDirty, baseDirtyHashes: hashesForPaths(cwd, baseDirty) };
}

export function currentSpecSha(root: string, brief: TicketBrief): string | null {
  if (!brief.specPath) return null;
  const abs = resolve(root, brief.specPath);
  try {
    if (!existsSync(abs) || !statSync(abs).isFile()) return null;
    return sha256File(abs);
  } catch {
    return null;
  }
}

export function outsideTouches(
  changedPaths: readonly string[],
  baseDirty: readonly string[],
  touches: readonly string[],
): string[] {
  const dirty = new Set(baseDirty);
  return changedPaths.filter(
    (path) => !isTranceOwnedPath(path) && !dirty.has(path) && !pathMatchesTouches(path, touches),
  );
}

export interface VerifyLogCheck {
  readonly checkId: string;
  readonly kind: "cmd" | "observe";
  readonly text: string;
  readonly outcome: "pass" | "fail" | "attested" | "accepted-fail";
  readonly command?: string;
  readonly exitCode?: number;
  readonly durationMs?: number;
  readonly output?: string;
  readonly evidencePath?: string;
}

export function evidenceRelPath(ticketId: string, checkId: string, sourcePath: string): string {
  const name = basename(sourcePath).replace(/[^A-Za-z0-9._-]/g, "_") || "evidence";
  return `comp-tickets/logs/${ticketId}.evidence/${checkId}-${name}`;
}

/** Copy an evidence file (screenshot, log, ...) durably under comp-tickets/logs/<id>.evidence/. */
export function copyEvidence(root: string, ticketId: string, checkId: string, sourceAbs: string): string {
  const bytes = readFileSync(sourceAbs);
  let rel = evidenceRelPath(ticketId, checkId, sourceAbs);
  const dest = resolve(root, rel);
  if (existsSync(dest)) {
    const existing = readFileSync(dest);
    if (!existing.equals(bytes)) {
      rel = `${rel.replace(/\.[^./]+$/, "")}-${sha256Hex(bytes).slice(0, 8)}${rel.match(/\.[^./]+$/)?.[0] ?? ""}`;
    }
  }
  ensureDir(resolve(root, "comp-tickets", "logs", `${ticketId}.evidence`));
  writeFileSync(resolve(root, rel), bytes);
  return rel;
}

export function renderVerifyLog(
  ticketId: string,
  attempt: number,
  checks: readonly VerifyLogCheck[],
  extras: readonly string[],
): string {
  const lines: string[] = [
    `# trance verify log — ${ticketId} attempt ${attempt}`,
    `# generated: ${new Date().toISOString()}`,
    "",
  ];
  for (const check of checks) {
    lines.push(`=== ${check.checkId} (${check.kind}) ${check.outcome}: ${check.text}`);
    if (check.command !== undefined) lines.push(`$ ${check.command}`);
    if (check.kind === "cmd") {
      const body = stripAnsi(check.output ?? "").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
      if (body !== "") lines.push(maskSecrets(body));
      lines.push(`[exit ${check.exitCode ?? "?"}, ${check.durationMs ?? 0} ms]`);
    } else if (check.outcome === "attested" || check.outcome === "accepted-fail") {
      lines.push(check.outcome === "attested" ? "[attested by parent]" : "[observed failing by parent - accepted]");
      if (check.evidencePath) lines.push(`[evidence: ${check.evidencePath}]`);
    }
    lines.push("");
  }
  for (const extra of extras) {
    lines.push(extra);
  }
  if (extras.length > 0) lines.push("");
  return `${lines.join("\n")}\n`;
}

export function writeVerifyLog(root: string, ticketId: string, content: string): string {
  const relative = `comp-tickets/logs/${ticketId}.verify.log`;
  writeAtomic(resolve(root, relative), content);
  return relative;
}

export function readVerifyLog(root: string, relativePath: string): string | null {
  const abs = resolve(root, relativePath);
  try {
    if (!existsSync(abs) || !statSync(abs).isFile()) return null;
    return readFileSync(abs, "utf8");
  } catch {
    return null;
  }
}

/** Replace runs of stack frames with a one-line count so assertion messages survive the line budget. */
function compactStackFrames(lines: readonly string[]): string[] {
  const out: string[] = [];
  let frames = 0;
  const flush = (): void => {
    if (frames > 0) {
      out.push(`(... ${frames} stack frame${frames === 1 ? "" : "s"})`);
      frames = 0;
    }
  };
  for (const line of lines) {
    if (/^\s+at\s/.test(line)) {
      frames += 1;
      continue;
    }
    flush();
    out.push(line);
  }
  flush();
  return out;
}

export function failureTailFromLog(root: string, logRelPath: string | null, maxLines: number): string | null {
  if (!logRelPath) return null;
  const text = readVerifyLog(root, logRelPath);
  if (!text) return null;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: { header: string; body: string[] }[] = [];
  let current: { header: string; body: string[] } | null = null;
  for (const line of lines) {
    if (/^=== c\d+ /.test(line)) {
      current = /\bfail:/.test(line) ? { header: line, body: [] } : null;
      if (current) blocks.push(current);
      continue;
    }
    if (current) current.body.push(line);
  }
  if (blocks.length === 0) return null;
  const budget = Math.max(4, maxLines);
  const perBlock = Math.max(3, Math.floor((budget - 1) / blocks.length) - 1);
  const out: string[] = [];
  for (const block of blocks) {
    const body = compactStackFrames(
      block.body.map((line) => line.trimEnd()).filter((line) => line.trim() !== ""),
    );
    const kept =
      body.length > perBlock
        ? [...body.slice(0, 1), `(... ${body.length - perBlock + 1} lines omitted)`, ...body.slice(-(perBlock - 2))]
        : body;
    out.push(block.header, ...kept, "");
  }
  return out.join("\n").trim();
}
