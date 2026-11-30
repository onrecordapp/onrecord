(() => {
'use strict';
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const ORIGIN = location.origin;
const MCP = ORIGIN + '/mcp';
const CHAINS = {
  hyperevm: { id: 999, name: 'HyperEVM', native: 'HYPE', rpc: 'https://rpc.hyperliquid.xyz/evm', explorer: 'https://hyperevmscan.io' },
  elysium: { id: 99901, name: 'Elysium', native: 'HYPE', rpc: 'https://rpc.elysium.kinetiq.xyz', explorer: 'https://elysium.kinetiq.xyz' },
  ethereum: { id: 1, name: 'Ethereum', native: 'ETH', rpc: 'https://ethereum-rpc.publicnode.com', explorer: 'https://etherscan.io' },
  base: { id: 8453, name: 'Base', native: 'ETH', rpc: 'https://mainnet.base.org', explorer: 'https://basescan.org' },
  arbitrum: { id: 42161, name: 'Arbitrum', native: 'ETH', rpc: 'https://arb1.arbitrum.io/rpc', explorer: 'https://arbiscan.io' },
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = a => a ? a.slice(0, 6) + '…' + a.slice(-4) : '';
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(a || '');
const ago = ts => { const s = Math.max(0, Math.floor(Date.now() / 1000 - ts)); if (s < 60) return s + ' s ago'; if (s < 3600) return Math.floor(s / 60) + ' min ago'; if (s < 86400) return Math.floor(s / 3600) + ' h ago'; return Math.floor(s / 86400) + ' d ago'; };
const amt = (s, d) => { const [i, f = ''] = String(s).split('.'); const t = f.slice(0, d).replace(/0+$/, ''); return t ? i + '.' + t : i; };
const iso = ts => new Date(ts * 1000).toISOString().replace('.000', '');

async function api(path, body) {
  const r = await fetch('/api/v1' + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let j; try { j = await r.json(); } catch { throw new Error('Unexpected response (' + r.status + ')'); }
  if (!r.ok) throw new Error(j.error || ('Request failed (' + r.status + ')'));
  return j;
}

// ---- common
const toast = (msg = 'Copied') => { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(t._); t._ = setTimeout(() => t.classList.remove('on'), 1600); };
const copy = v => { try { navigator.clipboard.writeText(v); } catch (e) { } toast(); };
$$('.js-mcp').forEach(e => e.textContent = MCP);
$$('.js-api').forEach(e => e.textContent = ORIGIN + '/api/v1');
$$('.js-mcp-copy').forEach(b => b.dataset.copy = MCP);
$$('.js-copy').forEach(b => b.addEventListener('click', () => copy(b.dataset.copy)));
const mb = $('#menu-btn'), mn = $('#mnav');
if (mb) mb.addEventListener('click', () => { const on = mn.classList.toggle('on'); mb.setAttribute('aria-expanded', on); mb.textContent = on ? 'Close' : 'Menu'; });
$$('.js-chain').forEach(s => { s.innerHTML = Object.entries(CHAINS).map(([k, c]) => `<option value="${k}">${c.name} (${c.id})</option>`).join(''); });
const vpill = v => `<span class="pill" data-v="${esc(v)}"><i></i>${esc(String(v).toUpperCase())}</span>`;
const note = (el, msg, cls = '') => { el.innerHTML = `<p class="note ${cls}">${esc(msg)}</p>`; };

// ---- wallet (EIP-1193, injected)
const W = {
  get p() { return window.ethereum || null; },
  async connect() {
    if (!this.p) throw new Error('No browser wallet found. Open this page in a browser with a wallet extension such as Rabby or MetaMask.');
    const a = await this.p.request({ method: 'eth_requestAccounts' });
    if (!a || !a.length) throw new Error('No account selected.');
    return a[0].toLowerCase();
  },
  async chain(key) {
    const c = CHAINS[key]; const hex = '0x' + c.id.toString(16);
    const cur = await this.p.request({ method: 'eth_chainId' });
    if (parseInt(cur, 16) === c.id) return;
    try { await this.p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] }); }
    catch (e) {
      if (e && (e.code === 4902 || /unrecognized|not added|unknown chain/i.test(e.message || ''))) {
        await this.p.request({ method: 'wallet_addEthereumChain', params: [{ chainId: hex, chainName: c.name, nativeCurrency: { name: c.native, symbol: c.native, decimals: 18 }, rpcUrls: [c.rpc], blockExplorerUrls: [c.explorer] }] });
      } else throw e;
    }
  },
  async send(tx, from) {
    return this.p.request({ method: 'eth_sendTransaction', params: [{ from, to: tx.to || undefined, value: tx.value, data: tx.data }] });
  },
  async sign(message, from) {
    const hex = '0x' + [...new TextEncoder().encode(message)].map(b => b.toString(16).padStart(2, '0')).join('');
    return this.p.request({ method: 'personal_sign', params: [hex, from] });
  },
};
const werr = e => (e && (e.code === 4001 || /rejected|denied/i.test(e.message || ''))) ? 'You rejected the request in your wallet.' : (e && e.message) || String(e);

// ---- render a verdict card from api output
function sendGet(res) {
  const s = res.simulation || {};
  const net = s.net || [];
  const sends = net.filter(n => String(n.change).startsWith('-')).map(n => n.change.slice(1) + ' ' + n.asset);
  const gets = net.filter(n => !String(n.change).startsWith('-')).map(n => n.change.replace(/^\+/, '') + ' ' + n.asset);
  if (!net.length) {
    const appr = (s.asset_changes || []).find(x => x.kind === 'approval');
    if (appr) gets.push(appr.amount === 'unlimited' ? 'Unlimited ' + appr.asset + ' allowance' : appr.amount + ' ' + appr.asset + ' allowance');
    const nat = (s.asset_changes || []).find(x => x.kind === 'native');
    if (nat && !sends.length) sends.push(nat.amount + ' ' + nat.asset);
  }
  return { send: sends.join(', ') || (s.reverted ? 'Nothing (reverts)' : '0'), get: gets.join(', ') || '—', fee: s.fee_native ? s.fee_native + ' ' + s.fee_symbol : (s.reverted ? '—' : 'n/a') };
}

// ---- connect tabs
function connectTabs() {
  if (!$('#tabs') || !$('#how-list')) return;
  const T = {
    claude: [['Open Settings, then Connectors.', 'Add a custom connector and name it Onrecord.', 'Paste the URL and save. No auth needed.'], MCP],
    chatgpt: [['Turn on developer mode in Settings, Connectors, Advanced.', 'Create a connector with this URL.', 'No authentication. Use it from a new chat.'], MCP],
    cursor: [['Open Settings, then MCP.', 'Add a new server.', 'Paste this into mcp.json.'], `{\n  "mcpServers": {\n    "onrecord": { "url": "${MCP}" }\n  }\n}`],
    vscode: [['Run MCP: Add Server from the command palette.', 'Choose HTTP.', 'Or run this in a terminal.'], `code --add-mcp '{"name":"onrecord","type":"http","url":"${MCP}"}'`],
    grok: [['Open the tools or connectors settings of your Grok client.', 'Add a remote MCP server.', 'Paste the URL. No key.'], MCP],
    http: [['POST JSON to the API.', 'Every risk check returns a record id.', '60 calls a minute per IP.'], `curl -s ${ORIGIN}/api/v1/risk_check \\\n  -H 'content-type: application/json' \\\n  -d '{"chain":"base","to":"0x4200000000000000000000000000000000000006","value":"0.1","data":"0xd0e30db0"}'`],
  };
  const tab = t => { $$('#tabs .tab').forEach(b => b.classList.toggle('on', b.dataset.t === t)); $('#how-list').innerHTML = T[t][0].map(s => `<li>${esc(s)}</li>`).join(''); $('#code').textContent = T[t][1]; };
  $$('#tabs .tab').forEach(b => b.addEventListener('click', () => tab(b.dataset.t)));
  $$('[data-tab]').forEach(a => a.addEventListener('click', () => tab(a.dataset.tab)));
  $('#copy-code').addEventListener('click', () => copy($('#code').textContent));
  tab('claude');
}

// ---- pages
const pages = {
  async home() {
    connectTabs();
    const day = $('#cap-day');
    const upd = () => { $('#cap-day-v').textContent = (+day.value).toFixed(2) + ' ETH'; };
    day.addEventListener('input', upd);
    api('/chains').then(j => j.chains.forEach(c => { const el = $(`#chains [data-chain="${c.key}"] .blk`); if (el) el.innerHTML = c.ok ? `<span class="live"></span>block ${Number(c.block).toLocaleString('en-US')}` : '<span class="live off"></span>unreachable'; })).catch(() => { });
    let seq = 0;
    async function show(i) {
      const my = ++seq; const r = $('#rec');
      $$('.ask').forEach((b, k) => b.classList.toggle('on', k === i)); r.classList.add('fade');
      try {
        const d = await api('/demo/' + i);
        if (my !== seq) return;
        const sg = sendGet(d);
        $('#r-no').textContent = '#' + d.record.id.slice(2, 10); $('#r-no').href = '/record/' + d.record.id;
        $('#r-chain').textContent = d.chain;
        $('#r-plain').textContent = d.explanation;
        $('#r-send').textContent = sg.send; $('#r-get').textContent = sg.get; $('#r-gas').textContent = sg.fee;
        $('#r-v').dataset.v = d.verdict; $('#r-vt').textContent = d.verdict.toUpperCase(); $('#r-why').textContent = d.reason;
      } catch (e) { if (my === seq) { $('#r-plain').textContent = 'The simulation could not run: ' + e.message; $('#r-v').dataset.v = 'block'; $('#r-vt').textContent = 'ERROR'; $('#r-why').textContent = ''; } }
      r.classList.remove('fade');
    }
    $$('.ask').forEach(b => b.addEventListener('click', () => show(+b.dataset.i)));
    show(0);
    api('/stats').then(s => { $('#recline').innerHTML = `<span class="live"></span>${s.total.toLocaleString('en-US')} verdicts on record: ${s.by_verdict.pass || 0} pass, ${s.by_verdict.warn || 0} warn, ${s.by_verdict.block || 0} block. <a href="/record">Open the record</a>`; }).catch(() => { $('#recline').textContent = ''; });
  },

  async record() {
    const m = location.pathname.match(/^\/record\/(r_[a-z0-9]+)$/);
    if (m) return recordOne(m[1]);
    let verdict = 'all', before = null;
    const load = async (append) => {
      const q = new URLSearchParams({ verdict, chain: $('#f-chain').value, source: $('#f-src').value, limit: 50 });
      if (append && before) q.set('before', before);
      try {
        const j = await api('/records?' + q);
        const rows = j.records.map(r => `<tr class="click" data-id="${esc(r.id)}"><td title="${esc(iso(r.ts))}">${esc(ago(r.ts))}</td><td>${esc(r.chain)}</td><td>${vpill(r.verdict)}</td><td class="sum hide-m">${esc(r.summary)}${r.tx_status ? ` <span class="pill">TX ${esc(r.tx_status.toUpperCase())}</span>` : ''}</td><td class="mono small">${esc(r.hash.slice(0, 10))}…</td></tr>`).join('');
        if (append) $('#feed').insertAdjacentHTML('beforeend', rows); else $('#feed').innerHTML = rows || '<tr><td colspan="5" class="muted">No records for this filter yet.</td></tr>';
        before = j.records.length ? j.records[j.records.length - 1].ts : before;
        $('#more').hidden = j.records.length < 50;
        $('#feed-note').textContent = 'Updated ' + new Date().toLocaleTimeString([], { hour12: false });
      } catch (e) { $('#feed').innerHTML = `<tr><td colspan="5" class="muted">${esc(e.message)}</td></tr>`; }
    };
    $('#feed').addEventListener('click', e => { const tr = e.target.closest('tr[data-id]'); if (tr) location.href = '/record/' + tr.dataset.id; });
    $$('#vtabs .tab').forEach(b => b.addEventListener('click', () => { verdict = b.dataset.v; $$('#vtabs .tab').forEach(x => x.classList.toggle('on', x === b)); load(false); }));
    $('#f-chain').addEventListener('change', () => load(false));
    $('#f-src').addEventListener('change', () => load(false));
    $('#more').addEventListener('click', () => load(true));
    api('/stats').then(s => { $('#st-total').textContent = s.total.toLocaleString('en-US'); ['pass', 'warn', 'block'].forEach(v => $('#st-' + v).textContent = (s.by_verdict[v] || 0).toLocaleString('en-US')); }).catch(() => { });
    api('/digests?limit=24').then(j => {
      const an = j.anchor;
      $('#anc-line').innerHTML = an ? `Digests are written to <a href="${esc(an.contract_url)}" target="_blank" rel="noopener">the anchor contract</a> on ${esc(an.chain_name)}.` : 'Not written on chain yet; recompute any digest on <a href="/verify">Verify</a>.';
      const cell = d => !an ? '<span class="muted small">off-chain</span>' : d.anchor_ok === 1 ? `<a class="small" href="${esc(an.tx_url + d.anchor_tx)}" target="_blank" rel="noopener">tx ${esc(d.anchor_tx.slice(0, 10))}…</a>` : d.anchor_ok === 0 && d.anchor_tx ? `<a class="small err" href="${esc(an.tx_url + d.anchor_tx)}" target="_blank" rel="noopener">mismatch</a>` : String(d.anchor_tx || '').startsWith('pending:') ? '<span class="muted small">pending</span>' : an.last_anchored_hour && d.hour < an.last_anchored_hour ? '<span class="muted small">covered by a later hour</span>' : '<span class="muted small">not written yet</span>';
      $('#digests').innerHTML = j.digests.map(d => `<tr><td title="${esc(iso(d.hour_start))}">Hour #${esc(d.hour)} · closed ${esc(ago(d.hour_start + 3600))}</td><td>${esc(d.count)}</td><td class="mono small">${esc(d.digest.slice(0, 16))}…</td><td class="mono small hide-m">${esc(d.prev.slice(0, 16))}…</td><td>${cell(d)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">The first digest closes at the end of the first hour with records.</td></tr>';
    }).catch(e => { $('#digests').innerHTML = `<tr><td colspan="5" class="muted">${esc(e.message)}</td></tr>`; });
    load(false);
    setInterval(() => { if (!document.hidden && verdict === 'all' && !before) load(false); }, 15000);
  },

  async verify() {
    crosscheckPanel(); anchorPanel();
    const run = async k => {
      k = (k || '').trim(); if (!k) return;
      const out = $('#v-out'); out.hidden = false; $('#v-checks').innerHTML = '<li class="muted">Checking…</li>'; $('#v-kv').innerHTML = ''; $('#v-body').textContent = '';
      try {
        const j = await api('/verify/' + encodeURIComponent(k));
        if (!j.found) { $('#v-checks').innerHTML = '<li><b data-v="block" class="pill"></b>No record with this id or hash.</li>'; return; }
        const canon = canonical(j.body);
        const h = await sha(canon);
        const checks = [];
        checks.push([h === j.record.hash, 'Record hash recomputed in your browser matches the stored hash.']);
        checks.push([canon === j.canonical, 'Canonical body is byte-identical to what the server hashed.']);
        const inHour = j.hour_hashes.includes(j.record.hash);
        checks.push([inHour, `The record is one of ${j.hour_hashes.length} hashes of its hour.`]);
        if (j.digest) {
          const root = await sha(j.hour_hashes.join('\n'));
          const dg = await sha(`${j.digest.prev}:${j.digest.hour}:${j.hour_hashes.length}:${root}`);
          checks.push([root === j.digest.root, 'Hour root recomputed from those hashes matches.']);
          checks.push([dg === j.digest.digest, 'Chained hourly digest recomputed from the previous digest matches.']);
        } else checks.push([null, 'This hour is still open. Its digest is written when the hour ends.']);
        $('#v-checks').innerHTML = checks.map(([okk, t]) => `<li><b class="mono" data-v="${okk === null ? 'warn' : okk ? 'pass' : 'block'}">${okk === null ? 'OPEN' : okk ? 'OK' : 'FAIL'}</b>${esc(t)}</li>`).join('');
        const r = j.record;
        $('#v-kv').innerHTML = [['Id', `<a href="/record/${esc(r.id)}">${esc(r.id)}</a>`], ['Hash', esc(r.hash)], ['Verdict', vpill(r.verdict)], ['Chain', esc(r.chain)], ['Time', esc(iso(r.ts))], ['Hour', esc(j.hour)], ['Hour digest', j.digest ? esc(j.digest.digest) : 'open'], ['Signed tx', r.tx_hash ? esc(r.tx_hash) + ' (' + esc(r.tx_status) + ')' : 'none attached']].map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('');
        $('#v-body').textContent = canon;
        $('#v-cli').textContent = `ID=${r.id}\ncurl -s ${ORIGIN}/api/v1/verify/$ID | jq -j .canonical | sha256sum\ncurl -s ${ORIGIN}/api/v1/verify/$ID | jq -r .record.hash`;
        history.replaceState(null, '', '/verify?id=' + encodeURIComponent(r.id));
      } catch (e) { $('#v-checks').innerHTML = `<li>${esc(e.message)}</li>`; }
    };
    $('#v-go').addEventListener('click', () => run($('#v-in').value));
    $('#v-in').addEventListener('keydown', e => { if (e.key === 'Enter') run($('#v-in').value); });
    $('#v-latest').addEventListener('click', async () => { try { const j = await api('/records?limit=1&source=all'); if (j.records[0]) { $('#v-in').value = j.records[0].id; run(j.records[0].id); } } catch (e) { toast(e.message); } });
    const q = new URLSearchParams(location.search).get('id');
    if (q) { $('#v-in').value = q; run(q); }
  },

  async sign() {
    const token = location.pathname.replace(/^\/sign\/?/, '');
    const err = m => { $('#s-err').hidden = false; $('#s-err').textContent = m; };
    if (!token) { $('#s-title').textContent = 'No signing link.'; $('#s-lede').textContent = 'Signing links come from your AI agent or from the playground on the Developers page. They look like /sign/… and expire after 30 minutes.'; return; }
    let d;
    try { d = await api('/sign/' + encodeURIComponent(token)); } catch (e) { $('#s-title').textContent = 'This link does not work.'; return err(e.message); }
    if (d.expired) { $('#s-title').textContent = 'This link has expired.'; $('#s-lede').textContent = 'Signing links last 30 minutes. Ask your agent to prepare the transaction again.'; return; }
    $('#s-body').hidden = false;
    const sg = sendGet(d);
    $('#s-rec').textContent = '#' + d.record_id.slice(2, 10); $('#s-rec').href = '/record/' + d.record_id;
    $('#s-chain').textContent = d.chain.name;
    $('#s-plain').textContent = d.explanation;
    $('#s-send').textContent = sg.send; $('#s-get').textContent = sg.get; $('#s-gas').textContent = sg.fee;
    $('#s-v').dataset.v = d.verdict; $('#s-vt').textContent = d.verdict.toUpperCase(); $('#s-why').textContent = d.reason;
    const left = Math.max(0, Math.round((d.expires_at - Date.now() / 1000) / 60));
    $('#s-exp').textContent = `Re-simulated just now on block ${d.simulation?.block ?? '…'}. Link expires in ${left} min.`;
    $('#s-kv').innerHTML = [['Chain', esc(d.chain.name + ' (' + d.chain.id + ')')], ['From', d.tx.from ? esc(d.tx.from) : 'your connected wallet'], ['To', esc(d.tx.to || 'new contract')], ['Value', esc(d.tx.value_native)], ['Data', `<span class="small">${esc(d.tx.data.length > 300 ? d.tx.data.slice(0, 300) + '…' : d.tx.data)}</span>`]].map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('');
    if (d.verdict === 'block') { $('#s-connect').hidden = true; note($('#s-msg'), 'Blocked on the fresh check, so this page will not send it.', 'err'); return; }
    let acct = null;
    $('#s-connect').addEventListener('click', async () => {
      try {
        acct = await W.connect();
        if (d.tx.from && d.tx.from.toLowerCase() !== acct) note($('#s-msg'), `This transaction was prepared for ${short(d.tx.from)}. Your wallet is ${short(acct)}; the simulation may differ.`, '');
        await W.chain(d.chain.key);
        $('#s-acct').textContent = 'Connected ' + short(acct) + ' on ' + d.chain.name;
        $('#s-connect').hidden = true; $('#s-send-btn').hidden = false;
      } catch (e) { note($('#s-msg'), werr(e), 'err'); }
    });
    $('#s-send-btn').addEventListener('click', async () => {
      try {
        await W.chain(d.chain.key);
        const h = await W.send(d.tx, acct);
        note($('#s-msg'), 'Sent: ' + h + '. Attaching it to the record…', 'okk');
        const s = await api(`/records/${d.record_id}/submitted`, { tx_hash: h });
        $('#s-msg').innerHTML = `<p class="note okk">Transaction ${esc(short(h))}: ${esc(s.status)}. <a href="${esc(CHAINS[d.chain.key].explorer)}/tx/${esc(h)}" target="_blank" rel="noopener">Explorer</a> · <a href="/record/${esc(d.record_id)}">Record</a></p>`;
        $('#s-send-btn').disabled = true;
      } catch (e) { note($('#s-msg'), werr(e), 'err'); }
    });
  },

  async wallets() {
    let acct = null, plan = null;
    const out = $('#w-out');
    const connect = async () => { acct = await W.connect(); $('#w-acct').textContent = 'Owner ' + short(acct); return acct; };
    const link = (chain, h) => `<a href="${esc(CHAINS[chain].explorer)}/tx/${esc(h)}" target="_blank" rel="noopener">${esc(short(h))}</a>`;
    $('#w-connect').addEventListener('click', async () => { try { await connect(); } catch (e) { note(out, werr(e), 'err'); } });
    $('#w-plan').addEventListener('click', async () => {
      const agent = $('#w-agent').value.trim(), safe = $('#w-safe').value.trim();
      if (!isAddr(agent)) return note(out, 'Enter the agent address (0x and 40 hex characters).', 'err');
      if (safe && !isAddr(safe)) return note(out, 'The existing Safe address is not valid.', 'err');
      try {
        if (!acct) await connect();
        if (agent.toLowerCase() === acct) return note(out, 'The agent must be a different address from your wallet.', 'err');
        note(out, 'Planning and simulating…');
        const body = { chain: $('#w-chain').value, owner: acct, agent, limit: $('#w-limit').value.trim(), token: $('#w-token').value.trim() || 'native', reset_hours: Number($('#w-reset').value) };
        if (safe) body.safe = safe;
        plan = await api('/agent_wallet_plan', body);
        const s = plan.predicted_safe || plan.safe, rec = plan.create ? plan.create.record : plan.record, v = plan.create ? plan.create.verdict : plan.verdict;
        out.innerHTML = `<dl class="kv2"><dt>${plan.step === 'create' ? 'Predicted Safe' : 'Safe'}</dt><dd class="mono">${esc(s)}</dd><dt>Owner</dt><dd class="mono">${esc(plan.owner)} (only owner, 1 of 1)</dd><dt>Agent</dt><dd class="mono">${esc(plan.agent)} (module delegate, not an owner)</dd><dt>Limit</dt><dd>${esc(plan.limit.amount)} ${esc(plan.limit.symbol)} ${plan.limit.reset_hours ? 'every ' + esc(plan.limit.reset_hours) + ' h' : 'one-time'}</dd><dt>AllowanceModule</dt><dd class="mono">${esc(plan.module)}</dd><dt>Check</dt><dd>${vpill(v)} <a href="/record/${esc(rec.id)}">record</a></dd></dl><p class="muted small out">${esc(plan.why)}</p>`;
        $('#w-create').hidden = plan.step !== 'create' || v === 'block';
        $('#w-config').hidden = v === 'block';
        $('#w-config').textContent = plan.step === 'create' ? '2. Turn on the limit' : (plan.module_enabled ? 'Update the limit' : 'Turn on the limit');
      } catch (e) { note(out, werr(e), 'err'); }
    });
    $('#w-revoke').addEventListener('click', async () => {
      const agent = $('#w-agent').value.trim(), safe = $('#w-safe').value.trim();
      if (!isAddr(safe)) return note(out, 'Enter your Safe in EXISTING SAFE to remove an agent from it.', 'err');
      if (!isAddr(agent)) return note(out, 'Enter the agent address to remove.', 'err');
      try {
        if (!acct) await connect();
        note(out, 'Preparing the removal…');
        const r = await api('/agent_wallet_plan', { chain: $('#w-chain').value, owner: acct, agent, safe, revoke: true });
        out.innerHTML = `<dl class="kv2"><dt>Safe</dt><dd class="mono">${esc(r.safe)}</dd><dt>Remove agent</dt><dd class="mono">${esc(r.agent)}</dd><dt>Check</dt><dd>${vpill(r.verdict)} <a href="/record/${esc(r.record.id)}">record</a></dd></dl><p class="muted small out">${esc(r.why)}</p>`;
        if (r.verdict === 'block') return;
        await W.chain(r.chain);
        const h = await W.send(r.tx, acct);
        out.insertAdjacentHTML('beforeend', `<p class="note okk">Removal sent: ${link(r.chain, h)}. Look up the Safe below once it confirms.</p>`);
        $('#l-chain').value = r.chain; $('#l-safe').value = safe;
      } catch (e) { note(out, werr(e), 'err'); }
    });
    $('#w-create').addEventListener('click', async () => {
      try {
        await W.chain(plan.chain);
        const h = await W.send(plan.create.tx, acct);
        const s = await api(`/records/${plan.create.record.id}/submitted`, { tx_hash: h }).catch(() => ({ status: 'sent' }));
        out.insertAdjacentHTML('beforeend', `<p class="note okk">Creation sent: ${link(plan.chain, h)} (${esc(s.status)}). When it confirms, press 2 to turn on the limit.</p>`);
      } catch (e) { note(out, werr(e), 'err'); }
    });
    $('#w-config').addEventListener('click', async () => {
      try {
        const safe = plan.predicted_safe || plan.safe;
        const st = await api(`/safe?chain=${plan.chain}&safe=${safe}`);
        if (!st.deployed) return out.insertAdjacentHTML('beforeend', '<p class="note err">The Safe does not exist yet. Wait until the creation confirms, then press 2 again.</p>');
        const tx = plan.step === 'create' ? plan.configure.tx : plan.tx;
        await W.chain(plan.chain);
        const h = await W.send(tx, acct);
        out.insertAdjacentHTML('beforeend', `<p class="note okk">Limit transaction sent: ${link(plan.chain, h)}. Look up the Safe below to see the allowance once it confirms.</p>`);
        $('#l-chain').value = plan.chain; $('#l-safe').value = safe;
      } catch (e) { note(out, werr(e), 'err'); }
    });
    $('#l-go').addEventListener('click', async () => {
      const o = $('#l-out'); const safe = $('#l-safe').value.trim(); const chain = $('#l-chain').value;
      if (!isAddr(safe)) return note(o, 'Enter a Safe address.', 'err');
      note(o, 'Reading the chain…');
      try {
        const [s, a] = await Promise.all([api(`/safe?chain=${chain}&safe=${safe}`), api(`/allowance?chain=${chain}&safe=${safe}`)]);
        if (!s.deployed) return note(o, 'No contract at this address on ' + CHAINS[chain].name + '.', 'err');
        if (!s.is_safe) return note(o, 'This address is a contract but not a Safe.', 'err');
        const ag = !a.module_enabled ? 'AllowanceModule not enabled: no agent can spend without an owner signature.' : a.delegates.length ? a.delegates.map(d => `<span class="mono">${esc(short(d.agent))}</span>${d.is_owner ? ' <b class="err">is also an owner, limit does not bind</b>' : ''}: ` + (d.allowances.map(x => `${esc(x.left)} of ${esc(x.limit)} ${esc(x.symbol)} left${x.reset_hours ? ', resets every ' + esc(x.reset_hours) + ' h' : ''}`).join('; ') || 'no allowance')).join('<br>') : 'Module enabled, no agents.';
        o.innerHTML = `<dl class="kv2"><dt>Version</dt><dd>${esc(s.version)}</dd><dt>Owners</dt><dd>${s.owners.map(esc).join('<br>')}</dd><dt>Threshold</dt><dd>${esc(s.threshold)} of ${s.owners.length}</dd><dt>Balance</dt><dd>${esc(s.balance)}</dd><dt>Agents</dt><dd>${a.module_enabled ? ag : esc(ag)}</dd></dl>`;
      } catch (e) { note(o, e.message, 'err'); }
    });
  },

  async developers() {
    connectTabs();
    const chainSel = $('#t-chain'); chainSel.value = 'base';
    const body = () => { const b = { chain: chainSel.value, to: $('#t-to').value.trim(), value: $('#t-value').value.trim() || '0', data: $('#t-data').value.trim() || '0x' }; const f = $('#t-from').value.trim(); if (f) b.from = f; return b; };
    const show = (d, link) => {
      const sg = sendGet(d);
      $('#t-out').innerHTML = `<article class="rec"><div class="rec-top"><b><i></i>Record <a href="/record/${esc(d.record.id)}">#${esc(d.record.id.slice(2, 10))}</a></b><span>${esc(d.tx.chain)}</span></div><p class="plain">${esc(d.explanation)}</p><dl class="kv"><div><dt>You send</dt><dd>${esc(sg.send)}</dd></div><div><dt>You get</dt><dd>${esc(sg.get)}</dd></div><div><dt>Network fee</dt><dd>${esc(sg.fee)}</dd></div></dl><div class="verdict" data-v="${esc(d.verdict)}"><i></i><b>${esc(d.verdict.toUpperCase())}</b><span>${esc(d.reason)}</span></div></article>${d.rules.length ? `<ul class="chk out">${d.rules.map(r => `<li><b data-v="${esc(r.level)}">${esc(r.level.toUpperCase())}</b><span><span class="mono small">${esc(r.id)}</span> ${esc(r.message)}</span></li>`).join('')}</ul>` : ''}${link !== undefined ? (link ? `<p class="note okk">Signing link (30 min): <a href="${esc(link)}">${esc(link)}</a></p>` : '<p class="note err">Blocked transactions get no signing link.</p>') : ''}<details class="out"><summary class="muted small">Raw response</summary><pre class="raw">${esc(JSON.stringify(d, null, 2))}</pre></details>`;
    };
    $('#t-go').addEventListener('click', async () => { note($('#t-out'), 'Simulating on the latest block…'); try { show(await api('/risk_check', body())); } catch (e) { note($('#t-out'), e.message, 'err'); } });
    $('#t-prep').addEventListener('click', async () => { note($('#t-out'), 'Simulating on the latest block…'); try { const d = await api('/prepare', body()); show(d, d.sign_url); } catch (e) { note($('#t-out'), e.message, 'err'); } });
    api('/x402').then(x => {
      $('#x4-kv').innerHTML = x.enabled ? x.accepts.map(a => `<dt>${esc(a.asset === 'native' ? 'Native (' + a.extra.symbol + ')' : a.scheme === 'exact' ? 'x402 exact (' + a.network + ')' : 'Token')}</dt><dd>${esc(a.extra.price || a.maxAmountRequired)} per call${a.extra.discount_bps ? ' · ' + (a.extra.discount_bps / 100) + '% discount' : ''} · pay to <span class="mono">${esc(short(a.payTo))}</span> on ${esc(a.network)}</dd>`).join('') : `<dt>Status</dt><dd>${esc(x.note)}</dd>`;
    }).catch(e => { $('#x4-kv').innerHTML = `<dt>Error</dt><dd>${esc(e.message)}</dd>`; });
    api('/tools').then(j => { $('#toolgrid').innerHTML = j.tools.map(t => `<div><b>${esc(t.name)}</b><p>${esc(t.description)}</p></div>`).join(''); }).catch(e => { $('#toolgrid').innerHTML = `<div><p>${esc(e.message)}</p></div>`; });
    api('/chains').then(j => { $('#status-rows').innerHTML = j.chains.map(c => `<tr><td><span class="live${c.ok ? '' : ' off'}"></span>${esc(c.name)}</td><td>${esc(c.id)}</td><td class="mono">${c.block ? Number(c.block).toLocaleString('en-US') : '—'}</td><td class="mono hide-m">${esc(c.gas_gwei ?? '—')}</td><td>${c.trace ? 'yes' : 'not yet'}</td></tr>`).join(''); }).catch(() => { });
  },

  async token() {
    let acct = null;
    Promise.all([api('/config'), api('/x402').catch(() => ({ enabled: false }))]).then(([c, x]) => {
      const tok = (x.accepts || []).find(a => a.asset !== 'native' && a.scheme === 'onchain-tx'), nat = (x.accepts || []).find(a => a.asset === 'native');
      const rows = [['Contract', c.token && c.token.address ? c.token.address : 'Posted at launch'], ['Holder tier', c.features.holder_tier ? `Active: hold at least ${c.token.tier_min} to get ${c.limits.holder_requests_per_minute} requests a minute` : 'Opens when the token is live'],
        ['Pay per call in HYPE', nat ? nat.extra.price + ' per call' : 'Not on yet'], ['Pay per call in the token', tok ? tok.extra.price + ' per call' + (tok.extra.discount_bps ? ` (${tok.extra.discount_bps / 100}% below the HYPE price)` : '') : 'Not on yet'], ['Fee share to holders', 'None']];
      $('#tok-kv').innerHTML = rows.map(([a, b]) => `<dt>${esc(a)}</dt><dd${/^0x/.test(b) ? ' class="mono"' : ''}>${esc(b)}</dd>`).join('');
      if (c.token && c.token.address) $('#ca').textContent = c.token.address;
    }).catch(e => { $('#tok-kv').innerHTML = `<dt>Error</dt><dd>${esc(e.message)}</dd>`; });
    $('#tier-go').addEventListener('click', async () => {
      const out = $('#tier-out');
      try {
        acct = acct || await W.connect(); $('#tier-acct').textContent = short(acct);
        const m = await api('/tier', { address: acct });
        note(out, 'Sign the message in your wallet. It costs no gas and approves nothing.');
        const sig = await W.sign(m.message, acct);
        const r = await api('/tier', { address: acct, nonce: m.nonce, expires: m.expires, signature: sig });
        note(out, r.active ? `Tier: ${r.tier}. Balance ${r.balance}.` : 'Signature checked. ' + r.reason, 'okk');
      } catch (e) { note(out, werr(e), 'err'); }
    });
  },

  async burns() {
    try {
      const b = await api('/burns');
      if (!b.enabled) { ['#b-count', '#b-total', '#b-direct', '#b-head'].forEach(k => $(k).textContent = '—'); $('#b-rows').innerHTML = '<tr><td colspan="5" class="muted">The token is not live yet. Once its contract is set, every transfer to the zero or dead address appears here with its transaction.</td></tr>'; return; }
      const sym = b.symbol ? ' ' + b.symbol : '';
      $('#b-count').textContent = b.count.toLocaleString('en-US'); $('#b-total').textContent = amt(b.total, 2) + sym; $('#b-direct').textContent = amt(b.total_via_burn, 2) + sym; $('#b-head').textContent = b.head.toLocaleString('en-US');
      $('#b-rows').innerHTML = b.burns.map(x => `<tr><td title="${x.time ? esc(iso(x.time)) : ''}">${x.time ? esc(ago(x.time)) : '#' + esc(x.block)}</td><td class="mono">${esc(amt(x.amount, 4))}${esc(sym)}</td><td class="mono small hide-m">${esc(short(x.from))}</td><td class="small">${esc(x.method)}</td><td><a class="mono small" href="${esc(x.explorer)}" target="_blank" rel="noopener">${esc(x.tx.slice(0, 10))}…</a></td></tr>`).join('') || '<tr><td colspan="5" class="muted">No transfers to the zero or dead address yet.</td></tr>';
      $('#b-rule').textContent = b.rule;
    } catch (e) { $('#b-rows').innerHTML = `<tr><td colspan="5" class="muted">${esc(e.message)}</td></tr>`; }
  },

  async transparency() {
    api('/anchor').then(a => { $('#tr-anc').innerHTML = anchorRows(a); }).catch(e => { $('#tr-anc').innerHTML = `<dt>Error</dt><dd>${esc(e.message)}</dd>`; });
    try {
      const c = await api('/config');
      $('#tr-safe').innerHTML = [['Safe factory v1.4.1', c.safe.factory], ['Safe singleton', c.safe.singleton], ['SafeL2 singleton', c.safe.singletonL2], ['Fallback handler', c.safe.fallbackHandler], ['AllowanceModule v0.1.1', c.safe.allowanceModule], ['MultiSendCallOnly v1.4.1', c.safe.multiSendCallOnly]].map(([a, b]) => `<dt>${esc(a)}</dt><dd>${esc(b)}</dd>`).join('');
      $('#tr-chains').innerHTML = c.chains.map(x => `<tr><td>${esc(x.name)}</td><td>${esc(x.id)}</td><td>${x.trace ? 'yes' : 'not yet'}</td><td class="hide-m"><a href="${esc(x.explorer)}" target="_blank" rel="noopener">${esc(x.explorer.replace('https://', ''))}</a></td></tr>`).join('');
      $('#tr-check').addEventListener('click', async () => {
        const out = $('#tr-out'); note(out, 'Reading code on every chain…');
        const rows = await Promise.all(c.chains.map(async x => { try { const s = await api(`/safe?chain=${x.key}&safe=${c.safe.factory}`); return [x, s.deployed]; } catch { return [x, null]; } }));
        out.innerHTML = '<ul class="chk">' + rows.map(([x, okk]) => `<li><b data-v="${okk ? 'pass' : 'block'}">${okk ? 'OK' : 'NO'}</b>Factory code present on ${esc(x.name)} · <a href="${esc(x.explorer)}/address/${esc(c.safe.factory)}" target="_blank" rel="noopener">explorer</a></li>`).join('') + '</ul>';
      });
    } catch (e) { $('#tr-safe').innerHTML = `<dt>Error</dt><dd>${esc(e.message)}</dd>`; }
  },
};

function anchorRows(a) {
  if (!a.enabled) return `<dt>Status</dt><dd>${esc(a.note)}</dd>`;
  const r = [['Status', 'Live on ' + a.chain + (a.mode === 'auto' ? ', written automatically every hour' : ', written by the owner wallet')], ['Contract', `<a class="mono" href="${esc(a.explorer)}" target="_blank" rel="noopener">${esc(a.contract)}</a>`, 1],
    ['Owner', a.owner || '—'], ['Poster', a.poster || '—'], ['Last hour on chain', a.last_onchain_hour ? '#' + a.last_onchain_hour : 'none yet'], ['Hours anchored and matching', String(a.anchored_hours)], ['Pending', a.pending ? `Hour #${a.pending.hour} · ${a.pending.digest.slice(0, 16)}…` : 'nothing']];
  return r.map(([k, v, raw]) => `<dt>${esc(k)}</dt><dd${/^0x/.test(v) ? ' class="mono"' : ''}>${raw ? v : esc(v)}</dd>`).join('');
}

function anchorPanel() {
  let st = null;
  const load = () => api('/anchor').then(a => { st = a; $('#anc-kv').innerHTML = anchorRows(a); $('#anc-act').hidden = !(a.enabled && a.mode !== 'auto' && a.pending); }).catch(e => { $('#anc-kv').innerHTML = `<dt>Error</dt><dd>${esc(e.message)}</dd>`; });
  load();
  $('#anc-go').addEventListener('click', async () => {
    const out = $('#anc-out');
    try {
      if (!st || !st.pending) return note(out, 'Nothing pending.');
      const acct = await W.connect();
      const allowed = [st.owner, st.poster].filter(Boolean).map(x => x.toLowerCase());
      if (allowed.length && !allowed.includes(acct)) return note(out, 'This wallet is not the owner or poster of the anchor contract.', 'err');
      if (CHAINS[st.pending.tx.chain] && CHAINS[st.pending.tx.chain].id === st.chain_id) await W.chain(st.pending.tx.chain);
      note(out, 'Confirm the transaction in your wallet. It writes hour #' + st.pending.hour + ' and moves no funds.');
      const h = await W.send(st.pending.tx, acct);
      note(out, 'Sent: ' + h + '. It shows here once the chain includes it.', 'okk'); setTimeout(load, 8000);
    } catch (e) { note(out, werr(e), 'err'); }
  });
}

function crosscheckPanel() {
  const run = async fresh => {
    $('#xc-note').textContent = 'Reading every chain…';
    try {
      const j = await api('/crosscheck' + (fresh ? '?t=' + Date.now() : ''));
      const hs = h => h ? (typeof h === 'number' ? h.toLocaleString('en-US') : String(h).slice(0, 12) + '…') : '—';
      $('#xc-rows').innerHTML = j.chains.map(c => !c.checks.length ? `<tr><td>${esc(c.name)}</td><td colspan="4" class="muted small">${esc(c.note || 'unavailable')}</td><td><b class="pill" data-v="warn">UNAVAILABLE</b></td></tr>` : c.checks.map((k, i) => `<tr>${i ? '<td></td>' : `<td>${esc(c.name)}<br><span class="muted small">${esc(c.sources.a)} · ${esc(c.sources.b)}</span></td>`}<td class="small">${esc(k.what)}</td><td class="mono small hide-m">${esc(hs(k.a))}</td><td class="mono small hide-m">${esc(hs(k.b))}</td><td class="mono small hide-m">${k.explorer_used ? esc(hs(k.explorer)) : '<span class="muted">—</span>'}</td><td><b class="pill" data-v="${k.match === null ? 'warn' : k.match ? 'pass' : 'block'}">${k.match === null ? 'NO ANSWER' : k.match ? 'MATCH' : 'MISMATCH'}</b></td></tr>`).join('')).join('');
      $('#xc-note').textContent = (j.all_match ? 'All sources agree. ' : 'Some sources disagree or did not answer. ') + 'Read ' + ago(j.at) + '.';
    } catch (e) { $('#xc-rows').innerHTML = `<tr><td colspan="6" class="muted">${esc(e.message)}</td></tr>`; $('#xc-note').textContent = 'Could not read right now.'; }
  };
  run(false);
  $('#xc-go').addEventListener('click', () => run(true));
}

async function recordOne(id) {
  $('#rec-list').hidden = true; $('#rec-one').hidden = false;
  try {
    const r = await api('/records/' + id);
    $('#one-title').textContent = 'Record ' + r.id.slice(2, 10);
    $('#one-sum').textContent = r.summary || '';
    const ex = CHAINS[r.chain]?.explorer;
    $('#one-kv').innerHTML = [['Verdict', vpill(r.verdict)], ['Rules', r.rules.length ? r.rules.map(esc).join(', ') : 'none fired'], ['Chain', esc(r.chain)], ['Kind', esc(r.kind)], ['Target', r.target ? `<a href="${esc(ex)}/address/${esc(r.target)}" target="_blank" rel="noopener">${esc(r.target)}</a>` : '—'], ['Time', esc(iso(r.ts)) + ' · ' + esc(ago(r.ts))], ['Source', esc(r.source)], ['Request hash', esc(r.payload_hash)], ['Record hash', esc(r.hash)], ['Signed tx', r.tx_hash ? `<a href="${esc(ex)}/tx/${esc(r.tx_hash)}" target="_blank" rel="noopener">${esc(r.tx_hash)}</a> (${esc(r.tx_status)})` : 'none attached'], ['Id', esc(r.id)]].map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('');
    $('#one-verify').href = '/verify?id=' + encodeURIComponent(r.id);
    $('#one-json').href = '/api/v1/records/' + encodeURIComponent(r.id);
  } catch (e) { $('#one-title').textContent = 'Record not found'; $('#one-sum').textContent = e.message; }
}

function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}
async function sha(s) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }

const key = document.body.dataset.page;
if (pages[key]) pages[key]().catch(e => console.warn(e));
})();
