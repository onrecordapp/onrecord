import { encodeFunctionData, parseAbi } from 'viem';
import { SAFE } from './chains.js';

const A = parseAbi(['function approve(address,uint256)', 'function transfer(address,uint256)', 'function deposit()', 'function setup(address[],uint256,address,bytes,address,address,uint256,address)', 'function createProxyWithNonce(address,bytes,uint256)']);
const MAX = (1n << 256n) - 1n;
const Z = '0x0000000000000000000000000000000000000000';
const init = encodeFunctionData({ abi: A, functionName: 'setup', args: [['0x4444444444444444444444444444444444444444', '0x5555555555555555555555555555555555555556'], 1n, Z, '0x', SAFE.fallbackHandler, Z, 0n, Z] });

// sample requests; each run is a live simulation and risk check on the latest block
export const DEMOS = [
  { label: 'Wrap 0.4 ETH on Base', chain: 'base', tx: { to: '0x4200000000000000000000000000000000000006', value: 400000000000000000n, data: encodeFunctionData({ abi: A, functionName: 'deposit' }) } },
  { label: 'Approve unlimited USDC on Arbitrum', chain: 'arbitrum', tx: { to: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', value: 0n, data: encodeFunctionData({ abi: A, functionName: 'approve', args: ['0x000000000022D473030F116dDEE9F6B43aC78BA3', MAX] }) } },
  { label: 'Send 2,000 USDC to the USDC contract', chain: 'ethereum', tx: { from: '0x28C6c06298d514Db089934071355E5743bf21d60', to: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', value: 0n, data: encodeFunctionData({ abi: A, functionName: 'transfer', args: ['0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 2000n * 10n ** 6n] }) } },
  { label: 'Wrap 25 HYPE on HyperEVM', chain: 'hyperevm', tx: { to: '0x5555555555555555555555555555555555555555', value: 25n * 10n ** 18n, data: encodeFunctionData({ abi: A, functionName: 'deposit' }) } },
  { label: 'Create an agent Safe on Elysium', chain: 'elysium', tx: { to: SAFE.factory, value: 0n, data: encodeFunctionData({ abi: A, functionName: 'createProxyWithNonce', args: [SAFE.singletonL2, init, 1n] }) } },
];
