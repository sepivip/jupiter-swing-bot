/**
 * Jupiter Swing Trading Bot (PreStocks Edition)
 * Built by Bella 💜 for Beka
 */

import { config } from './config.js';
import { PriceMonitor } from './price-monitor.js';
import { JupiterClient } from './jupiter-client.js';
import { Strategy } from './strategy.js';
import { Notifier } from './notifier.js';
import { TelegramCommands } from './telegram-commands.js';

class SwingBot {
  constructor() {
    this.priceMonitor = new PriceMonitor();
    this.strategy = new Strategy();
    this.notifier = new Notifier();
    this.jupiter = null;
    this.commands = null;
    this.running = false;
    this.paused = false;
    this.cycleCount = 0;
    this.cachedBalances = null;
    this.lastBalanceCheck = 0;
  }

  async initialize() {
    console.log('🚀 Jupiter Swing Bot (PreStocks) starting...');
    console.log(`📊 Strategy: Buy at -${config.buyDipPercent}%, Sell at +${config.sellPumpPercent}%`);
    console.log(`💰 Position size: $${config.positionSizeUsdc} USDC`);
    console.log(`🎯 Max positions: ${config.maxPositions}`);
    console.log(`⏱️ Check interval: ${config.checkIntervalMs / 1000}s`);

    // Initialize wallet
    if (!config.walletPrivateKey || config.walletPrivateKey === 'your_private_key_here') {
      console.error('❌ No wallet private key configured! Set WALLET_PRIVATE_KEY in .env');
      process.exit(1);
    }

    this.jupiter = new JupiterClient(config.walletPrivateKey);
    console.log(`👛 Wallet: ${this.jupiter.publicKey}`);

    // Check balances (retry up to 3 times on rate limit)
    let balances = { sol: 0, usdc: 0, tokens: [] };
    for (let attempt = 1; attempt <= 3; attempt++) {
      balances = await this.jupiter.getAllBalances();
      if (balances.sol > 0 || balances.usdc > 0) break;
      console.log(`  ⏳ Balance check attempt ${attempt}/3 - retrying in ${attempt * 3}s...`);
      await this.sleep(attempt * 3000);
    }
    console.log(`💵 SOL: ${balances.sol.toFixed(4)} | USDC: ${balances.usdc.toFixed(2)}`);

    if (balances.usdc < config.positionSizeUsdc) {
      console.warn(`⚠️ Low USDC balance ($${balances.usdc.toFixed(2)}) - may be RPC rate limit. Bot will still attempt trades.`);
    }

    // Test Jupiter connectivity
    console.log('🔗 Testing Jupiter API...');
    const testQuote = await this.jupiter.getQuote(
      config.tokens.USDC,
      config.watchlist[0]?.address,
      1000000 // 1 USDC test
    );
    if (testQuote) {
      console.log('✅ Jupiter routing confirmed!');
    } else {
      console.warn('⚠️ Jupiter test quote failed - swaps may not work');
    }

    // Log restored positions
    const restored = this.strategy.getPositions();
    if (restored.length > 0) {
      console.log(`💾 Restored ${restored.length} position(s) from disk:`);
      for (const pos of restored) {
        console.log(`  📌 ${pos.symbol || pos.address} @ $${pos.entryPrice.toFixed(2)} (${new Date(pos.timestamp).toLocaleDateString()})`);
      }
    }

    await this.notifier.send(`🤖 Jupiter Swing Bot started!\nWallet: ${this.jupiter.publicKey.slice(0, 8)}...\n💵 $${balances.usdc.toFixed(2)} USDC ready\n💾 ${restored.length} position(s) restored\n\nSend /help for commands.`);

    // Start Telegram command listener (polling — no webhook needed)
    this.commands = new TelegramCommands({
      bot: this,
      strategy: this.strategy,
      priceMonitor: this.priceMonitor,
      jupiter: this.jupiter,
      notifier: this.notifier,
    });
    this.commands.start();
  }

  async getCachedBalances(forceRefresh = false) {
    const BALANCE_CACHE_MS = 5 * 60 * 1000; // 5 minutes
    const now = Date.now();
    if (!forceRefresh && this.cachedBalances && (now - this.lastBalanceCheck) < BALANCE_CACHE_MS) {
      return this.cachedBalances;
    }
    try {
      this.cachedBalances = await this.jupiter.getAllBalances();
      this.lastBalanceCheck = now;
    } catch (e) {
      console.error(`  ⚠️ Balance fetch failed: ${e.message}`);
      // Return stale cache if available
      if (this.cachedBalances) return this.cachedBalances;
      return { sol: 0, usdc: 0, tokens: [] };
    }
    return this.cachedBalances;
  }

  async runCycle() {
    const enabledTokens = config.watchlist.filter(t => t.enabled);
    
    if (enabledTokens.length === 0) {
      return;
    }

    this.cycleCount++;
    console.log(`\n⏰ ${new Date().toISOString()} - Cycle #${this.cycleCount} — Checking ${enabledTokens.length} tokens...`);

    for (let i = 0; i < enabledTokens.length; i++) {
      const token = enabledTokens[i];
      try {
        // Space out API calls (300ms between each token)
        if (i > 0) await this.sleep(300);

        // Get price (with pool data for 24h changes)
        const priceData = await this.priceMonitor.getTokenWithPool(token.address);
        if (!priceData) {
          console.log(`  ⚠️ ${token.symbol}: No price data`);
          continue;
        }

        // Update history
        const history = this.priceMonitor.updateHistory(priceData);

        // Analyze
        const analysis = this.strategy.analyze(priceData, history);
        
        console.log(`  ${token.symbol}: $${priceData.priceUsd.toFixed(2)} | ` +
          `24h: ${priceData.priceChange24h > 0 ? '+' : ''}${priceData.priceChange24h.toFixed(2)}%`);

        // Execute buy (skip when paused)
        if (analysis.buy.signal && !this.paused) {
          await this.executeBuy(token, priceData, analysis.buy);
        }

        // Execute sell (skip auto-sell when paused; /sell still works manually)
        if (analysis.sell.signal && !this.paused) {
          await this.executeSell(token, priceData, analysis.sell);
        }

      } catch (error) {
        console.error(`  ❌ ${token.symbol}: ${error.message}`);
      }
    }
  }

  async executeBuy(token, priceData, signal) {
    console.log(`\n🟢 BUY SIGNAL: ${token.symbol} - ${signal.reason}`);

    // Check USDC balance (use cache to avoid RPC spam, force refresh on buy signal)
    const balances = await this.getCachedBalances(true);
    const usdcBalance = balances.usdc;
    let usdcAmount = Math.min(config.positionSizeUsdc, usdcBalance);

    // Hard cap: total USDC deployed across open positions (cost basis)
    if (config.maxDeployedUsdc > 0) {
      const deployed = this.strategy.getPositions().reduce(
        (sum, p) => sum + p.entryPrice * p.amount,
        0
      );
      const headroom = config.maxDeployedUsdc - deployed;
      if (headroom <= 0) {
        console.log(`  ⚠️ Total cap reached: $${deployed.toFixed(2)} / $${config.maxDeployedUsdc} deployed — skipping buy`);
        return;
      }
      if (usdcAmount > headroom) {
        console.log(`  💰 Trimming to $${headroom.toFixed(2)} to stay under $${config.maxDeployedUsdc} total cap`);
        usdcAmount = headroom;
      }
    }

    if (usdcAmount < 1) {
      console.log(`  ⚠️ USDC too low: $${usdcBalance.toFixed(2)} (need at least $1)`);
      return;
    }
    if (usdcAmount < config.positionSizeUsdc) {
      console.log(`  💰 Using available USDC: $${usdcAmount.toFixed(2)} (target was $${config.positionSizeUsdc})`);
    }

    const amountIn = Math.floor(usdcAmount * 1e6); // USDC has 6 decimals

    // Execute swap with retry + escalating slippage
    const result = await this.jupiter.executeSwapWithRetry(
      config.tokens.USDC,
      token.address,
      amountIn
    );

    if (result.success) {
      const decimals = await this.jupiter.getDecimals(token.address);
      const tokensOut = result.quote ? parseFloat(result.quote.outAmount) / Math.pow(10, decimals) : 0;
      this.strategy.openPosition(token.address, priceData.priceUsd, tokensOut, token.symbol);
      await this.notifier.buyAlert(token.symbol, priceData.priceUsd, usdcAmount, signal.reason);
      console.log(`  ✅ Bought! (slippage: ${result.slippageUsed / 100}%) TX: ${result.explorerUrl}`);
    } else {
      console.log(`  ❌ Swap failed: ${result.error}`);
      await this.notifier.error(`Buy ${token.symbol} failed: ${result.error}`);
    }
  }

  async executeSell(token, priceData, signal) {
    console.log(`\n🔴 SELL SIGNAL: ${token.symbol} - ${signal.reason}`);

    // Get token account — do NOT close position if balance check fails
    const account = await this.jupiter.getTokenAccount(token.address);
    if (!account || account.uiAmount <= 0) {
      console.log('  ⚠️ No tokens found on-chain — skipping sell (may be RPC error)');
      // DO NOT close position here! Could be a false 0 from rate limiting.
      return;
    }

    // rawAmount is the raw on-chain integer (string) — use it directly so we
    // never mis-size the swap due to decimals assumptions.
    const amountIn = account.rawAmount;

    // Execute swap with retry + escalating slippage
    const result = await this.jupiter.executeSwapWithRetry(
      token.address,
      config.tokens.USDC,
      amountIn
    );

    if (result.success) {
      const usdcOut = result.quote ? parseFloat(result.quote.outAmount) / 1e6 : 0;
      const position = this.strategy.closePosition(
        token.address,
        priceData.priceUsd,
        token.symbol,
        { isStopLoss: !!signal.isStopLoss }
      );
      this.priceMonitor.resetHistory(token.address);
      const costBasis = position ? position.entryPrice * position.amount : config.positionSizeUsdc;
      const profit = usdcOut - costBasis;
      await this.notifier.sellAlert(token.symbol, priceData.priceUsd, profit, signal.reason);
      console.log(`  ✅ Sold! (slippage: ${result.slippageUsed / 100}%) P/L: $${profit.toFixed(2)} | TX: ${result.explorerUrl}`);
    } else {
      console.log(`  ❌ Swap failed: ${result.error}`);
      await this.notifier.error(`Sell ${token.symbol} failed: ${result.error}`);
    }
  }

  async start() {
    await this.initialize();
    this.running = true;

    console.log('\n🏃 Bot running! Press Ctrl+C to stop.\n');

    // Main loop
    while (this.running) {
      try {
        await this.runCycle();
      } catch (error) {
        console.error('Cycle error:', error.message);
        await this.notifier.error(error.message);
      }

      // Check if it's time for a 6-hour report
      try {
        await this.notifier.checkAndSendReport(this.strategy, this.priceMonitor, this.jupiter);
      } catch (error) {
        console.error('Report error:', error.message);
      }

      await this.sleep(config.checkIntervalMs);
    }
  }

  stop() {
    this.running = false;
    if (this.commands) this.commands.stop();
    console.log('\n🛑 Bot stopped.');
  }

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Start the bot
const bot = new SwingBot();

process.on('SIGINT', () => bot.stop());
process.on('SIGTERM', () => bot.stop());

bot.start().catch(console.error);
