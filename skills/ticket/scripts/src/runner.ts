import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { guard } from "./errors.ts";
import { leaseCwd, touchLease } from "./lease.ts";
import type { LoadedWorkspace } from "./store.ts";
import type { TicketState } from "./types.ts";
import { commandEnv, maskSecrets, nowIso, truncateText, writeAtomic } from "./util.ts";
import { stripAnsi } from "./verify.ts";

export interface RunOptions {
  readonly workspace: LoadedWorkspace;
  readonly state: TicketState;
  readonly command: string;
  readonly by: string | null;
  readonly timeoutSeconds: number | null;
}

interface RunOutcome {
  readonly exitCode: number;
  readonly durationMs: number;
  readonly output: string;
}

function runStreaming(
  command: string,
  cwd: string,
  logPath: string,
  header: string,
  timeoutSeconds: number | null,
  onTick: () => void,
): Promise<RunOutcome> {
  return new Promise((resolvePromise) => {
    const started = Date.now();
    appendFileSync(logPath, header, "utf8");
    let captured = "";
    let settled = false;
    const child = spawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      env: commandEnv(),
    });
    const stream = (chunk: Buffer): void => {
      appendFileSync(logPath, chunk);
      if (captured.length < 4 * 1024 * 1024) captured += chunk.toString("utf8");
    };
    child.stdout?.on("data", stream);
    child.stderr?.on("data", stream);
    const timer = setInterval(onTick, 15000);
    let killTimer: NodeJS.Timeout | null = null;
    if (timeoutSeconds !== null && timeoutSeconds > 0) {
      killTimer = setTimeout(() => {
        appendFileSync(logPath, `\n[trance] timeout after ${timeoutSeconds}s — killing command\n`, "utf8");
        child.kill();
      }, timeoutSeconds * 1000);
    }
    const finish = (exitCode: number): void => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      if (killTimer) clearTimeout(killTimer);
      const elapsed = ((Date.now() - started) / 1000).toFixed(1);
      appendFileSync(logPath, `\n[trance] exit ${exitCode} in ${elapsed}s\n`, "utf8");
      resolvePromise({ exitCode, durationMs: Date.now() - started, output: captured });
    };
    child.on("error", (error) => {
      appendFileSync(logPath, `\n[trance] spawn error: ${String(error.message ?? error)}\n`, "utf8");
      finish(127);
    });
    child.on("close", (code, signal) => {
      if (typeof code === "number") finish(code);
      else finish(signal ? 128 : 1);
    });
  });
}

export async function runAndLog(options: RunOptions): Promise<number> {
  const { workspace, state } = options;
  const command = options.command.trim();
  if (command === "") {
    throw guard("empty-command", "no command given after --", "ticket run T-12 -- pnpm test");
  }
  const lease = state.lease;
  const cwd = leaseCwd(workspace.root, lease);
  if (!existsSync(cwd)) {
    throw guard(
      "worktree-missing",
      `worktree ${lease?.worktree ?? ""} for ${state.id} does not exist`,
      `Recreate the worktree or run ticket reopen ${state.id} --reason "worktree missing"`,
    );
  }
  const logRel = `comp-tickets/logs/${state.id}.log`;
  const logPath = join(workspace.root, logRel);
  const header = `\n=== [${nowIso()}] ${state.id} attempt ${state.attempt} $ ${command}\n`;
  const before = existsSync(logPath) ? readFileSync(logPath, "utf8").length : 0;
  const appendHeader = before === 0 ? header.replace(/^\n/, "") : header;
  const onTick = (): void => {
    if (state.status === "in-progress" && lease) {
      const owner = options.by ?? lease.owner;
      touchLease(workspace.root, state.id, owner);
    }
  };
  const outcome = await runStreaming(command, cwd, logPath, appendHeader, options.timeoutSeconds, onTick);
  if (state.status === "in-progress" && lease) {
    touchLease(workspace.root, state.id, options.by ?? lease.owner);
  }
  const elapsed = (outcome.durationMs / 1000).toFixed(1);
  if (outcome.exitCode === 0) {
    console.log(`ok: ${state.id} exit 0 (${elapsed}s) — log: ${logRel}`);
    return 0;
  }
  const cap = workspace.config.tailLines;
  const cleaned = stripAnsi(outcome.output).replace(/\r\n?/g, "\n");
  const lines = cleaned.split("\n").filter((line) => line.trim() !== "");
  const tail = lines.slice(-cap).map((line) => truncateText(maskSecrets(line), 400));
  console.log(`fail: ${state.id} exit ${outcome.exitCode} (${elapsed}s) — last ${tail.length} lines (log: ${logRel}):`);
  for (const line of tail) console.log(`  ${line}`);
  // Persisted so `ticket brief --include-failures` can show the tail to the next worker.
  writeLastFailure(workspace.root, state.id, command, outcome.exitCode, outcome.output);
  return outcome.exitCode;
}

export function writeLastFailure(
  root: string,
  ticketId: string,
  command: string,
  exitCode: number,
  output: string,
): void {
  const cleaned = stripAnsi(output).replace(/\r\n?/g, "\n").trim();
  const tail = maskSecrets(cleaned.split("\n").slice(-60).join("\n"));
  const payload = {
    schemaVersion: 1,
    at: nowIso(),
    ticketId,
    command,
    exitCode,
    tail,
  };
  writeAtomic(resolve(root, `comp-tickets/logs/${ticketId}.last-failure.json`), `${JSON.stringify(payload, null, 2)}\n`);
}

export function readLastFailure(root: string, ticketId: string): { command: string; tail: string; at: string; exitCode: number } | null {
  const path = resolve(root, `comp-tickets/logs/${ticketId}.last-failure.json`);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as { command: string; tail: string; at: string; exitCode: number };
  } catch {
    return null;
  }
}
