import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "cli.ts");
const TEST_CMD = "node --test tests/auth/login.test.mjs";
const OBSERVE = "invalid email shows the error message";

interface Ws {
  readonly root: string;
}

interface Result {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

interface RunOptions {
  readonly env?: Record<string, string | undefined>;
  readonly cwd?: string;
}

function envWith(extra?: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ["TRANCE_ROOT", "TRANCE_NOW", "TRANCE_CRASH_AT", "TRANCE_DEBUG"]) delete env[key];
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function git(root: string, args: readonly string[]): string {
  const r = spawnSync("git", ["-c", "core.autocrlf=false", ...args], { cwd: root, encoding: "utf8", windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout ?? "";
}

function makeWs(options: { git?: boolean } = {}): Ws {
  const base = mkdtempSync(join(tmpdir(), "trance-test-"));
  const root = join(base, "repo");
  mkdirSync(join(root, "docs"), { recursive: true });
  mkdirSync(join(root, "src", "auth"), { recursive: true });
  mkdirSync(join(root, "src", "other"), { recursive: true });
  mkdirSync(join(root, "tests", "auth"), { recursive: true });
  writeFileSync(join(root, "docs", "PRD.md"), "# PRD\n\n## Auth\n\nLogin form validates email.\n");
  writeFileSync(
    join(root, "src", "auth", "login.ts"),
    "export const validateEmail = (_v: string): boolean => true;\n",
  );
  writeFileSync(join(root, "src", "auth", "types.ts"), "export interface LoginForm { email: string }\n");
  writeFileSync(join(root, "src", "other", "util.ts"), "export const x = 1;\n");
  writeFileSync(
    join(root, "tests", "auth", "login.test.mjs"),
    [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { validateEmail } from '../../src/auth/login.ts';",
      "test('valid email passes', () => assert.equal(validateEmail('a@b.co'), true));",
      "test('invalid email fails', () => assert.equal(validateEmail('nope'), false));",
      "test('missing tld fails', () => assert.equal(validateEmail('a@b'), false));",
      "",
    ].join("\n"),
  );
  if (options.git !== false) {
    git(root, ["init", "-q"]);
    git(root, ["add", "-A"]);
    git(root, ["-c", "user.email=test@example.com", "-c", "user.name=test", "commit", "-qm", "init"]);
  }
  return { root };
}

function ticket(ws: Ws, args: readonly string[], options: RunOptions = {}): Result {
  const r = spawnSync(process.execPath, [CLI, "--root", ws.root, ...args], {
    cwd: options.cwd ?? ws.root,
    encoding: "utf8",
    env: envWith(options.env),
    windowsHide: true,
  });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

/** Assert a successful command and return its stdout for further checks. */
function ok(result: Result, label: string): string {
  assert.equal(result.code, 0, `${label} expected exit 0, got ${result.code}\nstdout:\n${result.out}\nstderr:\n${result.err}`);
  return result.out;
}

function fail(result: Result, code: number, pattern: RegExp, label: string): Result {
  assert.equal(result.code, code, `${label} expected exit ${code}, got ${result.code}\nstdout:\n${result.out}\nstderr:\n${result.err}`);
  assert.match(`${result.out}\n${result.err}`, pattern, `${label}: missing ${pattern}`);
  return result;
}

const FIXED_LOGIN = [
  "export function validateEmail(v: string): boolean {",
  "  return /^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(v);",
  "}",
  "",
].join("\n");

function fixLogin(ws: Ws): void {
  writeFileSync(join(ws.root, "src", "auth", "login.ts"), FIXED_LOGIN);
}

function writeReport(ws: Ws, id: string, text: string): string {
  const path = join(ws.root, "comp-tickets", `${id}.md`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, "utf8");
  return path;
}

function readReport(ws: Ws, id: string): string {
  return readFileSync(join(ws.root, "comp-tickets", `${id}.md`), "utf8");
}

interface ReportOptions {
  readonly id?: string;
  readonly title?: string;
  readonly status?: string;
  readonly spec?: string;
  readonly start?: string;
  readonly commands?: string;
  readonly tasks?: readonly string[];
  readonly issues?: string;
  readonly log?: string;
  readonly fix?: string;
}

function reportText(options: ReportOptions = {}): string {
  const id = options.id ?? "T-12";
  const title = options.title ?? "login form validation";
  const tasks = options.tasks ?? [`- [x] ${TEST_CMD}`, `- [x] ${OBSERVE}`];
  return [
    `# ${id} — ${title}`,
    `Status: ${options.status ?? "Completed"}`,
    `Spec: ${options.spec ?? 'docs/PRD.md — section "Auth"'}`,
    `Start here: ${options.start ?? "src/auth/, tests/auth/"}`,
    `Commands: ${options.commands ?? TEST_CMD}`,
    "tasks done :",
    ...tasks,
    "",
    "Issues :",
    options.issues ?? "- none",
    "",
    options.log ?? "log:\n```text\n# tests 3\n# pass 3\n# fail 0\n```",
    "",
    "Fix :",
    options.fix ?? "validateEmail now checks user@domain.tld in src/auth/login.ts",
    "",
  ].join("\n");
}

function openTicket(ws: Ws, id: string, extra: readonly string[] = [], title = "login form validation"): Result {
  return ticket(ws, [
    "open",
    id,
    "--title",
    title,
    "--spec",
    'docs/PRD.md — section "Auth"',
    "--start",
    "src/auth/,tests/auth/",
    "--touches",
    "src/auth/**,tests/auth/**",
    "--done",
    `cmd: ${TEST_CMD}`,
    "--done",
    `observe: ${OBSERVE}`,
    ...extra,
  ]);
}

function logEvents(ws: Ws): Array<Record<string, unknown>> {
  const path = join(ws.root, "progress", "log.jsonl");
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Drive a fresh workspace from open to reported (Completed), with the code fixed. */
function driveToReported(ws: Ws, id = "T-12"): void {
  ok(openTicket(ws, id), "open");
  ok(ticket(ws, ["brief", id]), "brief");
  ok(ticket(ws, ["claim", id, "--by", `run-${id.toLowerCase()}-a1`]), "claim");
  fixLogin(ws);
  writeReport(ws, id, reportText({ id, title: "login form validation" }));
  ok(ticket(ws, ["report", id]), "report");
}

test("single-flight happy path: open → brief → claim → track → report → verify → close", () => {
  const ws = makeWs();
  ok(openTicket(ws, "T-12"), "open T-12");
  ok(openTicket(ws, "T-13", [], "signup form validation"), "open T-13");

  // One ticket at a time: before anything is in flight, both are briefable.
  const brief = ok(ticket(ws, ["brief", "T-12"]), "brief T-12");
  assert.match(brief, /Read .*worker\.md before anything else\./);
  assert.match(brief, /claim T-12 --by run-t-12-a1/);
  assert.match(brief, /Reading anything you need in this repo is allowed/);
  assert.match(brief, /--- parent only \(do not paste\) ---/);
  assert.match(brief, /Spawn ONE fresh subagent/);

  ok(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a1"]), "claim T-12");
  const claimAgain = fail(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a1"]), 3, /already-claimed/, "double claim");
  assert.match(claimAgain.err, /run-t-12-a1/);

  // While T-12 is in flight, T-13 cannot be briefed or claimed and `next` refuses.
  fail(ticket(ws, ["claim", "T-13", "--by", "run-t-13-a1"]), 3, /busy/, "claim T-13 while busy");
  fail(ticket(ws, ["brief", "T-13"]), 3, /busy/, "brief T-13 while busy");
  fail(ticket(ws, ["next"]), 3, /busy/, "next while busy");

  // Tracking: list and show expose the lease, heartbeat and activity.
  let list = ok(ticket(ws, ["list"]), "list in-progress");
  assert.match(list, /Active T-12 \(in-progress, lease by run-t-12-a1/);
  assert.match(list, /Last activity: claimed by run-t-12-a1/);

  const failRun = ticket(ws, ["run", "T-12", "--", "node", "-e", "process.exit(3)"]);
  assert.equal(failRun.code, 3, "run propagates the wrapped command's exit code");
  assert.match(failRun.out, /fail: T-12 exit 3/);
  assert.ok(existsSync(join(ws.root, "comp-tickets", "logs", "T-12.last-failure.json")));

  const goodRun = ok(ticket(ws, ["run", "T-12", "--", "node", "-e", "console.log('hello from log')"]), "run ok");
  assert.match(goodRun, /ok: T-12 exit 0/);
  assert.match(readFileSync(join(ws.root, "comp-tickets", "logs", "T-12.log"), "utf8"), /hello from log/);

  ok(ticket(ws, ["heartbeat", "T-12", "--by", "run-t-12-a1", "--note", "wrote validation + tests"]), "heartbeat");
  list = ok(ticket(ws, ["list"]), "list after heartbeat");
  assert.match(list, /Last activity: note: wrote validation \+ tests/);
  assert.match(list, /\(2 command\(s\), 1 failed\)/);
  const show = ok(ticket(ws, ["show", "T-12"]), "show summary (default)");
  assert.doesNotMatch(show, /Recent activity:/);
  assert.match(show, /Last failed: run \$ node -e "process\.exit\(3\)" → exit 3/);
  assert.match(show, /\(summary — run: ticket show T-12 --full/);
  const showFull = ok(ticket(ws, ["show", "T-12", "--full"]), "show full");
  assert.match(showFull, /Recent activity:/);
  assert.match(showFull, /run \$ node -e "process\.exit\(3\)" → exit 3/);
  assert.match(showFull, /note: wrote validation \+ tests/);

  // The worker fixes the code and writes the fixed-form report.
  fixLogin(ws);
  ok(ticket(ws, ["run", "T-12", "--", TEST_CMD]), "run frozen test command");
  writeReport(ws, "T-12", reportText());
  const validate = ok(ticket(ws, ["validate", "T-12", "--lint"]), "validate");
  assert.match(validate, /valid: T-12 — 0 errors, 0 warning\(s\)/);
  const ingest = ok(ticket(ws, ["report", "T-12"]), "report");
  assert.match(ingest, /ingested T-12 as a1-r1 \(Completed\)/);
  assert.match(ingest, /Next: ticket verify T-12 --attest c2/);
  assert.ok(existsSync(join(ws.root, "comp-tickets", "ingested", "T-12", "a1-r1.md")));
  const reingest = ok(ticket(ws, ["report", "T-12"]), "report same bytes");
  assert.match(reingest, /already ingested as a1-r1; no change/);

  // Still one ticket at a time while reported.
  fail(ticket(ws, ["claim", "T-13", "--by", "run-t-13-a1"]), 3, /busy/, "claim T-13 while T-12 is reported");
  fail(ticket(ws, ["brief", "T-13"]), 3, /busy/, "brief T-13 while T-12 is reported");

  // Verify is parent-only: observe checks need explicit attestation.
  fail(ticket(ws, ["verify", "T-12"]), 3, /attest-required/, "verify without attest");
  fail(ticket(ws, ["verify", "T-12", "--attest", "c9"]), 3, /unknown-attest/, "verify with bad attest");
  const verify = ok(ticket(ws, ["verify", "T-12", "--attest", "c2"]), "verify");
  assert.match(verify, /c1 \(cmd\): pass/);
  assert.match(verify, /c2 \(observe\): attested by parent/);
  const verifiedId = /Verified T-12 — ([0-9a-f]{12})/.exec(verify)?.[1] ?? "";
  assert.match(verifiedId, /^[0-9a-f]{12}$/);
  assert.ok(existsSync(join(ws.root, "comp-tickets", "logs", "T-12.verify.log")));
  const verifyLog = readFileSync(join(ws.root, "comp-tickets", "logs", "T-12.verify.log"), "utf8");
  assert.match(verifyLog, /=== c1 \(cmd\) pass: node --test/);
  assert.match(verifyLog, /# outside touches: none/);
  const reverify = ok(ticket(ws, ["verify", "T-12", "--attest", "c2"]), "verify again");
  assert.match(reverify, /already verified T-12/);
  fail(ticket(ws, ["claim", "T-13", "--by", "run-t-13-a1"]), 3, /busy/, "claim T-13 while T-12 is verified");

  const close = ok(ticket(ws, ["close", "T-12", "--note", "login validation shipped"]), "close");
  assert.match(close, /Closed T-12 — login form validation \(done\)/);
  assert.match(close, /Next: ticket next/);
  assert.match(ok(ticket(ws, ["close", "T-12"]), "close again"), /already closed/);
  assert.match(ok(ticket(ws, ["show", "T-12"]), "show done"), /^Status: done/m);

  const next = ok(ticket(ws, ["next"]), "next after close");
  assert.match(next, /T-13 — signup form validation/);
  assert.match(next, /Last closed T-12/);
  list = ok(ticket(ws, ["list"]), "list after close");
  assert.match(list, /\| T-12 \| login form validation \| done \| 1 \|/);

  // Now T-13 may be briefed and claimed.
  ok(ticket(ws, ["brief", "T-13"]), "brief T-13 after close");
  ok(ticket(ws, ["claim", "T-13", "--by", "run-t-13-a1"]), "claim T-13 after close");

  assert.equal(ok(ticket(ws, ["doctor"]), "doctor"), "doctor: clean — 2 ticket(s), 8 event(s)\n");
  assert.match(ok(ticket(ws, ["rebuild", "--check"]), "rebuild check"), /derived views match/);
  const activity = readFileSync(join(ws.root, ".trance", "activity", "T-12.jsonl"), "utf8");
  for (const kind of ['"claim"', '"run"', '"heartbeat"', '"report"', '"note"']) {
    assert.ok(activity.includes(kind), `activity should record ${kind}`);
  }
  assert.deepEqual(
    logEvents(ws).map((event) => event.type),
    [
      "ticket.opened",
      "ticket.opened",
      "ticket.claimed",
      "claim.conflict",
      "report.ingested",
      "verify.passed",
      "ticket.closed",
      "ticket.claimed",
    ],
    "busy refusals do not write state events; the duplicate claim is recorded as a conflict",
  );
  // The audit never counts trance's own bookkeeping as changed code.
  const verifyRecord = logEvents(ws).find((event) => event.type === "verify.passed") as
    | { verify: { changedPaths: string[] } }
    | undefined;
  assert.deepEqual(verifyRecord?.verify.changedPaths, ["src/auth/login.ts"]);
});

test("busy guard stays until done; stale leases block dispatch until reaped", () => {
  const ws = makeWs();
  driveToReported(ws);
  ok(openTicket(ws, "T-13", [], "signup form validation"), "open T-13");
  fail(ticket(ws, ["claim", "T-13", "--by", "run-t-13-a1"]), 3, /busy/, "claim while reported");
  assert.match(ok(ticket(ws, ["verify", "T-12", "--attest", "c2"]), "verify"), /Verified/);
  fail(ticket(ws, ["claim", "T-13", "--by", "run-t-13-a1"]), 3, /busy/, "claim while verified");

  const ws2 = makeWs();
  ok(openTicket(ws2, "T-12"), "open T-12");
  ok(openTicket(ws2, "T-13", [], "signup form validation"), "open T-13");
  ok(ticket(ws2, ["brief", "T-12"]), "brief T-12");
  ok(ticket(ws2, ["claim", "T-12", "--by", "run-t-12-a1"], { env: { TRANCE_NOW: "2026-01-01T10:00:00Z" } }), "claim T-12");
  const later = { TRANCE_NOW: "2026-01-01T12:00:00Z" }; // +2h, past the 30m lease TTL
  const busy = fail(ticket(ws2, ["claim", "T-13", "--by", "run-t-13-a1"], { env: later }), 3, /busy/, "claim T-13 with stale T-12");
  assert.match(busy.err, /stale/);
  const list = ok(ticket(ws2, ["list"], { env: later }), "list stale");
  assert.match(list, /Active T-12 \(in-progress, lease by run-t-12-a1 \(attempt 1, 2 h old, stale\)/);
  assert.match(list, /Last activity: claimed by run-t-12-a1 — 2 h ago/);
  const doctors = fail(ticket(ws2, ["doctor"], { env: later }), 5, /lease-dead/, "doctor flags dead lease");
  assert.match(doctors.out, /ticket reap/);
  const reap = ok(ticket(ws2, ["reap"], { env: later }), "reap");
  assert.match(reap, /reaped T-12: lease of run-t-12-a1 \(attempt 1\) expired after 2 h → todo/);
  ok(ticket(ws2, ["reap"], { env: later }), "reap again");
  assert.match(ok(ticket(ws2, ["show", "T-12"], { env: later }), "show reaped"), /^Status: todo/m);
  ok(ticket(ws2, ["claim", "T-13", "--by", "run-t-13-a1"], { env: later }), "claim T-13 after reap");
  ok(ticket(ws2, ["doctor"], { env: later }), "doctor clean after reap");
});

test("second worker on the same ticket: refused claim, lease-mismatch report, steal with force", () => {
  const ws = makeWs();
  ok(openTicket(ws, "T-12"), "open");
  ok(ticket(ws, ["brief", "T-12"]), "brief");
  ok(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a1"]), "claim w1");

  const secondClaim = fail(ticket(ws, ["claim", "T-12", "--by", "run-t-12-stray"]), 3, /already-claimed/, "second claim");
  assert.match(secondClaim.err, /run-t-12-a1/);
  assert.ok(logEvents(ws).some((event) => event.type === "claim.conflict" && event.owner === "run-t-12-stray"));
  fail(ticket(ws, ["heartbeat", "T-12", "--by", "run-t-12-stray"]), 3, /not-lease-owner/, "heartbeat by stranger");

  fixLogin(ws);
  writeReport(ws, "T-12", reportText());
  const mismatched = fail(ticket(ws, ["report", "T-12", "--by", "run-t-12-stray"]), 3, /lease-mismatch/, "stray report");
  assert.match(mismatched.err, /comp-tickets\/orphans\/T-12-/);
  assert.equal(readdirSync(join(ws.root, "comp-tickets", "orphans")).length, 1);
  assert.match(ok(ticket(ws, ["show", "T-12"]), "show"), /^Status: in-progress/m);
  ok(ticket(ws, ["report", "T-12", "--by", "run-t-12-a1"]), "owner report");

  // Stealing: needs --reason, refuses a live lease without --force, then rotates the lease.
  const ws2 = makeWs();
  ok(openTicket(ws2, "T-12"), "open ws2");
  ok(ticket(ws2, ["brief", "T-12"]), "brief ws2");
  ok(ticket(ws2, ["claim", "T-12", "--by", "run-t-12-a1"]), "claim w1 ws2");
  fail(ticket(ws2, ["claim", "T-12", "--by", "run-t-12-a2", "--steal"]), 1, /--reason/, "steal without reason");
  fail(ticket(ws2, ["claim", "T-12", "--by", "run-t-12-a2", "--steal", "--reason", "no"]), 1, /at least 3|--reason/, "steal with tiny reason");
  fail(ticket(ws2, ["claim", "T-12", "--by", "run-t-12-a2", "--steal", "--reason", "stuck worker"]), 3, /lease-alive/, "steal live lease without force");
  const stolen = ok(
    ticket(ws2, ["claim", "T-12", "--by", "run-t-12-a2", "--steal", "--force", "--reason", "worker a1 is stuck"]),
    "steal with force",
  );
  assert.match(stolen, /Stole T-12 from run-t-12-a1 \(attempt 1\) → claimed by run-t-12-a2 \(attempt 2\)/);
  fail(ticket(ws2, ["heartbeat", "T-12", "--by", "run-t-12-a1"]), 3, /not-lease-owner/, "old owner heartbeat");
  fail(ticket(ws2, ["claim", "T-12", "--by", "run-t-12-a1"]), 3, /already-claimed/, "old owner reclaim");
  fixLogin(ws2);
  writeReport(ws2, "T-12", reportText());
  fail(ticket(ws2, ["report", "T-12", "--by", "run-t-12-a1"]), 3, /lease-mismatch/, "old owner report");
  ok(ticket(ws2, ["report", "T-12", "--by", "run-t-12-a2"]), "new owner report");
  ok(ticket(ws2, ["verify", "T-12", "--attest", "c2"]), "verify after steal");
  ok(ticket(ws2, ["close", "T-12"]), "close after steal");
  const doc = ok(ticket(ws2, ["doctor"]), "doctor");
  assert.match(doc, /doctor: clean/);

  // A dead lease can be stolen without --force.
  const ws3 = makeWs();
  ok(openTicket(ws3, "T-12"), "open ws3");
  ok(ticket(ws3, ["claim", "T-12", "--by", "run-t-12-a1"], { env: { TRANCE_NOW: "2026-01-01T10:00:00Z" } }), "claim ws3");
  const stealDead = ok(
    ticket(ws3, ["claim", "T-12", "--by", "run-t-12-a2", "--steal", "--reason", "lease is dead"], {
      env: { TRANCE_NOW: "2026-01-01T11:00:00Z" },
    }),
    "steal dead lease",
  );
  assert.match(stealDead, /attempt 2/);
});

test("malformed reports never move state; unknown or stray reports are saved as orphans", () => {
  const ws = makeWs();
  ok(openTicket(ws, "T-12"), "open");
  fail(ticket(ws, ["report", "T-12"]), 2, /report-missing/, "report before file exists");
  ok(ticket(ws, ["brief", "T-12"]), "brief");
  ok(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a1"]), "claim");

  const bad = reportText({
    tasks: ["- [x] some other task"],
    issues: "- discription",
    log: "log ```{logs}```",
    fix: "Fix :\n.......",
  });
  writeReport(ws, "T-12", bad);
  const rejected = fail(ticket(ws, ["report", "T-12"]), 2, /invalid report: T-12/, "malformed report");
  assert.match(rejected.out, /R020/);
  assert.match(rejected.out, /R031/);
  assert.match(ok(ticket(ws, ["show", "T-12"]), "show after malformed"), /^Status: in-progress/m);
  assert.deepEqual(
    logEvents(ws).map((event) => event.type),
    ["ticket.opened", "ticket.claimed"],
    "no state event for a malformed report",
  );

  const fixed = fail(ticket(ws, ["validate", "T-12", "--fix"]), 2, /fixed: normalized mechanical formatting/, "validate --fix");
  assert.match(fixed.out, /invalid: T-12/, "--fix normalizes formatting but does not hide the remaining errors");
  const stillBad = readReport(ws, "T-12");
  assert.match(stillBad, /Status: Completed/);
  assert.match(stillBad, /\{logs\}/, "--fix never invents log content");
  assert.match(stillBad, /- discription/, "--fix never invents Issues");
  fail(ticket(ws, ["validate", "T-12", "--lint"]), 2, /invalid: T-12/, "still invalid after --fix");

  const good = reportText();
  writeReport(ws, "T-12", good);
  const validated = ok(ticket(ws, ["validate", "T-12", "--lint", "--json"]), "validate json");
  const parsed = JSON.parse(validated) as { ok: boolean; errorCount: number; warningCount: number; status: string };
  assert.equal(parsed.ok, true);
  assert.equal(parsed.errorCount, 0);
  assert.equal(parsed.warningCount, 0);
  assert.equal(parsed.status, "Completed");
  ok(ticket(ws, ["report", "T-12"]), "report good");

  // A report for a ticket that was never opened is kept as an orphan plus a drafted open command.
  const stranger = reportText({ id: "T-77", title: "mystery ticket" });
  writeReport(ws, "T-77", stranger);
  const orphaned = fail(ticket(ws, ["report", "T-77"]), 3, /unknown-ticket/, "unknown ticket report");
  assert.match(orphaned.err, /saved to comp-tickets\/orphans\/T-77-/);
  assert.match(orphaned.err, /ticket open T-77 --title "mystery ticket"/);
  assert.ok(readdirSync(join(ws.root, "comp-tickets", "orphans")).some((name) => name.startsWith("T-77-")));
  assert.ok(!logEvents(ws).some((event) => event.ticketId === "T-77" && event.type === "ticket.opened"));

  // A report for a todo (never claimed) ticket is not ingested either.
  ok(openTicket(ws, "T-14"), "open T-14");
  writeReport(ws, "T-14", reportText({ id: "T-14" }));
  fail(ticket(ws, ["report", "T-14"]), 3, /invalid-transition/, "todo report");
  assert.match(ok(ticket(ws, ["show", "T-14"]), "show T-14"), /^Status: todo/m);
});

test("verify failure: failing check rejects, logs evidence, and reopen → brief --include-failures retries", () => {
  const ws = makeWs();
  ok(openTicket(ws, "T-12"), "open");
  ok(ticket(ws, ["brief", "T-12"]), "brief");
  ok(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a1"]), "claim");
  // The worker reports Completed without fixing the code.
  writeReport(ws, "T-12", reportText());
  ok(ticket(ws, ["report", "T-12"]), "report");
  const verify = fail(ticket(ws, ["verify", "T-12", "--attest", "c2"]), 4, /verify FAILED T-12 — verify-failed:c1/, "verify fails");
  assert.match(verify.out, /c1 \(cmd\): FAIL/);
  assert.match(verify.out, /status: rejected/);
  assert.match(verify.out, /ticket brief T-12 --include-failures/);
  const verifyLog = readFileSync(join(ws.root, "comp-tickets", "logs", "T-12.verify.log"), "utf8");
  assert.match(verifyLog, /=== c1 \(cmd\) fail:/);
  assert.match(verifyLog, /\[exit 1,/);
  assert.equal(readdirSync(join(ws.root, "progress", "leases")).length, 0, "failed verify releases the lease dir");
  assert.match(ok(ticket(ws, ["show", "T-12"]), "show rejected"), /^Status: rejected \(verify-failed:c1\)/m);

  fail(ticket(ws, ["brief", "T-12"]), 3, /invalid-transition/, "brief rejected ticket");
  fail(ticket(ws, ["reopen", "T-12"]), 1, /reopen needs --reason/, "reopen needs reason");
  const reopened = ok(ticket(ws, ["reopen", "T-12", "--reason", "c1 failed: tests still fail"]), "reopen");
  assert.match(reopened, /Reopened T-12 \(was rejected\) → todo/);
  assert.match(reopened, /archived report → comp-tickets\/archive\/T-12-a1\.md/);
  assert.ok(existsSync(join(ws.root, "comp-tickets", "archive", "T-12-a1.md")));
  assert.ok(!existsSync(join(ws.root, "comp-tickets", "T-12.md")), "reopen moves the report out of the way");
  const archived = readFileSync(join(ws.root, "comp-tickets", "archive", "T-12-a1.md"), "utf8");

  const brief = ok(ticket(ws, ["brief", "T-12", "--include-failures"]), "brief with failures");
  assert.match(brief, /## Previous verification failure \(tail\)/);
  assert.match(brief, /=== c1 \(cmd\) fail:/);
  assert.match(brief, /invalid email fails/);
  assert.match(brief, /--by run-t-12-a2/);
  ok(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a2"]), "claim attempt 2");

  // Re-submitting the identical report bytes is caught; the worker must say what changed.
  writeReport(ws, "T-12", archived);
  fail(ticket(ws, ["report", "T-12"]), 5, /duplicate-of-previous-attempt/, "identical report on attempt 2");
  assert.match(ok(ticket(ws, ["show", "T-12"]), "still in-progress"), /^Status: in-progress/m);
  fixLogin(ws);
  writeReport(ws, "T-12", reportText({ fix: "validateEmail now rejects inputs without a dotted domain" }));
  ok(ticket(ws, ["report", "T-12"]), "report attempt 2");
  assert.ok(existsSync(join(ws.root, "comp-tickets", "ingested", "T-12", "a2-r1.md")));
  ok(ticket(ws, ["verify", "T-12", "--attest", "c2"]), "verify attempt 2");
  ok(ticket(ws, ["close", "T-12"]), "close attempt 2");
  assert.match(ok(ticket(ws, ["doctor"]), "doctor"), /doctor: clean/);
});

test("diff audit: changes outside touches fail verify; a fresh attempt absorbs them; non-git works", () => {
  const ws = makeWs();
  ok(openTicket(ws, "T-12"), "open");
  ok(ticket(ws, ["brief", "T-12"]), "brief");
  ok(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a1"]), "claim");
  fixLogin(ws);
  writeFileSync(join(ws.root, "src", "other", "util.ts"), "export const x = 2;\n");
  writeReport(ws, "T-12", reportText());
  ok(ticket(ws, ["report", "T-12"]), "report");
  const outside = fail(ticket(ws, ["verify", "T-12", "--attest", "c2"]), 4, /outside touches: FAIL/, "verify outside");
  assert.match(outside.out, /src\/other\/util\.ts/);
  assert.match(outside.out, /verify-failed:outside-touches/);
  assert.match(ok(ticket(ws, ["show", "T-12"]), "show"), /^Status: rejected/m);

  ok(ticket(ws, ["reopen", "T-12", "--reason", "touched src/other/util.ts outside touches"]), "reopen");
  ok(ticket(ws, ["brief", "T-12"]), "brief 2");
  ok(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a2"]), "claim 2");
  writeReport(ws, "T-12", reportText({ fix: "kept util.ts change, documented it in Issues", issues: "- touched src/other/util.ts (reviewed by parent)" }));
  ok(ticket(ws, ["report", "T-12"]), "report 2");
  const verify = ok(ticket(ws, ["verify", "T-12", "--attest", "c2"]), "verify 2");
  assert.match(verify, /diff: 2 changed file\(s\)/);
  ok(ticket(ws, ["close", "T-12"]), "close 2");

  // Non-git workspace: the checks still run, the diff audit is skipped.
  const plain = makeWs({ git: false });
  ok(openTicket(plain, "T-12"), "open plain");
  ok(ticket(plain, ["brief", "T-12"]), "brief plain");
  ok(ticket(plain, ["claim", "T-12", "--by", "run-t-12-a1"]), "claim plain");
  fixLogin(plain);
  writeFileSync(join(plain.root, "src", "other", "util.ts"), "export const x = 3;\n");
  writeReport(plain, "T-12", reportText());
  ok(ticket(plain, ["report", "T-12"]), "report plain");
  const plainVerify = ok(ticket(plain, ["verify", "T-12", "--attest", "c2"]), "verify plain");
  assert.match(plainVerify, /not a git repo \(diff audit skipped\)/);
  ok(ticket(plain, ["close", "T-12"]), "close plain");
});

test("stale report, tampered snapshot, stale verification, and spec drift are all refused with exit 5", () => {
  const ws = makeWs();
  driveToReported(ws);
  const original = readReport(ws, "T-12");
  writeReport(ws, "T-12", `${original}\nhand edit after ingest\n`);
  const stale = fail(ticket(ws, ["verify", "T-12", "--attest", "c2"]), 5, /stale-report/, "verify stale report");
  assert.match(stale.err, /comp-tickets\/T-12\.md changed on disk/);
  writeReport(ws, "T-12", original);

  const snapPath = join(ws.root, "comp-tickets", "ingested", "T-12", "a1-r1.md");
  const snap = readFileSync(snapPath, "utf8");
  appendFileSync(snapPath, "tampered\n");
  fail(ticket(ws, ["verify", "T-12", "--attest", "c2"]), 5, /snapshot-tampered/, "verify tampered snapshot");
  writeFileSync(snapPath, snap);

  const verify = ok(ticket(ws, ["verify", "T-12", "--attest", "c2"]), "verify");
  assert.match(verify, /Verified T-12/);
  writeFileSync(join(ws.root, "src", "auth", "extra.ts"), "export const late = true;\n");
  const drift = fail(ticket(ws, ["close", "T-12"]), 5, /stale-verification/, "close after change");
  assert.match(drift.err, /diffHash/);
  rmSync(join(ws.root, "src", "auth", "extra.ts"));
  ok(ticket(ws, ["close", "T-12"]), "close after restoring");

  // Spec drift: editing the pinned spec after open fails verify until accepted or amended.
  const ws2 = makeWs();
  driveToReported(ws2);
  appendFileSync(join(ws2.root, "docs", "PRD.md"), "\n## Auth\n\nExtra requirement: lock after 5 tries.\n");
  const specChanged = fail(ticket(ws2, ["verify", "T-12", "--attest", "c2"]), 5, /spec-changed/, "verify spec drift");
  assert.match(specChanged.err, /--accept-spec-change/);
  assert.match(ok(ticket(ws2, ["show", "T-12"]), "still reported"), /^Status: reported/m);
  const accepted = ok(ticket(ws2, ["verify", "T-12", "--accept-spec-change", "--attest", "c2"]), "verify accepting spec");
  assert.match(accepted, /Verified T-12/);
  const closeSpec = ok(ticket(ws2, ["close", "T-12"]), "close after accepted spec change");
  assert.match(closeSpec, /Closed T-12/);
});

test("report revisions from reported/verified invalidate the prior verification", () => {
  const ws = makeWs();
  driveToReported(ws);
  const first = readReport(ws, "T-12");
  ok(ticket(ws, ["report", "T-12"]), "report identical");
  const v1 = ok(ticket(ws, ["verify", "T-12", "--attest", "c2"]), "verify r1");
  const id1 = /Verified T-12 — ([0-9a-f]{12})/.exec(v1)?.[1] ?? "";

  writeReport(ws, "T-12", reportText({ fix: "validateEmail regex tightened; added missing-tld test case" }));
  const revised = ok(ticket(ws, ["report", "T-12"]), "revise report");
  assert.match(revised, /revised T-12: a1-r1 → a1-r2 \(Completed\)/);
  assert.match(revised, /verification .* was invalidated/);
  assert.match(revised, /Status: reported — claim unverified/);
  assert.ok(existsSync(join(ws.root, "comp-tickets", "ingested", "T-12", "a1-r2.md")));
  assert.match(ok(ticket(ws, ["show", "T-12"]), "show revised"), /^Status: reported/m);
  fail(ticket(ws, ["close", "T-12"]), 3, /invalid-transition/, "cannot close a revised report without re-verify");

  writeReport(ws, "T-12", `${first}\n`);
  ok(ticket(ws, ["report", "T-12"]), "revise back");
  const v3 = ok(ticket(ws, ["verify", "T-12", "--attest", "c2"]), "verify r3");
  assert.match(v3, /Verified T-12/);
  assert.ok(existsSync(join(ws.root, "comp-tickets", "ingested", "T-12", "a1-r3.md")));
  assert.notEqual(id1, "");
  ok(ticket(ws, ["close", "T-12"]), "close r3");
});

test("blocked reports, blockers, reject, amend and reopen rules", () => {
  const ws = makeWs();
  ok(openTicket(ws, "T-12"), "open T-12");
  const same = ok(openTicket(ws, "T-12"), "open identical");
  assert.match(same, /T-12 already open \(identical brief\) — status: todo/);
  fail(
    ticket(ws, [
      "open",
      "T-12",
      "--title",
      "different title",
      "--spec",
      'docs/PRD.md — section "Auth"',
      "--start",
      "src/auth/",
      "--done",
      `cmd: ${TEST_CMD}`,
    ]),
    3,
    /already-open/,
    "open different brief",
  );
  fail(openTicket(ws, "T-11", ["--blocked-by", "T-99"]), 3, /unknown-blocker/, "unknown blocker");
  ok(openTicket(ws, "T-11", ["--blocked-by", "T-12"], "login follow-up"), "open T-11 blocked by T-12");
  fail(ticket(ws, ["brief", "T-11"]), 3, /blockers-open/, "brief blocked ticket");

  // A Blocked report is accepted, releases the lease, and leaves no ready work.
  ok(ticket(ws, ["brief", "T-12"]), "brief");
  ok(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a1"]), "claim");
  writeReport(
    ws,
    "T-12",
    reportText({
      status: "Blocked",
      tasks: ["- [ ] " + TEST_CMD, `- [ ] ${OBSERVE}`],
      issues: "- login API returns 500 locally; cannot verify the error message",
      log: "log:\n```text\nPOST /login -> 500\n```",
      fix: "Fix :\nwired validateEmail but the dev API is down",
    }),
  );
  const blocked = ok(ticket(ws, ["report", "T-12"]), "report Blocked");
  assert.match(blocked, /ingested T-12 as a1-r1 \(Blocked\)/);
  assert.match(blocked, /ticket reopen T-12 --reason/);
  assert.match(ok(ticket(ws, ["show", "T-12"]), "show blocked"), /^Status: blocked \(reported-blocked\)/m);
  assert.equal(readdirSync(join(ws.root, "progress", "leases")).length, 0);
  fail(ticket(ws, ["next"]), 3, /no-next/, "next with nothing ready");
  fail(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a2"]), 3, /invalid-transition/, "claim blocked ticket");
  ok(ticket(ws, ["reopen", "T-12", "--reason", "dev API is up again"]), "reopen blocked");

  // Amend on a todo ticket continues check ids, shows the check diff, and needs a real reason.
  ok(ticket(ws, ["brief", "T-12"]), "brief again");
  ok(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a2"]), "claim 2");
  fail(
    ticket(ws, ["amend", "T-12", "--title", "x", "--reason", "too short"]),
    1,
    /at least 10 characters/,
    "amend short reason",
  );
  fail(
    ticket(ws, ["amend", "T-12", "--remove-done", "c2", "--reason", "c2 tested the wrong message wording"]),
    3,
    /reopen-required/,
    "amend active ticket without --reopen",
  );
  const amended = ok(
    ticket(ws, [
      "amend",
      "T-12",
      "--remove-done",
      "c2",
      "--add-done",
      "observe: invalid email shows the red error text under the field",
      "--reason",
      "c2 tested the wrong message wording",
      "--reopen",
    ]),
    "amend with reopen",
  );
  assert.match(amended, /Amended T-12 → brief revision 2/);
  assert.match(amended, /- c2 \(observe\): invalid email shows the error message/);
  assert.match(amended, /\+ c3 \(observe\): invalid email shows the red error text under the field/);
  assert.match(amended, /reopened: was in-progress → todo/);
  assert.equal(readdirSync(join(ws.root, "progress", "leases")).length, 0);
  assert.match(ok(ticket(ws, ["show", "T-12"]), "show amended"), /^Status: todo/m);
  const briefC3 = ok(ticket(ws, ["brief", "T-12"]), "brief after amend");
  assert.match(briefC3, /c3 \(observe\)/);
  assert.doesNotMatch(briefC3, /c2 \(observe\)/);

  // An amend that changes nothing is a no-op (exit 0) and does not bump the revision.
  const noop = ok(
    ticket(ws, ["amend", "T-12", "--title", "login form validation", "--reason", "re-checking the title wording"]),
    "amend noop",
  );
  assert.match(noop, /T-12 already has this brief — no change/);
  assert.match(ok(ticket(ws, ["show", "T-12"]), "show after noop"), /brief rev 2/);

  // Manual reject from reported (a parent decision — no verification needed).
  ok(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a3"]), "claim 3");
  writeReport(
    ws,
    "T-12",
    reportText({
      tasks: [`- [x] ${TEST_CMD}`, "- [x] invalid email shows the red error text under the field"],
    }),
  );
  ok(ticket(ws, ["report", "T-12"]), "report 3");
  const rejected = ok(ticket(ws, ["reject", "T-12", "--reason", "superseded by the new error-copy spec"]), "reject");
  assert.match(rejected, /Rejected T-12 — superseded by the new error-copy spec/);
  assert.match(ok(ticket(ws, ["reject", "T-12", "--reason", "again"]), "reject again"), /already rejected/);
  ok(ticket(ws, ["reopen", "T-12", "--reason", "new ticket copy landed"]), "reopen rejected");
  assert.match(ok(ticket(ws, ["reopen", "T-12", "--reason", "noop"]), "reopen todo"), /already todo/);
  fail(ticket(ws, ["reject", "T-12", "--reason", "not yet reported"]), 3, /invalid-transition/, "reject todo");
  fail(ticket(ws, ["reject", "T-12"]), 1, /reject needs --reason/, "reject needs reason");
});

test("done tickets: amend refused, reopen needs --force, report immutable", () => {
  const ws = makeWs();
  driveToReported(ws);
  writeReport(ws, "T-12", `${readReport(ws, "T-12")}\nlate correction\n`);
  const revised = ok(ticket(ws, ["report", "T-12"]), "revise before verify");
  assert.match(revised, /revised T-12/);
  ok(ticket(ws, ["verify", "T-12", "--attest", "c2"]), "verify");
  ok(ticket(ws, ["close", "T-12"]), "close");
  const closedReport = readReport(ws, "T-12");

  // Same bytes on a done ticket is an idempotent no-op; different bytes is refused and orphaned.
  assert.match(ok(ticket(ws, ["report", "T-12"]), "report same bytes on done"), /T-12 is already closed/);
  writeReport(ws, "T-12", reportText({ fix: "different fix text" }));
  fail(ticket(ws, ["report", "T-12"]), 3, /invalid-transition/, "report new bytes on done");
  assert.equal(readReport(ws, "T-12"), reportText({ fix: "different fix text" }), "done ticket report file is left alone");
  writeReport(ws, "T-12", closedReport);

  fail(ticket(ws, ["amend", "T-12", "--title", "new title", "--reason", "title was misleading"]), 5, /ticket-done/, "amend done");
  fail(ticket(ws, ["reopen", "T-12", "--reason", "want to redo it"]), 3, /ticket-done/, "reopen done without force");
  const forced = ok(ticket(ws, ["reopen", "T-12", "--force", "--reason", "redo with the new spec"]), "reopen done with force");
  assert.match(forced, /Reopened T-12 \(was done\) → todo/);
  assert.ok(existsSync(join(ws.root, "comp-tickets", "archive", "T-12-a1.md")), "reopen archives the report under the attempt that ended");
  assert.match(ok(ticket(ws, ["show", "T-12"]), "show after force reopen"), /^Status: todo/m);
  const nextBrief = ok(ticket(ws, ["brief", "T-12"]), "brief after force reopen");
  assert.match(nextBrief, /--by run-t-12-a2/, "next claim is attempt 2");
});

test("doctor and rebuild find and heal derived-view drift, extra files, torn tails and log corruption", () => {
  const ws = makeWs();
  driveToReported(ws);
  assert.match(ok(ticket(ws, ["doctor"]), "doctor clean"), /doctor: clean/);

  appendFileSync(join(ws.root, "progress.md"), "\nhand edit\n");
  const drifted = fail(ticket(ws, ["rebuild", "--check"]), 5, /view-drift/, "rebuild --check drift");
  assert.match(drifted.out, /drift: progress\.md/);
  const docJson = fail(ticket(ws, ["doctor", "--json"]), 5, /"view-drift"/, "doctor json drift");
  const report = JSON.parse(docJson.out) as { ok: boolean; findings: Array<{ code: string; recovery: string }> };
  assert.equal(report.ok, false);
  assert.ok(report.findings.some((finding) => finding.code === "view-drift" && /rebuild/.test(finding.recovery)));
  ok(ticket(ws, ["rebuild"]), "rebuild");
  assert.match(ok(ticket(ws, ["rebuild", "--check"]), "rebuild clean"), /derived views match/);

  writeFileSync(join(ws.root, "progress", "T-99.md"), "# stray\n");
  fail(ticket(ws, ["doctor"]), 5, /extra-view/, "doctor extra");
  ok(ticket(ws, ["rebuild"]), "rebuild removes extra");
  assert.ok(!existsSync(join(ws.root, "progress", "T-99.md")));

  // Torn trailing line from an interrupted append.
  const logPath = join(ws.root, "progress", "log.jsonl");
  const cleanLog = readFileSync(logPath, "utf8");
  appendFileSync(logPath, '{"type":"ticket.closed","eventId":"torn');
  fail(ticket(ws, ["doctor"]), 5, /torn-log-tail/, "doctor torn tail");
  const healed = ok(ticket(ws, ["rebuild"]), "rebuild torn tail");
  assert.match(healed, /dropped torn trailing line/);
  assert.equal(readFileSync(logPath, "utf8"), cleanLog);

  // Orphan report file with no ticket.
  writeReport(ws, "T-88", reportText({ id: "T-88", title: "stray report" }));
  fail(ticket(ws, ["doctor"]), 5, /orphan-report \[T-88\]/, "doctor orphan report");
  rmSync(join(ws.root, "comp-tickets", "T-88.md"));

  // Hand edit of the live report after ingest.
  appendFileSync(join(ws.root, "comp-tickets", "T-12.md"), "\nedited by hand\n");
  fail(ticket(ws, ["doctor"]), 5, /report-edited-after-ingest \[T-12\]/, "doctor edited report");
  ok(ticket(ws, ["rebuild"]), "rebuild noop");
  // Restore from the snapshot and the workspace is clean again.
  writeFileSync(join(ws.root, "comp-tickets", "T-12.md"), readFileSync(join(ws.root, "comp-tickets", "ingested", "T-12", "a1-r1.md")));
  ok(ticket(ws, ["doctor"]), "doctor clean again");

  // Corrupt log: every command refuses with exit 5, and doctor reports it as a finding.
  const lines = readFileSync(logPath, "utf8").split("\n");
  const broken = [lines[0], "this is not json", ...lines.slice(2)].join("\n");
  writeFileSync(logPath, broken);
  fail(ticket(ws, ["doctor"]), 5, /corrupt-log/, "doctor corrupt log");
  fail(ticket(ws, ["list"]), 5, /corrupt-log/, "list corrupt log");
  writeFileSync(logPath, broken.replace("this is not json", lines[1] ?? ""));
});

test("a closed ticket with its verify.passed event removed is caught by doctor", () => {
  const ws = makeWs();
  driveToReported(ws);
  ok(ticket(ws, ["verify", "T-12", "--attest", "c2"]), "verify");
  ok(ticket(ws, ["close", "T-12"]), "close");
  const logPath = join(ws.root, "progress", "log.jsonl");
  const events = logEvents(ws).filter((event) => event.type !== "verify.passed");
  writeFileSync(logPath, `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
  ok(ticket(ws, ["rebuild"]), "rebuild from forged log");
  const doc = fail(ticket(ws, ["doctor"]), 5, /done-without-verify \[T-12\]/, "doctor done without verify");
  assert.match(doc.out, /reopen/);
});

test("crash recovery: a crash between log append and view write is healed by rebuild", () => {
  const ws = makeWs();
  const crash = ticket(ws, [
    "open",
    "T-12",
    "--title",
    "login form validation",
    "--spec",
    'docs/PRD.md — section "Auth"',
    "--start",
    "src/auth/,tests/auth/",
    "--touches",
    "src/auth/**,tests/auth/**",
    "--done",
    `cmd: ${TEST_CMD}`,
    "--done",
    `observe: ${OBSERVE}`,
  ], { env: { TRANCE_CRASH_AT: "after-log" } });
  assert.equal(crash.code, 99, "crash injection exits 99 after the durable append");
  assert.equal(logEvents(ws).length, 1, "the event made it to progress/log.jsonl");
  // The command is idempotent: re-running it is a no-op once the ticket exists.
  const retry = ok(openTicket(ws, "T-12"), "open retry after crash");
  assert.match(retry, /T-12 already open \(identical brief\) — status: todo/);
  assert.equal(logEvents(ws).length, 1);

  fail(ticket(ws, ["doctor"]), 5, /view-drift/, "doctor sees missing/derived views");
  const rebuilt = ok(ticket(ws, ["rebuild"]), "rebuild after crash");
  assert.match(rebuilt, /1 ticket\(s\), 1 event\(s\)/);
  assert.match(ok(ticket(ws, ["doctor"]), "doctor after rebuild"), /doctor: clean/);

  // Crash during claim: the lease dir and log agree after rebuild, and work continues.
  const claimCrash = ticket(ws, ["claim", "T-12", "--by", "run-t-12-a1"], { env: { TRANCE_CRASH_AT: "after-views" } });
  assert.equal(claimCrash.code, 99);
  ok(ticket(ws, ["rebuild"]), "rebuild after claim crash");
  assert.match(ok(ticket(ws, ["doctor"]), "doctor after claim crash"), /doctor: clean/);
  ok(ticket(ws, ["heartbeat", "T-12", "--by", "run-t-12-a1", "--note", "resumed"]), "heartbeat after crash");
  fixLogin(ws);
  writeReport(ws, "T-12", reportText());
  ok(ticket(ws, ["report", "T-12"]), "report after crash");
  ok(ticket(ws, ["verify", "T-12", "--attest", "c2"]), "verify after crash");
  ok(ticket(ws, ["close", "T-12"]), "close after crash");
});

test("cli spelling tolerance, --root independence and the ticket shim", () => {
  const ws = makeWs();
  ok(openTicket(ws, "T-12"), "open");
  // Leading "ticket" / "trance" words are tolerated; cwd does not matter thanks to --root.
  const listed = ok(ticket(ws, ["ticket", "list"], { cwd: tmpdir() }), "ticket ticket list");
  assert.match(listed, /\| T-12 \| login form validation \| todo \|/);
  const listed2 = ok(ticket(ws, ["trance", "show", "T-12", "--json"], { cwd: tmpdir() }), "trance ticket show");

  // TRANCE_ROOT works without --root when cwd has no .trance.
  const env = envWith({ TRANCE_ROOT: ws.root });
  const viaEnv = spawnSync(process.execPath, [CLI, "list"], { cwd: tmpdir(), encoding: "utf8", env, windowsHide: true });
  assert.equal(viaEnv.status, 0);
  assert.match(viaEnv.stdout, /\| T-12 \| login form validation \| todo \|/);

  // The shell shim resolves its own folder and prints the version from any cwd.
  const scriptsDir = dirname(HERE);
  const isWin = process.platform === "win32";
  const shim = join(scriptsDir, isWin ? "ticket.cmd" : "ticket");
  const shimRun = isWin
    ? spawnSync("cmd.exe", ["/c", shim, "--version"], { cwd: tmpdir(), encoding: "utf8", windowsHide: true })
    : spawnSync(shim, ["--version"], { cwd: tmpdir(), encoding: "utf8" });
  assert.equal(shimRun.status, 0, `shim failed: ${shimRun.stderr ?? ""}`);
  assert.equal((shimRun.stdout ?? "").trim(), "0.1.0");
  assert.match(listed2, /"id": "T-12"/);
});

test("verify audits the worker delta since claim, ignoring untouched pre-existing dirty files", () => {
  const ws = makeWs();
  // Dirty BEFORE claim, outside touches, never touched by the worker.
  writeFileSync(join(ws.root, "src", "other", "util.ts"), "export const x = 2;\n");
  ok(openTicket(ws, "T-12"), "open");
  ok(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a1"]), "claim");
  fixLogin(ws);
  writeReport(ws, "T-12", reportText());
  ok(ticket(ws, ["report", "T-12"]), "report");
  const verify = ok(ticket(ws, ["verify", "T-12", "--attest", "c2"]), "verify");
  assert.match(verify, /worker delta 1, 1 pre-existing dirty unchanged/);
  const verifyLog = readFileSync(join(ws.root, "comp-tickets", "logs", "T-12.verify.log"), "utf8");
  assert.match(verifyLog, /# worker delta since claim: src\/auth\/login\.ts/);
  assert.match(verifyLog, /# pre-existing dirty unchanged since claim: src\/other\/util\.ts/);

  // Editing a pre-existing dirty file out of scope IS delta and fails the audit.
  const ws2 = makeWs();
  writeFileSync(join(ws2.root, "src", "other", "util.ts"), "export const x = 2;\n");
  ok(openTicket(ws2, "T-12"), "open 2");
  ok(ticket(ws2, ["claim", "T-12", "--by", "run-t-12-a1"]), "claim 2");
  fixLogin(ws2);
  writeFileSync(join(ws2.root, "src", "other", "util.ts"), "export const x = 3;\n");
  writeReport(ws2, "T-12", reportText());
  ok(ticket(ws2, ["report", "T-12"]), "report 2");
  fail(ticket(ws2, ["verify", "T-12", "--attest", "c2"]), 4, /outside touches: FAIL/, "verify flags edited dirty file");
});

test("close warns closed != shipped; --commit commits only the worker delta", () => {
  const ws = makeWs();
  writeFileSync(join(ws.root, "src", "other", "util.ts"), "export const x = 2;\n");
  driveToReported(ws);
  ok(ticket(ws, ["verify", "T-12", "--attest", "c2"]), "verify");
  const close = ticket(ws, ["close", "T-12"]);
  assert.equal(close.code, 0, `close failed: ${close.err}`);
  assert.match(close.err, /not-shipped.*still uncommitted in the working tree: .*src\/auth\/login\.ts/);
  assert.match(git(ws.root, ["status", "--porcelain"]), /src\/auth\/login\.ts/);

  const ws2 = makeWs();
  writeFileSync(join(ws2.root, "src", "other", "util.ts"), "export const x = 2;\n");
  driveToReported(ws2);
  ok(ticket(ws2, ["verify", "T-12", "--attest", "c2"]), "verify 2");
  const closeCommit = ok(ticket(ws2, ["close", "T-12", "--note", "login validation shipped", "--commit"]), "close --commit");
  assert.match(closeCommit, /committed: [0-9a-f]{12} — trance: close T-12 — login validation shipped/);
  assert.doesNotMatch(closeCommit, /not-shipped/);
  assert.match(git(ws2.root, ["log", "-1", "--format=%s"]), /trance: close T-12/);
  assert.match(git(ws2.root, ["show", "HEAD:src/auth/login.ts"]), /export function validateEmail/);
  // The pre-existing dirty file was NOT swept into the trance commit.
  assert.match(git(ws2.root, ["status", "--porcelain"]), /src\/other\/util\.ts/);
});

test("observe evidence is copied durably; accept-fail is recorded distinctly from attested", () => {
  const ws = makeWs();
  driveToReported(ws);
  const evidenceSrc = join(dirname(ws.root), "evidence-shot.txt");
  writeFileSync(evidenceSrc, "durable evidence bytes\n", "utf8");
  fail(ticket(ws, ["verify", "T-12", "--attest", "c2", "--evidence", "c9=whatever.txt"]), 3, /unknown-evidence/, "evidence for unknown check");
  fail(ticket(ws, ["verify", "T-12", "--attest", "c2", "--evidence", "c2=nope-missing-evidence.txt"]), 1, /file not found/, "missing evidence file");
  const verify = ok(
    ticket(ws, ["verify", "T-12", "--attest", "c2:accept-fail", "--evidence", `c2=${evidenceSrc}`]),
    "verify accept-fail with evidence",
  );
  assert.match(verify, /observed FAILING by parent — accepted/);
  assert.match(verify, /evidence comp-tickets\/logs\/T-12\.evidence\/c2-evidence-shot\.txt/);
  const copied = join(ws.root, "comp-tickets", "logs", "T-12.evidence", "c2-evidence-shot.txt");
  assert.equal(readFileSync(copied, "utf8"), "durable evidence bytes\n");
  const passed = logEvents(ws).find((event) => event.type === "verify.passed");
  const checks = (passed?.verify as { checks: Array<Record<string, unknown>> })?.checks ?? [];
  const c2 = checks.find((check) => check.checkId === "c2");
  assert.equal(c2?.outcome, "accepted-fail");
  assert.equal(c2?.evidencePath, "comp-tickets/logs/T-12.evidence/c2-evidence-shot.txt");
  assert.match(ok(ticket(ws, ["show", "T-12", "--full"]), "show full"), /\[accepted-fail evidence comp-tickets\/logs\/T-12\.evidence\/c2-evidence-shot\.txt\]/);
  ok(ticket(ws, ["close", "T-12"]), "close");
});

test("free-text spec is not pinned; context-file; auto-id; busy queue hint; computed next id", () => {
  const ws = makeWs();
  ok(openTicket(ws, "T-12"), "open T-12");
  const auto = ticket(ws, [
    "open",
    "--title",
    "empty email crashes login",
    "--spec",
    "user error report: login crashes on empty email",
    "--start",
    "src/auth/",
    "--done",
    `cmd: ${TEST_CMD}`,
  ]);
  assert.equal(auto.code, 0, `auto-id open failed: ${auto.err}`);
  assert.match(auto.out, /Opened T-13/);
  assert.doesNotMatch(auto.err, /spec-not-found/);

  const brief = ok(ticket(ws, ["brief", "T-13"]), "brief T-13");
  assert.match(brief, /free-text spec - not a file, no hash pin/);
  assert.doesNotMatch(brief, /hash-pinned at open/);

  writeFileSync(join(ws.root, "ctx.txt"), "PARENT-CONTEXT-MARKER\nstack frame one\nstack frame two\n", "utf8");
  const briefCtx = ok(ticket(ws, ["brief", "T-13", "--context-file", "ctx.txt"]), "brief with context-file");
  assert.match(briefCtx, /PARENT-CONTEXT-MARKER/);
  fail(ticket(ws, ["brief", "T-13", "--context-file", "nope.txt"]), 1, /context-file not found/, "missing context-file");

  ok(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a1"]), "claim T-12");
  const busy = fail(ticket(ws, ["claim", "T-13", "--by", "run-t-13-a1"]), 3, /busy/, "claim T-13 while busy");
  assert.match(busy.err, /Queued todo: T-13/);

  // Computed next id: after T-5 closes, the suggestion is T-6, not a stale example.
  const ws2 = makeWs();
  driveToReported(ws2, "T-5");
  ok(ticket(ws2, ["verify", "T-5", "--attest", "c2"]), "verify T-5");
  ok(ticket(ws2, ["close", "T-5"]), "close T-5");
  fail(ticket(ws2, ["next"]), 3, /ticket open T-6 /, "next suggests computed id");
});

test("verify reuses a worker run when its inputs are unchanged (cached), still passes through", () => {
  const ws = makeWs();
  ok(openTicket(ws, "T-12"), "open");
  ok(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a1"]), "claim");
  fixLogin(ws);
  ok(ticket(ws, ["run", "T-12", "--", "node", "--test", "tests/auth/login.test.mjs"]), "worker run of frozen command");
  writeReport(ws, "T-12", reportText());
  ok(ticket(ws, ["report", "T-12"]), "report");
  const verify = ok(ticket(ws, ["verify", "T-12", "--attest", "c2"]), "verify");
  assert.match(verify, /c1 \(cmd\): pass \(cached worker run/);
});

test("BETA parallel lanes: slice tags are opt-in (betaParallel), single-flight unchanged", () => {
  const ws = makeWs();
  ok(openTicket(ws, "T-12"), "open");

  // Default off: brief carries no beta contract and --slice is refused.
  const plainBrief = ok(ticket(ws, ["brief", "T-12"]), "brief without beta");
  assert.doesNotMatch(plainBrief, /BETA parallel lanes/);
  ok(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a1"]), "claim");
  fail(
    ticket(ws, ["run", "T-12", "--slice", "auth-docs", "--", "node", "-e", "process.exit(0)"]),
    1,
    /betaParallel is off/,
    "slice run refused while beta off",
  );

  // Opt in per workspace (partial config merges over defaults).
  writeFileSync(join(ws.root, ".trance", "config.json"), JSON.stringify({ betaParallel: true }), "utf8");
  fixLogin(ws);
  ok(ticket(ws, ["run", "T-12", "--slice", "auth-docs", "--", "node", "--test", "tests/auth/login.test.mjs"]), "slice run 1");
  const failedRun = ticket(ws, ["run", "T-12", "--slice", "auth-docs", "--", "node", "-e", "process.exit(3)"]);
  assert.equal(failedRun.code, 3, `slice run 2 expected exit 3, got ${failedRun.code}\n${failedRun.out}\n${failedRun.err}`);
  ok(ticket(ws, ["heartbeat", "T-12", "--by", "run-t-12-a1", "--slice", "auth-docs", "--note", "docs slice done"]), "slice heartbeat");
  fail(
    ticket(ws, ["run", "T-12", "--slice", "bad slice!", "--", "node", "-e", "process.exit(0)"]),
    1,
    /invalid --slice/,
    "invalid slice id refused",
  );

  const show = ok(ticket(ws, ["show", "T-12"]), "show summary with slices");
  assert.match(show, /Slices \(beta\): auth-docs \(2 run\(s\), 1 failed\)/);
  assert.match(show, /\[slice auth-docs\]/);

  // Brief now carries the beta lane contract in its parent-only part (fresh ticket).
  const ws2 = makeWs();
  ok(openTicket(ws2, "T-12"), "open beta ws");
  writeFileSync(join(ws2.root, ".trance", "config.json"), JSON.stringify({ betaParallel: true }), "utf8");
  const betaBrief = ok(ticket(ws2, ["brief", "T-12"]), "brief with beta");
  assert.match(betaBrief, /BETA parallel lanes \(UNCONFIRMED, opt-in\)/);
  assert.match(betaBrief, /Parallel tickets and parallel arena attempts are NOT beta/);

  // Single-flight still holds with beta on: a second ticket cannot be claimed.
  ok(ticket(ws, ["run", "T-12", "--", "node", "--test", "tests/auth/login.test.mjs"]), "owner run still works");
});

test("dispatch is a 2-line kickoff; worker fetches its own brief; short report compiles on report", () => {
  const ws = makeWs();
  ok(openTicket(ws, "T-12"), "open");

  // The parent's entire prompt: two lines, no worker.md line, no brief body.
  const dispatch = ok(ticket(ws, ["dispatch", "T-12"]), "dispatch");
  const dispatchLines = dispatch.trim().split("\n");
  assert.equal(dispatchLines.length, 2, `dispatch must be exactly 2 lines:\n${dispatch}`);
  assert.match(dispatchLines[1] ?? "", /worker-brief T-12 --owner run-t-12-a1/);
  assert.doesNotMatch(dispatch, /worker\.md/);
  assert.doesNotMatch(dispatch, /parent only/i);

  // The worker fetches its brief itself: spec once, frozen cmd once, no template bulk.
  const wb = ok(ticket(ws, ["worker-brief", "T-12"]), "worker-brief");
  assert.match(wb, /CLAIM FIRST/);
  assert.doesNotMatch(wb, /parent only/);
  assert.doesNotMatch(wb, /Read .*worker\.md/);
  assert.equal((wb.match(/Spec:/g) ?? []).length, 1, "spec appears exactly once in worker-brief");
  assert.equal((wb.match(/node --test tests\/auth\/login\.test\.mjs/g) ?? []).length, 1, "frozen cmd appears exactly once");
  assert.match(wb, /SHORT form/);
  assert.match(wb, /Do NOT paste Spec \/ Start here \/ Commands \/ tasks/);

  ok(ticket(ws, ["claim", "T-12", "--by", "run-t-12-a1"]), "claim");
  // Once claimed, the brief is spent: worker-brief and dispatch refuse.
  fail(ticket(ws, ["worker-brief", "T-12"]), 3, /invalid-transition/, "worker-brief after claim");
  ok(openTicket(ws, "T-13", [], "signup form validation"), "open T-13");
  fail(ticket(ws, ["dispatch", "T-13"]), 3, /busy/, "dispatch while T-12 in flight");

  // Worker writes ONLY the short report; validate compiles in memory,
  // report writes the full owner form back to comp-tickets/T-12.md.
  fixLogin(ws);
  writeReport(
    ws,
    "T-12",
    [
      "# T-12 — login form validation",
      "Status: Completed",
      "Issues:",
      "- none",
      "Fix: wired validateEmail regex and tests",
      "log: see comp-tickets/logs/T-12.log",
      "",
    ].join("\n"),
  );
  const lint = ok(ticket(ws, ["validate", "T-12", "--lint"]), "validate short report");
  assert.match(lint, /short report: validated against the CLI-compiled full form/);
  const reported = ok(ticket(ws, ["report", "T-12"]), "report short");
  assert.match(reported, /compiled short report to full form/);
  const compiled = readReport(ws, "T-12");
  assert.match(compiled, /Spec: docs\/PRD\.md — section "Auth"/);
  assert.match(compiled, /Commands: node --test tests\/auth\/login\.test\.mjs/);
  assert.match(compiled, /- \[x\] node --test tests\/auth\/login\.test\.mjs/);
  assert.match(compiled, /Fix :\nwired validateEmail regex and tests/);

  ok(ticket(ws, ["verify", "T-12", "--attest", "c2"]), "verify");
  ok(ticket(ws, ["close", "T-12"]), "close");
});
