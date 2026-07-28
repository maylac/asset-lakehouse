import type { Connector } from "./types.js";
import { fixtureSecuritiesConnector } from "./fixture-securities/index.js";
import { sbiSecuritiesConnector } from "./sbi-securities/index.js";

type Registration = { connector: Connector; syncByDefault: boolean };

const connectors = new Map<string, Registration>([
  [fixtureSecuritiesConnector.id, { connector: fixtureSecuritiesConnector, syncByDefault: false }],
  [sbiSecuritiesConnector.id, { connector: sbiSecuritiesConnector, syncByDefault: false }],
]);

export function getConnector(id: string): Connector {
  const registration = connectors.get(id);
  if (!registration) throw new Error(`unknown connector: ${id}`);
  return registration.connector;
}

export function listDefaultConnectors(): Connector[] {
  return [...connectors.values()].filter((registration) => registration.syncByDefault).map((registration) => registration.connector);
}
