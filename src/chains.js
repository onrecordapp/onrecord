export const CHAINS = {
  hyperevm: {
    key: 'hyperevm', id: 999, name: 'HyperEVM', native: 'HYPE', decimals: 18, blockTime: 1,
    rpcs: ['https://hyperliquid.drpc.org', 'https://rpc.hyperliquid.xyz/evm', 'https://rpc.hypurrscan.io', 'https://hyperliquid-json-rpc.stakely.io'],
    trace: ['https://hyperliquid.drpc.org'],
    archive: ['https://hyperliquid.drpc.org'],
    explorer: 'https://hyperevmscan.io',
    wrapped: '0x5555555555555555555555555555555555555555',
    tokens: [
      ['0x5555555555555555555555555555555555555555', 'WHYPE', 18],
      ['0xb88339CB7199b77E23DB6E890353E22632Ba630f', 'USDC', 6],
      ['0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb', 'USDT0', 6],
      ['0x9FDBdA0A5e284c32744D2f17Ee5c74B284993463', 'UBTC', 8],
      ['0xBe6727B535545C67d5cAa73dEa54865B92CF7907', 'UETH', 18],
      ['0xfD739d4e423301CE9385c1fb8850539D657C296D', 'kHYPE', 18],
      ['0x94e8396e0869c9F2200760aF0621aFd240E1CF38', 'wstHYPE', 18],
      ['0x02c6a2fA58cC01A18B8D9E00eA48d65E4dF26c70', 'feUSD', 18],
    ],
  },
  ethereum: {
    key: 'ethereum', id: 1, name: 'Ethereum', native: 'ETH', decimals: 18, blockTime: 12,
    rpcs: ['https://eth.drpc.org', 'https://ethereum-rpc.publicnode.com', 'https://1rpc.io/eth', 'https://rpc.mevblocker.io', 'https://eth-pokt.nodies.app'],
    trace: ['https://eth.drpc.org'],
    archive: ['https://eth.drpc.org', 'https://mainnet.gateway.tenderly.co', 'https://1rpc.io/eth'],
    explorer: 'https://etherscan.io',
    wrapped: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
    tokens: [
      ['0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 'USDC', 6],
      ['0xdAC17F958D2ee523a2206206994597C13D831ec7', 'USDT', 6],
      ['0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', 'WETH', 18],
      ['0x6B175474E89094C44Da98b954EedeAC495271d0F', 'DAI', 18],
      ['0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', 'WBTC', 8],
      ['0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', 'wstETH', 18],
      ['0x514910771AF9Ca656af840dff83E8264EcF986CA', 'LINK', 18],
      ['0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984', 'UNI', 18],
    ],
  },
  base: {
    key: 'base', id: 8453, name: 'Base', native: 'ETH', decimals: 18, blockTime: 2,
    rpcs: ['https://base.drpc.org', 'https://mainnet.base.org', 'https://base-rpc.publicnode.com', 'https://1rpc.io/base', 'https://base.gateway.tenderly.co', 'https://base.meowrpc.com'],
    trace: ['https://base.drpc.org'],
    archive: ['https://base.drpc.org', 'https://base.gateway.tenderly.co', 'https://1rpc.io/base'],
    explorer: 'https://basescan.org',
    wrapped: '0x4200000000000000000000000000000000000006',
    tokens: [
      ['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 'USDC', 6],
      ['0x4200000000000000000000000000000000000006', 'WETH', 18],
      ['0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', 'USDT', 6],
      ['0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb', 'DAI', 18],
      ['0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', 'cbBTC', 8],
      ['0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA', 'USDbC', 6],
      ['0x940181a94A35A4569E4529A3CDfB74e38FD98631', 'AERO', 18],
    ],
  },
  arbitrum: {
    key: 'arbitrum', id: 42161, name: 'Arbitrum', native: 'ETH', decimals: 18, blockTime: 0.25,
    rpcs: ['https://arbitrum.drpc.org', 'https://arb1.arbitrum.io/rpc', 'https://arbitrum-one-rpc.publicnode.com', 'https://1rpc.io/arb'],
    trace: ['https://arbitrum.drpc.org'],
    archive: ['https://arbitrum.gateway.tenderly.co', 'https://arbitrum-one.public.blastapi.io', 'https://arb-pokt.nodies.app', 'https://arb1.arbitrum.io/rpc'],
    explorer: 'https://arbiscan.io',
    wrapped: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    tokens: [
      ['0xaf88d065e77c8cC2239327C5EDb3A432268e5831', 'USDC', 6],
      ['0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', 'USDT0', 6],
      ['0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', 'WETH', 18],
      ['0x912CE59144191C1204E64559FE8253a0e49E6548', 'ARB', 18],
      ['0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f', 'WBTC', 8],
      ['0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1', 'DAI', 18],
      ['0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8', 'USDC.e', 6],
    ],
  },
  robinhood: {
    key: 'robinhood', id: 4663, name: 'Robinhood Chain', native: 'ETH', decimals: 18, blockTime: 0.1,
    rpcs: ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood.drpc.org', 'https://robinhood-rpc.publicnode.com'],
    trace: ['https://robinhood.drpc.org'],
    archive: ['https://robinhood.drpc.org'],
    explorer: 'https://robinhoodchain.blockscout.com',
    explorerApi: 'https://robinhoodchain.blockscout.com/api',
    wrapped: '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73',
    tokens: [
      ['0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73', 'WETH', 18],
      ['0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', 'USDG', 6],
      ['0xCEC185eB182c47d1bA1EFc84e6959e18cd620Be4', 'cbBTC', 8],
      ['0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34', 'USDe', 18],
      ['0xF177d86a28b520e3E396E4F3B96cd8e72D7dabd8', 'UNI', 18],
      ['0x492641F648a4986844848E0beFE66D14817bCE34', 'LINK', 18],
    ],
  },
  elysium: {
    key: 'elysium', id: 99901, name: 'Elysium', native: 'HYPE', decimals: 18, blockTime: 1,
    rpcs: ['https://rpc.elysium.kinetiq.xyz', 'https://rpc.montramarkets.xyz'],
    trace: [],
    archive: ['https://rpc.elysium.kinetiq.xyz', 'https://rpc.montramarkets.xyz'],
    explorer: 'https://elysium.kinetiq.xyz',
    explorerApi: 'https://elysium.kinetiq.xyz/api',
    wrapped: null,
    tokens: [],
  },
};

export const CHAIN_LIST = Object.values(CHAINS);
const ALIASES = { hyperliquid: 'hyperevm', hype: 'hyperevm', eth: 'ethereum', mainnet: 'ethereum', arb: 'arbitrum', arbitrum_one: 'arbitrum', montra: 'elysium', rh: 'robinhood', hood: 'robinhood', robinhood_chain: 'robinhood', robinhoodchain: 'robinhood' };

export function getChain(v) {
  if (v === undefined || v === null || v === '') throw new UserError('chain is required: ' + CHAIN_LIST.map(c => c.key).join(', '));
  const s = String(v).toLowerCase().trim();
  const byKey = CHAINS[s] || CHAINS[ALIASES[s]];
  if (byKey) return byKey;
  const n = Number(s);
  const byId = CHAIN_LIST.find(c => c.id === n);
  if (byId) return byId;
  throw new UserError('unknown chain "' + v + '". Use one of: ' + CHAIN_LIST.map(c => c.key).join(', '));
}

export class UserError extends Error { constructor(m) { super(m); this.user = true; } }

export const SAFE = {
  version: '1.4.1',
  factory: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67',
  singleton: '0x41675C099F32341bf84BFc5382aF534df5C7461a',
  singletonL2: '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762',
  fallbackHandler: '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99',
  allowanceModule: '0xAA46724893dedD72658219405185Fb0Fc91e091C',
  multiSendCallOnly: '0x9641d764fc13c8B624c04430C7356C1C7C8102e2',
};
export const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
