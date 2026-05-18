/**
 * Telegram Commands - Listens for /commands from the configured chat and
 * lets Beka poke at the bot from his phone.
 *
 * Uses long-polling getUpdates so no public webhook URL is required.
 * Only messages from `TELEGRAM_CHAT_ID` are honored; everything else is dropped.
 */

import { config } from './config.js';
import { getTradeHistory } from './persistence.js';
import { fmtPrice } from './format.js';

const POLL_TIMEOUT_SECONDS = 25;
const ERROR_BACKOFF_MS = 5000;

export class TelegramCommands {
  constructor({ bot, strategy, priceMonitor, jupiter, notifier }) {
    this.bot = bot;
    this.strategy = strategy;
    this.priceMonitor = priceMonitor;
    this.jupiter = jupiter;
    this.notifier = notifier;
    this.enabled = !!(config.telegram.botToken && config.telegram.chatId);
    this.offset = 0;
    this.running = false;
  }

  start() {
    if (!this.enabled) {
      console.log('⚠️ Telegram commands disabled (no token/chatId)');
      return;
    }
    this.running = true;
    console.log('🎙️ Telegram commands enabled — try /help in your chat');
    this._registerCommands(); // populates "/" autocomplete in the chat
    this._loop();
  }

  /**
   * Tell Telegram the list of commands so typing "/" shows an autocomplete
   * menu. Idempotent — called every startup so the menu stays in sync.
   */
  async _registerCommands() {
    const commands = [
      { command: 'help', description: 'List commands' },
      { command: 'status', description: 'Portfolio + positions + P&L' },
      { command: 'balance', description: 'Wallet SOL / USDC' },
      { command: 'positions', description: 'Open positions with live P&L' },
      { command: 'prices', description: 'Current watchlist prices' },
      { command: 'report', description: 'Force a 6h report now' },
      { command: 'trades', description: 'Last 10 trades' },
      { command: 'pause', description: 'Stop new buys & sells' },
      { command: 'resume', description: 'Resume trading' },
      { command: 'sell', description: 'Force-sell a position (e.g. /sell BONK)' },
    ];
    try {
      const url = `https://api.telegram.org/bot${config.telegram.botToken}/setMyCommands`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ commands }),
      });
      const data = await res.json();
      if (data && data.ok) {
        console.log('📋 Registered Telegram command autocomplete');
      } else {
        console.error('setMyCommands failed:', data && data.description);
      }
    } catch (err) {
      console.error('setMyCommands error:', err.message);
    }
  }

  stop() {
    this.running = false;
  }

  async _loop() {
    while (this.running) {
      try {
        const url =
          `https://api.telegram.org/bot${config.telegram.botToken}/getUpdates` +
          `?offset=${this.offset}&timeout=${POLL_TIMEOUT_SECONDS}`;
        const res = await fetch(url);
        const data = await res.json();
        if (data && data.ok && Array.isArray(data.result)) {
          for (const update of data.result) {
            this.offset = update.update_id + 1;
            await this._handle(update).catch((e) =>
              console.error('Command handler error:', e.message)
            );
          }
        }
      } catch (err) {
        console.error('Telegram poll error:', err.message);
        await new Promise((r) => setTimeout(r, ERROR_BACKOFF_MS));
      }
    }
  }

  async _handle(update) {
    const msg = update.message || update.edited_message;
    if (!msg || !msg.text) return;
    if (String(msg.chat.id) !== String(config.telegram.chatId)) return;

    const text = msg.text.trim();
    if (!text.startsWith('/')) return;

    const parts = text.split(/\s+/);
    const cmd = parts[0].toLowerCase().split('@')[0];
    const args = parts.slice(1);

    try {
      switch (cmd) {
        case '/start':
        case '/help':
          await this._reply(this._help());
          break;
        case '/status':
          await this._reply(await this._status());
          break;
        case '/balance':
          await this._reply(await this._balance());
          break;
        case '/positions':
          await this._reply(await this._positions());
          break;
        case '/prices':
          await this._reply(await this._prices());
          break;
        case '/trades':
          await this._reply(this._trades());
          break;
        case '/report':
          await this._reply('📊 Generating report...');
          this.notifier.lastReport = 0;
          await this.notifier.checkAndSendReport(
            this.strategy,
            this.priceMonitor,
            this.jupiter
          );
          break;
        case '/pause':
          this.bot.paused = true;
          await this._reply('⏸️ Trading paused. No new buys or sells until /resume.');
          break;
        case '/resume':
          this.bot.paused = false;
          await this._reply('▶️ Trading resumed.');
          break;
        case '/sell':
          await this._forceSell(args);
          break;
        default:
          await this._reply(`Unknown command: ${cmd}\nTry /help`);
      }
    } catch (err) {
      await this._reply(`❌ ${cmd} failed: ${err.message}`);
    }
  }

  async _reply(text) {
    const url = `https://api.telegram.org/bot${config.telegram.botToken}/sendMessage`;
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: config.telegram.chatId,
        text,
        parse_mode: 'HTML',
      }),
    });
  }

  _help() {
    return [
      '<b>🤖 Bot Commands</b>',
      '/status — portfolio + positions + P&L',
      '/balance — wallet SOL / USDC',
      '/positions — open positions with live P&L',
      '/prices — current watchlist prices',
      '/report — force a 6h report now',
      '/trades — last 10 trades',
      '/pause — stop new buys & sells',
      '/resume — resume trading',
      '/sell SYMBOL — force-sell a position',
      '/help — this message',
    ].join('\n');
  }

  async _balance() {
    const b = await this.jupiter.getAllBalances();
    let msg = `<b>💰 Wallet</b>\n`;
    msg += `<code>${this.jupiter.publicKey}</code>\n\n`;
    msg += `SOL: ${b.sol.toFixed(4)}\n`;
    msg += `USDC: $${b.usdc.toFixed(2)}\n`;

    // Skip USDC (shown above) and zero balances
    const tokens = (b.tokens || []).filter(
      (t) => t.mint !== config.tokens.USDC && t.balance > 0
    );
    if (tokens.length === 0) {
      msg += `\n<i>No other tokens held.</i>`;
      return msg;
    }

    // Resolve symbol + live price in parallel
    const enriched = await Promise.all(
      tokens.map(async (t) => {
        const wl = config.watchlist.find((w) => w.address === t.mint);
        const symbol = wl?.symbol || t.mint.slice(0, 8);
        let price = null;
        try {
          const pd = await this.priceMonitor.getTokenWithPool(t.mint);
          if (pd) price = pd.priceUsd;
        } catch {
          /* price optional */
        }
        return { symbol, balance: t.balance, price };
      })
    );

    msg += `\n<b>🪙 Tokens (${enriched.length}):</b>\n`;
    let totalUsd = 0;
    for (const t of enriched) {
      if (t.price != null) {
        const value = t.balance * t.price;
        totalUsd += value;
        msg += `${t.symbol}: ${t.balance.toFixed(4)} × $${fmtPrice(t.price)} = <b>$${value.toFixed(2)}</b>\n`;
      } else {
        msg += `${t.symbol}: ${t.balance.toFixed(4)} <i>(no price)</i>\n`;
      }
    }
    msg += `\n<i>Tokens total: $${totalUsd.toFixed(2)}</i>`;
    msg += `\n<i>Wallet total: $${(b.usdc + totalUsd).toFixed(2)} (USDC + tokens)</i>`;
    return msg;
  }

  async _status() {
    const positions = this.strategy.getPositions();
    const balances = await this.jupiter.getAllBalances();
    let portfolioValue = balances.usdc;

    let msg = `<b>📊 Status</b>`;
    if (this.bot.paused) msg += ` — ⏸️ <i>PAUSED</i>`;
    msg += `\n💰 ${balances.sol.toFixed(4)} SOL | $${balances.usdc.toFixed(2)} USDC\n`;
    msg += `📌 ${positions.length}/${config.maxPositions} positions\n\n`;

    if (positions.length > 0) {
      for (const pos of positions) {
        const token = config.watchlist.find((t) => t.address === pos.address);
        const symbol = token?.symbol || pos.symbol || pos.address.slice(0, 8);
        try {
          const priceData = await this.priceMonitor.getTokenWithPool(pos.address);
          if (priceData) {
            portfolioValue += pos.amount * priceData.priceUsd;
            const pnlPct =
              ((priceData.priceUsd - pos.entryPrice) / pos.entryPrice) * 100;
            const arrow = pnlPct >= 0 ? '📈' : '📉';
            msg += `${arrow} ${symbol}: $${priceData.priceUsd.toFixed(4)} (${
              pnlPct >= 0 ? '+' : ''
            }${pnlPct.toFixed(1)}%)\n`;
          } else {
            portfolioValue += pos.amount * pos.entryPrice;
            msg += `• ${symbol} — entry: $${pos.entryPrice.toFixed(4)}\n`;
          }
        } catch (e) {
          portfolioValue += pos.amount * pos.entryPrice;
          msg += `• ${symbol} — entry: $${pos.entryPrice.toFixed(4)}\n`;
        }
      }
      msg += `\n`;
    }

    const stats = this.notifier.calculateAPY(portfolioValue);
    msg += `📈 Portfolio: ~$${portfolioValue.toFixed(2)}`;
    if (stats) {
      msg += ` (${stats.roi >= 0 ? '+' : ''}${stats.roi.toFixed(1)}% ROI)\n`;
      msg += `🚀 APY: ${stats.apy >= 0 ? '+' : ''}${stats.apy.toFixed(0)}% (${stats.hours.toFixed(0)}h)`;
    }
    return msg;
  }

  async _positions() {
    const positions = this.strategy.getPositions();
    if (positions.length === 0) return '📊 No open positions.';

    // Fetch all live prices in parallel
    const enriched = await Promise.all(
      positions.map(async (pos) => {
        try {
          const priceData = await this.priceMonitor.getTokenWithPool(pos.address);
          return { pos, priceData };
        } catch {
          return { pos, priceData: null };
        }
      })
    );

    // Portfolio totals
    let totalCost = 0;
    let totalValue = 0;
    for (const { pos, priceData } of enriched) {
      const cost = pos.entryPrice * pos.amount;
      totalCost += cost;
      totalValue += priceData ? priceData.priceUsd * pos.amount : cost;
    }
    const totalPnl = totalValue - totalCost;
    const totalPnlPct = totalCost > 0 ? (totalPnl / totalCost) * 100 : 0;
    const totalArrow = totalPnl >= 0 ? '📈' : '📉';

    let msg = `📊 <b>Open Positions (${positions.length})</b>\n`;
    msg += `Cost <b>$${totalCost.toFixed(2)}</b> → Value <b>$${totalValue.toFixed(2)}</b>\n`;
    msg += `${totalArrow} P&L: <b>${totalPnl >= 0 ? '+' : ''}$${totalPnl.toFixed(2)} (${totalPnlPct >= 0 ? '+' : ''}${totalPnlPct.toFixed(2)}%)</b>\n`;
    msg += `━━━━━━━━━━━━━━━━━━━━\n\n`;

    for (const { pos, priceData } of enriched) {
      msg += this._renderPosition(pos, priceData) + '\n\n';
    }
    return msg.trim();
  }

  _renderPosition(pos, priceData) {
    const token = config.watchlist.find((t) => t.address === pos.address);
    const symbol = token?.symbol || pos.symbol || pos.address.slice(0, 8);

    const ageH = (Date.now() - pos.timestamp) / 3600000;
    const ageStr = ageH < 24 ? `${ageH.toFixed(1)}h` : `${(ageH / 24).toFixed(1)}d`;

    const cost = pos.entryPrice * pos.amount;
    const tpPrice = pos.entryPrice * (1 + config.sellPumpPercent / 100);
    const slPrice = pos.entryPrice * (1 - config.stopLossPercent / 100);

    const lines = [];

    if (priceData) {
      const now = priceData.priceUsd;
      const value = now * pos.amount;
      const pnl = value - cost;
      const pnlPct = ((now - pos.entryPrice) / pos.entryPrice) * 100;
      const arrow = pnlPct >= 0 ? '📈' : '📉';
      const tpAway = ((tpPrice - now) / now) * 100;
      const slAway = ((now - slPrice) / now) * 100;

      // Visual bar showing where price sits between SL and TP
      const range = tpPrice - slPrice;
      const pct = range > 0 ? Math.max(0, Math.min(1, (now - slPrice) / range)) : 0.5;
      const cells = 14;
      const filled = Math.round(pct * cells);
      const bar =
        '─'.repeat(filled) + '●' + '─'.repeat(Math.max(0, cells - filled));

      lines.push(
        `${arrow} <b>${symbol}</b>  <b>${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(2)}%</b> (${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)})`
      );
      lines.push(`Entry $${fmtPrice(pos.entryPrice)} → Now <b>$${fmtPrice(now)}</b>`);
      lines.push(`Cost $${cost.toFixed(2)} → Value <b>$${value.toFixed(2)}</b>`);
      lines.push(`<code>🛑${bar}🎯</code>`);
      lines.push(
        `SL $${fmtPrice(slPrice)} <i>(${slAway.toFixed(1)}% away)</i>`
      );
      lines.push(
        `TP $${fmtPrice(tpPrice)} <i>(${tpAway.toFixed(1)}% away)</i>`
      );
      lines.push(`Size ${pos.amount.toFixed(4)} • Age ${ageStr}`);
    } else {
      lines.push(`• <b>${symbol}</b>  <i>(no live price)</i>`);
      lines.push(`Entry $${fmtPrice(pos.entryPrice)} × ${pos.amount.toFixed(4)}`);
      lines.push(`Cost $${cost.toFixed(2)}`);
      lines.push(`SL $${fmtPrice(slPrice)} • TP $${fmtPrice(tpPrice)}`);
      lines.push(`Age ${ageStr}`);
    }

    return lines.join('\n');
  }

  async _prices() {
    const enabled = config.watchlist.filter((t) => t.enabled);
    if (enabled.length === 0) return 'Watchlist is empty.';

    let msg = `<b>🌍 Watchlist Prices</b>\n\n`;
    for (const token of enabled) {
      try {
        const priceData = await this.priceMonitor.getTokenWithPool(token.address);
        if (priceData) {
          const change = priceData.priceChange24h;
          const arrow = change >= 0 ? '📈' : '📉';
          msg += `${arrow} ${token.symbol}: $${priceData.priceUsd.toFixed(4)} (${
            change >= 0 ? '+' : ''
          }${change.toFixed(1)}% 24h)\n`;
        } else {
          msg += `• ${token.symbol}: no data\n`;
        }
      } catch (e) {
        msg += `• ${token.symbol}: error\n`;
      }
    }
    return msg;
  }

  _trades() {
    const all = getTradeHistory();
    if (all.length === 0) return 'No trades recorded yet.';
    const last = all.slice(-10).reverse();
    let msg = `<b>📝 Last ${last.length} trade(s)</b>\n\n`;
    for (const t of last) {
      const when = new Date(t.timestamp).toLocaleString('en-US', {
        timeZone: 'Asia/Tbilisi',
        hour12: false,
      });
      const emoji = t.type === 'buy' ? '🟢' : t.profit >= 0 ? '💰' : '🔴';
      const price = t.price != null ? `$${Number(t.price).toFixed(4)}` : '?';
      const value = t.usdcValue != null ? `$${Number(t.usdcValue).toFixed(2)}` : '?';
      msg += `${emoji} ${t.type.toUpperCase()} ${t.symbol || '?'} @ ${price} (${value})`;
      if (t.type === 'sell' && t.profit != null) {
        msg += ` P/L: $${Number(t.profit).toFixed(2)}`;
      }
      msg += `\n   <i>${when}</i>\n`;
    }
    return msg.trim();
  }

  async _forceSell(args) {
    if (args.length === 0) {
      await this._reply('Usage: /sell SYMBOL  (e.g. /sell BONK)');
      return;
    }
    const want = args[0].toUpperCase();
    const positions = this.strategy.getPositions();
    const match = positions.find((p) => {
      const token = config.watchlist.find((t) => t.address === p.address);
      const sym = (token?.symbol || p.symbol || '').toUpperCase();
      return sym === want;
    });
    if (!match) {
      await this._reply(`No open position matching "${want}".`);
      return;
    }
    const token =
      config.watchlist.find((t) => t.address === match.address) || {
        symbol: match.symbol || want,
        address: match.address,
      };

    await this._reply(`🔴 Force-selling ${token.symbol}...`);
    try {
      const priceData = await this.priceMonitor.getTokenWithPool(token.address);
      const signal = {
        signal: true,
        reason: 'manual /sell from Telegram',
        isStopLoss: false,
      };
      await this.bot.executeSell(
        token,
        priceData || { priceUsd: match.entryPrice, address: token.address },
        signal
      );
    } catch (err) {
      await this._reply(`❌ Force-sell failed: ${err.message}`);
    }
  }
}
