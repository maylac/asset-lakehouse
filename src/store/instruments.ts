import crypto from "node:crypto";

export type InstrumentIdentity = {
  id: string;
  displaySymbol: string;
  identificationScheme: string;
  identificationValue: string;
  assetType: "equity" | "fund" | "unknown";
  currency: string;
};

export function instrumentIdentity(symbol: string, currency: string): InstrumentIdentity {
  const displaySymbol = symbol.trim();
  const upper = displaySymbol.toUpperCase();
  if (currency === "JPY") {
    const base = upper.endsWith(".T") ? upper.slice(0, -2) : upper;
    if (/^(?:\d{4}|\d{3}[A-Z])$/.test(base)) return identity(displaySymbol, "jp-sicc", `${base}0`, "equity", currency);
    if (/^(?:\d{4}|\d{3}[A-Z])[0-9A-Z]$/.test(base)) return identity(displaySymbol, "jp-sicc", base, "equity", currency);
    if (displaySymbol.startsWith("fund:")) return identity(displaySymbol, "sbi-fund", displaySymbol.slice(5), "fund", currency);
  }
  if (currency === "USD" && /^[A-Z][A-Z0-9.-]*$/.test(upper)) {
    return identity(displaySymbol, "us-ticker", upper, "equity", currency);
  }
  const digest = crypto.createHash("sha256").update(`${currency}\0${displaySymbol.normalize("NFC")}`).digest("hex");
  return identity(displaySymbol, "legacy", `${currency}:${digest}`, "unknown", currency);
}

export function scaledDecimal(value: string): { price: number; priceScale: number } {
  const normalized = value.trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(normalized);
  if (!match) throw new Error("invalid decimal price");
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  if (fraction.length > 8) throw new Error("price scale exceeds 8 digits");
  const digits = `${match[1]}${fraction}`.replace(/^0+(?=\d)/, "");
  const price = Number(digits);
  if (!Number.isSafeInteger(price)) throw new Error("price exceeds safe integer range");
  return { price, priceScale: fraction.length };
}

export function priceMajor(price: number, priceScale: number): number {
  return price / (10 ** priceScale);
}

function identity(
  displaySymbol: string,
  identificationScheme: string,
  identificationValue: string,
  assetType: InstrumentIdentity["assetType"],
  currency: string,
): InstrumentIdentity {
  return {
    id: `${identificationScheme}:${identificationValue}`,
    displaySymbol,
    identificationScheme,
    identificationValue,
    assetType,
    currency,
  };
}
