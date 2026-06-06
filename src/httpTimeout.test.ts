import assert from "node:assert/strict";
import test from "node:test";
import { setRequestTimeout } from "./httpTimeout.js";

test("RPC timeout destroys the request with a descriptive error", () => {
  let configuredTimeout = 0;
  let timeoutHandler: (() => void) | undefined;
  let destroyedWith: Error | undefined;
  const request = {
    setTimeout(timeout: number, handler: () => void) {
      configuredTimeout = timeout;
      timeoutHandler = handler;
      return this;
    },
    destroy(error?: Error) {
      destroyedWith = error;
      return this;
    }
  };

  setRequestTimeout(request as never, "Wallet RPC /status", 30_000);
  assert.equal(configuredTimeout, 30_000);
  timeoutHandler?.();
  assert.match(destroyedWith?.message ?? "", /Wallet RPC \/status timed out after 30000ms/);
});
