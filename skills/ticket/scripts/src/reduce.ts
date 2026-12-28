import type {
  HistoryEntry,
  ReportStatus,
  TicketBrief,
  TicketEvent,
  TicketState,
  TicketStatus,
  VerifyRecord,
} from "./types.ts";
import { canonicalJson, sha256Hex } from "./util.ts";

export function briefHashOf(brief: TicketBrief): string {
  return sha256Hex(canonicalJson(brief));
}

export function verifyIdOf(record: Omit<VerifyRecord, "verifyId">): string {
  return sha256Hex(
    canonicalJson({
      ticketId: record.ticketId,
      attempt: record.attempt,
      reportSha: record.reportSha,
      briefHash: record.briefHash,
      specHash: record.specHash,
      baseCommit: record.baseCommit,
      headCommit: record.headCommit,
      diffHash: record.diffHash,
      changedPaths: [...record.changedPaths].sort(),
      workerDeltaPaths: [...(record.workerDeltaPaths ?? [])].sort(),
      checks: record.checks,
    }),
  );
}

function appendHistory(state: TicketState, entry: HistoryEntry): HistoryEntry[] {
  return [...state.history, entry];
}

function nowOf(event: TicketEvent): string {
  return event.at;
}

function statusFromReport(status: ReportStatus): {
  ticketStatus: TicketStatus;
  reason: string | null;
  releaseLease: boolean;
} {
  switch (status) {
    case "Completed":
      return { ticketStatus: "reported", reason: null, releaseLease: false };
    case "Needs-review":
      return { ticketStatus: "reported", reason: null, releaseLease: false };
    case "Blocked":
      return { ticketStatus: "blocked", reason: "reported-blocked", releaseLease: true };
    case "Failed":
      return { ticketStatus: "rejected", reason: "subagent-failed", releaseLease: true };
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

export function applyEvent(
  current: TicketState | undefined,
  event: TicketEvent,
): TicketState | undefined {
  if (event.type === "report.orphaned") {
    // Orphan reports are audit facts; they never mutate ticket state.
    return current;
  }
  if (event.type === "ticket.opened") {
    if (current) throw new Error(`replay: ticket ${event.ticketId} opened twice`);
    const brief = event.brief;
    return {
      id: event.ticketId,
      status: "todo",
      statusReason: null,
      brief,
      briefHash: briefHashOf(brief),
      attempt: 0,
      lease: null,
      report: null,
      verify: null,
      amendments: 0,
      seenReportShas: [],
      history: [{ seq: event.seq, at: event.at, type: event.type, summary: "opened" }],
      lastSeq: event.seq,
      updatedAt: event.at,
      createdAt: event.at,
    };
  }
  if (!current) {
    throw new Error(`replay: event ${event.type} references unknown ticket ${event.ticketId}`);
  }
  const base = { lastSeq: event.seq, updatedAt: nowOf(event) };
  const historyOf = (summary: string): HistoryEntry[] =>
    appendHistory(current, { seq: event.seq, at: event.at, type: event.type, summary });

  switch (event.type) {
    case "ticket.amended": {
      const amended: TicketState = {
        ...current,
        ...base,
        brief: event.brief,
        briefHash: briefHashOf(event.brief),
        amendments: current.amendments + 1,
        history: historyOf(`amended (rev ${event.brief.briefRevision}): ${event.reason}`),
        ...(event.reopen
          ? { status: "todo" as const, statusReason: null, lease: null, report: null, verify: null }
          : {}),
      };
      return amended;
    }
    case "ticket.claimed": {
      return {
        ...current,
        ...base,
        status: "in-progress",
        statusReason: null,
        attempt: event.attempt,
        lease: event.lease,
        report: null,
        verify: null,
        history: historyOf(`claimed by ${event.lease.owner} (attempt ${event.attempt})`),
      };
    }
    case "lease.stolen": {
      return {
        ...current,
        ...base,
        status: "in-progress",
        statusReason: null,
        attempt: event.attempt,
        lease: event.lease,
        report: null,
        verify: null,
        history: historyOf(
          `lease stolen from ${event.prevOwner} (attempt ${event.prevAttempt}) by ${event.lease.owner} (attempt ${event.attempt}): ${event.reason}`,
        ),
      };
    }
    case "lease.expired": {
      return {
        ...current,
        ...base,
        status: "todo",
        statusReason: "lease-expired",
        lease: null,
        history: historyOf(`lease expired for ${event.prevOwner} (attempt ${event.attempt})`),
      };
    }
    case "claim.conflict": {
      return {
        ...current,
        ...base,
        history: historyOf(
          `claim refused for ${event.owner}: held by ${event.holder} (attempt ${event.holderAttempt})`,
        ),
      };
    }
    case "report.ingested": {
      const mapped = statusFromReport(event.reportStatus);
      return {
        ...current,
        ...base,
        status: mapped.ticketStatus,
        statusReason: mapped.reason,
        lease: mapped.releaseLease ? null : current.lease,
        report: {
          attempt: event.attempt,
          revision: event.revision,
          reportSha: event.reportSha,
          snapshotPath: event.snapshotPath,
          status: event.reportStatus,
        },
        verify: null,
        seenReportShas: [...current.seenReportShas, event.reportSha],
        history: historyOf(`report ingested (a${event.attempt}-r${event.revision}, ${event.reportStatus})`),
      };
    }
    case "report.revised": {
      const mapped = statusFromReport(event.reportStatus);
      return {
        ...current,
        ...base,
        status: mapped.ticketStatus,
        statusReason: mapped.reason,
        lease: mapped.releaseLease ? null : current.lease,
        report: {
          attempt: event.attempt,
          revision: event.revision,
          reportSha: event.reportSha,
          snapshotPath: event.snapshotPath,
          status: event.reportStatus,
        },
        verify: null,
        seenReportShas: [...current.seenReportShas, event.reportSha],
        history: historyOf(`report revised (a${event.attempt}-r${event.revision}, ${event.reportStatus})`),
      };
    }
    case "verify.passed": {
      return {
        ...current,
        ...base,
        status: "verified",
        statusReason: null,
        verify: event.verify,
        history: historyOf(`verified (${event.verify.verifyId.slice(0, 12)})`),
      };
    }
    case "verify.failed": {
      return {
        ...current,
        ...base,
        status: "rejected",
        statusReason: event.reason,
        lease: null,
        verify: null,
        history: historyOf(`verification failed: ${event.reason}`),
      };
    }
    case "ticket.rejected": {
      return {
        ...current,
        ...base,
        status: "rejected",
        statusReason: event.reason,
        lease: null,
        verify: event.manual ? null : current.verify,
        history: historyOf(`rejected: ${event.reason}`),
      };
    }
    case "ticket.reopened": {
      return {
        ...current,
        ...base,
        status: "todo",
        statusReason: null,
        lease: null,
        report: null,
        verify: null,
        history: historyOf(`reopened from ${event.from}: ${event.reason}`),
      };
    }
    case "ticket.closed": {
      return {
        ...current,
        ...base,
        status: "done",
        statusReason: null,
        lease: null,
        history: historyOf(`closed (verify ${event.verifyId.slice(0, 12)})${event.note ? `: ${event.note}` : ""}`),
      };
    }
    default: {
      const exhaustive: never = event;
      return exhaustive;
    }
  }
}

export function foldEvents(events: readonly TicketEvent[]): Map<string, TicketState> {
  const states = new Map<string, TicketState>();
  const seen = new Set<string>();
  for (const event of events) {
    if (seen.has(event.eventId)) continue;
    seen.add(event.eventId);
    const ticketId = event.ticketId;
    const next = applyEvent(states.get(ticketId), event);
    if (next) states.set(ticketId, next);
  }
  return states;
}

export function assertNever(value: never): never {
  throw new Error(`unexpected value: ${String(value)}`);
}
