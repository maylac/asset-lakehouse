import type { Connector } from "../connectors/types.js";
import type { ExportFile } from "../store/export.js";
import { syncConnector, type SyncOptions, type SyncResult } from "./sync.js";

export type FailedSyncResult = {
  connectorId: string;
  mode: SyncResult["mode"];
  status: "failed";
  error: "connector sync failed";
};

export type SyncRunResult = SyncResult | FailedSyncResult;
export type SyncBatchResult = {
  status: "completed" | "failed";
  results: SyncRunResult[];
  exports?: ExportFile[];
  exportError?: "export generation failed";
};

export async function syncAll(
  connectors: readonly Connector[],
  options: SyncOptions,
  generateExports: () => ExportFile[],
): Promise<SyncBatchResult> {
  if (options.fetchOnly && options.parseOnly) throw new Error("--fetch-only and --parse-only are mutually exclusive");

  const mode = options.fetchOnly ? "fetch-only" : options.parseOnly ? "parse-only" : "full";
  const results: SyncRunResult[] = [];
  for (const connector of connectors) {
    try {
      results.push(await syncConnector(connector, options));
    } catch {
      results.push({ connectorId: connector.id, mode, status: "failed", error: "connector sync failed" });
    }
  }

  let exports: ExportFile[] | undefined;
  let exportError: SyncBatchResult["exportError"];
  if (results.some((result) => result.status === "completed" && result.mode !== "fetch-only")) {
    try {
      exports = generateExports();
    } catch {
      exportError = "export generation failed";
    }
  }

  const failed = exportError !== undefined || results.some((result) => result.status === "failed");
  return {
    status: failed ? "failed" : "completed",
    results,
    ...(exports ? { exports } : {}),
    ...(exportError ? { exportError } : {}),
  };
}
