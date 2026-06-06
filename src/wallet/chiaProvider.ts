import { ChiaWalletRpc } from "../chia/walletRpc.js";
import type { MakeOfferParams, WalletProvider, WalletStatus } from "./types.js";

export class ChiaWalletProvider implements WalletProvider {
  constructor(private readonly rpc = new ChiaWalletRpc()) {}

  isConfigured(): boolean {
    return this.rpc.isConfigured();
  }

  async getStatus(): Promise<WalletStatus> {
    const fingerprint = await this.rpc.getLoggedInFingerprint();
    const balance = await this.rpc.getBalance(1);
    const address = await this.rpc.getNextAddress(1, false);
    const wallets = await this.rpc.getWallets();
    return {
      fingerprint,
      receiveAddress: address,
      confirmedBalance: BigInt(balance.confirmed_wallet_balance),
      spendableBalance: BigInt(balance.spendable_balance),
      rawLines: wallets.map((wallet) => {
        const data = wallet.data ? ` ${wallet.data.slice(0, 12)}...` : "";
        return `#${wallet.id} type=${wallet.type} ${wallet.name}${data}`;
      })
    };
  }

  async makeOffer(params: MakeOfferParams): Promise<{ offer: string; walletOfferId?: string }> {
    const offerDict: Record<string, number> = {};
    const fee = Number(params.fee);

    for (const asset of params.offeredAssets) {
      if (asset.assetId === null) {
        offerDict["1"] = (offerDict["1"] ?? 0) - Number(asset.amount);
      } else {
        const walletId = await this.rpc.ensureCatWallet(asset.assetId);
        offerDict[String(walletId)] = (offerDict[String(walletId)] ?? 0) - Number(asset.amount);
      }
    }

    for (const asset of params.requestedAssets) {
      if (asset.assetId === null) {
        offerDict["1"] = (offerDict["1"] ?? 0) + Number(asset.amount);
      } else {
        const walletId = await this.rpc.ensureCatWallet(asset.assetId);
        offerDict[String(walletId)] = (offerDict[String(walletId)] ?? 0) + Number(asset.amount);
      }
    }

    const result = await this.rpc.createOfferForIds(offerDict, fee);
    return { offer: result.offer, walletOfferId: result.tradeId };
  }

  async cancelOffer(params: { tradeId: string; secure: boolean; fee: string }): Promise<void> {
    await this.rpc.cancelOffer(params.tradeId, params.secure, Number(params.fee));
  }
}
