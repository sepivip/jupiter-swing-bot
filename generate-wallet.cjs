const { Keypair } = require('@solana/web3.js');
const bs58 = require('bs58');
const fs = require('fs');

// Generate new keypair
const wallet = Keypair.generate();

// Get public key and private key
const publicKey = wallet.publicKey.toBase58();
const privateKey = bs58.encode(wallet.secretKey);

// Save to file (JSON format like solana-keygen)
fs.writeFileSync('wallet.json', JSON.stringify(Array.from(wallet.secretKey)));

// Save private key to separate file for easy .env copy
fs.writeFileSync('.wallet-private-key', privateKey);

console.log('========================================');
console.log('🔐 NEW BURNER WALLET CREATED');
console.log('========================================');
console.log('');
console.log('Public Key (Address):');
console.log(publicKey);
console.log('');
console.log('Private Key (Base58):');
console.log(privateKey);
console.log('');
console.log('========================================');
console.log('⚠️  FUND THIS WALLET:');
console.log('   • Send SOL (for fees) ~0.05-0.1 SOL');
console.log('   • Send USDC (for trading)');
console.log('========================================');
