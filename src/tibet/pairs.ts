import type { TibetPair } from "./types.js";

export class PairResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PairResolutionError";
  }
}

export function resolvePair(pairs: TibetPair[], token: string): TibetPair {
  const query = token.trim().toLowerCase();
  if (!query) throw new PairResolutionError("Token is required");

  const exactAsset = pairs.find((pair) => pair.asset_id.toLowerCase() === query);
  if (exactAsset) return exactAsset;

  const exactPair = pairs.find((pair) => pair.pair_id.toLowerCase() === query);
  if (exactPair) {
    if (!exactPair.asset_verified) throw unverifiedAssetError(exactPair);
    return exactPair;
  }

  const labelMatches = pairs.filter((pair) => {
    return pair.asset_short_name.toLowerCase() === query || pair.asset_name.toLowerCase() === query;
  });
  if (labelMatches.length > 1) {
    throw new PairResolutionError(
      [
        `Token ${token} is ambiguous. Use one full asset ID:`,
        ...labelMatches.map(formatPairChoice)
      ].join("\n")
    );
  }
  if (labelMatches.length === 1) {
    const pair = labelMatches[0]!;
    if (!pair.asset_verified) throw unverifiedAssetError(pair);
    return pair;
  }

  const suggestions = searchPairs(pairs, token, 5);
  if (suggestions.length === 0) {
    throw new PairResolutionError(`TibetSwap pair not found for ${token}. Try /pairs ${token}.`);
  }
  throw new PairResolutionError(
    [`Exact pair not found for ${token}. Possible matches:`, ...suggestions.map(formatPairChoice)].join("\n")
  );
}

export function searchPairs(pairs: TibetPair[], query: string, limit = 10): TibetPair[] {
  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? pairs.filter((pair) => {
        return (
          pair.asset_short_name.toLowerCase().includes(needle) ||
          pair.asset_name.toLowerCase().includes(needle) ||
          pair.asset_id.toLowerCase().includes(needle)
        );
      })
    : pairs;

  return filtered
    .filter((pair) => pair.liquidity > 0 && pair.xch_reserve > 0 && pair.token_reserve > 0)
    .sort((a, b) => b.xch_reserve - a.xch_reserve)
    .slice(0, limit);
}

function unverifiedAssetError(pair: TibetPair): PairResolutionError {
  return new PairResolutionError(
    [
      `${pair.asset_short_name} is unverified. To select it explicitly, use its full asset ID:`,
      pair.asset_id
    ].join("\n")
  );
}

function formatPairChoice(pair: TibetPair): string {
  return `${pair.asset_short_name} - ${pair.asset_name} [${pair.asset_verified ? "verified" : "unverified"}] asset=${pair.asset_id} pair=${pair.pair_id}`;
}
