/**
 * Jupiter Client - Handles token swaps via Jupiter Aggregator
 */

import { Connection, Keypair, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { config } from './config.js';

export class JupiterClient {
  constructor(privateKey) {
    this.connection = new Connection(config.rpcUrl, 'confirmed');
    this.wallet = Keypair.fromSecretKey(bs58.decode(privateKey));
    this.jupiterApi = config.jupiterApiUrl;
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

  async getBalance(tokenMint) {
    try {
      if (tokenMint === config.tokens.SOL) {
        const balance = await this.connection.getBalance(this.wallet.publicKey);
        return balance / 1e9; // Convert lamports to SOL
      }

      // SPL token balance
      const accounts = await this.connection.getParsedTokenAccountsByOwner(
        this.wallet.publicKey,
        { mint: new (await import('@solana/web3.js')).PublicKey(tokenMint) }
      );

      if (accounts.value.length === 0) return 0;

      return accounts.value[0].account.data.parsed.info.tokenAmount.uiAmount;
    } catch (error) {
      console.error('Balance error:', error.message);
      return 0;
    }
  }

  async getAllBalances() {
    try {
      const solBalance = await this.getBalance(config.tokens.SOL);
      const usdcBalance = await this.getBalance(config.tokens.USDC);

      const tokenAccounts = await this.connection.getParsedTokenAccountsByOwner(
        this.wallet.publicKey,
        { programId: new (await import('@solana/web3.js')).PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA') }
      );

      const tokens = tokenAccounts.value
        .map(acc => ({
          mint: acc.account.data.parsed.info.mint,
          balance: acc.account.data.parsed.info.tokenAmount.uiAmount,
          decimals: acc.account.data.parsed.info.tokenAmount.decimals,
        }))
        .filter(t => t.balance > 0);

      return { sol: solBalance, usdc: usdcBalance, tokens };
    } catch (error) {
      console.error('Get all balances error:', error.message);
      return { sol: 0, usdc: 0, tokens: [] };
    }
  }
}
