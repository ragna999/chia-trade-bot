# Third-Party Research References

The active application does not vendor or compile code from the projects below.
Local clones were used to verify wallet RPC request/response behavior during
development and are excluded from this repository through `.gitignore`.

## Chia Wallet SDK

- Source: https://github.com/xch-dev/chia-wallet-sdk
- Research commit: `eafd935500cb006c4f4592b34f23e1f9791d5546`
- License: Apache License 2.0
- Use: wallet offer and Chia protocol behavior research

## Sage

- Source: https://github.com/xch-dev/sage
- Research commit: `61906b397dd5f44d7a6af55434bb9bbd1af4c60d`
- License: Apache License 2.0
- Use: Sage RPC endpoint, TLS, offer creation, and cancellation research

## TibetSwap

- Source: https://github.com/Yakuhito/tibet
- Research commit: `b82e921c6b3e94225e0b41edcb5afcef36c8886c`
- License: MIT, copyright Mihai Dancaescu (yakuhito)
- Use: TibetSwap API, offer submission, and swap flow research

The application also depends on npm packages listed in `package.json` and
locked by `package-lock.json`. Their licenses remain governed by their
respective packages.
