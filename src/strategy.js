/**
 * Strategy Engine - Decides when to buy/sell
 */

import { config } from './config.js';
import { loadPositions, savePositions, recordTrade, loadCooldowns, saveCooldowns } from './persistence.js';

export class Strategy {
  constructor() {
    // Load positions from disk (survives restarts!)
    this.positions = loadPositions();
    // Re-buy cooldowns by token address — survive restarts so a crash doesn't bypass the safety
    this.cooldowns = loadCooldowns();
  }

  /**
   * Check if we should buy (price dipped enough from recent high)
   */
  shouldBuy(priceData, history) {
    if (!history || !history.high24h) return { signal: false };

    // Already have a position?
    if (this.positions.has(priceData.address)) {
      return { signal: false, reason: 'Already holding position' };
    }

    // Max positions reached?
    if (this.positions.size >= config.maxPositions) {
      return { signal: false, reason: 'Max positions reached' };
    }

    // Re-buy cooldown still active?
    const cd = this.cooldowns.get(priceData.address);
    if (cd && cd.until > Date.now()) {
      const minsLeft = Math.ceil((cd.until - Date.now()) / 60000);
      return { signal: false, reason: `Cooldown ${minsLeft}m remaining (${cd.source})` };
    }

    // Method 1: Calculate dip from our observed 24h high
    const observedDip = ((history.high24h - priceData.priceUsd) / history.high24h) * 100;

    // Method 2: Use API's 24h change directly (more reliable when bot hasn't run long)
    const apiDip = priceData.priceChange24h < 0 ? Math.abs(priceData.priceChange24h) : 0;

    // Use the LARGER dip — whichever source shows a bigger drop
    const dipPercent = Math.max(observedDip, apiDip);
    const dipSource = apiDip > observedDip ? 'API 24h change' : 'observed high';

    if (dipPercent >= config.buyDipPercent) {
      return {
        signal: true,
        reason: `Dip detected: -${dipPercent.toFixed(2)}% (${dipSource})`,
        dipPercent,
        high24h: history.high24h,
        currentPrice: priceData.priceUsd,
      };
    }

    return { signal: false, reason: `Dip only ${dipPercent.toFixed(2)}%, need ${config.buyDipPercent}%` };
  }

  /**
   * Check if we should sell (price pumped enough from entry)
   */
  shouldSell(priceData) {
    const position = this.positions.get(priceData.address);
    if (!position) {
      return { signal: false, reason: 'No position to sell' };
    }

    // Calculate gain from entry
    const gainPercent = ((priceData.priceUsd - position.entryPrice) / position.entryPrice) * 100;

    if (gainPercent >= config.sellPumpPercent) {
      return {
        signal: true,
        reason: `Pump detected: +${gainPercent.toFixed(2)}% from entry`,
        gainPercent,
        entryPrice: position.entryPrice,
        currentPrice: priceData.priceUsd,
        profit: (priceData.priceUsd - position.entryPrice) * position.amount,
      };
    }

    // Stop loss — magnitude in config (positive %), compare against negative gain
    const stopLossThreshold = -Math.abs(config.stopLossPercent);
    if (gainPercent <= stopLossThreshold) {
      return {
        signal: true,
        reason: `Stop loss triggered: ${gainPercent.toFixed(2)}%`,
        gainPercent,
        entryPrice: position.entryPrice,
        currentPrice: priceData.priceUsd,
        isStopLoss: true,
      };
    }

    return { 
      signal: false, 
      reason: `Gain ${gainPercent.toFixed(2)}%, need ${config.sellPumpPercent}%`,
      gainPercent,
    };
  }

  /**
   * Record a new position (persisted to disk)
   */
  openPosition(tokenAddress, entryPrice, amount, symbol = null) {
    this.positions.set(tokenAddress, {
      entryPrice,
      amount,
      timestamp: Date.now(),
      symbol,
    });
    savePositions(this.positions);
    recordTrade({
      type: 'buy',
      symbol,
      address: tokenAddress,
      price: entryPrice,
      amount,
      usdcValue: entryPrice * amount,
      reason: 'dip buy',
    });
    console.log(`📈 Opened position: ${symbol || tokenAddress} @ $${entryPrice}, amount: ${amount} (saved to disk)`);
  }

  /**
   * Close a position (persisted to disk). Sets a re-buy cooldown — short for
   * profit exits, long for stop-loss exits.
   */
  closePosition(tokenAddress, exitPrice = null, symbol = null, opts = {}) {
    const position = this.positions.get(tokenAddress);
    this.positions.delete(tokenAddress);
    savePositions(this.positions);
    if (position) {
      const profit = exitPrice ? (exitPrice - position.entryPrice) * position.amount : null;
      recordTrade({
        type: 'sell',
        symbol: symbol || position.symbol,
        address: tokenAddress,
        price: exitPrice,
        amount: position.amount,
        usdcValue: exitPrice ? exitPrice * position.amount : null,
        reason: 'position close',
        profit,
      });
    }

    const isStopLoss = opts.isStopLoss === true;
    const hours = isStopLoss ? config.rebuyCooldownStoplossHours : config.rebuyCooldownProfitHours;
    if (hours > 0) {
      this.cooldowns.set(tokenAddress, {
        until: Date.now() + hours * 60 * 60 * 1000,
        source: isStopLoss ? 'stoploss' : 'profit',
      });
      saveCooldowns(this.cooldowns);
      console.log(`⏳ Re-buy cooldown set: ${symbol || tokenAddress} for ${hours}h (${isStopLoss ? 'stoploss' : 'profit'})`);
    }

    console.log(`📉 Closed position: ${symbol || tokenAddress} (saved to disk)`);
    return position;
  }

  /**
   * Get all open positions
   */
  getPositions() {
    return Array.from(this.positions.entries()).map(([address, pos]) => ({
      address,
      ...pos,
    }));
  }

  /**
   * Analyze a token and return trading signals
   */
  analyze(priceData, history) {
    const buySignal = this.shouldBuy(priceData, history);
    const sellSignal = this.shouldSell(priceData);

    return {
      token: priceData.symbol,
      address: priceData.address,
      price: priceData.priceUsd,
      buy: buySignal,
      sell: sellSignal,
      hasPosition: this.positions.has(priceData.address),
    };
  }
}
