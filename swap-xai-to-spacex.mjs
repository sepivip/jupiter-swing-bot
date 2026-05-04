/**
 * One-time script: Swap XAI → USDC → SPACEX
 * Then update positions.json and remove XAI from watchlist
 */

import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import { readFileSync, writeFileSync } from 'fs';
import { config } from './src/config.js';
import { JupiterClient } from './src/jupiter-client.js';

const XAI_ADDRESS = 'PreC1KtJ1sBPPqaeeqL6Qb15GTLCYVvyYEwxhdfTwfx';
const SPACEX_ADDRESS = 'PreANxuXjsy2pvisWWMNB6YaJNzr7681wJJr2rHsfTh';
const USDC_ADDRESS = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const POSITIONS_FILE = './data/positions.json';

async function main() {
  const jupiter = new JupiterClient(config.walletPrivateKey);
  const connection = new Connection(config.rpcUrl, 'confirmed');

  console.log(`\n🔁 XAI → SPACEX Swap Script`);
  console.log(`Wallet: ${jupiter.publicKey}\n`);

  // --- Step 1: Get actual XAI balance on-chain ---
  console.log('📊 Checking XAI balance on-chain...');
  const tokenAccounts = await connection.getParsedTokenAccountsByOwner(
    new PublicKey(jupiter.publicKey),
    { mint: new PublicKey(XAI_ADDRESS) }
  );

  if (tokenAccounts.value.length === 0) {
    console.log('❌ No XAI token account found in wallet');
    process.exit(1);
  }

  const xaiAccount = tokenAccounts.value[0].account.data.parsed.info;
  const xaiBalanceRaw = xaiAccount.tokenAmount.amount; // raw integer string
  const xaiBalanceUi = xaiAccount.tokenAmount.uiAmount;
  const xaiDecimals = xaiAccount.tokenAmount.decimals;

  console.log(`✅ XAI balance: ${xaiBalanceUi} (raw: ${xaiBalanceRaw}, decimals: ${xaiDecimals})`);

  if (xaiBalanceUi === 0 || xaiBalanceRaw === '0') {
    console.log('❌ Zero XAI balance, nothing to swap');
    process.exit(1);
  }

  // --- Step 2: Swap XAI → SPACEX directly (no USDC route available) ---
  console.log(`\n💱 Swapping ${xaiBalanceUi} XAI → SPACEX directly...`);
  const step2 = await jupiter.executeSwapWithRetry(XAI_ADDRESS, SPACEX_ADDRESS, xaiBalanceRaw);

  if (!step2.success) {
    console.log(`❌ XAI→SPACEX swap failed: ${step2.error}`);
    process.exit(1);
  }

  const spacexReceivedRaw = parseInt(step2.quote.outAmount);
  // SPACEX uses 9 decimals (same as XAI)
  const spacexDecimals = step2.quote.outputDecimals ?? 9;
  const spacexReceivedUi = spacexReceivedRaw / Math.pow(10, spacexDecimals);
  // Estimate entry price: use XAI value in USD if available, otherwise from quote
  const xaiPriceEst = parseFloat(step2.quote.swapUsdValue || 0) / spacexReceivedUi || null;
  const spacexEntryPrice = xaiPriceEst;

  const usdcReceivedUi = 0; // Not applicable for direct swap
  console.log(`✅ Got ${spacexReceivedUi} SPACEX | TX: ${step2.explorerUrl}`);

  // --- Step 4: Update positions.json ---
  console.log('\n📝 Updating positions.json...');
  const positions = JSON.parse(readFileSync(POSITIONS_FILE, 'utf8'));

  // Remove XAI
  delete positions[XAI_ADDRESS];

  // Add SPACEX (merge if already exists, otherwise create)
  // entry price from quote's swapUsdValue, or 0 if unavailable (direct swap)
  positions[SPACEX_ADDRESS] = {
    entryPrice: spacexEntryPrice || 0,
    amount: spacexReceivedUi,
    timestamp: Date.now(),
    symbol: 'SPACEX',
  };

  writeFileSync(POSITIONS_FILE, JSON.stringify(positions, null, 2));
  console.log('✅ positions.json updated');

  // --- Summary ---
  console.log('\n🎉 DONE!');
  console.log(`  XAI sold:      ${xaiBalanceUi} XAI`);
  console.log(`  SPACEX bought: ${spacexReceivedUi}`);
  if (spacexEntryPrice) console.log(`  Entry price:   ~$${spacexEntryPrice.toFixed(2)}`);
  console.log(`\nRemember to remove XAI from the watchlist in src/config.js!`);
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
