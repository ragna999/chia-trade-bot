import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const output = execFileSync(npmCommand, ["pack", "--dry-run", "--json"], {
  cwd: process.cwd(),
  encoding: "utf8",
  shell: process.platform === "win32",
  env: {
    ...process.env,
    npm_config_cache: join(tmpdir(), "chia-tibet-bot-npm-cache")
  }
});

const [pack] = JSON.parse(output.replace(/^\uFEFF/, ""));
const forbidden = [
  /(^|\/)\.env$/,
  /(^|\/)bot\.sqlite/,
  /(^|\/)node_modules\//,
  /(^|\/)\.playwright-mcp\//,
  /(^|\/)(chia-wallet-sdk-research|sage-research|tibet-research)\//,
  /\.test\.ts$/,
  /(^|\/)(chia-telegram-trading-bot-report|sage-integration-report|tibetswap-telegram-bot-report)\.md$/,
  /(^|\/)resources\.txt$/
];
const leaks = pack.files.map((file) => file.path).filter((path) => forbidden.some((pattern) => pattern.test(path)));

if (leaks.length > 0) {
  throw new Error(`Forbidden package files:\n${leaks.join("\n")}`);
}
if (pack.entryCount > 40 || pack.unpackedSize > 250_000) {
  throw new Error(`Package unexpectedly large: ${pack.entryCount} files, ${pack.unpackedSize} bytes unpacked`);
}

console.log(`Package check passed: ${pack.entryCount} files, ${pack.unpackedSize} bytes unpacked`);
