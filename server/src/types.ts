export type WorkspaceKey = "personal" | "lunna";
export type MemoryKind = "fact" | "preference" | "event" | "summary";
export type EvidenceClass = "user" | "observed" | "inference";
export type MemoryStatus = "active" | "tentative" | "superseded";
export type IntegrationStatus =
  | "unconfigured"
  | "preparing"
  | "needs_user"
  | "testing"
  | "active"
  | "degraded"
  | "paused";

export interface MemoryRecord {
  id: string;
  workspaceId: WorkspaceKey;
  kind: MemoryKind;
  text: string;
  subjects: string[];
  occurredAt: string | null;
  recordedAt: string;
  sourceRefs: string[];
  evidenceClass: EvidenceClass;
  status: MemoryStatus;
  supersedesId: string | null;
  revision: number;
}

export interface Integration {
  id: string;
  workspaceId: WorkspaceKey;
  accountLabel: string;
  purpose: string;
  route: "browser" | "api";
  status: IntegrationStatus;
  documentationUrl: string | null;
  grantedOperations: string[];
  schedule: string | null;
  checkpoint: string | null;
  lastSuccessfulTest: string | null;
  lastError: string | null;
  coverage: string;
  provider?: string;
  accountId?: string;
  credentialRef?: string | null;
  allowedDestinations?: string[];
  adapterVersion?: string;
  nextRun?: string | null;
  lastCheck?: string | null;
  attempts?: number;
  browserChannel?: "chromium" | "msedge";
}

export type TaskStatus = "draft" | "scheduled" | "paused" | "archived";
export type TaskScheduleType = "one_off" | "daily" | "weekdays" | "weekly";
export type TaskModelRole = "main" | "economy" | "briefing";
export type TaskResultPolicy = "all" | "changes_only";
export type TaskNotifyPolicy = "in_app" | "none";

export interface TaskSource {
  id: string;
  label: string;
  url: string;
  sessionId: string;
  allowedOrigins: string[];
  freshnessHours?: number;
}

export interface ScheduledTask {
  id: string;
  workspaceId: WorkspaceKey;
  title: string;
  instructions: string;
  kind: "browser_agent";
  status: TaskStatus;
  scheduleType: TaskScheduleType;
  scheduleTime: string;
  timezone: string;
  modelRole: TaskModelRole;
  maxRuntimeSeconds: number;
  maxToolSteps: number;
  maxSpendUsd: number;
  resultPolicy: TaskResultPolicy;
  notifyPolicy: TaskNotifyPolicy;
  sources: TaskSource[];
  upstreamTaskIds: string[];
  revision: number;
  activeGrantRevision: number | null;
  nextRun: string | null;
  lastRun: string | null;
  lastStatus: string | null;
  createdAt: string;
  createdByTurnId: string | null;
}

export interface TaskRunFinding {
  title: string;
  link?: string;
  snippet?: string;
  deadline?: string;
  category?: string;
}

export interface TaskRunObservation {
  url: string;
  title?: string;
  snippet?: string;
  observedAt: string;
}

export interface TaskRun {
  id: string;
  taskId: string;
  workspaceId: WorkspaceKey;
  scheduledSlot: string | null;
  triggerType: "scheduled" | "manual";
  status: "running" | "completed" | "interrupted" | "failed" | "cancelled";
  grantRevision: number;
  operationId: string;
  summary: string | null;
  findings: TaskRunFinding[] | null;
  observations: TaskRunObservation[] | null;
  changed: boolean;
  error: string | null;
  usagePence: number;
  startedAt: string;
  finishedAt: string | null;
  createdAt: string;
}

export interface BrowserSessionRecord {
  id: string;
  workspaceId: WorkspaceKey;
  label: string;
  channel: "chromium" | "msedge";
  startUrl: string;
  status: "needs_user" | "ready";
  lastLoginAt: string | null;
  createdAt: string;
}
