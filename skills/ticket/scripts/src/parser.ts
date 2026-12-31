import type {
  Diagnostic,
  DoneWhenCheck,
  ParsedReport,
  ParsedTask,
  ReportStatus,
  ValidationResult,
} from "./types.ts";

export interface ValidateContext {
  readonly ticketId?: string;
  readonly checks?: readonly DoneWhenCheck[];
  readonly strict?: boolean;
  readonly maxReportLines?: number;
  readonly maxReportChars?: number;
  readonly maxLogLines?: number;
  readonly maxLogChars?: number;
  readonly maxStrongReportLines?: number;
}

const TITLE_RE = /^#\s+([A-Za-z]+-\d+)\s*[—–-]\s+(.+?)\s*$/;
const STATUS_RE = /^\s*status\s*:\s*(.*?)\s*$/i;
const SPEC_RE = /^\s*spec\s*:\s*(.*?)\s*$/i;
const START_RE = /^\s*start[\s_-]+here\s*:\s*(.*?)\s*$/i;
const COMMANDS_RE = /^\s*commands?\s*:\s*(.*?)\s*$/i;
const TASKS_RE = /^\s*tasks?\s+done\s*:?\s*$/i;
const ISSUES_RE = /^\s*issues?\s*:\s*(.*?)\s*$/i;
const ISSUES_BARE_RE = /^\s*issues?\s*$/i;
const LOG_INLINE_RE = /^\s*log\s*:?\s*```(.*)```\s*$/i;
const LOG_FENCE_OPEN_RE = /^\s*log\s*:?\s*```\s*([A-Za-z0-9_-]*)\s*$/i;
const LOG_HEADER_RE = /^\s*log\s*:?\s*$/i;
const LOG_COLON_RE = /^\s*log\s*:\s*(.*?)\s*$/i;
const FIX_RE = /^\s*fix\s*:\s*(.*?)\s*$/i;
const FIX_BARE_RE = /^\s*fix\s*$/i;
const TASK_RE = /^\s*[-*]\s*\[([ xX])\]\s*(.+?)\s*$/;
const FENCE_OPEN_RE = /^\s*```\s*([A-Za-z0-9_-]*)\s*$/;
const FENCE_CLOSE_RE = /^\s*```\s*$/;
const BULLET_RE = /^\s*(?:[-*]|\d+[.)])\s+(.*?)\s*$/;
const SECRET_RES: readonly RegExp[] = [
  /sk-[A-Za-z0-9_-]{8,}/,
  /ghp_[A-Za-z0-9]{8,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /(?:PASSWORD|PASSWD|SECRET|TOKEN)\s*=\s*\S+/i,
];
const PLACEHOLDER_ISSUES = new Set([
  "discription",
  "description",
  "...",
  "....",
  ".......",
  "......",
  "-",
  "none",
  "no issues",
  "n/a",
  "na",
  "todo",
  "tbd",
]);
/** Ways of saying "no issues" that are fine on a Completed/Needs-review report (other placeholders are not). */
const NO_ISSUE_MARKERS = new Set(["none", "no issues", "-", "n/a", "na"]);

export function normalizeStatus(raw: string): ReportStatus | null {
  const key = raw.trim().toLowerCase().replace(/[\s_]+/g, "-");
  switch (key) {
    case "completed":
      return "Completed";
    case "blocked":
      return "Blocked";
    case "failed":
      return "Failed";
    case "needs-review":
      return "Needs-review";
    default:
      return null;
  }
}

export function normalizeTaskText(raw: string): string {
  return raw
    .replace(/^c\d+\s*\((?:cmd|observe)\)\s*:\s*/i, "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.。]+$/, "")
    .trim();
}

function isPlaceholderIssue(text: string): boolean {
  const normalized = text.trim().toLowerCase().replace(/[.。]+$/, (m) => m);
  return PLACEHOLDER_ISSUES.has(normalized) || PLACEHOLDER_ISSUES.has(normalized.replace(/[.。]+$/, "."));
}

function splitLogicalLines(text: string): string[] {
  let normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (normalized.endsWith("\n")) normalized = normalized.slice(0, -1);
  if (normalized === "" && text.length === 0) return [];
  return normalized.split("\n");
}

function emptyReport(lines: readonly string[]): ParsedReport {
  return {
    ticketId: null,
    title: null,
    status: null,
    spec: null,
    startHere: [],
    commands: [],
    tasks: [],
    issues: [],
    log: "",
    logLines: [],
    fix: "",
    envelopeLineCount: lines.length,
    lineCount: lines.length,
    rawLines: lines,
  };
}

function checkMatchesTask(check: DoneWhenCheck, taskText: string): { matched: boolean; exact: boolean } {
  const task = normalizeTaskText(taskText);
  const expected = normalizeTaskText(check.text);
  if (task === expected) return { matched: true, exact: true };
  if (check.kind === "cmd") {
    if (task === `${expected} exits 0` || task.startsWith(`${expected} `)) {
      return { matched: true, exact: false };
    }
  }
  return { matched: false, exact: false };
}

export interface ShortReportContext {
  readonly ticketId: string;
  readonly title: string;
  readonly spec: string;
  readonly startHere: readonly string[];
  readonly checks: readonly DoneWhenCheck[];
}

/**
 * Short worker report: the worker writes only Status (+ optional Done: c1,c2),
 * Issues, Fix, and a log pointer/fence. The CLI compiles the frozen fields
 * (title, Spec, Start here, Commands, tasks) from the ticket itself — the
 * worker never re-pastes the spec or the frozen commands (cost + drift).
 */
export function isShortReport(text: string): boolean {
  const lines = splitLogicalLines(text);
  let hasStatus = false;
  for (const raw of lines) {
    if (SPEC_RE.test(raw)) return false;
    const match = STATUS_RE.exec(raw);
    if (match && normalizeStatus(match[1] ?? "") !== null) hasStatus = true;
  }
  return hasStatus;
}

export function compileShortReport(text: string, ctx: ShortReportContext): string | null {
  const lines = splitLogicalLines(text);
  let status: ReportStatus | null = null;
  const doneIds = new Set<string>();
  const issues: string[] = [];
  const fixParts: string[] = [];
  let logFence: string[] | null = null;
  let section: "none" | "issues" | "fix" = "none";
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? "";
    let match: RegExpExecArray | null;
    if (logFence !== null) {
      if (FENCE_CLOSE_RE.test(raw)) {
        section = "none";
        continue;
      }
      logFence.push(raw);
      continue;
    }
    if (FENCE_OPEN_RE.test(raw)) {
      logFence = [];
      section = "none";
      continue;
    }
    if ((match = STATUS_RE.exec(raw))) {
      status = normalizeStatus(match[1] ?? "");
      section = "none";
      continue;
    }
    const doneMatch = /^\s*done\s*:\s*(.*?)\s*$/i.exec(raw);
    if (doneMatch) {
      for (const token of (doneMatch[1] ?? "").split(/[,\s]+/)) {
        if (/^c\d+$/i.test(token)) doneIds.add(`c${token.slice(1)}`);
      }
      section = "none";
      continue;
    }
    if ((match = ISSUES_RE.exec(raw)) || ISSUES_BARE_RE.test(raw)) {
      const inline = match ? (match[1] ?? "").trim() : "";
      if (inline !== "") issues.push(inline);
      section = "issues";
      continue;
    }
    if ((match = FIX_RE.exec(raw)) || FIX_BARE_RE.test(raw)) {
      const inline = match ? (match[1] ?? "").trim() : "";
      if (inline !== "") fixParts.push(inline);
      section = "fix";
      continue;
    }
    if (LOG_HEADER_RE.test(raw) || LOG_COLON_RE.test(raw) || LOG_INLINE_RE.test(raw) || LOG_FENCE_OPEN_RE.test(raw)) {
      section = "none";
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    if (section === "issues") issues.push(trimmed);
    else if (section === "fix") fixParts.push(trimmed);
  }
  if (status === null || status === "Blocked" || status === "Failed") return null;

  const cmdChecks = ctx.checks.filter((check) => check.kind === "cmd");
  const commands = cmdChecks.length > 0 ? cmdChecks.map((check) => check.text).join(" ; ") : "(none — observe-only ticket)";
  const taskLines = ctx.checks.map(
    (check) => `- [${status === "Completed" || doneIds.has(check.checkId) ? "x" : " "}] ${check.text}`,
  );
  const issueLines =
    issues.length > 0
      ? issues.map((issue) => (issue.startsWith("-") ? issue : `- ${issue}`))
      : ["- none"];
  const fix = fixParts.join(" ").trim();

  const logLines: string[] = ["log:"];
  if (logFence !== null && logFence.join("\n").trim() !== "" && logFence.join("\n").trim() !== "{logs}") {
    logLines.push("```text", ...logFence, "```");
  } else {
    logLines.push(`see comp-tickets/logs/${ctx.ticketId}.log`);
  }

  const out: string[] = [
    `# ${ctx.ticketId} — ${ctx.title}`,
    `Status: ${status}`,
    `Spec: ${ctx.spec}`,
    `Start here: ${ctx.startHere.join(", ") || "—"}`,
    `Commands: ${commands}`,
    "tasks done :",
    ...taskLines,
    "",
    "Issues :",
    ...issueLines,
    "",
    ...logLines,
  ];
  if (fix !== "") out.push("", "Fix :", fix);
  return `${out.join("\n")}\n`;
}

export function validateReport(text: string, ctx: ValidateContext = {}): ValidationResult {
  const lines = splitLogicalLines(text);
  const diagnostics: Diagnostic[] = [];
  const push = (
    code: string,
    severity: Diagnostic["severity"],
    line: number,
    message: string,
    fix?: string,
  ): void => {
    diagnostics.push({ code, severity, line, message, ...(fix ? { fix } : {}) });
  };

  const maxReportLines = ctx.maxReportLines ?? 20;
  const maxReportChars = ctx.maxReportChars ?? 2000;
  const maxLogLines = ctx.maxLogLines ?? 15;
  const maxLogChars = ctx.maxLogChars ?? 1500;
  const maxStrong = ctx.maxStrongReportLines ?? 60;

  let titleLine = -1;
  let ticketId: string | null = null;
  let title: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    if ((lines[i] ?? "").trim() !== "") {
      titleLine = i;
      break;
    }
  }
  if (titleLine < 0) {
    push("R001", "error", 1, "report is empty; expected a title line '# <id> — <title>'", "Write the report in the shape shown by `ticket brief`.");
  } else {
    const titleMatch = TITLE_RE.exec(lines[titleLine] ?? "");
    if (!titleMatch) {
      push("R001", "error", titleLine + 1, "missing title '# <id> — <title>' on the first non-empty line", "Add the title exactly as shown in `ticket brief`.");
    } else {
      ticketId = titleMatch[1] ?? null;
      title = (titleMatch[2] ?? "").trim();
      if (ctx.ticketId && ticketId !== ctx.ticketId) {
        push("R010", "error", titleLine + 1, `heading id "${ticketId}" does not match ticket "${ctx.ticketId}"`, `Write the report for ${ctx.ticketId} (or run the command for ${ticketId} if that is the ticket you claimed).`);
      }
    }
  }

  let statusRaw: string | null = null;
  let statusLine = 0;
  let statusCount = 0;
  let spec: string | null = null;
  let specLine = 0;
  const startHere: string[] = [];
  let startSeen = false;
  let startLine = 0;
  const commands: string[] = [];
  let commandsSeen = false;
  let commandsLine = 0;
  let tasksSeen = false;
  let tasksLine = 0;
  let issuesSeen = false;
  let issuesLine = 0;
  let fixSeen = false;
  let fixLine = 0;
  let logSeen = false;
  let logLine = 0;
  let logBodyLine = 0;
  let logBlockLines = 0;
  let logInline = false;
  let logFence: { startLine: number; lines: string[] } | null = null;
  let logLines: string[] = [];
  let logText = "";
  const tasks: ParsedTask[] = [];
  const issuesRaw: string[] = [];
  const fixLines: string[] = [];
  const seenKeys = new Set<string>();

  type Section = "none" | "tasks" | "issues" | "log" | "fix";
  let section: Section = "none";

  const addIssue = (raw: string, lineNo: number): void => {
    const text = raw.trim();
    if (text !== "") issuesRaw.push(text);
    void lineNo;
    issuesSeen = true;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? "";
    const lineNo = i + 1;
    if (i === titleLine) continue;

    if (logFence) {
      if (FENCE_CLOSE_RE.test(raw)) {
        logLines = [...logFence.lines];
        logText = logLines.join("\n");
        logBlockLines = logLines.length + 2;
        logFence = null;
        section = "none";
      } else {
        logFence.lines.push(raw);
      }
      continue;
    }

    // Header detection runs first so sections always terminate cleanly.
    let match: RegExpExecArray | null;
    if ((match = STATUS_RE.exec(raw))) {
      statusCount += 1;
      statusRaw = (match[1] ?? "").trim();
      statusLine = lineNo;
      if (statusCount > 1) push("R003", "warning", lineNo, "duplicate Status line; the last value wins");
      section = "none";
      seenKeys.add("status");
      continue;
    }
    if ((match = SPEC_RE.exec(raw))) {
      spec = (match[1] ?? "").trim();
      specLine = lineNo;
      section = "none";
      seenKeys.add("spec");
      continue;
    }
    if ((match = START_RE.exec(raw))) {
      startSeen = true;
      startLine = lineNo;
      const value = (match[1] ?? "").trim();
      if (value !== "") {
        for (const item of value.split(/[,;]/)) {
          const trimmed = item.trim();
          if (trimmed !== "") startHere.push(trimmed);
        }
      }
      section = "none";
      seenKeys.add("start");
      continue;
    }
    if ((match = COMMANDS_RE.exec(raw))) {
      commandsSeen = true;
      commandsLine = lineNo;
      const value = (match[1] ?? "").trim();
      if (value !== "") commands.push(value);
      section = "none";
      seenKeys.add("commands");
      continue;
    }
    if (TASKS_RE.test(raw)) {
      if (tasksSeen) {
        push("R023", "warning", lineNo, "duplicate 'tasks done' section ignored; the first one wins");
        section = "tasks";
        continue;
      }
      tasksSeen = true;
      tasksLine = lineNo;
      section = "tasks";
      seenKeys.add("tasks");
      continue;
    }
    if ((match = ISSUES_RE.exec(raw)) || ISSUES_BARE_RE.test(raw)) {
      issuesSeen = true;
      issuesLine = lineNo;
      const inline = match ? (match[1] ?? "").trim() : "";
      if (inline !== "") issuesRaw.push(inline);
      section = "issues";
      seenKeys.add("issues");
      continue;
    }
    if ((match = LOG_INLINE_RE.exec(raw))) {
      logSeen = true;
      logLine = lineNo;
      logBodyLine = lineNo;
      logInline = true;
      logText = (match[1] ?? "").trim();
      logLines = logText === "" ? [] : [logText];
      logBlockLines = 1;
      section = "none";
      seenKeys.add("log");
      continue;
    }
    if ((match = LOG_FENCE_OPEN_RE.exec(raw))) {
      logSeen = true;
      logLine = lineNo;
      logBodyLine = lineNo + 1;
      logInline = false;
      logFence = { startLine: lineNo, lines: [] };
      section = "log";
      seenKeys.add("log");
      continue;
    }
    if (LOG_HEADER_RE.test(raw) || LOG_COLON_RE.test(raw)) {
      logSeen = true;
      logLine = lineNo;
      logBodyLine = lineNo;
      logInline = false;
      const rest = LOG_COLON_RE.exec(raw)?.[1] ?? "";
      if (rest !== "") {
        logText = rest;
        logLines = [rest];
      }
      section = "log";
      seenKeys.add("log");
      continue;
    }
    if ((match = FIX_RE.exec(raw)) || FIX_BARE_RE.test(raw)) {
      fixSeen = true;
      fixLine = lineNo;
      const inline = match ? (match[1] ?? "").trim() : "";
      if (inline !== "") fixLines.push(inline);
      section = "fix";
      seenKeys.add("fix");
      continue;
    }

    if (raw.trim() === "") continue;

    if (section === "tasks") {
      const taskMatch = TASK_RE.exec(raw);
      if (taskMatch) {
        tasks.push({
          text: (taskMatch[2] ?? "").trim(),
          checked: (taskMatch[1] ?? " ").toLowerCase() === "x",
          line: lineNo,
        });
      } else if (ctx.strict) {
        push("R100", "info", lineNo, "unrecognised line inside 'tasks done'", "Use '- [x] <task>' or '- [ ] <task>'.");
      }
      continue;
    }
    if (section === "issues") {
      const bullet = BULLET_RE.exec(raw);
      addIssue(bullet ? (bullet[1] ?? "") : raw, lineNo);
      continue;
    }
    if (section === "fix") {
      fixLines.push(raw.trim());
      continue;
    }
    if (section === "log") {
      const fenceOpen = FENCE_OPEN_RE.exec(raw);
      if (fenceOpen && logLines.length === 0 && logText === "") {
        logBodyLine = lineNo + 1;
        logFence = { startLine: lineNo, lines: [] };
      } else if (logInline) {
        if (ctx.strict) push("R100", "info", lineNo, "unrecognised line after inline log", "Use a fenced log block for multi-line output.");
      } else if (raw.trim() !== "") {
        logLines.push(raw);
        logText = logText === "" ? raw : `${logText}\n${raw}`;
      }
      continue;
    }
    if (ctx.strict) {
      push("R100", "info", lineNo, "unrecognised line", "Known headers: Status, Spec, Start here, Commands, tasks done, Issues, log, Fix.");
    }
  }

  if (logFence) {
    push(
      "R040",
      "error",
      logFence.startLine,
      "log fence opened here is never closed",
      "Add a closing ``` on its own line.",
    );
    logLines = [...logFence.lines];
    logText = logLines.join("\n");
    logBlockLines = logLines.length + 2;
  }

  let status: ReportStatus | null = null;
  if (statusRaw === null) {
    push("R002", "error", 0, "missing Status line", "Add 'Status: Completed' (one of: Completed, Blocked, Failed, Needs-review).");
  } else {
    status = normalizeStatus(statusRaw);
    if (status === null) {
      push("R002", "error", statusLine, `Status "${statusRaw}" is not one of Completed, Blocked, Failed, Needs-review`, "Use exactly one of: Completed, Blocked, Failed, Needs-review.");
    }
  }

  const requiresFullShape = status === "Completed" || status === "Needs-review";
  if (requiresFullShape) {
    if (spec === null || spec.trim() === "") {
      push("R011", "error", specLine || 0, "missing Spec line", "Copy 'Spec: <path> — <section>' from the ticket.");
    }
    if (!startSeen || startHere.length === 0) {
      push("R012", "error", startLine || 0, "missing Start here line", "Copy 'Start here: <paths>' from `ticket brief`.");
    }
    if (status === "Completed" && (!commandsSeen || commands.length === 0)) {
      push("R013", "error", commandsLine || 0, "missing Commands line", "Copy the frozen command you ran, or list the commands you used.");
    }
  }

  // Issues semantics.
  const issues = issuesRaw.map((item) => item.trim()).filter((item) => item !== "");
  const meaningfulIssues = issues.filter((item) => !isPlaceholderIssue(item));
  if ((status === "Blocked" || status === "Failed") && meaningfulIssues.length === 0) {
    push("R030", "error", issuesLine || 0, `Status ${status} needs at least one concrete issue under Issues`, `Add '- <what blocks you>' under Issues.`);
  }
  const junkPlaceholders = issues.filter(
    (item) => isPlaceholderIssue(item) && !NO_ISSUE_MARKERS.has(item.toLowerCase().replace(/[.。]+$/, "")),
  );
  if (requiresFullShape && junkPlaceholders.length > 0 && meaningfulIssues.length === 0) {
    push("R031", "warning", issuesLine || 0, "Issues contains only placeholder text", "Write '- none' or list real issues.");
  }

  // Log semantics.
  const logTextTrim = logText.trim();
  if (requiresFullShape) {
    if (status === "Completed" && /\{logs\}/.test(logText)) {
      push("R031", "error", logBodyLine || logLine || 0, "log still contains the placeholder {logs}", "Paste the decisive output lines (<= 15 lines) or 'see comp-tickets/logs/<id>.log'.");
    }
    if (logTextTrim === "") {
      const pointer = /comp-tickets\/logs\//i.test(text);
      if (!pointer) {
        push("R041", "error", logLine || 0, `Status ${status} needs a non-empty log block or a pointer to comp-tickets/logs/`, "Paste the decisive output lines or add 'see comp-tickets/logs/<id>.log'.");
      }
    }
  }
  const logLineCount = logLines.filter((line) => line.trim() !== "").length;
  const logCharCount = logText.length;
  if (logLineCount > maxLogLines || logCharCount > maxLogChars) {
    push("R050", "warning", logBodyLine || logLine || 0, `log block is ${logLineCount} lines / ${logCharCount} chars (cap ${maxLogLines} lines / ${maxLogChars} chars)`, "Move the full output to comp-tickets/logs/<id>.log and keep only the decisive lines here.");
  }
  const envelopeLineCount = Math.max(0, lines.length - logBlockLines);
  if (envelopeLineCount > maxReportLines) {
    const strong = envelopeLineCount > maxStrong ? " (far over: keep the report short)" : "";
    push("R050", "warning", 0, `report envelope is ${envelopeLineCount} lines (target <= ${maxReportLines})${strong}`, "Keep the report <= 20 lines; put details in the ticket log and Fix/Issues.");
  }
  // Character caps: a one-line paragraph must not defeat the line cap.
  const logStartLine = logSeen && logBlockLines > 0 ? logLine : -1;
  const logEndLine = logStartLine > 0 ? logLine + logBlockLines - 1 : -1;
  let envelopeChars = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    if (logStartLine > 0 && lineNo >= logStartLine && lineNo <= logEndLine) continue;
    const line = lines[i] ?? "";
    envelopeChars += line.length;
    if (line.length > 200) {
      push("R050", "warning", lineNo, `line is ${line.length} chars (single-line cap 200)`, "Wrap long text onto several short lines; keep Fix/Issues to one short sentence per line.");
    }
  }
  if (envelopeChars > maxReportChars) {
    push("R050", "warning", 0, `report envelope is ${envelopeChars} chars (cap ${maxReportChars})`, "Shorten the envelope; put detail in comp-tickets/logs/<id>.log, not in wrapped paragraphs.");
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (SECRET_RES.some((re) => re.test(line))) {
      push("R060", "warning", i + 1, "possible secret in the report (masked in display)", "Remove the value and rotate it; reference an environment variable instead.");
    }
  }

  // Frozen-check coverage.
  const checks = ctx.checks ?? [];
  if (checks.length > 0 && (status === "Completed" || status === "Needs-review")) {
    const usedTaskIndexes = new Set<number>();
    for (const check of checks) {
      let matchedIndex = -1;
      let exact = false;
      for (let t = 0; t < tasks.length; t += 1) {
        const task = tasks[t];
        if (!task) continue;
        const result = checkMatchesTask(check, task.text);
        if (result.matched) {
          matchedIndex = t;
          exact = result.exact;
          break;
        }
      }
      if (matchedIndex < 0) {
        if (status === "Completed") {
          push("R020", "error", tasksLine || 0, `frozen check ${check.checkId} (${check.kind}) is missing from tasks done`, `Add '- [x] ${check.text}' only if it truly passes.`);
        }
        continue;
      }
      const task = tasks[matchedIndex];
      if (!task) continue;
      usedTaskIndexes.add(matchedIndex);
      if (!task.checked && status === "Completed") {
        push("R020", "error", task.line, `frozen check ${check.checkId} is not checked`, `Check it only if it truly passes ('- [x] ${check.text}'), or use Status: Needs-review / Blocked.`);
      }
      if (!exact) {
        push("R021", "warning", task.line, `task text differs from frozen check ${check.checkId}`, `Copy it verbatim: ${check.text}`);
      }
    }
    for (let t = 0; t < tasks.length; t += 1) {
      const task = tasks[t];
      if (!task || usedTaskIndexes.has(t)) continue;
      push("R022", "warning", task.line, `extra task "${task.text}" is not one of the frozen checks`, "Kept in the snapshot, but not counted toward Done when.");
    }
  }

  // Fix section.
  const fix = fixLines.join("\n").trim();
  const fixKey = fix.toLowerCase();
  const fixIsPlaceholder = fix === "" || /^[.。]+$/.test(fix) || ["todo", "tbd", "discription", "description", "..."].includes(fixKey);
  if (status === "Completed" && (!fixSeen || fixIsPlaceholder)) {
    push(
      "R070",
      "warning",
      0,
      !fixSeen || fix === "" ? "Fix section is missing or empty" : "Fix section still has placeholder text",
      "Add 'Fix :' with a one-line description of the change (or '- none').",
    );
  }

  const report: ParsedReport = {
    ticketId,
    title,
    status,
    spec,
    startHere,
    commands,
    tasks,
    issues,
    log: logText,
    logLines,
    fix,
    envelopeLineCount,
    lineCount: lines.length,
    rawLines: lines,
  };

  // R001 emptiness with no title still returns an empty-ish parsed report.
  if (titleLine < 0) {
    return { report: emptyReport(lines), diagnostics, errorCount: countErrors(diagnostics), warningCount: countWarnings(diagnostics) };
  }
  return {
    report,
    diagnostics,
    errorCount: countErrors(diagnostics),
    warningCount: countWarnings(diagnostics),
  };
}

function countErrors(diagnostics: readonly Diagnostic[]): number {
  return diagnostics.filter((d) => d.severity === "error").length;
}

function countWarnings(diagnostics: readonly Diagnostic[]): number {
  return diagnostics.filter((d) => d.severity === "warning").length;
}

export function formatDiagnostic(d: Diagnostic): string {
  const where = d.line > 0 ? `line ${d.line}: ` : "";
  const fix = d.fix ? ` — fix: ${d.fix}` : "";
  return `${d.severity}[${d.code}] ${where}${d.message}${fix}`;
}

export function fixReport(text: string): string {
  const lines = splitLogicalLines(text);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = (lines[i] ?? "").replace(/\s+$/, "");
    let match: RegExpExecArray | null;
    if ((match = STATUS_RE.exec(raw))) {
      const normalized = normalizeStatus(match[1] ?? "");
      out.push(`Status: ${normalized ?? (match[1] ?? "").trim()}`);
      continue;
    }
    if ((match = SPEC_RE.exec(raw))) {
      out.push(`Spec: ${(match[1] ?? "").trim()}`);
      continue;
    }
    if ((match = START_RE.exec(raw))) {
      out.push(`Start here: ${(match[1] ?? "").trim()}`);
      continue;
    }
    if ((match = COMMANDS_RE.exec(raw))) {
      out.push(`Commands: ${(match[1] ?? "").trim()}`);
      continue;
    }
    if (TASKS_RE.test(raw)) {
      out.push("tasks done :");
      continue;
    }
    if ((match = ISSUES_RE.exec(raw)) || ISSUES_BARE_RE.test(raw)) {
      const inline = match ? (match[1] ?? "").trim() : "";
      out.push(inline === "" ? "Issues :" : `Issues : ${inline}`);
      continue;
    }
    if ((match = LOG_INLINE_RE.exec(raw))) {
      const body = (match[1] ?? "").trim();
      out.push("log:");
      out.push("```text");
      if (body !== "") out.push(body);
      out.push("```");
      continue;
    }
    if (LOG_FENCE_OPEN_RE.test(raw)) {
      const m = LOG_FENCE_OPEN_RE.exec(raw);
      const lang = (m?.[1] ?? "").trim();
      out.push(lang === "" ? "log:" : `log: \`\`\`${lang}`);
      continue;
    }
    if (LOG_HEADER_RE.test(raw)) {
      out.push("log:");
      continue;
    }
    if ((match = LOG_COLON_RE.exec(raw))) {
      const rest = (match[1] ?? "").trim();
      out.push(rest === "" ? "log:" : `log: ${rest}`);
      continue;
    }
    if ((match = FIX_RE.exec(raw))) {
      out.push(`Fix : ${(match[1] ?? "").trim()}`.replace(/\s+$/, ""));
      continue;
    }
    if (FIX_BARE_RE.test(raw)) {
      out.push("Fix :");
      continue;
    }
    if (TASK_RE.test(raw)) {
      const tm = TASK_RE.exec(raw);
      const mark = (tm?.[1] ?? " ").toLowerCase() === "x" ? "x" : " ";
      out.push(`- [${mark}] ${(tm?.[2] ?? "").trim()}`);
      continue;
    }
    out.push(raw);
  }
  return `${out.join("\n").replace(/\n+$/, "")}\n`;
}
