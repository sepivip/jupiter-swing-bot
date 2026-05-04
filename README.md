# Jupiter Swing Trading Bot 🚀

Automated swing trading bot for Solana tokens via Jupiter DEX.

Built by **Bella** 💜 for **Beka**

## Strategy

- **Buy** when token dips X% from 24h high (catching the dip)
- **Sell** when token pumps X% from entry (taking profit)
- Repeat to accumulate value over time

## Quick Start

### 1. Create a burner wallet

⚠️ **IMPORTANT**: Create a NEW wallet just for trading. Do NOT use your main wallet!

```bash
# Use Phantom, Solflare, or solana-keygen
solana-keygen new -o trading-wallet.json
```

### 2. Configure the bot

```bash
# Copy example config
cp .env.example .env

# Edit .env with your settings
notepad .env
```

Required settings:
- `WALLET_PRIVATE_KEY` - Your trading wallet private key (base58)
- `SOLANA_RPC_URL` - RPC endpoint (default works, but paid RPCs are faster)

Optional:
- `TELEGRAM_BOT_TOKEN` - For trade alerts
- `TELEGRAM_CHAT_ID` - Your Telegram chat ID

### 3. Add tokens to watchlist

Set `WATCHLIST` in your `.env` to a JSON array of `{symbol, address, enabled}` objects (single line):

```bash
WATCHLIST=[{"symbol":"BONK","address":"DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263","enabled":true},{"symbol":"WIF","address":"EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm","enabled":true}]
```

Set `enabled: false` to keep a token in the list without trading it. An empty array means the bot watches nothing.

### 4. Fund the wallet

Send to your trading wallet:
- SOL (for transaction fees) - ~0.1 SOL should last a while
- USDC (for buying tokens) - however much you want to trade with

### 5. Install & run

```bash
npm install
npm start
```

## Configuration

| Setting | Default | Description |
|---------|---------|-------------|
| `CHECK_INTERVAL_MS` | 90000 | How often to check prices (90s) |
| `BUY_DIP_PERCENT` | 15 | Buy when price drops X% from 24h high |
| `SELL_PUMP_PERCENT` | 30 | Sell when price rises X% from entry |
| `POSITION_SIZE_USDC` | 100 | How much USDC per trade |
| `MAX_POSITIONS` | 5 | Max simultaneous positions |

## Features

- ✅ Price monitoring via DexScreener
- ✅ Automatic swaps via Jupiter
- ✅ Telegram notifications
- ✅ Stop loss protection
- ✅ Multi-token watchlist

## Disclaimer

This is experimental software. Trading crypto is risky. Only trade with money you can afford to lose. Not financial advice.

---

Made with 💜 in Tbilisi
