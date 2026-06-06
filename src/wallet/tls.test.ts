import assert from "node:assert/strict";
import test from "node:test";
import { createWalletTlsOptions, isLoopbackHost } from "./tls.js";

const placeholder = Buffer.from("not-used-in-insecure-mode");

test("recognizes loopback hosts", () => {
  assert.equal(isLoopbackHost("localhost"), true);
  assert.equal(isLoopbackHost("127.0.0.1"), true);
  assert.equal(isLoopbackHost("127.255.255.255"), true);
  assert.equal(isLoopbackHost("::1"), true);
  assert.equal(isLoopbackHost("192.168.1.2"), false);
  assert.equal(isLoopbackHost("wallet.example.com"), false);
});

test("allows explicitly insecure TLS only on loopback", () => {
  const options = createWalletTlsOptions({
    baseUrl: "https://127.0.0.1:9257",
    cert: placeholder,
    key: placeholder,
    rejectUnauthorized: false,
    providerName: "Test Wallet"
  });
  assert.equal(options.rejectUnauthorized, false);

  assert.throws(
    () => createWalletTlsOptions({
      baseUrl: "https://wallet.example.com:9257",
      cert: placeholder,
      key: placeholder,
      rejectUnauthorized: false,
      providerName: "Test Wallet"
    }),
    /only be disabled for a loopback URL/
  );
});

test("rejects non-HTTPS wallet RPC URLs", () => {
  assert.throws(
    () => createWalletTlsOptions({
      baseUrl: "http://127.0.0.1:9257",
      cert: placeholder,
      key: placeholder,
      rejectUnauthorized: false,
      providerName: "Test Wallet"
    }),
    /must use HTTPS/
  );
});
