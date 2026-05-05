/**
 * Price Monitor — fetches token prices from Jupiter's token API.
 *
 * Uses Jupiter directly so the price the strategy sees matches the price the
 * swap aggregator will execute at — no surprises between read and trade.
 */

const JUPITER_TOKENS_API = 'https://lite-api.jup.ag/tokens/v2/search';

export class PriceMonitor {
  constructor() {
    this.priceHistory = new Map(); // token -> { prices: [], high24h, low24h, current }
  }

  _shape(token, address) {
    const stats24 = token.stats24h || {};
    return {
      address: address || token.id,
      symbol: token.symbol || 'UNKNOWN',
      name: token.name || '',
      priceUsd: parseFloat(token.usdPrice || 0),
      priceChange24h: parseFloat(stats24.priceChange ?? 0),
      high24h: parseFloat(token.usdPrice || 0),
      volume24h: parseFloat(stats24.buyVolume || 0) + parseFloat(stats24.sellVolume || 0),
      liquidity: parseFloat(token.liquidity || 0),
      fdvUsd: parseFloat(token.fdv || 0),
      marketCapUsd: parseFloat(token.mcap || 0),
      timestamp: Date.now(),
      source: 'jupiter',
    };
  }

  async getTokenPrice(tokenAddress) {
    try {
      const response = await fetch(
        `${JUPITER_TOKENS_API}?query=${tokenAddress}`,
        { headers: { 'Accept': 'application/json' } }
      );
      const data = await response.json();
      if (!Array.isArray(data) || data.length === 0) return null;
      const match = data.find((t) => t.id === tokenAddress) || data[0];
      const shaped = this._shape(match, tokenAddress);
      return shaped.priceUsd > 0 ? shaped : null;
    } catch (error) {
      console.error(`Error fetching Jupiter price for ${tokenAddress}:`, error.message);
      return null;
    }
  }

  // Same source as getTokenPrice — kept for callsite compatibility.
  async getTokenWithPool(tokenAddress) {
    return this.getTokenPrice(tokenAddress);
  }

  async getMultiplePrices(tokenAddresses) {
    const prices = await Promise.all(
      tokenAddresses.map((addr) => this.getTokenPrice(addr))
    );
    return prices.filter((p) => p !== null);
  }

  updateHistory(priceData) {
    const history = this.priceHistory.get(priceData.address) || {
      prices: [],
      high24h: priceData.priceUsd,
      low24h: priceData.priceUsd,
      entryPrice: null,
    };

    history.prices.push({
      price: priceData.priceUsd,
      timestamp: priceData.timestamp,
    });

    // Keep last 1000 data points
    if (history.prices.length > 1000) {
      history.prices = history.prices.slice(-1000);
    }

    // Update highs/lows (rolling 24h)
    const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
    const recentPrices = history.prices
      .filter(p => p.timestamp > oneDayAgo)
      .map(p => p.price);

    if (recentPrices.length > 0) {
      history.high24h = Math.max(...recentPrices);
      history.low24h = Math.min(...recentPrices);
    }

    history.current = priceData.priceUsd;
    this.priceHistory.set(priceData.address, history);

    return history;
  }

  getHistory(tokenAddress) {
    return this.priceHistory.get(tokenAddress);
  }

  /**
   * Wipe the rolling 24h window so the next dip is measured against a fresh
   * high formed *after* this call — used when a position closes, to avoid
   * re-entering against a stale pre-sell peak.
   */
  resetHistory(tokenAddress) {
    const history = this.priceHistory.get(tokenAddress);
    if (!history) return;
    const seed = history.current ?? history.high24h ?? 0;
    history.prices = [];
    history.high24h = seed;
    history.low24h = seed;
    history.entryPrice = null;
    this.priceHistory.set(tokenAddress, history);
  }

  setEntryPrice(tokenAddress, price) {
    const history = this.priceHistory.get(tokenAddress);
    if (history) {
      history.entryPrice = price;
      this.priceHistory.set(tokenAddress, history);
    }
  }
}
