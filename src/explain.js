import { decodeFunctionData, parseAbi, parseAbiItem } from 'viem';
import { tokenMeta, sourcifyAbi, lookupSelector, getCode, verification } from './meta.js';
import { fmtUnits, MAX_UINT } from './util.js';
import { SAFE } from './chains.js';

export const KNOWN_ABI = parseAbi([
  'function transfer(address to, uint256 amount)',
  'function approve(address spender, uint256 amount)',
  'function transferFrom(address from, address to, uint256 amount)',
  'function increaseAllowance(address spender, uint256 addedValue)',
  'function setApprovalForAll(address operator, bool approved)',
  'function safeTransferFrom(address from, address to, uint256 tokenId)',
  'function deposit()',
  'function withdraw(uint256 amount)',
  'function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce)',
  'function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
  'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures)',
  'function addOwnerWithThreshold(address owner, uint256 threshold)',
  'function removeOwner(address prevOwner, address owner, uint256 threshold)',
  'function burn(uint256 amount)',
]);

const short = a => a ? a.slice(0, 6) + '…' + a.slice(-4) : a;
const BURN = ['0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dead'];

export async function decode(chain, to, data) {
  if (!data || data === '0x') return { source: 'none', function: null };
  const sel = data.slice(0, 10);
  try {
    const d = decodeFunctionData({ abi: KNOWN_ABI, data });
    const item = KNOWN_ABI.find(x => x.name === d.functionName && x.inputs.length === (d.args || []).length);
    return { source: 'known', function: d.functionName, signature: sig(item), args: named(item, d.args), selector: sel };
  } catch { }
  if (to) {
    const a = await sourcifyAbi(chain, to).catch(() => null);
    if (a) {
      try {
        const d = decodeFunctionData({ abi: a.abi, data });
        const item = a.abi.find(x => x.type === 'function' && x.name === d.functionName && (x.inputs || []).length === (d.args || []).length);
        return { source: 'verified_abi', contract_name: a.name, function: d.functionName, signature: sig(item), args: named(item, d.args), selector: sel };
      } catch { }
    }
  }
  const sigs = await lookupSelector(sel).catch(() => []);
  for (const s of sigs.slice(0, 5)) {
    try {
      const item = parseAbiItem('function ' + s);
      const d = decodeFunctionData({ abi: [item], data });
      return { source: 'signature_db', function: d.functionName, signature: s, args: named(item, d.args), selector: sel, candidates: sigs.slice(0, 5) };
    } catch { }
  }
  return { source: 'unknown', function: null, selector: sel, candidates: sigs.slice(0, 5) };
}

function sig(item) { return item ? item.name + '(' + item.inputs.map(i => i.type).join(',') + ')' : null; }
function named(item, args) {
  const o = {};
  (args || []).forEach((v, i) => { o[item?.inputs?.[i]?.name || 'arg' + i] = ser(v); });
  return o;
}
function ser(v) {
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return v.map(ser);
  if (v && typeof v === 'object') { const o = {}; for (const k in v) o[k] = ser(v[k]); return o; }
  return v;
}

// intent + plain-language sentence, no AI involved
export async function explain(chain, tx) {
  const to = tx.to ? tx.to.toLowerCase() : null;
  const value = BigInt(tx.value || 0);
  const data = tx.data || '0x';
  const dec = await decode(chain, to, data);
  const nat = chain.native;
  const intent = { type: 'contract_call' };
  let plain;
  const valStr = fmtUnits(value, 18) + ' ' + nat;

  if (!to) { intent.type = 'deploy'; plain = `Deploys a new contract${value ? ' and sends ' + valStr : ''}.`; }
  else if (data === '0x') {
    const code = await getCode(chain, to).catch(() => null);
    intent.type = 'native_transfer'; intent.amount = value.toString(); intent.recipient = to;
    intent.recipient_is_contract = code && code !== '0x';
    plain = `Sends ${valStr} to ${short(to)}${intent.recipient_is_contract ? ' (a contract)' : ''}.`;
  } else if (dec.function === 'transfer' && dec.source === 'known') {
    const tm = await tokenMeta(chain, to).catch(() => null);
    const amt = BigInt(dec.args.to !== undefined ? dec.args.amount : 0);
    intent.type = 'erc20_transfer'; intent.token = to; intent.recipient = dec.args.to.toLowerCase(); intent.amount = amt.toString(); intent.symbol = tm?.symbol;
    plain = `Sends ${tm?.decimals != null ? fmtUnits(amt, tm.decimals) : amt.toString()} ${tm?.symbol || 'tokens'} to ${short(intent.recipient)}.`;
  } else if ((dec.function === 'approve' || dec.function === 'increaseAllowance') && dec.source === 'known') {
    const tm = await tokenMeta(chain, to).catch(() => null);
    const amt = BigInt(dec.args.amount ?? dec.args.addedValue);
    const unlimited = amt >= (MAX_UINT >> 1n);
    intent.type = 'approve'; intent.token = to; intent.spender = dec.args.spender.toLowerCase(); intent.amount = amt.toString(); intent.unlimited = unlimited; intent.symbol = tm?.symbol;
    plain = amt === 0n ? `Removes the ${tm?.symbol || 'token'} allowance of ${short(intent.spender)}.`
      : `Lets ${short(intent.spender)} move ${unlimited ? 'all of your' : (tm?.decimals != null ? fmtUnits(amt, tm.decimals) : amt.toString())} ${tm?.symbol || 'tokens'}${unlimited ? ', now and later' : ''}.`;
  } else if (dec.function === 'setApprovalForAll' && dec.source === 'known') {
    intent.type = 'approval_for_all'; intent.token = to; intent.spender = String(dec.args.operator).toLowerCase(); intent.approved = !!dec.args.approved;
    plain = intent.approved ? `Lets ${short(intent.spender)} move every NFT you hold in collection ${short(to)}.` : `Revokes ${short(intent.spender)} for collection ${short(to)}.`;
  } else if (dec.function === 'deposit' && dec.source === 'known' && chain.wrapped && to === chain.wrapped.toLowerCase()) {
    intent.type = 'wrap'; intent.amount = value.toString();
    plain = `Wraps ${valStr} into ${fmtUnits(value, 18)} W${nat}.`;
  } else if (dec.function === 'withdraw' && dec.source === 'known' && chain.wrapped && to === chain.wrapped.toLowerCase()) {
    intent.type = 'unwrap'; intent.amount = String(dec.args.amount);
    plain = `Unwraps ${fmtUnits(BigInt(dec.args.amount), 18)} W${nat} back into ${nat}.`;
  } else if (dec.function === 'createProxyWithNonce' && to === SAFE.factory.toLowerCase()) {
    intent.type = 'safe_create';
    plain = `Creates a new Safe smart account with the official Safe v${SAFE.version} factory.`;
    try {
      const inner = decodeFunctionData({ abi: KNOWN_ABI, data: dec.args.initializer });
      if (inner.functionName === 'setup') { intent.owners = inner.args[0].map(a => a.toLowerCase()); intent.threshold = Number(inner.args[1]); plain += ` Owners: ${intent.owners.map(short).join(', ')}. Signatures needed: ${intent.threshold}.`; }
    } catch { }
  } else {
    const v = await verification(chain, to).catch(() => null);
    const name = dec.contract_name || v?.name;
    plain = dec.function
      ? `Calls ${dec.function}() on ${name ? name + ' at ' : ''}${short(to)}${value ? ' and sends ' + valStr : ''}.`
      : `Calls an unknown function (${dec.selector}) on ${short(to)}${value ? ' and sends ' + valStr : ''}. The input could not be decoded.`;
    intent.function = dec.function;
  }
  if (value && intent.type !== 'native_transfer' && intent.type !== 'wrap') intent.value = value.toString();
  if (intent.recipient && BURN.includes(intent.recipient)) intent.to_burn = true;
  return { plain, intent, decoded: dec };
}
