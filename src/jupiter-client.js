/**
 * Jupiter Client - Handles token swaps via Jupiter Aggregator
 */

import { Connection, Keypair, PublicKey, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { config } from './config.js';

const TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const TOKEN_2022_PROGRAM_ID = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
const TOKEN_PROGRAMS = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID];

function isRetryableRpcError(err) {
  const msg = (err && err.message) || '';
  return /429|too many|rate.?limit|timeout|fetch failed|ECONNRESET|ETIMEDOUT|503|502/i.test(msg);
}

export class JupiterClient {
  constructor(privateKey) {
    this.connection = new Connection(config.rpcUrl, 'confirmed');
    this.fallbackConnection = config.rpcUrlFallback
      ? new Connection(config.rpcUrlFallback, 'confirmed')
      : null;
    this.wallet = Keypair.fromSecretKey(bs58.decode(privateKey));
    this.jupiterApi = config.jupiterApiUrl;
    this._decimalsCache = new Map();
  }

  /**
   * Run a read-only RPC operation against the primary connection; on a
   * retryable failure (429, 5xx, network) fall through to the fallback.
   * Writes (sendRawTransaction etc.) intentionally do NOT use this — running
   * them on multiple endpoints risks double-broadcast.
   */
  async _read(operation) {
    try {
      return await operation(this.connection);
    } catch (err) {
      if (this.fallbackConnection && isRetryableRpcError(err)) {
        console.warn(`  ⚠️ Primary RPC failed (${err.message}); falling back.`);
        return await operation(this.fallbackConnection);
      }
      throw err;
    }
  }

  get publicKey() {
    return this.wallet.publicKey.toBase58();
  }

  async getQuote(inputMint, outputMint, amount, slippageBps = config.slippageBps) {
    try {
      const params = new URLSearchParams({
        inputMint,
        outputMint,
        amount: amount.toString(),
        slippageBps: slippageBps.toString(),
        platformFeeBps: '0', // No platform fee — we don't have a fee account
      });

      const response = await fetch(`${this.jupiterApi}/quote?${params}`);
      const quote = await response.json();

      if (quote.error) {
        throw new Error(quote.error);
      }

      return quote;
    } catch (error) {
      console.error('Quote error:', error.message);
      return null;
    }
  }

  async executeSwap(quote) {
    try {
      // Get swap transaction
      const swapResponse = await fetch(`${this.jupiterApi}/swap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quoteResponse: quote,
          userPublicKey: this.publicKey,
          wrapAndUnwrapSol: true,
          dynamicComputeUnitLimit: true,
          prioritizationFeeLamports: 'auto',
        }),
      });

      const { swapTransaction, lastValidBlockHeight } = await swapResponse.json();

      if (!swapTransaction) {
        throw new Error('Failed to get swap transaction');
      }

      // Deserialize and sign
      const txBuffer = Buffer.from(swapTransaction, 'base64');
      const transaction = VersionedTransaction.deserialize(txBuffer);
      transaction.sign([this.wallet]);

      // Send transaction
      const signature = await this.connection.sendRawTransaction(
        transaction.serialize(),
        {
          skipPreflight: true,
          maxRetries: 3,
        }
      );

      // Confirm
      const confirmation = await this.connection.confirmTransaction({
        signature,
        lastValidBlockHeight,
        blockhash: transaction.message.recentBlockhash,
      });

      if (confirmation.value.err) {
        throw new Error(`Transaction failed: ${JSON.stringify(confirmation.value.err)}`);
      }

      return {
        success: true,
        signature,
        explorerUrl: `https://solscan.io/tx/${signature}`,
      };
    } catch (error) {
      console.error('Swap error:', error.message);
      return {
        success: false,
        error: error.message,
      };
    }
  }

  /**
   * Execute swap with retry + escalating slippage
   */
  async executeSwapWithRetry(inputMint, outputMint, amount) {
    const maxRetries = config.swapMaxRetries || 3;
    const baseSlippage = config.slippageBps;
    const maxSlippage = config.maxSlippageBps || 250;
    const slippageStep = Math.floor((maxSlippage - baseSlippage) / Math.max(maxRetries - 1, 1));

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const slippage = Math.min(baseSlippage + (attempt - 1) * slippageStep, maxSlippage);
      
      console.log(`  🔄 Attempt ${attempt}/${maxRetries} (slippage: ${slippage / 100}%)`);

      const quote = await this.getQuote(inputMint, outputMint, amount, slippage);
      if (!quote || !quote.outAmount) {
        console.log(`  ❌ No quote on attempt ${attempt}`);
        if (attempt < maxRetries) {
          await new Promise(r => setTimeout(r, 2000));
          continue;
        }
        return { success: false, error: 'No route found after retries', quote: null };
      }

      const result = await this.executeSwap(quote);
      if (result.success) {
        return { ...result, quote, slippageUsed: slippage };
      }

      // Don't retry on non-slippage errors
      if (result.error && !result.error.includes('6024') && !result.error.includes('6001')) {
        console.log(`  ⚠️ Non-slippage error, not retrying: ${result.error}`);
        return { ...result, quote };
      }

      if (attempt < maxRetries) {
        console.log(`  ⏳ Retrying in 3s with more slippage...`);
        await new Promise(r => setTimeout(r, 3000));
      }
    }

    return { success: false, error: `Failed after ${maxRetries} attempts (max slippage ${maxSlippage / 100}%)`, quote: null };
  }

  /**
   * Fetch the user's token account for a given mint, checking both the legacy
   * SPL Token program and Token-2022. Returns null if no account exists yet.
   */
  async getTokenAccount(tokenMint) {
    for (const programId of TOKEN_PROGRAMS) {
      const accounts = await this._read((conn) =>
        conn.getParsedTokenAccountsByOwner(this.wallet.publicKey, { programId })
      );
      const match = accounts.value.find(
        (a) => a.account.data.parsed.info.mint === tokenMint
      );
      if (match) {
        const info = match.account.data.parsed.info.tokenAmount;
        const decimals = info.decimals;
        this._decimalsCache.set(tokenMint, decimals);
        return {
          uiAmount: info.uiAmount || 0,
          rawAmount: info.amount,
          decimals,
          programId: programId.toBase58(),
        };
      }
    }
    return null;
  }

  /**
   * Get on-chain decimals for a mint. Caches the result. Falls back to
   * reading the mint account when the user has no token account yet.
   */
  async getDecimals(tokenMint) {
    if (this._decimalsCache.has(tokenMint)) return this._decimalsCache.get(tokenMint);
    const account = await this.getTokenAccount(tokenMint);
    if (account) return account.decimals;
    const mintInfo = await this._read((conn) =>
      conn.getParsedAccountInfo(new PublicKey(tokenMint))
    );
    const decimals = mintInfo.value?.data?.parsed?.info?.decimals;
    if (decimals === undefined) throw new Error(`Could not read decimals for ${tokenMint}`);
    this._decimalsCache.set(tokenMint, decimals);
    return decimals;
  }

  async getBalance(tokenMint) {
    try {
      if (tokenMint === config.tokens.SOL) {
        const balance = await this._read((conn) => conn.getBalance(this.wallet.publicKey));
        return balance / 1e9;
      }
      const account = await this.getTokenAccount(tokenMint);
      return account ? account.uiAmount : 0;
    } catch (error) {
      console.error('Balance error:', error.message);
      return 0;
    }
  }

  async getAllBalances() {
    try {
      const solBalance = await this.getBalance(config.tokens.SOL);
      const usdcBalance = await this.getBalance(config.tokens.USDC);

      const tokens = [];
      for (const programId of TOKEN_PROGRAMS) {
        const accounts = await this._read((conn) =>
          conn.getParsedTokenAccountsByOwner(this.wallet.publicKey, { programId })
        );
        for (const acc of accounts.value) {
          const info = acc.account.data.parsed.info;
          const balance = info.tokenAmount.uiAmount;
          if (balance > 0) {
            tokens.push({
              mint: info.mint,
              balance,
              decimals: info.tokenAmount.decimals,
            });
          }
        }
      }

      return { sol: solBalance, usdc: usdcBalance, tokens };
    } catch (error) {
      console.error('Get all balances error:', error.message);
      return { sol: 0, usdc: 0, tokens: [] };
    }
  }
}
