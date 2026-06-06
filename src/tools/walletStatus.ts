import "dotenv/config";
import { config } from "../config.js";
import { formatUnits, MOJOS_PER_XCH } from "../units.js";
import { ChiaWalletProvider } from "../wallet/chiaProvider.js";
import { SageWalletProvider } from "../wallet/sageProvider.js";

const wallet = config.WALLET_PROVIDER === "sage" ? new SageWalletProvider() : new ChiaWalletProvider();

if (!wallet.isConfigured()) {
  console.error("Wallet provider cert/key is not configured.");
  process.exit(1);
}

try {
  const status = await wallet.getStatus();
  console.log(`Provider: ${config.WALLET_PROVIDER}`);
  if (status.fingerprint !== undefined) console.log(`Fingerprint: ${status.fingerprint ?? "none"}`);
  if (status.receiveAddress) console.log(`Address: ${status.receiveAddress}`);
  if (status.confirmedBalance !== undefined) {
    console.log(`XCH confirmed: ${formatUnits(status.confirmedBalance, MOJOS_PER_XCH, 6)}`);
  }
  console.log(`XCH spendable: ${formatUnits(status.spendableBalance, MOJOS_PER_XCH, 6)}`);
  for (const line of status.rawLines ?? []) console.log(line);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
