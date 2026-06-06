export type WalletStatus = {
  fingerprint?: number | null;
  receiveAddress?: string;
  confirmedBalance?: bigint;
  spendableBalance: bigint;
  assets?: WalletAsset[];
  rawLines?: string[];
};

export type WalletAsset = {
  assetId: string | null;
  name: string;
  ticker: string;
  balance: string;
  spendableBalance: string;
};

export type MakeOfferAsset = {
  assetId: string | null;
  hiddenPuzzleHash?: string | null;
  amount: string;
};

export type MakeOfferParams = {
  offeredAssets: MakeOfferAsset[];
  requestedAssets: MakeOfferAsset[];
  fee: string;
};

export type MadeOffer = {
  offer: string;
  walletOfferId?: string;
};

export interface WalletProvider {
  isConfigured(): boolean;
  getStatus(): Promise<WalletStatus>;
  getAssets?(): Promise<WalletAsset[]>;
  makeOffer(params: MakeOfferParams): Promise<MadeOffer>;
  cancelOffer?(params: { tradeId: string; secure: boolean; fee: string }): Promise<void>;
}
