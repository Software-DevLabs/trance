export type TicketStatus =
  | "todo"
  | "in-progress"
  | "reported"
  | "verified"
  | "done"
  | "blocked"
  | "rejected";

export type ReportStatus = "Completed" | "Needs-review" | "Blocked" | "Failed";

export interface Actor {
  readonly role: "parent" | "subagent" | "human";
  readonly owner: string;
}

export interface DoneWhenCheck {
  readonly checkId: string;
  readonly kind: "cmd" | "observe";
  readonly text: string;
}

export interface TicketBrief {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly title: string;
  readonly spec: string;
  readonly specPath: string | null;
  readonly specSha256: string | null;
  readonly startHere: readonly string[];
  readonly touches: readonly string[];
  readonly commands: readonly string[];
  readonly doneWhen: readonly DoneWhenCheck[];
  readonly blockedBy: readonly string[];
  readonly briefRevision: number;
}

export interface Lease {
  readonly ticketId: string;
  readonly attempt: number;
  readonly owner: string;
  readonly host: string;
  readonly pid: number;
  readonly claimedAt: string;
  readonly heartbeatAt: string;
  readonly baseCommit: string | null;
  readonly baseDirty: readonly string[];
  /** Content sha256 per dirty path at claim time; absent on leases claimed before delta auditing. */
  readonly baseDirtyHashes?: Readonly<Record<string, string>>;
  readonly worktree: string | null;
}

export interface VerifyCheckRecord {
  readonly checkId: string;
  readonly kind: "cmd" | "observe";
  readonly outcome: "pass" | "fail" | "attested" | "accepted-fail";
  readonly exitCode?: number;
  readonly durationMs?: number;
  /** Durable evidence copy (comp-tickets/logs/<id>.evidence/...) for an attested observe check. */
  readonly evidencePath?: string;
}

export interface VerifyRecord {
  readonly verifyId: string;
  readonly ticketId: string;
  readonly attempt: number;
  readonly reportSha: string;
  readonly briefHash: string;
  readonly specHash: string | null;
  readonly baseCommit: string | null;
  readonly headCommit: string | null;
  readonly diffHash: string;
  readonly changedPaths: readonly string[];
  /** Paths the worker actually changed since claim (delta audit); absent on older records. */
  readonly workerDeltaPaths?: readonly string[];
  readonly checks: readonly VerifyCheckRecord[];
  readonly verifiedAt: string;
}

export interface ReportRef {
  readonly attempt: number;
  readonly revision: number;
  readonly reportSha: string;
  readonly snapshotPath: string;
  readonly status: ReportStatus;
}

export interface HistoryEntry {
  readonly seq: number;
  readonly at: string;
  readonly type: string;
  readonly summary: string;
}

export interface TicketState {
  readonly id: string;
  readonly status: TicketStatus;
  readonly statusReason: string | null;
  readonly brief: TicketBrief;
  readonly briefHash: string;
  readonly attempt: number;
  readonly lease: Lease | null;
  readonly report: ReportRef | null;
  readonly verify: VerifyRecord | null;
  readonly amendments: number;
  readonly seenReportShas: readonly string[];
  readonly history: readonly HistoryEntry[];
  readonly lastSeq: number;
  readonly updatedAt: string;
  readonly createdAt: string;
}

interface BaseEvent {
  readonly seq: number;
  readonly eventId: string;
  readonly at: string;
  readonly actor?: Actor;
}

export interface TicketOpenedEvent extends BaseEvent {
  readonly type: "ticket.opened";
  readonly ticketId: string;
  readonly brief: TicketBrief;
}

export interface TicketAmendedEvent extends BaseEvent {
  readonly type: "ticket.amended";
  readonly ticketId: string;
  readonly brief: TicketBrief;
  readonly prevBriefHash: string;
  readonly reason: string;
  readonly checksAdded: readonly string[];
  readonly checksRemoved: readonly string[];
  readonly invalidatedAttempt: number | null;
  readonly prevStatus: TicketStatus;
  readonly reopen: boolean;
  readonly archivedReportPath: string | null;
}

export interface TicketClaimedEvent extends BaseEvent {
  readonly type: "ticket.claimed";
  readonly ticketId: string;
  readonly attempt: number;
  readonly lease: Lease;
}

export interface LeaseStolenEvent extends BaseEvent {
  readonly type: "lease.stolen";
  readonly ticketId: string;
  readonly attempt: number;
  readonly lease: Lease;
  readonly prevOwner: string;
  readonly prevAttempt: number;
  readonly reason: string;
}

export interface LeaseExpiredEvent extends BaseEvent {
  readonly type: "lease.expired";
  readonly ticketId: string;
  readonly attempt: number;
  readonly prevOwner: string;
}

export interface ClaimConflictEvent extends BaseEvent {
  readonly type: "claim.conflict";
  readonly ticketId: string;
  readonly owner: string;
  readonly holder: string;
  readonly holderAttempt: number;
}

export interface ReportIngestedEvent extends BaseEvent {
  readonly type: "report.ingested";
  readonly ticketId: string;
  readonly attempt: number;
  readonly revision: number;
  readonly reportSha: string;
  readonly snapshotPath: string;
  readonly reportStatus: ReportStatus;
}

export interface ReportRevisedEvent extends BaseEvent {
  readonly type: "report.revised";
  readonly ticketId: string;
  readonly attempt: number;
  readonly revision: number;
  readonly reportSha: string;
  readonly snapshotPath: string;
  readonly reportStatus: ReportStatus;
  readonly invalidatedVerifyId: string | null;
}

export interface VerifyPassedEvent extends BaseEvent {
  readonly type: "verify.passed";
  readonly ticketId: string;
  readonly attempt: number;
  readonly verify: VerifyRecord;
}

export interface VerifyFailedEvent extends BaseEvent {
  readonly type: "verify.failed";
  readonly ticketId: string;
  readonly attempt: number;
  readonly reason: string;
  readonly failedCheckIds: readonly string[];
  readonly verifyLogPath: string;
}

export interface TicketRejectedEvent extends BaseEvent {
  readonly type: "ticket.rejected";
  readonly ticketId: string;
  readonly reason: string;
  readonly manual: boolean;
}

export interface TicketReopenedEvent extends BaseEvent {
  readonly type: "ticket.reopened";
  readonly ticketId: string;
  readonly reason: string;
  readonly from: TicketStatus;
  readonly archivedReportPath: string | null;
}

export interface TicketClosedEvent extends BaseEvent {
  readonly type: "ticket.closed";
  readonly ticketId: string;
  readonly attempt: number;
  readonly verifyId: string;
  readonly note: string | null;
}

export interface ReportOrphanedEvent extends BaseEvent {
  readonly type: "report.orphaned";
  readonly ticketId: string;
  readonly reportSha: string;
  readonly orphanPath: string;
  readonly reason: string;
}

export type TicketEvent =
  | TicketOpenedEvent
  | TicketAmendedEvent
  | TicketClaimedEvent
  | LeaseStolenEvent
  | LeaseExpiredEvent
  | ClaimConflictEvent
  | ReportIngestedEvent
  | ReportRevisedEvent
  | VerifyPassedEvent
  | VerifyFailedEvent
  | TicketRejectedEvent
  | TicketReopenedEvent
  | TicketClosedEvent
  | ReportOrphanedEvent;

export type NewTicketEvent = TicketEvent extends infer E
  ? E extends TicketEvent
    ? Omit<E, "seq">
    : never
  : never;

export interface TranceConfig {
  readonly schemaVersion: 1;
  readonly leaseTtlSeconds: number;
  readonly heartbeatSeconds: number;
  readonly tailLines: number;
  readonly lockStaleSeconds: number;
  readonly staleTicketHours: number;
  readonly maxReportLines: number;
  readonly maxReportChars: number;
  readonly maxLogLines: number;
  readonly maxLogChars: number;
  /**
   * BETA (unconfirmed, opt-in): parallel lanes inside ONE ticket — read-only scouts,
   * slice-tagged runs under the single lease owner, and evidence-only verify lanes.
   * Never enables parallel tickets or parallel arena attempts. Default false.
   */
  readonly betaParallel: boolean;
}

export const DEFAULT_CONFIG: TranceConfig = {
  schemaVersion: 1,
  leaseTtlSeconds: 1800,
  heartbeatSeconds: 60,
  tailLines: 40,
  lockStaleSeconds: 10,
  staleTicketHours: 24,
  maxReportLines: 20,
  maxReportChars: 2000,
  maxLogLines: 15,
  maxLogChars: 1500,
  betaParallel: false,
};

export interface TicketIndexEntry {
  readonly id: string;
  readonly title: string;
  readonly status: TicketStatus;
  readonly statusReason: string | null;
  readonly attempt: number;
  readonly updatedAt: string;
  readonly briefHash: string;
  readonly reportSha: string | null;
  readonly verifyId: string | null;
  readonly next: string;
}

export interface RunHints {
  readonly lastDispatched: { readonly ticketId: string; readonly at: string; readonly owner: string } | null;
  readonly lastClosedAt: string | null;
  readonly lastClosedTicket: string | null;
}

export interface Diagnostic {
  readonly code: string;
  readonly severity: "error" | "warning" | "info";
  readonly line: number;
  readonly column?: number;
  readonly message: string;
  readonly fix?: string;
}

export interface ParsedTask {
  readonly text: string;
  readonly checked: boolean;
  readonly line: number;
}

export interface ParsedReport {
  readonly ticketId: string | null;
  readonly title: string | null;
  readonly status: ReportStatus | null;
  readonly spec: string | null;
  readonly startHere: readonly string[];
  readonly commands: readonly string[];
  readonly tasks: readonly ParsedTask[];
  readonly issues: readonly string[];
  readonly log: string;
  readonly logLines: readonly string[];
  readonly fix: string;
  readonly envelopeLineCount: number;
  readonly lineCount: number;
  readonly rawLines: readonly string[];
}

export interface ValidationResult {
  readonly report: ParsedReport;
  readonly diagnostics: readonly Diagnostic[];
  readonly errorCount: number;
  readonly warningCount: number;
}

export type ParsedArtifact =
  | { readonly ok: true; readonly report: ParsedReport; readonly diagnostics: readonly Diagnostic[] }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

export type ExitCode = 0 | 1 | 2 | 3 | 4 | 5;
