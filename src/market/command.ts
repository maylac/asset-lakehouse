import { generateExports } from "../store/export.js";
import type { Repository } from "../store/repository.js";
import { syncJQuants, type JQuantsTransport } from "./jquants.js";

export type MarketCommandOptions = {
  source: string;
  date: string;
  fetchOnly?: boolean;
  parseOnly?: boolean;
  scheduled?: boolean;
};

export async function runMarketSyncCommand(
  options: MarketCommandOptions,
  dependencies: { repository: Repository; rawRoot: string; exportDir: string; transport?: JQuantsTransport },
): Promise<{ exitCode: 0 | 1; payload: Record<string, unknown> }> {
  try {
    if (options.source !== "jquants") throw new Error("unsupported market source");
    const result = await syncJQuants({
      repository: dependencies.repository,
      rawRoot: dependencies.rawRoot,
      date: options.date,
      fetchOnly: options.fetchOnly,
      parseOnly: options.parseOnly,
      scheduled: options.scheduled,
      transport: dependencies.transport,
    });
    let exports: ReturnType<typeof generateExports> = [];
    if (result.status === "completed" && result.mode !== "fetch-only") {
      try {
        exports = generateExports(dependencies.repository, dependencies.exportDir, ["json", "csv"]);
      } catch {
        return {
          exitCode: 1,
          payload: { command: "market sync", ...result, status: "failed", error: "export generation failed", exports },
        };
      }
    }
    return { exitCode: 0, payload: { command: "market sync", ...result, exports } };
  } catch {
    return { exitCode: 1, payload: { command: "market sync", status: "failed", error: "market sync failed" } };
  }
}
