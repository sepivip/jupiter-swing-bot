/**
 * Meteora Client - Direct API swaps on Meteora pools
 * Built by Bella 💜
 */

import { Connection, Keypair, PublicKey, VersionedTransaction, Transaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { config } from './config.js';

// Meteora API endpoints
const METEORA_API = 'https://dlmm-api.meteora.ag';

// Known PreStocks pool addresses (DLMM pools on Meteora vs USDC)
const POOL_CACHE = new Map();

export class MeteoraClient {
  constructor(privateKey) {
    this.connection = new Connection(config.rpcUrl, 'confirmed');
    this.wallet = Keypair.fromSecretKey(bs58.decode(privateKey));
    this.publicKey = this.wallet.publicKey.toBase58();
  }

  async findPoolAddress(tokenMint) {
    // Check cache first
    if (POOL_CACHE.has(tokenMint)) {
      return POOL_CACHE.get(tokenMint);
    }

    // Try to find pool via Meteora API
    try {
      const response = await fetch(`${METEORA_API}/pair/all`);
      const pairs = await response.json();
      
      const usdcMint = config.tokens.USDC;
      
      // Find pool with our token and USDC (highest liquidity)
      const pools = pairs.filter(p => 
        (p.mint_x === tokenMint && p.mint_y === usdcMint) ||
        (p.mint_y === tokenMint && p.mint_x === usdcMint)
      ).sort((a, b) => parseFloat(b.liquidity || 0) - parseFloat(a.liquidity || 0));

      if (pools.length > 0) {
        const pool = pools[0];
        const poolInfo = {
          address: pool.address,
          name: pool.name,
          isTokenX: pool.mint_x === tokenMint,
          liquidity: pool.liquidity,
          price: pool.current_price,
        };
        POOL_CACHE.set(tokenMint, poolInfo);
        console.log(`  📍 Pool: ${pool.name} | Liq: $${parseFloat(pool.liquidity).toFixed(0)}`);
        return poolInfo;
      }
    } catch (error) {
      console.error('Error finding pool:', error.message);
    }

    return null;
  }

  async getSwapQuote(tokenMint, amountIn, isBuy = true) {
    try {
      const poolInfo = await this.findPoolAddress(tokenMint);
      if (!poolInfo) {
        console.log(`  ❌ No pool found for token`);
        return null;
      }

      // Get pool info for price calculation
      const response = await fetch(`${METEORA_API}/pair/${poolInfo.address}`);
      const pool = await response.json();
      
      const currentPrice = parseFloat(pool.current_price);
      
      // Calculate expected output based on price
      // For buy: USDC -> Token, divide by price
      // For sell: Token -> USDC, multiply by price
      let outAmount;
      if (isBuy) {
        // amountIn is USDC (6 decimals), output is tokens (9 decimals)
        const usdcAmount = amountIn / 1e6;
        const tokenAmount = usdcAmount / currentPrice;
        outAmount = Math.floor(tokenAmount * 1e9);
      } else {
        // amountIn is tokens (9 decimals), output is USDC (6 decimals)  
        const tokenAmount = amountIn / 1e9;
        const usdcAmount = tokenAmount * currentPrice;
        outAmount = Math.floor(usdcAmount * 1e6);
      }

      // Apply slippage for min output
      const slippageMultiplier = 1 - (config.slippageBps / 10000);
      const minOutAmount = Math.floor(outAmount * slippageMultiplier);

      return {
        inAmount: amountIn,
        outAmount: outAmount.toString(),
        minOutAmount: minOutAmount.toString(),
        currentPrice,
        poolAddress: poolInfo.address,
        poolName: poolInfo.name,
        isBuy,
      };
    } catch (error) {
      console.error(`Quote error: ${error.message}`);
      return null;
    }
  }

  async executeSwap(tokenMint, amountIn, isBuy = true) {
    try {
      const poolInfo = await this.findPoolAddress(tokenMint);
      if (!poolInfo) {
        return { success: false, error: 'No pool found' };
      }

      // For now, return a "simulation" result since the DLMM SDK has issues
      // Real swaps would need the full SDK or direct instruction building
      
      // Get quote for logging
      const quote = await this.getSwapQuote(tokenMint, amountIn, isBuy);
      
      if (!quote) {
        return { success: false, error: 'Could not get quote' };
      }

      // TODO: Implement actual swap via @meteora-ag/dlmm or direct instructions
      // For now, we'll log what WOULD happen
      console.log(`  ⚙️ Meteora swap via pool ${poolInfo.name}`);
      console.log(`  ⚙️ Price: $${quote.currentPrice.toFixed(2)}`);
      
      // The actual swap requires building DLMM instructions
      // This is complex and requires the SDK working properly
      // or manually building the swap instruction
      
      return { 
        success: false, 
        error: 'Meteora swaps need SDK fix - see logs for quote',
        quote,
      };

    } catch (error) {
      console.error(`Swap error: ${error.message}`);
      return { success: false, error: error.message };
    }
  }

  async getBalance(tokenMint) {
    try {
      const tokenAccounts = await this.connection.getParsedTokenAccountsByOwner(
        this.wallet.publicKey,
        { mint: new PublicKey(tokenMint) }
      );

      if (tokenAccounts.value.length === 0) {
        return 0;
      }

      const balance = tokenAccounts.value[0].account.data.parsed.info.tokenAmount;
      return parseFloat(balance.uiAmount || 0);
    } catch (error) {
      console.error(`Error getting balance for ${tokenMint}:`, error.message);
      return 0;
    }
  }

  async getAllBalances() {
    const solBalance = await this.connection.getBalance(this.wallet.publicKey);
    const usdcBalance = await this.getBalance(config.tokens.USDC);

    return {
      sol: solBalance / 1e9,
      usdc: usdcBalance,
    };
  }
}
