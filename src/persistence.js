/**
 * Persistence Module - Saves positions and trade history to disk
 * 
 * SECURITY: This module stores ONLY trade data (prices, amounts, timestamps, tx signatures).
 * It NEVER stores private keys, wallet secrets, or API tokens.
 * 
 * Built by Bella 💜
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, '..', 'data');
const POSITIONS_FILE = join(DATA_DIR, 'positions.json');
const TRADES_FILE = join(DATA_DIR, 'trades.json');
const COOLDOWNS_FILE = join(DATA_DIR, 'cooldowns.json');

function ensureDataDir() {
  if (!existsSync(DATA_DIR)) {
    mkdirSync(DATA_DIR, { recursive: true });
  }
}

function safeRead(filePath, fallback) {
  try {
    if (!existsSync(filePath)) return fallback;
    const raw = readFileSync(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch (err) {
    console.error(`⚠️ Persistence: Failed to read ${filePath}: ${err.message}`);
    return fallback;
  }
}

function safeWrite(filePath, data) {
  try {
    ensureDataDir();
    writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    console.error(`⚠️ Persistence: Failed to write ${filePath}: ${err.message}`);
  }
}

/**
 * Load positions from disk
 * @returns {Map<string, {entryPrice: number, amount: number, timestamp: number, symbol?: string}>}
 */
export function loadPositions() {
  const data = safeRead(POSITIONS_FILE, {});
  const map = new Map();
  for (const [address, pos] of Object.entries(data)) {
    map.set(address, pos);
  }
  if (map.size > 0) {
    console.log(`💾 Loaded ${map.size} position(s) from disk`);
  }
  return map;
}

/**
 * Save positions to disk
 * @param {Map<string, object>} positions
 */
export function savePositions(positions) {
  const obj = {};
  for (const [address, pos] of positions.entries()) {
    // Only store trade data — never secrets
    obj[address] = {
      entryPrice: pos.entryPrice,
      amount: pos.amount,
      timestamp: pos.timestamp,
      symbol: pos.symbol || undefined,
    };
  }
  safeWrite(POSITIONS_FILE, obj);
}

/**
 * Record a completed trade (buy or sell)
 * @param {object} trade
 */
export function recordTrade(trade) {
  const trades = safeRead(TRADES_FILE, []);
  trades.push({
    type: trade.type,           // 'buy' | 'sell'
    symbol: trade.symbol,
    address: trade.address,
    price: trade.price,
    amount: trade.amount,
    usdcValue: trade.usdcValue,
    reason: trade.reason,
    txSignature: trade.txSignature || null,
    slippageBps: trade.slippageBps || null,
    profit: trade.profit || null,
    timestamp: Date.now(),
  });
  safeWrite(TRADES_FILE, trades);
}

/**
 * Get all trade history
 * @returns {Array}
 */
export function getTradeHistory() {
  return safeRead(TRADES_FILE, []);
}

/**
 * Load re-buy cooldowns. Drops entries whose `until` timestamp has passed.
 * @returns {Map<string, {until: number, source: 'profit'|'stoploss'}>}
 */
export function loadCooldowns() {
  const data = safeRead(COOLDOWNS_FILE, {});
  const map = new Map();
  const now = Date.now();
  for (const [address, c] of Object.entries(data)) {
    if (c && typeof c.until === 'number' && c.until > now) {
      map.set(address, c);
    }
  }
  return map;
}

/**
 * @param {Map<string, object>} cooldowns
 */
export function saveCooldowns(cooldowns) {
  const obj = {};
  for (const [address, c] of cooldowns.entries()) obj[address] = c;
  safeWrite(COOLDOWNS_FILE, obj);
}
