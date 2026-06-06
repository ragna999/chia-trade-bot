import dns from "node:dns";
import { createBot } from "./bot.js";
import { config } from "./config.js";
import { Storage } from "./storage.js";
import { TibetApi } from "./tibet/api.js";
import { DcaPlanner } from "./trading/dcaPlanner.js";
import { SwapPlanner } from "./trading/swapPlanner.js";
import { ChiaWalletProvider } from "./wallet/chiaProvider.js";
import { SageWalletProvider } from "./wallet/sageProvider.js";

dns.setDefaultResultOrder("ipv4first");

const tibet = new TibetApi();
const wallet = config.WALLET_PROVIDER === "sage" ? new SageWalletProvider() : new ChiaWalletProvider();
const storage = new Storage();
const planner = new SwapPlanner(tibet, wallet, storage);
const dcaPlanner = new DcaPlanner(tibet, planner, storage);
const bot = createBot({ tibet, wallet, planner, dcaPlanner, storage });

dcaPlanner.setNotifier(async ({ userId, message }) => {
  await bot.api.sendMessage(userId, message);
});
dcaPlanner.start();

console.log(`Starting TibetSwap Telegram bot with ${config.WALLET_PROVIDER} wallet provider...`);
await bot.start();
