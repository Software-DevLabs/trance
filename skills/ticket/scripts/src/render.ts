import type {
  ReportStatus,
  TicketBrief,
  TicketEvent,
  TicketIndexEntry,
  TicketState,
  TicketStatus,
  TranceConfig,
} from "./types.ts";
import { maskSecrets } from "./util.ts";

export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });
}

export function statusLabel(state: TicketState): string {
  const reason = state.statusReason ? ` (${state.statusReason})` : "";
  const claim = state.status === "reported" ? " — claim unverified" : "";
  return `${state.status}${reason}${claim}`;
}

export function openBlockers(state: TicketState, states: ReadonlyMap<string, TicketState>): string[] {
  return state.brief.blockedBy.filter((id) => states.get(id)?.status !== "done");
}

export interface HintOptions {
  readonly nowMs: number;
  readonly leaseTtlSeconds: number;
}

export function leaseIsDead(state: TicketState, options: HintOptions): boolean {
  if (!state.lease) return false;
  const heartbeat = Date.parse(state.lease.heartbeatAt);
  if (Number.isNaN(heartbeat)) return false;
  return options.nowMs - heartbeat > options.leaseTtlSeconds * 1000;
}

export function nextHint(
  state: TicketState,
  states: ReadonlyMap<string, TicketState>,
  options: HintOptions,
): string {
  switch (state.status) {
    case "todo": {
      const blockers = openBlockers(state, states);
      return blockers.length > 0 ? `waiting on ${blockers.join(", ")}` : `ticket brief ${state.id}`;
    }
    case "in-progress": {
      if (state.lease && leaseIsDead(state, options)) {
        return `lease stale — ticket reap (or claim ${state.id} --steal --reason "...")`;
      }
      return `waiting on ${state.lease?.owner ?? "worker"}; if returned: ticket report ${state.id}`;
    }
    case "reported": {
      const observes = state.brief.doneWhen.filter((check) => check.kind === "observe");
      const attest = observes.map((check) => ` --attest ${check.checkId}`).join("");
      return `ticket verify ${state.id}${attest}`;
    }
    case "verified":
      return `ticket close ${state.id}`;
    case "blocked":
      return `ticket amend ${state.id} --blocked-by <done-ticket> --reason "..." (or reopen ${state.id} --reason "...")`;
    case "rejected":
      return `ticket reopen ${state.id} --reason "${state.statusReason ?? "retry"}"`;
    case "done":
      return "—";
    default: {
      const exhaustive: never = state.status;
      return exhaustive;
    }
  }
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

export function renderIndexMarkdown(
  entries: readonly TicketIndexEntry[],
): string {
  const rows = entries.map(
    (entry) =>
      `| ${cell(entry.id)} | ${cell(entry.title)} | ${cell(entry.status)} | ${entry.attempt} | ${cell(entry.updatedAt)} | ${cell(entry.next)} |`,
  );
  const lines = [
    "# Trance progress",
    "",
    "> Derived from `progress/log.jsonl`. Do not edit by hand — `ticket rebuild` restores this file.",
    "",
    "| Ticket | Title | Status | Attempt | Updated | Next |",
    "| --- | --- | --- | --- | --- | --- |",
    ...(rows.length > 0 ? rows : ["| — | — | — | — | — | — |"]),
    "",
  ];
  return lines.join("\n");
}

export function renderTicketFile(state: TicketState): string {
  const brief = state.brief;
  const lines: string[] = [
    "---",
    `ticket: ${state.id}`,
    `status: ${state.status}`,
    `attempt: ${state.attempt}`,
    `briefHash: ${state.briefHash}`,
    `reportSha: ${state.report?.reportSha ?? ""}`,
    `verifyId: ${state.verify?.verifyId ?? ""}`,
    "---",
    "",
    `# ${state.id} — ${brief.title}`,
    "",
    "> Derived file — do not edit. Canonical state lives in `progress/log.jsonl`; `ticket rebuild` restores this file.",
    "",
    `Status: ${state.status}${state.statusReason ? ` (${state.statusReason})` : ""}`,
    `Spec: ${brief.spec}`,
    `Start here: ${brief.startHere.join(", ") || "—"}`,
    `Touches: ${brief.touches.join(", ") || "—"}`,
    `Blocked by: ${brief.blockedBy.length > 0 ? brief.blockedBy.join(", ") : "—"}`,
    `Brief revision: ${brief.briefRevision} (amendments: ${state.amendments})`,
    "",
    "## Done when (frozen)",
    "",
    ...brief.doneWhen.map((check) => `- [ ] ${check.checkId} (${check.kind}): ${check.text}`),
    "",
    "## Commands",
    "",
    ...(brief.commands.length > 0 ? brief.commands.map((command) => `- \`${command}\``) : ["- —"]),
    "",
    "## History",
    "",
    ...state.history.map((item) => `- ${item.at} — ${item.summary}`),
    "",
  ];
  return lines.join("\n");
}

export function deriveViews(
  states: ReadonlyMap<string, TicketState>,
  events: readonly TicketEvent[],
  hints: HintOptions,
): Map<string, string> {
  const views = new Map<string, string>();
  const sorted = [...states.values()].sort((a, b) => naturalCompare(a.id, b.id));
  const entries: TicketIndexEntry[] = sorted.map((state) => ({
    id: state.id,
    title: state.brief.title,
    status: state.status,
    statusReason: state.statusReason,
    attempt: state.attempt,
    updatedAt: state.updatedAt,
    briefHash: state.briefHash,
    reportSha: state.report?.reportSha ?? null,
    verifyId: state.verify?.verifyId ?? null,
    next: nextHint(state, states, hints),
  }));
  const generatedAt = events.length > 0 ? events[events.length - 1]?.at ?? "" : "";
  const indexJson = `${JSON.stringify({ schemaVersion: 1, generatedAt, tickets: entries }, null, 2)}\n`;
  const indexMd = renderIndexMarkdown(entries);
  views.set("progress/index.json", indexJson);
  views.set("progress/INDEX.md", indexMd);
  views.set("progress.md", indexMd);

  let lastDispatched: { ticketId: string; at: string; owner: string } | null = null;
  let lastClosedAt: string | null = null;
  let lastClosedTicket: string | null = null;
  for (const event of events) {
    if (event.type === "ticket.claimed" || event.type === "lease.stolen") {
      lastDispatched = { ticketId: event.ticketId, at: event.at, owner: event.lease.owner };
    } else if (event.type === "ticket.closed") {
      lastClosedAt = event.at;
      lastClosedTicket = event.ticketId;
    }
  }
  views.set(
    "progress/run.json",
    `${JSON.stringify({ lastDispatched, lastClosedAt, lastClosedTicket }, null, 2)}\n`,
  );
  for (const state of sorted) {
    views.set(`progress/${state.id}.md`, renderTicketFile(state));
  }
  return views;
}

export function reportTemplate(brief: TicketBrief): string {
  const commands = brief.commands.length > 0 ? brief.commands.join(" ; ") : "(none — observe-only ticket)";
  const taskLines =
    brief.doneWhen.length > 0
      ? brief.doneWhen.map((check) => `- [ ] ${check.text}`)
      : ["- [ ] <frozen check>"];
  return [
    `# ${brief.id} — ${brief.title}`,
    "Status: Completed",
    `Spec: ${brief.spec}`,
    `Start here: ${brief.startHere.join(", ") || "—"}`,
    `Commands: ${commands}`,
    "tasks done :",
    ...taskLines,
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
  ].join("\n");
}

export interface BriefRenderOptions {
  readonly root: string;
  readonly commandPrefix: string;
  readonly workerPath: string;
  readonly owner: string;
  readonly hints: HintOptions;
  readonly failureTail?: string | null;
  readonly extraContext?: string | null;
  readonly parallelNote?: boolean;
}

export function renderBrief(state: TicketState, options: BriefRenderOptions): string {
  const brief = state.brief;
  const cmd = options.commandPrefix;
  const lines: string[] = [
    `Read ${options.workerPath} before anything else.`,
    "",
    `You are working on exactly one ticket in repo ${options.root}. Start by running:`,
    `  ${cmd} claim ${brief.id} --by ${options.owner}`,
    "If claim is refused: STOP. Do not edit any file. Reply with the refusal message.",
    "",
    `## Ticket ${brief.id} — ${brief.title}`,
    `Goal: ${brief.title}`,
    `Spec: ${brief.spec}   ${brief.specSha256 ? "(read it; hash-pinned at open)" : brief.specPath ? "(read it; not pinned - spec file was missing at open)" : "(free-text spec - not a file, no hash pin)"}`,
    `Start here: ${brief.startHere.join(", ")}`,
    "Reading anything you need in this repo is allowed. Start here is where to start, not a boundary.",
    "",
    "## Done when (frozen — do not edit, do not weaken; if a check is wrong, say so under Issues)",
    ...brief.doneWhen.map((check) => `- [ ] ${check.checkId} (${check.kind}): ${check.text}`),
    "",
    "## Commands",
  ];
  if (brief.commands.length > 0) {
    for (const command of brief.commands) {
      lines.push(command);
      lines.push(`  run through: ${cmd} run ${brief.id} -- ${command}`);
    }
  } else {
    lines.push("(none listed — use `" + cmd + " run " + brief.id + " -- <your test command>` for anything noisy)");
  }
  lines.push("Full logs go to comp-tickets/logs/" + brief.id + ".log automatically; do not paste them whole.");
  if (options.extraContext && options.extraContext.trim() !== "") {
    lines.push("", "## Parent context", maskSecrets(options.extraContext.trim()));
  }
  if (brief.blockedBy.length > 0) {
    lines.push("", `Blocked by (must be done before claiming): ${brief.blockedBy.join(", ")}`);
  }
  if (options.failureTail && options.failureTail.trim() !== "") {
    lines.push("", "## Previous verification failure (tail)", "```text", maskSecrets(options.failureTail.trimEnd()), "```");
  }
  lines.push(
    "",
    `## Report (write to comp-tickets/${brief.id}.md, exactly this shape, <= 20 lines, <= 2000 chars, lines <= 200 chars)`,
    reportTemplate(brief),
    "",
    "## Before you return",
    `1. ${cmd} validate ${brief.id} --lint      # fix every error it prints, repeat until exit 0`,
    `2. ${cmd} report ${brief.id}               # must exit 0 (ingested as a${state.attempt + 1}-r1 or revised)`,
    `3. Reply with one line: "${brief.id} <Status> (attempt ${state.attempt + 1}, rev N)".`,
    "If you cannot finish: write Status: Blocked with one \"- reason\" line under Issues and run steps 1-2. Do not leave a report unwritten.",
    "Do not edit progress/ files, the ticket file, or frozen checks. Do not run ticket verify, close, amend, reopen, or steal.",
    "Report progress while you work: add --note \"...\" to heartbeat (or rely on ticket run, which heartbeats automatically).",
    "",
  );
  return lines.join("\n");
}

export function suggestedOwner(ticketId: string, maybeAttempt: number): string {
  return `run-${ticketId.toLowerCase()}-a${maybeAttempt}`;
}

export function reportStatusForDisplay(status: ReportStatus): string {
  return status;
}
