/* ── State ─────────────────────────────────────────────────────────────────── */
let me        = null;
let markets   = [];
let activeMkt = null;
let activePos = 'yes';
let oddsFormat = localStorage.getItem('oddsFormat') || 'cents'; // cents | pct | decimal | american

/* ── Boot ──────────────────────────────────────────────────────────────────── */
(async () => {
  try {
    const r = await fetch('/api/me');
    if (!r.ok) return (window.location.href = '/');
    me = await r.json();
    document.getElementById('nav-user').textContent    = me.username;
    document.getElementById('credits-val').textContent = fmt(me.credits);
    initOddsPicker();
    await loadMarkets();
  } catch {
    window.location.href = '/';
  }
})();

/* ── Odds formatting ────────────────────────────────────────────────────────── */
function formatOdds(price) {
  switch (oddsFormat) {
    case 'pct':      return `${price}%`;
    case 'decimal':  return parseFloat((100 / price).toFixed(2)) + 'x';
    case 'american': {
      const p = price / 100;
      if (p >= 0.5) return `${Math.round(-(p / (1 - p)) * 100)}`;
      else          return `+${Math.round(((1 - p) / p) * 100)}`;
    }
    default:         return `${price}¢`; // cents
  }
}

function initOddsPicker() {
  // Set initial active button
  document.querySelectorAll('.odds-opt').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.fmt === oddsFormat);
    btn.addEventListener('click', () => {
      oddsFormat = btn.dataset.fmt;
      localStorage.setItem('oddsFormat', oddsFormat);
      document.querySelectorAll('.odds-opt').forEach(b => b.classList.toggle('active', b.dataset.fmt === oddsFormat));
      updatePreview();
      loadMarkets();              // re-render cards
      if (activeMkt) { refreshTradePick(); refreshSummary(); } // update open modal
    });
  });
  updatePreview();
}

function updatePreview() {
  document.getElementById('preview-yes').textContent = `YES ${formatOdds(50)}`;
  document.getElementById('preview-no').textContent  = `NO ${formatOdds(50)}`;
}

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
          YES&nbsp;${formatOdds(m.yes_price)}
        </button>
        <button class="price-btn price-no" ${!open ? 'disabled' : ''}
          onclick="${open ? `event.stopPropagation();openTrade(${m.id},'no')` : 'event.stopPropagation()'}">
          NO&nbsp;${formatOdds(m.no_price)}
        </button>
      </div>
      <div class="card-footer">
        <span><span class="status-dot ${dotCls}"></span>&nbsp;${statusLabel}${resultTag}</span>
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

    if (cat === 'mybets') {
      document.getElementById('markets-view').classList.add('hidden');
      document.getElementById('mybets-view').classList.remove('hidden');
      loadMyBets();
    } else {
      document.getElementById('markets-view').classList.remove('hidden');
      document.getElementById('mybets-view').classList.add('hidden');
      document.querySelectorAll('.mkt-section').forEach(s => {
        const id = s.id.replace('sec-', '');
        s.style.display = (cat === 'all' || cat === id) ? 'block' : 'none';
      });
    }
  });
});

/* ── My Bets ────────────────────────────────────────────────────────────────── */
async function loadMyBets() {
  const el = document.getElementById('bets-content');
  el.innerHTML = '<p style="color:var(--text-3);font-size:0.85rem;">Loading…</p>';

  const r     = await fetch('/api/trades/mine');
  const trades = await r.json();

  if (!trades.length) {
    el.innerHTML = `
      <div class="empty" style="padding:3rem 1rem;">
        <div class="empty-icon">🎯</div>
        <div class="empty-title">No bets yet</div>
        <div class="empty-sub">Go place your first trade!</div>
      </div>`;
    return;
  }

  el.innerHTML = `<div class="bets-grid">${trades.map(betRowHTML).join('')}</div>`;
}

function betRowHTML(t) {
  const cost       = (t.shares * t.price / 100).toFixed(2);
  const isSettled  = t.market_status === 'settled';
  const won        = isSettled && t.result === t.position;
  const lost       = isSettled && t.result && t.result !== t.position;
  const payout     = won ? (t.shares * 1.0).toFixed(2) : '—';
  const resultCls  = won ? 'result-win' : lost ? 'result-loss' : 'result-open';
  const resultText = won ? `+$${payout} Won` : lost ? 'Lost' : t.market_status === 'closed' ? 'Closed' : 'Open';

  return `
    <div class="bet-row">
      <div>
        <div class="bet-market">${esc(t.title)}</div>
        <div class="bet-meta">
          <span class="badge badge-${t.category}" style="font-size:0.65rem;padding:0.15rem 0.4rem;">${CAT_LABEL[t.category] || t.category}</span>
          &nbsp;${new Date(t.created_at).toLocaleDateString()}
        </div>
      </div>
      <span class="bet-position bet-pos-${t.position}">${t.position.toUpperCase()}</span>
      <div class="bet-amount">
        <div style="font-weight:700;color:var(--text);">${t.shares} shares</div>
        <div>@ ${formatOdds(t.price)} · $${cost}</div>
      </div>
      <div class="bet-result ${resultCls}">${resultText}</div>
    </div>`;
}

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
  yBtn.textContent = `YES ${formatOdds(activeMkt.yes_price)}`;
  nBtn.textContent = `NO  ${formatOdds(activeMkt.no_price)}`;
  yBtn.classList.toggle('selected', activePos === 'yes');
  nBtn.classList.toggle('selected', activePos === 'no');
}

function refreshSummary() {
  if (!activeMkt) return;
  const price    = activePos === 'yes' ? activeMkt.yes_price : activeMkt.no_price;
  const shares   = parseInt(document.getElementById('tm-shares').value) || 0;
  const subtotal = shares * price / 100;
  const fee      = subtotal * 0.05;
  const total    = subtotal + fee;

  document.getElementById('tm-price').textContent    = formatOdds(price);
  document.getElementById('tm-subtotal').textContent = `$${subtotal.toFixed(2)}`;
  document.getElementById('tm-fee').textContent      = `$${fee.toFixed(2)}`;
  document.getElementById('tm-balance').textContent  = fmt(me.credits);
  document.getElementById('tm-total').textContent    = `$${total.toFixed(2)}`;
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

  const price    = activePos === 'yes' ? activeMkt.yes_price : activeMkt.no_price;
  const subtotal = shares * price / 100;
  const total    = subtotal * 1.05;
  if (total > me.credits) return showTmErr('Insufficient credits (including 5% fee).');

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
      me.credits -= parseFloat(d.total);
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

/* ── Settings modal ────────────────────────────────────────────────────────── */
document.getElementById('settings-btn').onclick = () =>
  document.getElementById('settings-modal').classList.remove('hidden');

/* ── Logout ────────────────────────────────────────────────────────────────── */
document.getElementById('logout-btn').onclick = async () => {
  await fetch('/api/logout', { method: 'POST' });
  window.location.href = '/';
};

/* ── Helpers ───────────────────────────────────────────────────────────────── */
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

document.querySelectorAll('.modal-bg').forEach(bg => {
  bg.addEventListener('click', e => { if (e.target === bg) bg.classList.add('hidden'); });
});

function fmt(n) { return `$${parseFloat(n).toFixed(2)}`; }
function esc(s) {
  return String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
