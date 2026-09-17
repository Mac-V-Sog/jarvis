import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IntegrationService } from "./integrations.js";
import type { MemoryService } from "./memory.js";
import type { WorkspaceKey } from "./types.js";

export function writeReadableViews(
  root: string,
  workspaceId: WorkspaceKey,
  memory: MemoryService,
  integrations: IntegrationService,
) {
  const directory = join(root, workspaceId);
  mkdirSync(directory, { recursive: true });
  const records = memory.readableRecords(workspaceId);
  const format = (kind: string) =>
    records
      .filter((record) => record.kind === kind)
      .map(
        (record) =>
          `- ${record.text} (source: ${record.sourceRefs.join(", ")})`,
      )
      .join("\n") || "- No accepted records.";
  writeFileSync(
    join(directory, "PROFILE.md"),
    `# ${workspaceId} profile\n\nGenerated from SQLite. Do not edit as a source of truth.\n\n${format("preference")}\n`,
    "utf8",
  );
  writeFileSync(
    join(directory, "PEOPLE.md"),
    `# ${workspaceId} people\n\nGenerated from SQLite.\n\n${format("fact")}\n`,
    "utf8",
  );
  writeFileSync(
    join(directory, "PROJECTS.md"),
    `# ${workspaceId} projects\n\nGenerated from SQLite.\n\n${format("summary")}\n`,
    "utf8",
  );
  const integrationRows =
    integrations
      .list(workspaceId)
      .map(
        (integration) =>
          `- ${integration.purpose}: ${integration.status}; ${integration.route}; ${integration.coverage}`,
      )
      .join("\n") || "- No integrations.";
  writeFileSync(
    join(directory, "INTEGRATIONS.md"),
    `# ${workspaceId} integrations\n\nGenerated from the integration registry.\n\n${integrationRows}\n`,
    "utf8",
  );
}
