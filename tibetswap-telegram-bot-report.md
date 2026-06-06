# Report: Telegram Trading Bot Chia dengan TibetSwap

Tanggal riset: 2026-05-20

## Kesimpulan

Kita bisa bikin UX yang terasa seperti simple swap:

```text
/swap XCH BEPE 0.1
/swap BEPE XCH 1000
```

Tapi secara teknis di Chia, TibetSwap tetap bukan `swap()` call ala EVM. Flow-nya:

1. bot ambil quote AMM dari TibetSwap,
2. bot membuat Chia Offer lewat local wallet RPC,
3. bot submit offer itu ke TibetSwap API,
4. TibetSwap membangun spend bundle yang mengubah state pool,
5. transaksi dibroadcast ke Chia.

Jadi untuk user bisa simple, untuk engine tetap offer + singleton + spend bundle.

## Live TibetSwap API

Endpoint yang berhasil dites:

- `GET https://api.v2.tibetswap.io/pairs`
- `GET https://api.v2.tibetswap.io/router`
- `GET https://api.v2.tibetswap.io/quote/{pair_id}?amount_in=...&xch_is_input=true`
- `POST https://api.v2.tibetswap.io/offer/{pair_id}`

Contoh router mainnet:

```json
{
  "launcher_id": "a6f4b5458aa99b07fbb9a5b2d5309610d01c17900015c48d40bc321b15fe64bd",
  "current_id": "5c992f92b2fc8fc71b294b5169b921caf94ef95c94dcef971594e2126dd50be3",
  "rcat": false
}
```

Contoh pair BEPE:

```json
{
  "pair_id": "30a37ab26511c142e48c22a6de3141140e66b45135b85ff0b5b3c3ec7a62c271",
  "asset_id": "ccda69ff6c44d687994efdbee30689be51d2347f739287ab4bb7b52344f8bf1d",
  "asset_name": "BEPE",
  "asset_short_name": "BEPE",
  "inverse_fee": 993,
  "xch_reserve": 4652696519697397,
  "token_reserve": 123150398422,
  "liquidity": 457775913685
}
```

Contoh quote 1 XCH ke BEPE:

```json
{
  "amount_in": 1000000000000,
  "amount_out": 26277719,
  "price_warning": false,
  "price_impact": 0.0004267126339645433,
  "fee": null,
  "asset_id": "ccda69ff6c44d687994efdbee30689be51d2347f739287ab4bb7b52344f8bf1d",
  "input_reserve": 4652696519697397,
  "output_reserve": 123150398422
}
```

## Unit dan Fee

- `1 XCH = 1_000_000_000_000` mojos.
- Di Tibet CLI, `1 CAT = 1000` token mojos.
- Pair normal memakai `inverse_fee = 993`.
- Fee AMM = `(1000 - inverse_fee) / 10`, jadi `993` berarti `0.7%`.

## Flow Swap XCH -> Token

Command:

```text
/swap XCH BEPE 0.1
```

Flow:

1. Resolve `BEPE` dari `/pairs`.
2. Convert `0.1 XCH` ke `100000000000` mojos.
3. Call quote:

```text
GET /quote/{pair_id}?amount_in=100000000000&xch_is_input=true
```

4. Validate:
   - pair liquidity cukup,
   - `price_warning == false`, kecuali user override,
   - `price_impact <= MAX_PRICE_IMPACT`,
   - `amount_out >= min_receive`.
5. Cari wallet id CAT untuk `asset_id`. Kalau belum ada, create/import CAT wallet dulu.
6. Buat offer via Chia wallet RPC:

```text
wallet_id 1: -xch_amount
token_wallet_id: +quoted_token_amount
```

7. Kirim preview ke Telegram.
8. User confirm.
9. Submit ke Tibet:

```json
{
  "offer": "offer1...",
  "action": "SWAP",
  "total_donation_amount": 0,
  "donation_addresses": [],
  "donation_weights": []
}
```

10. Monitor response dan wallet transaction.

## Flow Swap Token -> XCH

Command:

```text
/swap BEPE XCH 1000
```

Flow:

1. Resolve `BEPE` dari `/pairs`.
2. Convert `1000 BEPE` ke `1000000` token mojos.
3. Call quote:

```text
GET /quote/{pair_id}?amount_in=1000000&xch_is_input=false
```

4. Validate price impact dan min receive.
5. Buat offer via Chia wallet RPC:

```text
wallet_id 1: +quoted_xch_amount
token_wallet_id: -token_amount
```

6. Preview, confirm, submit ke Tibet `/offer/{pair_id}`.

## Telegram Commands

MVP commands:

```text
/pairs [search]
/quote XCH BEPE 0.1
/quote BEPE XCH 1000
/swap XCH BEPE 0.1
/swap BEPE XCH 1000
/confirm <id>
/balance
/status <id>
```

Optional later:

```text
/set_slippage 1
/set_max_price_impact 5
/watch BEPE below_price ...
/swap2 TOKENA TOKENB amount
```

`/swap2` untuk token-token harus dua hop:

```text
TOKENA -> XCH -> TOKENB
```

Ini perlu dua quote dan kemungkinan dua submit. Secara Chia teori bisa dibundling, tapi untuk MVP jangan dulu.

## Integrasi Wallet

Bot tetap tidak menyimpan seed/private key. Bot bicara ke local Chia wallet RPC:

- `get_wallets`
- `create_wallet_for_existing_cat`
- `create_offer_for_ids`
- `get_offer_summary`
- `get_all_offers`
- `get_transaction`

Wallet daemon harus:

- synced,
- unlocked,
- RPC hanya local/private,
- wallet id 1 tersedia untuk XCH,
- CAT wallet tersedia untuk token yang dipakai.

## Kenapa Tidak Pakai CLI Langsung

Tibet CLI punya command:

```bash
python3 tibet.py xch-to-token --xch-amount 100000000 --asset-id [asset_id]
python3 tibet.py xch-to-token --offer offer.txt --push-tx --asset-id [asset_id]

python3 tibet.py token-to-xch --token-amount 1000 --asset-id [asset_id]
python3 tibet.py token-to-xch --offer offer.txt --push-tx --asset-id [asset_id]
```

Tapi untuk bot, ini kurang ideal karena:

- CLI menulis `offer.txt` dan `spend_bundle.json`,
- `--push-tx` meminta input `Yes`,
- parsing stdout lebih rapuh,
- concurrency Telegram command bisa bentrok file.

Lebih bersih: reimplement orchestration dengan wallet RPC + Tibet API.

## Risk Controls

Wajib ada:

- Telegram user id allowlist.
- 2-step confirmation untuk semua broadcast.
- Quote expiry 30-60 detik.
- Re-quote saat `/confirm`.
- `max_price_impact`, default misalnya 5%.
- Slippage/min receive guard.
- Max trade amount harian.
- Pair allowlist.
- Log transaksi tanpa membocorkan seed atau credential wallet.

## Batasan TibetSwap

- Pair utama adalah XCH-token, bukan token-token.
- Swap token-token perlu dua hop via XCH.
- Setiap pair adalah singleton. Pair state bisa berubah sebelum submit.
- Swap bisa gagal kalau pair coin sudah spent/race.
- Low fee bisa membuat pending.
- Liquidity token kecil bisa menghasilkan output nol untuk amount kecil.
- rCAT punya hidden puzzle hash dan inverse fee rules tambahan.

## Rekomendasi Implementasi

Pakai TypeScript:

```text
src/
  bot/
    commands.ts
    confirmations.ts
  tibet/
    api.ts
    pairs.ts
    quote.ts
  chia/
    walletRpc.ts
    offers.ts
  trading/
    swapPlanner.ts
    amountUnits.ts
    riskChecks.ts
  storage/
    db.ts
```

Libraries:

- `grammy` atau `telegraf` untuk Telegram.
- `zod` untuk validation.
- built-in `fetch` untuk Tibet API.
- HTTPS client dengan cert/key untuk Chia wallet RPC.
- SQLite untuk pending confirmations, pair cache, trade log.

## MVP Build Order

1. `/pairs` dan `/quote` dari Tibet API.
2. Wallet RPC health + `/balance`.
3. Amount parser XCH/CAT.
4. Create CAT wallet jika belum ada.
5. Create offer for XCH -> token.
6. Preview + `/confirm`.
7. Submit offer ke Tibet `/offer/{pair_id}`.
8. Token -> XCH.
9. Status monitoring.

## Sources

- TibetSwap repo: https://github.com/Yakuhito/tibet
- TibetSwap frontend: https://v2.tibetswap.io
- TibetSwap API tested: https://api.v2.tibetswap.io/pairs
- Mainnet setup notes: https://github.com/Yakuhito/tibet/blob/master/mainnet.md
- CLI/test flow: https://github.com/Yakuhito/tibet/blob/master/TESTING.md
- Chia offer RPC: https://docs.chia.net/reference-client/rpc-reference/offer-rpc/
