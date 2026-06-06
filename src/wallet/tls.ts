import { X509Certificate } from "node:crypto";
import type { PeerCertificate } from "node:tls";

export type WalletTlsOptions = {
  cert: Buffer;
  key: Buffer;
  ca?: Buffer;
  allowPartialTrustChain?: boolean;
  rejectUnauthorized: boolean;
  checkServerIdentity?: (hostname: string, certificate: PeerCertificate) => Error | undefined;
};

export function createWalletTlsOptions(params: {
  baseUrl: string;
  cert: Buffer;
  key: Buffer;
  ca?: Buffer;
  rejectUnauthorized: boolean;
  providerName: string;
}): WalletTlsOptions {
  const url = new URL(params.baseUrl);
  if (url.protocol !== "https:") {
    throw new Error(`${params.providerName} RPC URL must use HTTPS`);
  }

  const loopback = isLoopbackHost(url.hostname);
  if (!params.rejectUnauthorized) {
    if (!loopback) {
      throw new Error(`${params.providerName} RPC TLS verification can only be disabled for a loopback URL`);
    }
    console.warn(`[SECURITY] ${params.providerName} RPC TLS verification is disabled for ${url.origin}`);
    return {
      cert: params.cert,
      key: params.key,
      rejectUnauthorized: false
    };
  }

  if (loopback && !params.ca) {
    const expectedFingerprint = new X509Certificate(params.cert).fingerprint256;
    return {
      cert: params.cert,
      key: params.key,
      ca: params.cert,
      allowPartialTrustChain: true,
      rejectUnauthorized: true,
      checkServerIdentity: (_hostname, certificate) => {
        if (!certificate.raw) return new Error(`${params.providerName} RPC did not provide a TLS certificate`);
        const actualFingerprint = new X509Certificate(certificate.raw).fingerprint256;
        if (actualFingerprint !== expectedFingerprint) {
          return new Error(`${params.providerName} RPC TLS certificate fingerprint mismatch`);
        }
        return undefined;
      }
    };
  }

  return {
    cert: params.cert,
    key: params.key,
    ca: params.ca,
    rejectUnauthorized: true
  };
}

export function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (normalized === "localhost" || normalized === "::1") return true;
  const match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(normalized);
  return Boolean(match && match.slice(1).every((part) => Number(part) <= 255));
}
