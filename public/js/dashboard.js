/* ── State ─────────────────────────────────────────────────────────────────── */
let me      = null;   // current user
let markets = [];     // all loaded markets
let activeMkt = null; // market open in trade modal
let activePos = 'yes';

/* ── Boot ──────────────────────────────────────────────────────────────────── */
(async () => {
  try {
    const r = await fetch('/api/me');
    if (!r.ok) return (window.location.href = '/');
    me = await r.json();
    document.getElementById('nav-user').textContent    = me.username;
    document.getElementById('credits-val').textContent = fmt(me.credits);
    await loadMarkets();
  } catch {
    window.location.href = '/';
  }
})();

/* ── Load & render markets ─────────────────────────────────────────────────── */
async function loadMarkets() {
  const r = await fetch('/api/markets');
  markets = await r.json();

  renderGrid('grid-sports',  markets.filter(m => m.category === 'sports'));
  renderGrid('grid-school',  markets.filter(m => m.category === 'school'));
  renderGrid('grid-mention', markets.filter(m => m.category === 'mention'));
}

function renderGrid(gridId, list) {
  const el = document.getElementById(gridId);
  if (!list.length) {
    el.innerHTML = `
      <div class="empty">
        <div class="empty-icon">📊</div>
        <div class="empty-title">No markets yet</div>
        <div class="empty-sub">Check back soon</div>
      </div>`;
    return;
  }
  el.innerHTML = list.map(cardHTML).join('');
}

const CAT_LABEL = { sports: 'Sports', school: 'School', mention: 'Mention' };

function cardHTML(m) {
  const open = m.status === 'open';
  const dotCls = { open: 'dot-open', closed: 'dot-closed', settled: 'dot-settled' }[m.status] || '';
  const statusLabel = m.status.charAt(0).toUpperCase() + m.status.slice(1);
  const resultTag   = m.result ? ` — ${m.result.toUpperCase()}` : '';

  return `
    <div class="mkt-card" onclick="openTrade(${m.id})">
      <div class="card-top">
        <div class="card-title">${esc(m.title)}</div>
        <span class="badge badge-${m.category}">${CAT_LABEL[m.category] || m.category}</span>
      </div>
      ${m.description ? `<div class="card-desc">${esc(m.description)}</div>` : ''}
      <div class="card-prices">
        <button class="price-btn price-yes" ${!open ? 'disabled' : ''}
          onclick="${open ? `event.stopPropagation();openTrade(${m.id},'yes')` : 'event.stopPropagation()'}">
          YES&nbsp;${m.yes_price}¢
        </button>
        <button class="price-btn price-no" ${!open ? 'disabled' : ''}
          onclick="${open ? `event.stopPropagation();openTrade(${m.id},'no')` : 'event.stopPropagation()'}">
          NO&nbsp;${m.no_price}¢
        </button>
      </div>
      <div class="card-footer">
        <span><span class="status-dot ${dotCls}"></span>${statusLabel}${resultTag}</span>
        <span>${new Date(m.created_at).toLocaleDateString()}</span>
      </div>
    </div>`;
}

/* ── Category tabs ─────────────────────────────────────────────────────────── */
document.querySelectorAll('.cat-tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.cat-tab').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const cat = btn.dataset.cat;
    document.querySelectorAll('.mkt-section').forEach(s => {
      const id = s.id.replace('sec-', '');
      s.style.display = (cat === 'all' || cat === id) ? 'block' : 'none';
    });
  });
});

/* ── Trade modal ───────────────────────────────────────────────────────────── */
function openTrade(marketId, pos = 'yes') {
  activeMkt = markets.find(m => m.id === marketId);
  if (!activeMkt || activeMkt.status !== 'open') return;
  activePos = pos;

  document.getElementById('tm-title').textContent = activeMkt.title;
  const desc = document.getElementById('tm-desc');
  desc.textContent = activeMkt.description || '';
  desc.style.display = activeMkt.description ? 'block' : 'none';

  document.getElementById('tm-shares').value = 10;
  document.getElementById('tm-err').className = 'hidden';

  refreshTradePick();
  refreshSummary();
  document.getElementById('trade-modal').classList.remove('hidden');
}

function setPos(pos) {
  activePos = pos;
  refreshTradePick();
  refreshSummary();
}

function refreshTradePick() {
  const yBtn = document.getElementById('tm-yes');
  const nBtn = document.getElementById('tm-no');
  yBtn.textContent = `YES ${activeMkt.yes_price}¢`;
  nBtn.textContent = `NO  ${activeMkt.no_price}¢`;
  yBtn.classList.toggle('selected', activePos === 'yes');
  nBtn.classList.toggle('selected', activePos === 'no');
}

function refreshSummary() {
  if (!activeMkt) return;
  const price  = activePos === 'yes' ? activeMkt.yes_price : activeMkt.no_price;
  const shares = parseInt(document.getElementById('tm-shares').value) || 0;
  const cost   = shares * price / 100;
  document.getElementById('tm-price').textContent   = `${price}¢`;
  document.getElementById('tm-balance').textContent = fmt(me.credits);
  document.getElementById('tm-total').textContent   = `$${cost.toFixed(2)}`;
}

document.getElementById('tm-cancel').onclick = () =>
  document.getElementById('trade-modal').classList.add('hidden');

document.getElementById('trade-modal').addEventListener('click', e => {
  if (e.target === document.getElementById('trade-modal'))
    document.getElementById('trade-modal').classList.add('hidden');
});

document.getElementById('tm-confirm').onclick = async () => {
  const shares = parseInt(document.getElementById('tm-shares').value);
  if (!shares || shares < 1) return showTmErr('Enter a valid number of shares.');

  const price = activePos === 'yes' ? activeMkt.yes_price : activeMkt.no_price;
  const cost  = shares * price / 100;
  if (cost > me.credits) return showTmErr('Insufficient credits.');

  const btn = document.getElementById('tm-confirm');
  btn.disabled = true;

  try {
    const r = await fetch('/api/trades', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ market_id: activeMkt.id, position: activePos, shares })
    });
    const d = await r.json();
    if (r.ok) {
      me.credits -= parseFloat(d.cost);
      document.getElementById('credits-val').textContent = fmt(me.credits);
      document.getElementById('trade-modal').classList.add('hidden');
      await loadMarkets();
    } else {
      showTmErr(d.error || 'Trade failed.');
    }
  } catch {
    showTmErr('Connection error.');
  }
  btn.disabled = false;
};

function showTmErr(msg) {
  const el = document.getElementById('tm-err');
  el.textContent = msg;
  el.className = 'alert alert-error';
}

/* ── Logout ────────────────────────────────────────────────────────────────── */
document.getElementById('logout-btn').onclick = async () => {
  await fetch('/api/logout', { method: 'POST' });
  window.location.href = '/';
};

/* ── Helpers ───────────────────────────────────────────────────────────────── */
function fmt(n) { return `$${parseFloat(n).toFixed(2)}`; }
function esc(s) {
  return String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
