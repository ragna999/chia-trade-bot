# Report: Bot Trading Chia via Telegram

Tanggal riset: 2026-05-20

## Ringkasan

Bot yang paling masuk akal untuk personal use di Chia adalah bot eksekusi offer, bukan bot exchange klasik. Chia swap berbasis **Offers**: file/string bech32m yang berisi spend bundle belum lengkap. Maker membuat offer, taker melengkapi dan broadcast spend bundle. Ini non-custodial, atomic, dan tidak perlu smart-contract escrow.

Untuk bot Telegram personal:

- **Buy cepat / market-like**: cari offer aktif di Dexie, validasi term dan slippage, lalu `take_offer` lewat Chia wallet RPC.
- **Sell / limit order**: buat offer sendiri lewat wallet RPC `create_offer_for_ids`, lalu publish ke Dexie atau Splash network.
- **Monitoring**: cek trade record di wallet RPC, cek harga/orderbook di Dexie price API, dan pakai Spacescan untuk explorer/token/address tooling.

Rekomendasi MVP: **Telegram bot + local Chia wallet RPC + Dexie API**. Jangan pegang mnemonic/private key di bot. Bot cukup bicara ke wallet daemon lokal yang sudah unlock/sync.

## Mental Model Chia Swap

Chia tidak memakai model AMM umum seperti Uniswap sebagai jalur utama ekosistem trading sekarang. Mekanisme utama yang matang adalah:

1. Maker membuat offer: misalnya menawarkan XCH dan meminta CAT tertentu.
2. Offer bisa dibagikan ke Dexie, Splash, chat, file, atau URL.
3. Taker mengambil offer apa adanya.
4. Wallet taker membuat spend bundle final dan broadcast.
5. Jika coin maker sudah dipakai/cancelled, offer gagal.

Properti penting:

- Offer tidak berisi private key.
- Offer immutable: kalau kontennya diubah, invalid.
- Settlement atomic: kedua sisi trade terjadi dalam spend bundle yang sama.
- Offer lama berisiko buruk karena harga berubah, jadi bot wajib cek harga/validitas sebelum take.
- Public offer yang ingin dibatalkan secara kuat perlu cancellation on-chain.

## Komponen Yang Dibutuhkan

### 1. Telegram Interface

Command minimal:

- `/balance`
- `/price DBX_XCH`
- `/book DBX_XCH`
- `/buy DBX 100 max_price=... fee=...`
- `/sell DBX 100 price=... fee=... expires=...`
- `/offers`
- `/cancel <trade_id>`
- `/status <trade_id>`
- `/confirm <pending_action_id>`

Untuk personal use, semua action yang broadcast transaksi harus 2-step:

1. Bot kirim preview: pair, amount, effective price, fee, slippage, offer id, validitas.
2. User reply `/confirm ...`.

### 2. Market Data: Dexie

Dexie adalah aggregator utama untuk Chia offers. UI docs Dexie membutuhkan JavaScript, tapi endpoint publik bisa dipakai langsung.

Endpoint yang relevan:

- `GET https://api.dexie.space/v3/prices/pairs`
- `GET https://api.dexie.space/v3/prices/orderbook?ticker_id=DBX_XCH&depth=20`
- `GET https://api.dexie.space/v3/prices/historical_trades?ticker_id=DBX_XCH&limit=...`
- `GET https://api.dexie.space/v1/offers?...`
- `POST https://api.dexie.space/v1/offers` untuk publish offer, perlu diverifikasi lagi sebelum implementasi karena docs UI-nya JS-only.

Contoh hasil orderbook yang berhasil dicek:

```json
{
  "success": true,
  "orderbook": {
    "ticker_id": "DBX_XCH",
    "bids": [["0.00695081283868278448", "19.192"]],
    "asks": [["0.00697527314548591144", "52.17"]]
  }
}
```

Catatan: tidak semua simbol pendek diterima semua endpoint. Endpoint `orderbook` menerima `DBX_XCH`, tapi `tickers?ticker_id=DBX_XCH,HORSE_XCH` mengembalikan `Unknown ticker_id` saat dites. Implementasi harus punya resolver pair: ambil `pairs`, map symbol/asset id, lalu fallback ke ticker id canonical jika perlu.

### 3. Execution: Chia Wallet RPC

Eksekusi aman dilakukan lewat wallet RPC lokal Chia, biasanya HTTPS di `localhost:9256` dengan cert/key wallet:

- `/create_offer_for_ids`: membuat offer.
- `/take_offer`: menerima offer.
- `/check_offer_validity`: cek offer masih valid.
- `/get_offer_summary`: baca offered/requested/fees/valid time.
- `/get_offer`: ambil detail offer.
- `/get_all_offers`: list offer di wallet.
- `/cancel_offer`: cancel offer.

Untuk CLI, command terkait:

- `chia wallet make_offer`
- `chia wallet take_offer`
- `chia wallet cancel_offer`
- `chia wallet get_offers`

RPC lebih cocok untuk bot daripada parsing CLI output.

### 4. Explorer/Monitoring: Spacescan

Spacescan berguna untuk:

- Link explorer address/coin/token/trade.
- Convert address ke puzzle hash.
- Token metadata.
- Price/netspace/stats dasar.

Endpoint contoh:

- `GET https://api.spacescan.io/tools/convert_from_address/{address}`
- `GET https://api.spacescan.io/token/info/{token_id}`
- `GET https://api.spacescan.io/stats/price?cur=USD`

Spacescan bukan jalur utama eksekusi trade. Pakai sebagai observability dan UX.

### 5. Optional: Splash Network

Splash adalah jaringan P2P untuk sharing offers. Ini menarik kalau ingin bot tidak bergantung penuh ke Dexie:

- menerima offer dari network via `--offer-hook http://yourApi/v1/offers`
- submit offer via local HTTP API
- peer discovery via libp2p/DHT

Untuk MVP personal, Dexie dulu cukup. Splash bisa fase kedua.

## Flow Buy

Tujuan: user membeli CAT/token memakai XCH atau asset lain.

1. User: `/buy DBX 100 max_price=0.007 fee=10000000`
2. Bot resolve pair ke asset id/ticker id.
3. Bot ambil orderbook Dexie.
4. Bot pilih offer terbaik yang memenuhi:
   - amount cukup
   - price <= max_price
   - offer masih aktif
   - fee wajar
   - slippage/total cost sesuai limit
5. Bot download offer string/detail dari Dexie.
6. Bot panggil wallet RPC:
   - `get_offer_summary`
   - `check_offer_validity`
7. Bot kirim preview ke Telegram.
8. User confirm.
9. Bot panggil `take_offer` dengan fee.
10. Bot monitor trade status sampai `CONFIRMED` atau gagal.

Pseudo-flow:

```text
Telegram -> Bot -> Dexie orderbook/offers
             -> Wallet RPC get_offer_summary/check_offer_validity
Telegram <- Preview
Telegram -> /confirm
Bot -> Wallet RPC take_offer
Bot -> Wallet RPC get_offer/status loop
Telegram <- Confirmed/Failed
```

## Flow Sell

Tujuan: user menjual CAT/token pada price tertentu.

1. User: `/sell DBX 100 price=0.0075 expires=2h fee=10000000`
2. Bot cek wallet balance dan wallet id/CAT asset id.
3. Bot hitung requested XCH = amount * price.
4. Bot panggil `create_offer_for_ids`.
5. Bot validasi summary offer sendiri.
6. Bot preview ke Telegram.
7. User confirm publish.
8. Bot publish offer ke Dexie atau Splash.
9. Bot monitor status:
   - `PENDING_ACCEPT`
   - `PENDING_CONFIRM`
   - `CONFIRMED`
   - `CANCELLED`
   - `FAILED`

Untuk limit order, gunakan expiry (`valid-at`/`expires-at` di CLI atau `valid_times` via RPC jika tersedia di versi wallet). Tanpa expiry, offer publik bisa diambil nanti saat harga sudah tidak masuk akal.

## Risiko Teknis

### Wallet Sync

Wallet harus synced. Kalau wallet belum synced, balance/coin selection/validity bisa salah atau lambat. Bot harus cek status wallet/full node sebelum mengizinkan trade.

### Coin Locking

Saat membuat offer, wallet akan reserve coin. Banyak offer bisa membuat spendable balance terlihat turun. Bot perlu command `/offers` dan `/cancel`.

### Offer Race

Offer publik bisa sudah diambil orang lain. Bot harus selalu `check_offer_validity` tepat sebelum `take_offer`. Tetap ada race di antara validasi dan broadcast.

### Slippage dan Stale Price

Dexie orderbook adalah snapshot. Wajib limit price, max spend, dan expiry. Jangan eksekusi market tanpa guardrail.

### Fee

Fee Chia dalam mojo. Bot perlu default fee config dan override manual. Pada kondisi mempool ramai, low fee bisa membuat pending lama.

### Asset ID Confusion

Symbol bisa ambigu. Internal bot harus menyimpan asset id/Tail hash, bukan hanya ticker symbol. Telegram boleh menerima symbol, tapi sebelum trade harus preview asset id.

### Security

Bot Telegram adalah remote control wallet. Minimum security:

- allowlist Telegram user id
- jangan expose webhook publik tanpa auth
- gunakan polling atau webhook dengan secret path
- simpan config di env file lokal
- wallet RPC hanya localhost/VPN
- jangan log full offer sensitif plus metadata wallet secara sembarang
- semua transaksi butuh confirmation step
- optional daily max spend

## Rekomendasi Stack

Pilihan pragmatis:

- **Python**: cocok karena Chia official stack Python, mudah pakai RPC/CLI, library Telegram matang.
- **Node/TypeScript**: cocok kalau ingin struktur bot modern, job queue, typed services.

Untuk personal bot, saya rekomendasikan **TypeScript** kalau nanti mau kita bangun di repo ini:

- `grammy` atau `telegraf` untuk Telegram
- `zod` untuk command validation
- `undici/fetch` untuk Dexie/Spacescan
- local HTTPS client dengan cert/key untuk Chia wallet RPC
- SQLite untuk pending confirmations, trades, asset cache

Struktur:

```text
src/
  bot/
    commands.ts
    confirmations.ts
  chia/
    walletRpc.ts
    offerService.ts
  dexie/
    marketData.ts
    offers.ts
  spacescan/
    explorer.ts
  trading/
    priceMath.ts
    buyFlow.ts
    sellFlow.ts
    riskChecks.ts
  storage/
    db.ts
```

## MVP Scope

Fase 1:

- Telegram auth by user id.
- `/price`, `/book`.
- wallet RPC health check.
- `/balance`.
- read-only offer summary.

Fase 2:

- `/buy` dengan take existing offer.
- confirmation flow.
- trade status monitor.

Fase 3:

- `/sell` create offer.
- publish ke Dexie.
- cancel offer.
- expiry support.

Fase 4:

- asset registry/cache.
- better routing/pair resolver.
- Splash integration.
- basic strategy automation jika dibutuhkan.

## Keputusan Arsitektur

Untuk bot personal, jangan mulai dari Tibet/yakSwap AMM. Tibet menarik sebagai eksperimen AMM Chia, tapi ada kompleksitas singleton, one-spend-per-block, router, pair state, liquidity fee, dan offer aggregation. Untuk kebutuhan “buy/sell lewat Telegram”, Chia Offers + Dexie lebih matang dan langsung usable.

AMM baru relevan kalau targetnya:

- route swap langsung ke pair AMM,
- LP/liquidity management,
- arbitrage,
- custom market-making.

Untuk sekarang, bot offer taker/maker jauh lebih rendah risiko.

## Checklist Implementasi

- Install dan sync Chia wallet/full node.
- Pastikan wallet RPC aktif dan cert/key tersedia.
- Tentukan daftar asset id yang boleh diperdagangkan.
- Buat config:
  - Telegram bot token
  - allowed Telegram user ids
  - wallet RPC host/port/cert/key
  - default fee
  - max trade amount
  - allowed pairs
- Implement read-only market data.
- Implement wallet RPC wrapper.
- Implement dry-run summary dan validity checks.
- Implement confirmation flow.
- Implement take offer.
- Implement create/publish/cancel offer.

## Sources

- Chialisp Offers: https://chialisp.com/offers/
- Chia Offer RPC: https://docs.chia.net/reference-client/rpc-reference/offer-rpc/
- Chia Offer CLI: https://docs.chia.net/reference-client/cli-reference/offer-cli/
- Chia WalletConnect Offer Commands: https://docs.chia.net/reference-client/walletconnect/offer-wc/
- Dexie docs/API pages: https://dexie.space/docs, https://dexie.space/api, https://dexie.space/api/prices
- Dexie price API tested endpoints: https://api.dexie.space/v3/prices/pairs, https://api.dexie.space/v3/prices/orderbook
- Spacescan docs: https://docs.spacescan.io/docs/intro/
- Spacescan API examples: https://docs.spacescan.io/api/tools/convert_from_address/, https://docs.spacescan.io/api/stats/
- Splash network: https://github.com/dexie-space/splash
- Tibet/yakSwap: https://github.com/Yakuhito/tibet
