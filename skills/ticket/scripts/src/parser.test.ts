import { test } from "node:test";
import assert from "node:assert/strict";
import { compileShortReport, fixReport, isShortReport, normalizeStatus, validateReport, type ValidateContext } from "./parser.ts";
import type { DoneWhenCheck } from "./types.ts";

const CHECKS: readonly DoneWhenCheck[] = [
  { checkId: "c1", kind: "cmd", text: "pnpm test tests/auth/login.test.ts" },
  { checkId: "c2", kind: "observe", text: "invalid email shows the error message" },
];

const CTX: ValidateContext = { ticketId: "T-12", checks: CHECKS };

/** The owner's exact report shape, filled in with a real result. */
function goodReport(overrides: Partial<Record<string, string>> = {}): string {
  const fields: Record<string, string> = {
    title: "# T-12 — login form validation",
    status: "Status: Completed",
    spec: 'Spec: docs/PRD.md — section "Auth"',
    start: "Start here: src/auth/, tests/auth/",
    commands: "Commands: pnpm test tests/auth/login.test.ts",
    tasks: "tasks done :\n- [x] pnpm test tests/auth/login.test.ts\n- [x] invalid email shows the error message",
    issues: "Issues :\n- none",
    log: "log:\n```text\n# tests 2\n# pass 2\n```",
    fix: "Fix :\nvalidateEmail tightened in src/auth/login.ts",
  };
  Object.assign(fields, overrides);
  return `${fields.title}\n${fields.status}\n${fields.spec}\n${fields.start}\n${fields.commands}\n${fields.tasks}\n\n${fields.issues}\n\n${fields.log}\n\n${fields.fix}\n`;
}

function codes(text: string, ctx: ValidateContext = CTX): string[] {
  return validateReport(text, ctx).diagnostics.map((d) => d.code);
}

function errors(text: string, ctx: ValidateContext = CTX): string[] {
  return validateReport(text, ctx)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => d.code);
}

test("owner's filled report shape validates cleanly (0 errors, 0 warnings)", () => {
  const result = validateReport(goodReport(), CTX);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.errorCount, 0);
  assert.equal(result.warningCount, 0);
  assert.equal(result.report.ticketId, "T-12");
  assert.equal(result.report.title, "login form validation");
  assert.equal(result.report.status, "Completed");
  assert.equal(result.report.spec, 'docs/PRD.md — section "Auth"');
  assert.deepEqual(result.report.startHere, ["src/auth/", "tests/auth/"]);
  assert.deepEqual(result.report.commands, ["pnpm test tests/auth/login.test.ts"]);
  assert.deepEqual(
    result.report.tasks.map((task) => [task.text, task.checked]),
    [
      ["pnpm test tests/auth/login.test.ts", true],
      ["invalid email shows the error message", true],
    ],
  );
  assert.deepEqual(result.report.issues, ["none"]);
  assert.equal(result.report.log, "# tests 2\n# pass 2");
  assert.equal(result.report.fix, "validateEmail tightened in src/auth/login.ts");
});

test("owner's literal unfilled template is rejected: {logs} placeholder and fake Issues are flagged", () => {
  const template = [
    "# T-12 — login form validation",
    "Status: Completed",
    'Spec: docs/PRD.md — section "Auth"',
    "Start here: src/auth/, tests/auth/",
    "Commands: pnpm test tests/auth/login.test.ts",
    "tasks done :",
    "- [x] invalid email shows the error message",
    "- [x] test command passes",
    "",
    "Issues :",
    "- discription",
    "",
    "log ```{logs}```",
    "",
    "Fix :",
    ".......",
  ].join("\n");
  const result = validateReport(template, { ticketId: "T-12" });
  const errorCodes = result.diagnostics.filter((d) => d.severity === "error").map((d) => d.code);
  const warningCodes = result.diagnostics.filter((d) => d.severity === "warning").map((d) => d.code);
  assert.ok(errorCodes.includes("R031"), `expected {logs} placeholder error, got ${errorCodes.join(",")}`);
  assert.ok(warningCodes.includes("R031"), "placeholder Issues should warn");
  assert.ok(warningCodes.includes("R070"), "dots-only Fix should warn");
  assert.equal(result.report.log, "{logs}");
  assert.deepEqual(result.report.issues, ["discription"]);
  assert.equal(result.report.fix, ".......");
});

test("Status parsing is lenient on form and case", () => {
  for (const raw of ["completed", "Completed", "COMPLETED"]) {
    assert.equal(normalizeStatus(raw), "Completed");
  }
  assert.equal(normalizeStatus("needs review"), "Needs-review");
  assert.equal(normalizeStatus("NEEDS_REVIEW"), "Needs-review");
  assert.equal(normalizeStatus("blocked"), "Blocked");
  assert.equal(normalizeStatus("Failed"), "Failed");
  assert.equal(normalizeStatus("done"), null);
  const result = validateReport(goodReport({ status: "status: completed" }), CTX);
  assert.equal(result.errorCount, 0);
  assert.equal(result.report.status, "Completed");
});

test("R001/R010: title line required and must name the right ticket", () => {
  assert.ok(errors("").includes("R001"));
  assert.ok(errors("Status: Completed\nFoo\n").includes("R001"));
  const wrong = errors(goodReport({ title: "# T-99 — login form validation" }));
  assert.ok(wrong.includes("R010"));
  const dashTitle = validateReport(goodReport({ title: "# T-12 - login form validation" }), CTX);
  assert.equal(dashTitle.errorCount, 0);
  const enDash = validateReport(goodReport({ title: "# T-12 – login form validation" }), CTX);
  assert.equal(enDash.errorCount, 0);
});

test("R002/R003: Status must exist and be one of the four values; duplicates warn", () => {
  assert.ok(errors(goodReport({ status: "" })).includes("R002"));
  const bad = validateReport(goodReport({ status: "Status: Done" }), CTX);
  assert.ok(bad.diagnostics.some((d) => d.code === "R002" && d.severity === "error"));
  const dup = validateReport(goodReport({ status: "Status: Failed\nStatus: Completed" }), CTX);
  assert.ok(dup.diagnostics.some((d) => d.code === "R003" && d.severity === "warning"));
  assert.equal(dup.report.status, "Completed");
});

test("R011/R012/R013: Completed needs Spec, Start here and Commands", () => {
  assert.ok(errors(goodReport({ spec: "Spec:" })).includes("R011"));
  assert.ok(errors(goodReport({ start: "Start here:" })).includes("R012"));
  assert.ok(errors(goodReport({ commands: "Commands:" })).includes("R013"));
  // Needs-review still needs Spec and Start here, but Commands is optional.
  const review = validateReport(goodReport({ status: "Status: Needs-review", commands: "Commands:" }), CTX);
  assert.deepEqual(errors(goodReport({ status: "Status: Needs-review", commands: "Commands:" })), []);
  assert.equal(review.report.status, "Needs-review");
});

test("R020/R021/R022: frozen checks must be present, checked and verbatim on Completed", () => {
  const missing = validateReport(
    goodReport({ tasks: "tasks done :\n- [x] pnpm test tests/auth/login.test.ts" }),
    CTX,
  );
  assert.ok(missing.diagnostics.some((d) => d.code === "R020" && d.severity === "error"));

  const unchecked = validateReport(
    goodReport({
      tasks: "tasks done :\n- [x] pnpm test tests/auth/login.test.ts\n- [ ] invalid email shows the error message",
    }),
    CTX,
  );
  assert.ok(unchecked.diagnostics.some((d) => d.code === "R020" && d.severity === "error"));
  assert.equal(unchecked.errorCount, 1);

  const loose = validateReport(
    goodReport({
      tasks:
        "tasks done :\n- [x] pnpm test tests/auth/login.test.ts exits 0\n- [x] invalid email shows the error message",
    }),
    CTX,
  );
  assert.equal(loose.errorCount, 0);
  assert.ok(loose.diagnostics.some((d) => d.code === "R021" && d.severity === "warning"));

  const extra = validateReport(
    goodReport({
      tasks:
        "tasks done :\n- [x] pnpm test tests/auth/login.test.ts\n- [x] invalid email shows the error message\n- [x] also wrote docs",
    }),
    CTX,
  );
  assert.equal(extra.errorCount, 0);
  assert.ok(extra.diagnostics.some((d) => d.code === "R022" && d.severity === "warning"));
});

test("Needs-review may leave a frozen check unchecked or missing, but must not lie about checks", () => {
  const review = validateReport(
    goodReport({
      status: "Status: Needs-review",
      tasks: "tasks done :\n- [x] pnpm test tests/auth/login.test.ts\n- [ ] invalid email shows the error message",
    }),
    CTX,
  );
  assert.equal(review.errorCount, 0);
  assert.ok(!codes(goodReport({ status: "Status: Needs-review" }), CTX).some((c) => c.startsWith("R02")));
});

test("R030/R031: Blocked and Failed need a concrete issue; full-shape reports flag placeholder junk", () => {
  const blockedNoIssue = validateReport(
    "# T-12 — login form validation\nStatus: Blocked\n\nIssues :\n- none\n\nlog:\n```\nwaiting\n```\n",
    CTX,
  );
  assert.ok(blockedNoIssue.diagnostics.some((d) => d.code === "R030" && d.severity === "error"));

  const blocked = validateReport(
    "# T-12 — login form validation\nStatus: Blocked\n\nIssues :\n- login API returns 500, cannot test\n\nlog:\n```\n500\n```\n",
    CTX,
  );
  assert.deepEqual(blocked.diagnostics, []);
  assert.equal(blocked.report.status, "Blocked");

  const failed = validateReport("# T-12 — login form validation\nStatus: Failed\n\nIssues :\n- discription\n", CTX);
  assert.ok(failed.diagnostics.some((d) => d.code === "R030" && d.severity === "error"));

  const junk = validateReport(goodReport({ issues: "Issues :\n- discription" }), CTX);
  assert.ok(junk.diagnostics.some((d) => d.code === "R031" && d.severity === "warning"));
  assert.equal(junk.errorCount, 0);

  for (const ok of ["- none", "- n/a", "- no issues"]) {
    const clean = validateReport(goodReport({ issues: `Issues :\n${ok}` }), CTX);
    assert.ok(!clean.diagnostics.some((d) => d.code === "R031"), `"${ok}" should be accepted silently`);
  }
});

test("R040/R041: fenced log must close; empty log needs a pointer to comp-tickets/logs/", () => {
  const unclosed = [
    "# T-12 — login form validation",
    "Status: Completed",
    'Spec: docs/PRD.md — section "Auth"',
    "Start here: src/auth/, tests/auth/",
    "Commands: pnpm test tests/auth/login.test.ts",
    "tasks done :",
    "- [x] pnpm test tests/auth/login.test.ts",
    "- [x] invalid email shows the error message",
    "",
    "log:",
    "```text",
    "# tests 2",
  ].join("\n");
  const unclosedResult = validateReport(unclosed, CTX);
  assert.ok(unclosedResult.diagnostics.some((d) => d.code === "R040" && d.severity === "error"));
  assert.equal(unclosedResult.report.log, "# tests 2");
  assert.ok(unclosedResult.diagnostics.some((d) => d.code === "R070"));

  const empty = validateReport(goodReport({ log: "log:\n```text\n```" }), CTX);
  assert.ok(empty.diagnostics.some((d) => d.code === "R041" && d.severity === "error"));

  const pointer = validateReport(
    goodReport({ log: "log: see comp-tickets/logs/T-12.log", fix: "Fix :\n- none" }),
    CTX,
  );
  assert.equal(pointer.errorCount, 0);
  assert.equal(pointer.report.log, "see comp-tickets/logs/T-12.log");

  const inline = validateReport(goodReport({ log: "log ```test output line```" }), CTX);
  assert.equal(inline.errorCount, 0);
  assert.equal(inline.report.log, "test output line");
});

test("R050/R060: oversized log or envelope warns; secrets warn everywhere", () => {
  const longLog = Array.from({ length: 18 }, (_, i) => `line ${i + 1}`).join("\n");
  const bigLog = validateReport(goodReport({ log: `log:\n\`\`\`text\n${longLog}\n\`\`\`` }), CTX);
  assert.ok(bigLog.diagnostics.some((d) => d.code === "R050" && d.severity === "warning"));

  const filler = Array.from({ length: 26 }, (_, i) => `note ${i}`).join("\n");
  const bigEnvelope = validateReport(goodReport({ fix: `Fix :\n${filler}` }), CTX);
  assert.ok(bigEnvelope.diagnostics.some((d) => d.code === "R050" && d.severity === "warning"));

  const secret = validateReport(goodReport({ fix: "Fix :\nused token ghp_abcdefghijk in shell" }), CTX);
  assert.ok(secret.diagnostics.some((d) => d.code === "R060" && d.severity === "warning"));
});

test("R070: Fix section must be present and substantive on Completed", () => {
  for (const fix of ["", "Fix :", "Fix :\n.......", "Fix :\n- none"]) {
    const result = validateReport(goodReport({ fix: fix === "" ? "" : fix }), CTX);
    if (fix === "") {
      assert.ok(result.diagnostics.some((d) => d.code === "R070"), "missing Fix should warn");
    } else if (fix.includes("none")) {
      assert.ok(!result.diagnostics.some((d) => d.code === "R070"), "Fix: - none is a real answer");
    } else {
      assert.ok(result.diagnostics.some((d) => d.code === "R070"), `"${fix}" should be treated as placeholder`);
    }
  }
});

test("R100: --lint flags unrecognised lines and stray lines inside tasks done", () => {
  const text = goodReport().replace("Status: Completed", "free prose the parser does not know\nStatus: Completed");
  assert.ok(!codes(text).includes("R100"), "unknown lines are tolerated without lint");
  const linted = validateReport(text, { ...CTX, strict: true });
  assert.ok(linted.diagnostics.some((d) => d.code === "R100" && d.severity === "info" && d.line > 0));
  assert.equal(linted.errorCount, 0);
});

test("BOM and CRLF files validate the same as LF", () => {
  const crlf = `\uFEFF${goodReport().replace(/\n/g, "\r\n")}`;
  const result = validateReport(crlf, CTX);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.report.log, "# tests 2\n# pass 2");
});

test("fixReport normalizes mechanical formatting and is idempotent", () => {
  const messy = [
    "# T-12 — login form validation   ",
    "status : completed  ",
    'spec : docs/PRD.md — section "Auth"',
    "start_here :src/auth/, tests/auth/",
    "command : pnpm test tests/auth/login.test.ts",
    "tasks done",
    "* [X]   pnpm test tests/auth/login.test.ts   ",
    "- [] invalid email shows the error message",
    "",
    "Issues",
    "- none",
    "",
    "log ```{logs}```",
    "",
    "Fix :",
    ".......",
  ].join("\n");
  const fixed = fixReport(messy);
  assert.equal(
    fixed,
    [
      "# T-12 — login form validation",
      "Status: Completed",
      'Spec: docs/PRD.md — section "Auth"',
      "Start here: src/auth/, tests/auth/",
      "Commands: pnpm test tests/auth/login.test.ts",
      "tasks done :",
      "- [x] pnpm test tests/auth/login.test.ts",
      "- [] invalid email shows the error message",
      "",
      "Issues :",
      "- none",
      "",
      "log:",
      "```text",
      "{logs}",
      "```",
      "",
      "Fix :",
      ".......",
      "",
    ].join("\n"),
  );
  assert.equal(fixReport(fixed), fixed, "fixReport must be idempotent");
  // Mechanical fixes never invent content: the placeholder survives and is still caught.
  assert.ok(errors(fixed).includes("R031"));
});

test("R050: one enormous single line and an over-long envelope warn by chars, not just lines", () => {
  const longFix = goodReport({ fix: `Fix :\n${"x".repeat(250)}` });
  const longResult = validateReport(longFix, CTX);
  assert.equal(longResult.errorCount, 0, "char caps are warnings, not errors");
  assert.ok(
    longResult.diagnostics.some((d) => d.code === "R050" && d.message.includes("single-line cap 200")),
    `expected single-line R050, got ${JSON.stringify(longResult.diagnostics)}`,
  );

  const manyLines = Array.from({ length: 30 }, () => "y".repeat(100)).join("\n");
  const wideResult = validateReport(goodReport({ fix: `Fix :\n${manyLines}` }), CTX);
  assert.ok(
    wideResult.diagnostics.some((d) => d.code === "R050" && d.message.includes("chars (cap 2000)")),
    `expected envelope-chars R050, got ${JSON.stringify(wideResult.diagnostics)}`,
  );
});

test("short worker report compiles to the full owner form from frozen ticket data", () => {
  const ctx = {
    ticketId: "T-12",
    title: "login form validation",
    spec: 'docs/PRD.md — section "Auth"',
    startHere: ["src/auth/", "tests/auth/"],
    checks: CHECKS,
  };
  const short = [
    "# T-12 — login form validation",
    "Status: Completed",
    "Issues:",
    "- none",
    "Fix: wired validateEmail regex and tests",
    "log: see comp-tickets/logs/T-12.log",
    "",
  ].join("\n");
  assert.ok(isShortReport(short), "short form detected");
  assert.equal(isShortReport(goodReport()), false, "full form is not short");

  const compiled = compileShortReport(short, ctx);
  assert.ok(compiled !== null, "compiled output produced");
  const result = validateReport(compiled, CTX);
  assert.equal(result.errorCount, 0, `compiled form must validate: ${JSON.stringify(result.diagnostics)}`);
  assert.match(compiled, /Spec: docs\/PRD\.md — section "Auth"/);
  assert.match(compiled, /Commands: pnpm test tests\/auth\/login\.test\.ts/);
  assert.match(compiled, /- \[x\] pnpm test tests\/auth\/login\.test\.ts/);
  assert.match(compiled, /- \[x\] invalid email shows the error message/);
  assert.match(compiled, /Fix :\nwired validateEmail regex and tests/);

  // Needs-review: only ids on the Done: line are checked.
  const needsReview = compileShortReport(`${short.replace("Completed", "Needs-review")}Done: c1\n`, ctx);
  assert.ok(needsReview !== null);
  assert.match(needsReview, /- \[x\] pnpm test tests\/auth\/login\.test\.ts/);
  assert.match(needsReview, /- \[ \] invalid email shows the error message/);

  // Blocked/Failed minimal reports are never compiled.
  assert.equal(compileShortReport(short.replace("Completed", "Blocked"), ctx), null);
});
