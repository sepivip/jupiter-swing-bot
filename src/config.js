import 'dotenv/config';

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
  // Wallet
  walletPrivateKey: process.env.WALLET_PRIVATE_KEY,
  rpcUrl: process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com',

  // Telegram alerts
  telegram: {
    botToken: process.env.TELEGRAM_BOT_TOKEN,
    chatId: process.env.TELEGRAM_CHAT_ID,
  },

  // Trading params
  checkIntervalMs: parseInt(process.env.CHECK_INTERVAL_MS) || 90000,
  buyDipPercent: parseFloat(process.env.BUY_DIP_PERCENT) || 15,
  sellPumpPercent: parseFloat(process.env.SELL_PUMP_PERCENT) || 30,
  positionSizeUsdc: parseFloat(process.env.POSITION_SIZE_USDC) || 100,
  maxPositions: parseInt(process.env.MAX_POSITIONS) || 5,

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
