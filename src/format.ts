import { formatUnits, MOJOS_PER_XCH, TOKEN_MOJOS_PER_CAT } from "./units.js";

export function shortId(value: string | null | undefined, head = 8, tail = 6): string {
  if (!value) return "-";
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}...${value.slice(-tail)}`;
}

export function formatTokenAmount(raw: bigint | string | number, symbol: string): string {
  const amount = typeof raw === "bigint" ? raw : BigInt(String(raw));
  const isXch = symbol.toUpperCase() === "XCH";
  return `${formatUnits(amount, isXch ? MOJOS_PER_XCH : TOKEN_MOJOS_PER_CAT, isXch ? 6 : 3)} ${symbol}`;
}

export function section(title: string, lines: Array<string | null | undefined>): string {
  return [`[${title}]`, ...lines.filter(Boolean)].join("\n");
}
