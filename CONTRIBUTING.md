# Contributing

## Development Setup

Use Node.js 22 or newer.

```powershell
npm ci
Copy-Item .env.example .env
npm run build
npm test
```

Wallet RPC is optional for unit tests. Never use a funded wallet for development
or automated testing.

## Pull Requests

- Keep changes focused and add tests for behavior changes.
- Run `npm run build`, `npm test`, and `npm run pack:check`.
- Do not commit `.env`, databases, certificates, tokens, personal paths, seed
  phrases, private keys, or generated research artifacts.
- Mock network and wallet behavior in tests. Tests must not create live offers,
  submit transactions, or depend on public services.
- Document new commands, configuration, security assumptions, and failure modes.

Security-sensitive changes should explain how authorization, transaction
confirmation, TLS, timeouts, retries, and uncertain wallet state are handled.
Report vulnerabilities through the process in `SECURITY.md`, not a public issue.
