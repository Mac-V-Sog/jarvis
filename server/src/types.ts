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
