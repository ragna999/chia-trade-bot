# Report: Pivot Bot ke Sage RPC

Tanggal riset: 2026-05-20

## Kesimpulan

Bisa pivot dari Chia wallet RPC ke Sage. Sage bukan cuma GUI wallet; repo Sage punya RPC server lokal sendiri, default port `9257`, dan expose endpoint yang kita butuhkan untuk bot TibetSwap:

- `get_sync_status`
- `get_cats`
- `get_all_cats`
- `get_token`
- `make_offer`
- `view_offer`
- `import_offer`
- `take_offer`
- `submit_transaction`

Untuk TibetSwap bot, endpoint paling penting adalah `make_offer`. Flow-nya mirip Chia wallet RPC, tapi payload-nya beda.

## Sage RPC

Sage RPC:

- bind ke `127.0.0.1`
- default port `9257`
- TLS memakai cert/key Sage sendiri
- cert path default dari client:

```text
%APPDATA% / data dir / com.rigidnetwork.sage / ssl / wallet.crt
%APPDATA% / data dir / com.rigidnetwork.sage / ssl / wallet.key
```

Di repo, config default:

```text
rpc.enabled = false
rpc.port = 9257
```

Jadi di Sage app kemungkinan perlu enable RPC server dulu.

## Endpoint Make Offer

Path:

```text
POST https://127.0.0.1:9257/make_offer
```

Request shape:

```json
{
  "requested_assets": [
    {
      "asset_id": "CAT_ASSET_ID_OR_NULL_FOR_XCH",
      "hidden_puzzle_hash": null,
      "amount": "1000"
    }
  ],
  "offered_assets": [
    {
      "asset_id": null,
      "hidden_puzzle_hash": null,
      "amount": "100000000000"
    }
  ],
  "fee": "10000000",
  "receive_address": null,
  "expires_at_second": null,
  "auto_import": true,
  "coin_ids": null
}
```

Response:

```json
{
  "offer": "offer1...",
  "offer_id": "..."
}
```

This is exactly what TibetSwap `/offer/{pair_id}` needs: the offer string.

## XCH -> CAT TibetSwap Flow via Sage

1. Bot quote Tibet:

```text
GET https://api.v2.tibetswap.io/quote/{pair_id}?amount_in=...&xch_is_input=true
```

2. Bot call Sage `/make_offer`:

```json
{
  "offered_assets": [
    { "asset_id": null, "hidden_puzzle_hash": null, "amount": "xch_mojos" }
  ],
  "requested_assets": [
    { "asset_id": "token_asset_id", "hidden_puzzle_hash": null, "amount": "quoted_token_mojos" }
  ],
  "fee": "fee_mojos",
  "auto_import": true
}
```

3. Bot submit `offer` ke:

```text
POST https://api.v2.tibetswap.io/offer/{pair_id}
```

## CAT -> XCH TibetSwap Flow via Sage

1. Bot quote Tibet with `xch_is_input=false`.
2. Bot call Sage `/make_offer`:

```json
{
  "offered_assets": [
    { "asset_id": "token_asset_id", "hidden_puzzle_hash": null, "amount": "token_mojos" }
  ],
  "requested_assets": [
    { "asset_id": null, "hidden_puzzle_hash": null, "amount": "quoted_xch_mojos" }
  ],
  "fee": "fee_mojos",
  "auto_import": true
}
```

3. Submit offer to Tibet.

## Bot Changes Needed

Current bot uses `ChiaWalletRpc.create_offer_for_ids`. Replace/add provider abstraction:

```text
WalletProvider
  getStatus()
  getCats()
  getBalance()
  makeOffer({ offeredAssets, requestedAssets, fee })
```

Then implement:

- `ChiaWalletRpcProvider`
- `SageRpcProvider`

Recommended `.env`:

```env
WALLET_PROVIDER=sage
SAGE_RPC_URL=https://127.0.0.1:9257
SAGE_RPC_CERT=C:\Users\<username>\AppData\Roaming\com.rigidnetwork.sage\ssl\wallet.crt
SAGE_RPC_KEY=C:\Users\<username>\AppData\Roaming\com.rigidnetwork.sage\ssl\wallet.key
SAGE_RPC_REJECT_UNAUTHORIZED=true
```

Exact data dir on Windows should be verified from local Sage install.

## Risk Notes

- Sage RPC is disabled by default in config, so it must be enabled in app or config.
- Sage RPC still signs offers locally, so Telegram bot is still a remote-control surface. Keep allowlist and confirmation.
- We need to test whether current Sage GUI build exposes RPC controls or only CLI/Tauri command controls.
- Sage uses `Amount` as number or string. For safety, bot should send amounts as strings.

## Sources

- Sage repo: https://github.com/xch-dev/sage
- Chia Wallet SDK repo: https://github.com/xch-dev/chia-wallet-sdk
- Sage README: `sage-research/README.md`
- Sage RPC implementation: `sage-research/crates/sage-rpc/src/lib.rs`
- Sage RPC endpoint list: `sage-research/crates/sage-api/endpoints.json`
- Sage make offer request schema: `sage-research/crates/sage-api/src/requests/offers.rs`
- Sage make offer implementation: `sage-research/crates/sage/src/endpoints/offers.rs`
- Sage client TLS/cert defaults: `sage-research/crates/sage-client/src/lib.rs`
