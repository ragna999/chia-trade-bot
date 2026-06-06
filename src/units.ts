export const MOJOS_PER_XCH = 1_000_000_000_000n;
export const TOKEN_MOJOS_PER_CAT = 1_000n;

export function parseDecimalToUnits(input: string, unitsPerWhole: bigint): bigint {
  const value = input.trim();
  if (!/^\d+(\.\d+)?$/.test(value)) {
    throw new Error(`Invalid decimal amount: ${input}`);
  }

  const parts = value.split(".");
  const wholeRaw = parts[0] ?? "0";
  const fractionRaw = parts[1] ?? "";
  const whole = BigInt(wholeRaw);
  const decimals = unitsPerWhole.toString().length - 1;
  const fractionPadded = fractionRaw.padEnd(decimals, "0").slice(0, decimals);
  const fraction = fractionPadded.length > 0 ? BigInt(fractionPadded) : 0n;
  return whole * unitsPerWhole + fraction;
}

export function formatUnits(amount: bigint | number, unitsPerWhole: bigint, decimals = 6): string {
  const value = typeof amount === "bigint" ? amount : BigInt(amount);
  const whole = value / unitsPerWhole;
  const fraction = value % unitsPerWhole;
  if (fraction === 0n) return whole.toString();

  const scaleDecimals = unitsPerWhole.toString().length - 1;
  const fractionText = fraction.toString().padStart(scaleDecimals, "0").slice(0, decimals);
  return `${whole}.${fractionText.replace(/0+$/, "")}`;
}

export function applySlippageFloor(amount: bigint, slippageBps: number): bigint {
  return (amount * BigInt(10_000 - slippageBps)) / 10_000n;
}

export function bpsFromRatio(ratio: number): number {
  return Math.round(ratio * 10_000);
}
