import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

process.env.TELEGRAM_BOT_TOKEN = "test-token";
process.env.ALLOWED_TELEGRAM_USER_IDS = "1";
process.env.REQUEST_TIMEOUT_MS = "1000";

const { TibetApi } = await import("./api.js");

test("Tibet API aborts a hanging request at the configured timeout", async () => {
  const server = http.createServer(() => {
    // Intentionally leave the response open.
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const api = new TibetApi(`http://127.0.0.1:${address.port}`);
    const started = Date.now();
    await assert.rejects(() => api.getPairs(), /timed out after 1000ms/);
    assert.ok(Date.now() - started < 3_000);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("Tibet API rejects malformed successful responses", async () => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify([{ pair_id: 123 }]));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const api = new TibetApi(`http://127.0.0.1:${address.port}`);
    await assert.rejects(() => api.getPairs(), /returned invalid data: 0\.pair_id/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
