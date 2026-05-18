/**
 * Notifier - Batched 6-hour Telegram reports instead of live spam
 */

import { config } from './config.js';
import { fmtPrice } from './format.js';

export class Notifier {
  constructor() {
    this.enabled = !!(config.telegram.botToken && config.telegram.chatId);
    if (!this.enabled) {
      console.log('⚠️ Telegram notifications disabled (no token/chatId)');
    }

    this.botLaunchMs = config.botLaunchDate ? new Date(config.botLaunchDate).getTime() : null;
    this.startingCapital = config.startingCapitalUsdc;

    // Batch events for periodic reports
    this.events = [];
    this.lastReport = Date.now();
    this.reportIntervalMs = 6 * 60 * 60 * 1000; // 6 hours
  }

  /**
   * Calculate APY based on current portfolio value.
   * Returns null if launch date or starting capital aren't configured.
   */
  calculateAPY(currentValue) {
    if (!this.botLaunchMs || this.startingCapital <= 0) return null;
    const hoursRunning = (Date.now() - this.botLaunchMs) / (1000 * 60 * 60);
    if (hoursRunning <= 0 || currentValue <= 0) return { apy: 0, roi: 0, hours: 0 };

    const roi = ((currentValue - this.startingCapital) / this.startingCapital) * 100;
    const annualizedReturn = Math.pow(currentValue / this.startingCapital, 8760 / hoursRunning) - 1;
    const apy = annualizedReturn * 100;

    return { apy, roi, hours: hoursRunning };
  }

  async _sendTelegram(message) {
    if (!this.enabled) return;

    try {
      const url = `https://api.telegram.org/bot${config.telegram.botToken}/sendMessage`;
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: config.telegram.chatId,
          text: message,
          parse_mode: 'HTML',
        }),
      });
    } catch (error) {
      console.error('Telegram send error:', error.message);
    }
  }

  // Queue an event for the next report
  _queueEvent(type, data) {
    this.events.push({ type, data, time: new Date().toISOString() });
    console.log(`📋 Queued ${type}: ${JSON.stringify(data)}`);
  }

  // Only sends immediately on bot startup
  async send(message) {
    console.log(`📢 ${message}`);
    await this._sendTelegram(message);
  }

  async buyAlert(token, price, amount, reason) {
    console.log(`🟢 BUY ${token} @ $${price.toFixed(2)} for $${amount.toFixed(2)} — ${reason}`);

    await this._sendTelegram(
      `🟢 <b>BOUGHT ${token}</b>\n` +
      `Price: $${price.toFixed(2)}\n` +
      `Amount: $${amount.toFixed(2)}\n` +
      `Reason: ${reason}`
    );

    this._queueEvent('BUY', { token, price, amount, reason });
  }

  async sellAlert(token, price, profit, reason) {
    const emoji = profit >= 0 ? '💰' : '🔴';
    console.log(`${emoji} SELL ${token} @ $${price.toFixed(2)}, P/L: $${profit.toFixed(2)} — ${reason}`);
    
    // Sells notify immediately (Beka wants to know!)
    await this._sendTelegram(
      `${emoji} <b>SOLD ${token}</b>\n` +
      `Price: $${price.toFixed(2)}\n` +
      `P/L: <b>$${profit.toFixed(2)}</b>\n` +
      `Reason: ${reason}`
    );
    
    this._queueEvent('SELL', { token, price, profit, reason });
  }

  async error(message) {
    console.error(`❌ ${message}`);
    await this._sendTelegram(`❌ <b>Error</b>\n${message}`);
    this._queueEvent('ERROR', { message });
  }

  async statusUpdate(positions, balances) {
    // This is used in the periodic report now
    console.log(`📊 Status: ${positions.length} positions, $${balances.usdc.toFixed(2)} USDC`);
  }

  /**
   * Check if it's time to send a report. Call this every cycle.
   */
  async checkAndSendReport(strategy, priceMonitor, jupiter) {
    const now = Date.now();
    if (now - this.lastReport < this.reportIntervalMs) return;

    this.lastReport = now;

    // Build report
    let msg = `📊 <b>6-Hour Report</b>\n`;
    msg += `${new Date().toLocaleString('en-US', { timeZone: 'Asia/Tbilisi', hour12: true })}\n\n`;

    // Balances & Portfolio Value
    let portfolioValue = 0;
    let usdcBalance = 0;
    try {
      const balances = await jupiter.getAllBalances();
      usdcBalance = balances.usdc;
      portfolioValue += usdcBalance;
      msg += `💰 <b>Wallet:</b> ${balances.sol.toFixed(4)} SOL | $${usdcBalance.toFixed(2)} USDC\n`;
    } catch (e) {
      msg += `💰 <b>Wallet:</b> (couldn't fetch balances)\n`;
    }

    // Calculate position values for APY
    const positions = strategy.getPositions();
    for (const pos of positions) {
      const token = config.watchlist.find(t => t.address === pos.address);
      if (token) {
        try {
          const priceData = await priceMonitor.getTokenWithPool(token.address);
          if (priceData && priceData.priceUsd && pos.amount > 0) {
            portfolioValue += pos.amount * priceData.priceUsd;
          } else if (pos.amount > 0) {
            // No price data available — estimate with entry price
            portfolioValue += pos.amount * pos.entryPrice;
          }
        } catch (e) {
          // Estimate with entry price if can't fetch
          if (pos.amount > 0) portfolioValue += pos.amount * pos.entryPrice;
        }
      }
    }

    // APY calculation (only when launch date + starting capital are configured)
    const stats = this.calculateAPY(portfolioValue);
    if (stats) {
      msg += `📈 <b>Portfolio:</b> ~$${portfolioValue.toFixed(2)} (${stats.roi >= 0 ? '+' : ''}${stats.roi.toFixed(1)}% ROI)\n`;
      msg += `🚀 <b>APY:</b> ${stats.apy >= 0 ? '+' : ''}${stats.apy.toFixed(0)}% (${stats.hours.toFixed(0)}h running)\n\n`;
    } else {
      msg += `📈 <b>Portfolio:</b> ~$${portfolioValue.toFixed(2)}\n\n`;
    }

    // Positions with current P&L (quantity, value, dollar P&L)
    if (positions.length > 0) {
      msg += `📊 <b>Positions (${positions.length}):</b>\n`;
      let totalCost = 0;
      let totalValue = 0;
      for (const pos of positions) {
        const token = config.watchlist.find(t => t.address === pos.address);
        const symbol = token?.symbol || pos.symbol || pos.address.slice(0, 8);
        const cost = pos.entryPrice * pos.amount;
        totalCost += cost;
        try {
          const priceData = await priceMonitor.getTokenWithPool(pos.address);
          if (priceData) {
            const value = priceData.priceUsd * pos.amount;
            const pnlUsd = value - cost;
            const pnlPct = ((priceData.priceUsd - pos.entryPrice) / pos.entryPrice) * 100;
            const arrow = pnlPct >= 0 ? '📈' : '📉';
            totalValue += value;
            msg += `${arrow} <b>${symbol}</b>: ${pos.amount.toFixed(4)} × $${fmtPrice(priceData.priceUsd)} = <b>$${value.toFixed(2)}</b>\n`;
            msg += `   ${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(2)}% (${pnlUsd >= 0 ? '+' : ''}$${pnlUsd.toFixed(2)}) from $${fmtPrice(pos.entryPrice)}\n`;
          } else {
            totalValue += cost; // fallback to cost basis when price unavailable
            msg += `• <b>${symbol}</b>: ${pos.amount.toFixed(4)} @ entry $${fmtPrice(pos.entryPrice)} = $${cost.toFixed(2)} <i>(no price)</i>\n`;
          }
        } catch (e) {
          totalValue += cost;
          msg += `• <b>${symbol}</b>: ${pos.amount.toFixed(4)} @ entry $${fmtPrice(pos.entryPrice)} = $${cost.toFixed(2)} <i>(no price)</i>\n`;
        }
      }
      const pnlTot = totalValue - totalCost;
      const pnlTotPct = totalCost > 0 ? (pnlTot / totalCost) * 100 : 0;
      msg += `<i>Total: cost $${totalCost.toFixed(2)} → value $${totalValue.toFixed(2)} (${pnlTot >= 0 ? '+' : ''}$${pnlTot.toFixed(2)}, ${pnlTotPct >= 0 ? '+' : ''}${pnlTotPct.toFixed(2)}%)</i>\n\n`;
    } else {
      msg += `📊 No open positions\n\n`;
    }

    // Events since last report
    if (this.events.length > 0) {
      msg += `📝 <b>Activity (${this.events.length} events):</b>\n`;
      
      const buys = this.events.filter(e => e.type === 'BUY');
      const sells = this.events.filter(e => e.type === 'SELL');
      const errors = this.events.filter(e => e.type === 'ERROR');

      for (const e of buys) {
        msg += `🟢 BUY ${e.data.token} @ $${e.data.price.toFixed(2)} ($${e.data.amount.toFixed(2)})\n`;
      }
      for (const e of sells) {
        const emoji = e.data.profit >= 0 ? '💰' : '🔴';
        msg += `${emoji} SELL ${e.data.token} @ $${e.data.price.toFixed(2)} (P/L: $${e.data.profit.toFixed(2)})\n`;
      }
      if (errors.length > 0) {
        msg += `⚠️ ${errors.length} errors (check logs)\n`;
      }

      // Clear events
      this.events = [];
    } else {
      msg += `📝 No trades this period\n`;
    }

    // Market overview
    msg += `\n🌍 <b>Market:</b>\n`;
    for (const token of config.watchlist.filter(t => t.enabled)) {
      try {
        const priceData = await priceMonitor.getTokenWithPool(token.address);
        if (priceData) {
          const change = priceData.priceChange24h;
          const arrow = change >= 0 ? '📈' : '📉';
          msg += `${arrow} ${token.symbol}: $${priceData.priceUsd.toFixed(2)} (${change >= 0 ? '+' : ''}${change.toFixed(1)}%)\n`;
        }
      } catch (e) {
        // skip
      }
    }

    await this._sendTelegram(msg);
    console.log('📊 6-hour report sent!');
  }
}
