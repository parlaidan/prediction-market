/* ── State ─────────────────────────────────────────────────────────────────── */
let me        = null;
let markets   = [];
let activeMkt = null;
let activePos = 'yes';
let oddsFormat = localStorage.getItem('oddsFormat') || 'cents';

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
    // Show only sports section on initial load
    showOnlySection('sports');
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
    default: return `${price}c`;
  }
}

function initOddsPicker() {
  document.querySelectorAll('.odds-opt').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.fmt === oddsFormat);
    btn.addEventListener('click', () => {
      oddsFormat = btn.dataset.fmt;
      localStorage.setItem('oddsFormat', oddsFormat);
      document.querySelectorAll('.odds-opt').forEach(b => b.classList.toggle('active', b.dataset.fmt === oddsFormat));
      updatePreview();
      loadMarkets();
      if (activeMkt) { refreshTradePick(); refreshSummary(); }
    });
  });
  updatePreview();
}

function updatePreview() {
  document.getElementById('preview-yes').textContent = `YES ${formatOdds(50)}`;
  document.getElementById('preview-no').textContent  = `NO ${formatOdds(50)}`;
}

/* ── Markets ─────────────────────────────────────────────────────────────────── */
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
        <div class="empty-icon-txt">—</div>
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

  // Use live best-bid from order book if available, otherwise admin price
  const yesP = m.best_yes_bid ?? m.yes_price;
  const noP  = m.best_no_bid  ?? m.no_price;

  return `
    <div class="mkt-card" onclick="openOrder(${m.id})">
      <div class="card-top">
        <div class="card-title">${esc(m.title)}</div>
        <span class="badge badge-${m.category}">${CAT_LABEL[m.category] || m.category}</span>
      </div>
      ${m.description ? `<div class="card-desc">${esc(m.description)}</div>` : ''}
      <div class="card-prices">
        <button class="price-btn price-yes" ${!open ? 'disabled' : ''}
          onclick="${open ? `event.stopPropagation();openOrder(${m.id},'yes')` : 'event.stopPropagation()'}">
          YES&nbsp;${formatOdds(yesP)}
        </button>
        <button class="price-btn price-no" ${!open ? 'disabled' : ''}
          onclick="${open ? `event.stopPropagation();openOrder(${m.id},'no')` : 'event.stopPropagation()'}">
          NO&nbsp;${formatOdds(noP)}
        </button>
      </div>
      <div class="card-footer">
        <span><span class="status-dot ${dotCls}"></span>&nbsp;${statusLabel}${resultTag}</span>
        <span>${new Date(m.created_at).toLocaleDateString()}</span>
      </div>
    </div>`;
}

/* ── Category tabs ─────────────────────────────────────────────────────────── */
function showOnlySection(cat) {
  document.querySelectorAll('.mkt-section').forEach(s => {
    s.classList.toggle('hidden', s.id !== `sec-${cat}`);
  });
}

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
      showOnlySection(cat);
    }
  });
});

/* ── My Bets ─────────────────────────────────────────────────────────────────── */
async function loadMyBets() {
  const el = document.getElementById('bets-content');
  el.innerHTML = '<p style="color:var(--text-3);font-size:0.85rem;">Loading...</p>';

  const r      = await fetch('/api/orders/mine');
  const orders = await r.json();

  if (!orders.length) {
    el.innerHTML = `
      <div class="empty" style="padding:3rem 1rem;">
        <div class="empty-title">No bets yet</div>
        <div class="empty-sub">Go place your first trade!</div>
      </div>`;
    return;
  }

  el.innerHTML = `<div class="bets-grid">${orders.map(betRowHTML).join('')}</div>`;
}

function betRowHTML(o) {
  const isSettled  = o.market_status === 'settled';
  const won        = isSettled && o.result === o.side;
  const lost       = isSettled && o.result && o.result !== o.side;
  const payout     = won ? (o.filled_qty * 1.0).toFixed(2) : '—';
  const resultCls  = won ? 'result-win' : lost ? 'result-loss' : 'result-open';
  const resultText = won  ? `+$${payout} Won`
                   : lost ? 'Lost'
                   : o.status === 'cancelled' ? 'Cancelled'
                   : o.status === 'filled'    ? 'Filled'
                   : o.status === 'partial'   ? `${o.filled_qty}/${o.quantity} filled`
                   : 'Open';

  const cost = (o.quantity * o.price / 100).toFixed(2);

  return `
    <div class="bet-row">
      <div>
        <div class="bet-market">${esc(o.title)}</div>
        <div class="bet-meta">
          <span class="badge badge-${o.category}" style="font-size:0.65rem;padding:0.15rem 0.4rem;">${CAT_LABEL[o.category] || o.category}</span>
          &nbsp;${new Date(o.created_at).toLocaleDateString()}
        </div>
      </div>
      <span class="bet-position bet-pos-${o.side}">${o.side.toUpperCase()}</span>
      <div class="bet-amount">
        <div style="font-weight:700;color:var(--text);">${o.quantity} shares</div>
        <div>@ ${formatOdds(o.price)} &middot; $${cost}</div>
      </div>
      <div class="bet-result ${resultCls}">${resultText}</div>
    </div>`;
}

/* ── Order modal ─────────────────────────────────────────────────────────────── */
function openOrder(marketId, pos = 'yes') {
  activeMkt = markets.find(m => m.id === marketId);
  if (!activeMkt || activeMkt.status !== 'open') return;
  activePos = pos;

  document.getElementById('tm-title').textContent = activeMkt.title;
  const desc = document.getElementById('tm-desc');
  desc.textContent = activeMkt.description || '';
  desc.style.display = activeMkt.description ? 'block' : 'none';

  // Pre-fill price with best bid or admin price
  const defaultPrice = pos === 'yes'
    ? (activeMkt.best_yes_bid ?? activeMkt.yes_price)
    : (activeMkt.best_no_bid  ?? activeMkt.no_price);
  document.getElementById('tm-price-input').value = defaultPrice;
  document.getElementById('tm-shares').value = 10;
  document.getElementById('tm-err').className = 'hidden';

  refreshTradePick();
  refreshSummary();
  document.getElementById('trade-modal').classList.remove('hidden');
}

function setPos(pos) {
  activePos = pos;
  const defaultPrice = pos === 'yes'
    ? (activeMkt.best_yes_bid ?? activeMkt.yes_price)
    : (activeMkt.best_no_bid  ?? activeMkt.no_price);
  document.getElementById('tm-price-input').value = defaultPrice;
  refreshTradePick();
  refreshSummary();
}

function refreshTradePick() {
  const yBtn = document.getElementById('tm-yes');
  const nBtn = document.getElementById('tm-no');
  const yesP = activeMkt.best_yes_bid ?? activeMkt.yes_price;
  const noP  = activeMkt.best_no_bid  ?? activeMkt.no_price;
  yBtn.textContent = `YES ${formatOdds(yesP)}`;
  nBtn.textContent = `NO  ${formatOdds(noP)}`;
  yBtn.classList.toggle('selected', activePos === 'yes');
  nBtn.classList.toggle('selected', activePos === 'no');
}

function refreshSummary() {
  if (!activeMkt) return;
  const price    = parseInt(document.getElementById('tm-price-input').value) || 0;
  const shares   = parseInt(document.getElementById('tm-shares').value) || 0;
  const subtotal = shares * price / 100;
  const fee      = subtotal * 0.05;
  const total    = subtotal + fee;

  document.getElementById('tm-price-disp').textContent = price ? formatOdds(price) : '—';
  document.getElementById('tm-subtotal').textContent   = `$${subtotal.toFixed(2)}`;
  document.getElementById('tm-fee').textContent        = `$${fee.toFixed(2)}`;
  document.getElementById('tm-balance').textContent    = fmt(me.credits);
  document.getElementById('tm-total').textContent      = `$${total.toFixed(2)}`;
}

document.getElementById('tm-cancel').onclick = () =>
  document.getElementById('trade-modal').classList.add('hidden');

document.getElementById('trade-modal').addEventListener('click', e => {
  if (e.target === document.getElementById('trade-modal'))
    document.getElementById('trade-modal').classList.add('hidden');
});

document.getElementById('tm-confirm').onclick = async () => {
  const price  = parseInt(document.getElementById('tm-price-input').value);
  const shares = parseInt(document.getElementById('tm-shares').value);

  if (!price || price < 1 || price > 99) return showTmErr('Price must be between 1 and 99.');
  if (!shares || shares < 1)             return showTmErr('Enter a valid number of shares.');

  const total = shares * price / 100 * 1.05;
  if (total > me.credits) return showTmErr('Insufficient credits (including 5% fee).');

  const btn = document.getElementById('tm-confirm');
  btn.disabled = true;

  try {
    const r = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ market_id: activeMkt.id, side: activePos, price, quantity: shares })
    });
    const d = await r.json();
    if (r.ok) {
      me.credits -= parseFloat(d.total);
      document.getElementById('credits-val').textContent = fmt(me.credits);
      document.getElementById('trade-modal').classList.add('hidden');
      await loadMarkets();
    } else {
      showTmErr(d.error || 'Order failed.');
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

/* ── Settings ────────────────────────────────────────────────────────────────── */
document.getElementById('settings-btn').onclick = () =>
  document.getElementById('settings-modal').classList.remove('hidden');

/* ── Logout ──────────────────────────────────────────────────────────────────── */
document.getElementById('logout-btn').onclick = async () => {
  await fetch('/api/logout', { method: 'POST' });
  window.location.href = '/';
};

/* ── Helpers ─────────────────────────────────────────────────────────────────── */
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
