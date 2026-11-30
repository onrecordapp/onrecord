import { CHAIN_LIST } from './chains.js';
import { VERSION } from './tools.js';

const chain = { name: 'chain', in: 'query', required: true, schema: { type: 'string', enum: CHAIN_LIST.map(c => c.key) } };
const q = (name, required = true, d) => ({ name, in: 'query', required, schema: { type: 'string' }, description: d });
const txBody = { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Tx' } } } };
const ok = { 200: { description: 'OK', content: { 'application/json': { schema: { type: 'object' } } } }, 400: { description: 'Bad input' }, 429: { description: 'Rate limited (60/min per IP)' } };
const get = (summary, parameters = []) => ({ get: { summary, parameters, responses: ok } });
const post = (summary, requestBody = txBody) => ({ post: { summary, requestBody, responses: ok } });

export function openapi(origin) {
  return {
    openapi: '3.1.0',
    info: { title: 'Onrecord API', version: VERSION, description: 'Read five EVM chains, simulate, explain and risk-check transactions, prepare signing links, plan agent Safes and read the public record. No key needed. The same tools are served over MCP at /mcp.' },
    servers: [{ url: origin + '/api/v1' }],
    paths: {
      '/health': get('Live block height of every chain'),
      '/config': get('Features that are live, limits, chains'),
      '/chains': get('Chains with block and gas'),
      '/tools': get('MCP tool catalog'),
      '/balance': get('Native balance', [chain, q('address')]),
      '/tokens': get('Native and ERC-20 balances', [chain, q('address'), q('tokens', false, 'comma-separated token addresses')]),
      '/tx': get('Transaction, receipt and explanation', [chain, q('hash')]),
      '/safe': get('Safe owners, threshold, nonce', [chain, q('safe')]),
      '/simulate': post('Simulate a transaction'),
      '/explain': post('Decode and explain calldata'),
      '/risk_check': post('Simulation + risk layers, verdict pass/warn/block, leaves a record'),
      '/prepare': post('Risk check + 30-minute signing link (none if blocked)'),
      '/agent_wallet_plan': post('Plan an agent wallet with an on-chain limit: Safe owned by the human + AllowanceModule delegate allowance for the agent', { required: true, content: { 'application/json': { schema: { type: 'object', required: ['chain', 'owner', 'agent', 'limit'], properties: { chain: { type: 'string' }, owner: { type: 'string' }, agent: { type: 'string' }, limit: { type: 'string' }, token: { type: 'string' }, reset_hours: { type: 'number' }, safe: { type: 'string' }, salt_nonce: { type: 'string' } } } } } }),
      '/allowance': get('On-chain AllowanceModule state of a Safe', [chain, q('safe')]),
      '/allowance_transfer': post('Agent transfer within its on-chain allowance (returns the tx the agent sends)', { required: true, content: { 'application/json': { schema: { type: 'object' } } } }),
      '/nonce': post('One-time nonce for signed messages', { required: false, content: {} }),
      '/tier': post('Gasless holder check (sign a message, no approve)', { required: true, content: { 'application/json': { schema: { type: 'object', properties: { address: { type: 'string' }, nonce: { type: 'string' }, expires: { type: 'integer' }, signature: { type: 'string' } } } } } }),
      '/records': get('Public record feed', [q('verdict', false, 'pass, warn, block or all'), q('chain', false), q('source', false, 'live (default on the site), mcp, api, demo or all'), q('limit', false), q('before', false, 'unix time')]),
      '/records/{id}': { get: { summary: 'One record', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: ok } },
      '/records/{id}/submitted': { post: { summary: 'Attach the signed tx hash; checked against the prepared tx', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { tx_hash: { type: 'string' } } } } } }, responses: ok } },
      '/verify/{idOrHash}': { get: { summary: 'Recompute a record hash and its hourly digest inclusion', parameters: [{ name: 'idOrHash', in: 'path', required: true, schema: { type: 'string' } }], responses: ok } },
      '/digests': get('Hourly chained digests, with on-chain anchor tx where written'),
      '/crosscheck': get('Chain reads cross-checked across two RPCs and an explorer'),
      '/anchor': get('On-chain digest anchor status'),
      '/burns': get('Token transfers to the zero or dead address'),
      '/x402': get('Pay-per-call terms (x402)'),
      '/batch_risk_check': post('Paid per call (x402): up to 20 risk checks. Without X-PAYMENT the answer is 402 with payment requirements.', { required: true, content: { 'application/json': { schema: { type: 'object', properties: { txs: { type: 'array', maxItems: 20, items: { type: 'object' } } }, required: ['txs'] } } } }),
      '/digests/{hour}': { get: { summary: 'Digest and record hashes of one hour (unix hour number)', parameters: [{ name: 'hour', in: 'path', required: true, schema: { type: 'integer' } }], responses: ok } },
      '/stats': get('Record totals by verdict, chain and source'),
      '/sign/{token}': { get: { summary: 'Load a signing link with a fresh simulation', parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }], responses: ok } },
    },
    components: { schemas: { Tx: { type: 'object', required: ['chain'], properties: { chain: { type: 'string', enum: CHAIN_LIST.map(c => c.key) }, from: { type: 'string' }, to: { type: 'string' }, value: { type: 'string', description: 'decimal native amount' }, data: { type: 'string' }, token: { type: 'string' }, amount: { type: 'string' }, action: { type: 'string', enum: ['transfer', 'approve'] }, safe: { type: 'string' } } } } },
  };
}
