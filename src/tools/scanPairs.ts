import "dotenv/config";
import { TibetApi } from "../tibet/api.js";
import { searchPairs } from "../tibet/pairs.js";
import { formatUnits, MOJOS_PER_XCH, TOKEN_MOJOS_PER_CAT } from "../units.js";
import { section, shortId } from "../format.js";

const query = process.argv.slice(2).join(" ");
const tibet = new TibetApi(process.env.TIBET_API_BASE ?? "https://api.v2.tibetswap.io");
const pairs = searchPairs(await tibet.getPairs(), query, 20);

for (const pair of pairs) {
  const xch = formatUnits(BigInt(Math.trunc(pair.xch_reserve)), MOJOS_PER_XCH, 3);
  const token = formatUnits(BigInt(Math.trunc(pair.token_reserve)), TOKEN_MOJOS_PER_CAT, 3);
  console.log(
    section(pair.asset_short_name, [
      pair.asset_name,
      `Pair: ${shortId(pair.pair_id)}`,
      `Asset: ${shortId(pair.asset_id)}`,
      `Liquidity: ${xch} XCH / ${token} ${pair.asset_short_name}`
    ])
  );
  console.log("");
}
