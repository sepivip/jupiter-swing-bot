/**
 * Price Monitor - Fetches token prices from GeckoTerminal (indexes Meteora pools!)
 */

// GeckoTerminal API - free, no auth, indexes Meteora!
const GECKOTERMINAL_API = 'https://api.geckoterminal.com/api/v2';

export class PriceMonitor {
  constructor() {
    this.priceHistory = new Map(); // token -> { prices: [], high24h, low24h, current }
  }

  async getTokenPrice(tokenAddress) {
    try {
      const response = await fetch(
        `${GECKOTERMINAL_API}/networks/solana/tokens/${tokenAddress}`,
        { headers: { 'Accept': 'application/json' } }
      );
      
      const data = await response.json();
      
      if (!data.data || !data.data.attributes) {
        return null;
      }

      const token = data.data.attributes;
      
      return {
        address: tokenAddress,
        symbol: token.symbol || 'UNKNOWN',
        name: token.name || '',
        priceUsd: parseFloat(token.price_usd || 0),
        priceChange24h: 0, // GeckoTerminal single token endpoint doesn't have this
        high24h: parseFloat(token.price_usd || 0),
        volume24h: parseFloat(token.volume_usd?.h24 || 0),
        liquidity: parseFloat(token.total_reserve_in_usd || 0),
        fdvUsd: parseFloat(token.fdv_usd || 0),
        marketCapUsd: parseFloat(token.market_cap_usd || 0),
        timestamp: Date.now(),
        source: 'geckoterminal',
      };
    } catch (error) {
      console.error(`Error fetching price for ${tokenAddress}:`, error.message);
      return null;
    }
  }

  async getTokenWithPool(tokenAddress) {
    // Get pool data for more info (including price changes)
    try {
      const response = await fetch(
        `${GECKOTERMINAL_API}/networks/solana/tokens/${tokenAddress}/pools?page=1`,
        { headers: { 'Accept': 'application/json' } }
      );
      
      const data = await response.json();
      
      if (!data.data || data.data.length === 0) {
        // Fallback to basic token info
        return await this.getTokenPrice(tokenAddress);
      }

      // Find the most liquid pool where our token is base (vs USDC/SOL preferred)
      const pools = data.data;
      let bestPool = null;
      let bestLiquidity = 0;
      let isBaseToken = true;

      for (const poolData of pools) {
        const pool = poolData.attributes;
        const liquidity = parseFloat(pool.reserve_in_usd || 0);
        const baseTokenId = poolData.relationships?.base_token?.data?.id || '';
        const isBase = baseTokenId.includes(tokenAddress);
        
        // Prefer pools where our token is the base token and has good liquidity
        if (liquidity > bestLiquidity) {
          bestPool = pool;
          bestLiquidity = liquidity;
          isBaseToken = isBase;
        }
      }

      if (!bestPool) {
        return await this.getTokenPrice(tokenAddress);
      }

      // Get price based on whether our token is base or quote
      const priceUsd = isBaseToken 
        ? parseFloat(bestPool.base_token_price_usd || 0)
        : parseFloat(bestPool.quote_token_price_usd || 0);

      const priceChange = parseFloat(bestPool.price_change_percentage?.h24 || 0);
      
      // Extract symbol from pool name (e.g., "SPACEX / USDC" -> "SPACEX")
      const poolName = bestPool.name || '';
      const symbolFromName = isBaseToken 
        ? poolName.split(' / ')[0]?.trim()
        : poolName.split(' / ')[1]?.trim();

      return {
        address: tokenAddress,
        symbol: symbolFromName || 'UNKNOWN',
        name: poolName,
        priceUsd: priceUsd,
        priceChange24h: priceChange,
        high24h: priceUsd,
        volume24h: parseFloat(bestPool.volume_usd?.h24 || 0),
        liquidity: bestLiquidity,
        poolAddress: bestPool.address || '',
        dex: pools[0]?.relationships?.dex?.data?.id || '',
        timestamp: Date.now(),
        source: 'geckoterminal-pool',
      };
    } catch (error) {
      console.error(`Error fetching pool for ${tokenAddress}:`, error.message);
      // Fallback to basic token endpoint
      return await this.getTokenPrice(tokenAddress);
    }
  }

  async getMultiplePrices(tokenAddresses) {
    // GeckoTerminal supports multi-token in one call
    try {
      const addressList = tokenAddresses.join(',');
      const response = await fetch(
        `${GECKOTERMINAL_API}/networks/solana/tokens/multi/${addressList}`,
        { headers: { 'Accept': 'application/json' } }
      );
      
      const data = await response.json();
      
      if (!data.data) {
        // Fallback to individual calls
        const prices = await Promise.all(
          tokenAddresses.map(addr => this.getTokenPrice(addr))
        );
        return prices.filter(p => p !== null);
      }

      // Parse multi-token response
      const prices = data.data.map(item => {
        const token = item.attributes;
        return {
          address: token.address,
          symbol: token.symbol || 'UNKNOWN',
          name: token.name || '',
          priceUsd: parseFloat(token.price_usd || 0),
          priceChange24h: 0,
          high24h: parseFloat(token.price_usd || 0),
          volume24h: parseFloat(token.volume_usd?.h24 || 0),
          liquidity: parseFloat(token.total_reserve_in_usd || 0),
          timestamp: Date.now(),
          source: 'geckoterminal-multi',
        };
      }).filter(p => p.priceUsd > 0);
      
      return prices;
    } catch (error) {
      console.error('Error fetching multiple prices:', error.message);
      // Fallback to individual calls
      const prices = await Promise.all(
        tokenAddresses.map(addr => this.getTokenPrice(addr))
      );
      return prices.filter(p => p !== null);
    }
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
