import 'dotenv/config';
import bs58 from 'bs58';
import { Keypair } from '@solana/web3.js';

function resolvePrivateKey() {
  const raw = process.env.WALLET_PRIVATE_KEY;
  if (!raw || !raw.trim() || raw === 'your_private_key_here') {
    return { base58: null, pubkey: null };
  }
  const trimmed = raw.trim();
  const secret = trimmed.startsWith('[')
    ? Uint8Array.from(JSON.parse(trimmed))
    : bs58.decode(trimmed);

  const derived = Keypair.fromSecretKey(secret).publicKey.toBase58();
  const declared = (process.env.WALLET_PUBLIC_KEY || '').trim();
  if (declared && declared !== derived) {
    console.warn(`⚠️ WALLET_PUBLIC_KEY (${declared}) does not match key derived from WALLET_PRIVATE_KEY (${derived})`);
  }
  return { base58: bs58.encode(secret), pubkey: derived };
}

const { base58: resolvedPrivateKey, pubkey: resolvedPublicKey } = resolvePrivateKey();

function parseWatchlist() {
  const raw = process.env.WATCHLIST;
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error('WATCHLIST must be a JSON array');
    }
    return parsed;
  } catch (err) {
    console.error(`⚠️ Failed to parse WATCHLIST env var: ${err.message}`);
    return [];
  }
}

export const config = {
  // Wallet — accepts base58 string, JSON array, or WALLET_KEYPAIR_PATH (resolved in resolvePrivateKey)
  walletPrivateKey: resolvedPrivateKey,
  walletPublicKey: resolvedPublicKey,
  rpcUrl: process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com',
  rpcUrlFallback: (process.env.SOLANA_RPC_URL_FALLBACK || '').trim() || null,

  // Telegram alerts
  telegram: {
    botToken: process.env.TELEGRAM_BOT_TOKEN,
    chatId: process.env.TELEGRAM_CHAT_ID,
  },

  // Trading params
  checkIntervalMs: parseInt(process.env.CHECK_INTERVAL_MS) || 90000,
  buyDipPercent: parseFloat(process.env.BUY_DIP_PERCENT) || 15,
  sellPumpPercent: parseFloat(process.env.SELL_PUMP_PERCENT) || 30,
  // Magnitude of acceptable loss before forced exit (positive number, %)
  stopLossPercent: parseFloat(process.env.STOP_LOSS_PERCENT) || 30,
  // Re-buy cooldown after a sell. Asymmetric: profit exits short, stop-loss exits long.
  rebuyCooldownProfitHours: parseFloat(process.env.REBUY_COOLDOWN_PROFIT_HOURS) || 2,
  rebuyCooldownStoplossHours: parseFloat(process.env.REBUY_COOLDOWN_STOPLOSS_HOURS) || 24,
  positionSizeUsdc: parseFloat(process.env.POSITION_SIZE_USDC) || 100,
  maxPositions: parseInt(process.env.MAX_POSITIONS) || 5,
  // Hard cap on TOTAL USDC deployed across all open positions (cost basis).
  // 0 = unlimited. With $100 wallet and this set to 100, the bot can never
  // risk more than $100 across all positions combined.
  maxDeployedUsdc: parseFloat(process.env.MAX_DEPLOYED_USDC) || 0,

  // Optional: ROI/APY tracking in 6-hour reports
  // Leave both blank to skip ROI/APY (portfolio value still shown)
  botLaunchDate: process.env.BOT_LAUNCH_DATE || null,
  startingCapitalUsdc: parseFloat(process.env.STARTING_CAPITAL_USDC) || 0,

  // Token addresses
  tokens: {
    USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    SOL: 'So11111111111111111111111111111111111111112',
  },

  // Watchlist — defined via WATCHLIST env var (JSON array of {symbol, address, enabled})
  watchlist: parseWatchlist(),

  // Jupiter API (lite = free, no auth, no platform fee)
  jupiterApiUrl: 'https://lite-api.jup.ag/swap/v1',

  // Slippage tolerance (1.5% default, up to 2.5% on retry)
  slippageBps: 150,
  maxSlippageBps: 250,
  swapMaxRetries: 3,
};
