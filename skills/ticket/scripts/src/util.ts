import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { usage } from "./errors.ts";

export function nowDate(): Date {
  const raw = process.env.TRANCE_NOW;
  if (raw) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return new Date(parsed);
  }
  return new Date();
}

export function nowIso(): string {
  return nowDate().toISOString();
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

export function sha256File(path: string): string {
  return sha256Hex(readFileSync(path));
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

export function sleepSync(ms: number): void {
  const buffer = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(buffer), 0, 0, ms);
}

const RENAME_RETRIES = 5;

export function writeAtomic(filePath: string, data: string | Uint8Array): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = join(
    dirname(filePath),
    `.${randomBytes(4).toString("hex")}.${process.pid}.tmp`,
  );
  try {
    const fd = openSync(tmp, "w");
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    let lastError: unknown = null;
    for (let attempt = 0; attempt < RENAME_RETRIES; attempt += 1) {
      try {
        renameSync(tmp, filePath);
        return;
      } catch (error) {
        lastError = error;
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") break;
        sleepSync(25 * (attempt + 1));
      }
    }
    throw lastError;
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

export function readTextIfExists(path: string): string | null {
  if (!existsSync(path)) return null;
  return readFileSync(path, "utf8");
}

export function ensureDir(path: string): void {
  mkdirSync(path, { recursive: true });
}

export function listDirs(path: string): string[] {
  if (!existsSync(path)) return [];
  try {
    return readdirSync(path).filter((entry) => statSync(join(path, entry)).isDirectory());
  } catch {
    return [];
  }
}

export function findProjectRoot(startDir: string): string {
  let dir = resolve(startDir);
  for (;;) {
    if (existsSync(join(dir, ".trance"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return resolve(startDir);
    dir = parent;
  }
}

export type FlagKind = "bool" | "value" | "multi";

export interface ParsedFlags {
  readonly flags: Record<string, string | boolean | readonly string[] | undefined>;
  readonly positional: readonly string[];
}

export function parseFlags(
  argv: readonly string[],
  spec: Record<string, FlagKind>,
): ParsedFlags {
  const flags: Record<string, string | boolean | readonly string[] | undefined> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    const kind = spec[name];
    if (!kind) {
      throw usage(`unknown option --${name}`, "ticket --help");
    }
    if (kind === "bool") {
      if (eq >= 0) throw usage(`option --${name} does not take a value`);
      flags[name] = true;
      continue;
    }
    const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
    if (value === undefined) throw usage(`option --${name} needs a value`);
    if (kind === "multi") {
      const current = (flags[name] as string[] | undefined) ?? [];
      flags[name] = [...current, value];
    } else {
      flags[name] = value;
    }
  }
  return { flags, positional };
}

export function flagString(flags: ParsedFlags["flags"], name: string): string | null {
  const value = flags[name];
  return typeof value === "string" ? value : null;
}

export function flagBool(flags: ParsedFlags["flags"], name: string): boolean {
  return flags[name] === true;
}

export function flagList(flags: ParsedFlags["flags"], name: string): string[] {
  const value = flags[name];
  return Array.isArray(value) ? [...value] : [];
}

export function splitList(value: string): string[] {
  return value
    .split(/[,;]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function maskSecrets(text: string): string {
  return text
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "sk-***")
    .replace(/ghp_[A-Za-z0-9]{8,}/g, "ghp_***")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "***PRIVATE KEY***")
    .replace(/(PASSWORD|PASSWD|SECRET|TOKEN)\s*=\s*\S+/gi, "$1=***");
}

export function truncateText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

/**
 * Environment for commands trance runs on the user's behalf. NODE_TEST_CONTEXT is stripped: when
 * trance itself is invoked from inside `node --test`, an inherited test context makes a nested
 * `node --test` exit 0 without running anything.
 */
export function commandEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", CI: process.env.CI ?? "1" };
  delete env.NODE_TEST_CONTEXT;
  return env;
}
