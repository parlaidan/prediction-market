/* ── State ─────────────────────────────────────────────────────────────────── */
let allMarkets = [];
let allUsers   = [];

/* ── Boot ──────────────────────────────────────────────────────────────────── */
(async () => {
  try {
    const r = await fetch('/api/me');
    if (!r.ok) return (window.location.href = '/');
    const u = await r.json();
    if (!u.is_admin) return (window.location.href = '/dashboard.html');
  } catch {
    window.location.href = '/';
    return;
  }
  loadMarkets();
  loadUsers();
})();

/* ── Sidebar navigation ────────────────────────────────────────────────────── */
document.querySelectorAll('.sidebar-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.sidebar-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.admin-section').forEach(s => s.classList.remove('active'));
    btn.classList.add('active');
    const sec = document.getElementById(`sec-${btn.dataset.sec}`);
    sec.classList.add('active');
    if (btn.dataset.sec === 'profit') loadProfit();
  });
});

document.getElementById('logout-btn').onclick = async () => {
  await fetch('/api/logout', { method: 'POST' });
  window.location.href = '/';
};

/* ══════════════════════════════════════════════════════════════════════════════
   MARKETS
══════════════════════════════════════════════════════════════════════════════ */
async function loadMarkets() {
  const r = await fetch('/api/markets');
  allMarkets = await r.json();
  renderMarketsTable();
}

const CAT_LABEL = { sports: 'Sports', school: 'School', mention: 'Mention' };

function renderMarketsTable() {
  const el = document.getElementById('markets-table');
  if (!allMarkets.length) {
    el.innerHTML = '<p style="color:var(--text-3);font-size:0.85rem;">No markets yet. Create one above.</p>';
    return;
  }

  el.innerHTML = `
    <div style="overflow-x:auto;">
    <table class="data-table">
      <thead>
        <tr>
          <th>Market</th>
          <th>Category</th>
          <th>YES</th>
          <th>NO</th>
          <th>Status</th>
          <th>Created</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        ${allMarkets.map(m => {
          const dotCls    = { open:'dot-open', closed:'dot-closed', settled:'dot-settled' }[m.status] || '';
          const statusStr = m.status.charAt(0).toUpperCase() + m.status.slice(1)
                          + (m.result ? ` (${m.result.toUpperCase()})` : '');
          return `
          <tr>
            <td style="max-width:260px;">
              <div style="font-weight:600;line-height:1.35;">${esc(m.title)}</div>
              ${m.description ? `<div style="font-size:0.73rem;color:var(--text-3);margin-top:0.2rem;">${esc(m.description.substring(0,70))}${m.description.length>70?'…':''}</div>` : ''}
            </td>
            <td><span class="badge badge-${m.category}">${CAT_LABEL[m.category]||m.category}</span></td>
            <td style="color:#60a5fa;font-weight:700;">${m.yes_price}¢</td>
            <td style="color:#f87171;font-weight:700;">${m.no_price}¢</td>
            <td>
              <span class="badge badge-${m.status}">
                <span class="status-dot ${dotCls}"></span>${statusStr}
              </span>
            </td>
            <td style="color:var(--text-3);font-size:0.78rem;">${new Date(m.created_at).toLocaleDateString()}</td>
            <td>
              <div class="tbl-actions">
                <button class="btn btn-secondary btn-sm" onclick="openEditMkt(${m.id})">Edit</button>
                ${m.status !== 'settled'
                  ? `<button class="btn btn-warn btn-sm" onclick="openSettle(${m.id})">Settle</button>`
                  : ''}
                <button class="btn btn-danger btn-sm" onclick="deleteMkt(${m.id})">Delete</button>
              </div>
            </td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>
    </div>`;
}

/* Create market */
document.getElementById('mk-create-btn').onclick = async () => {
  const title = document.getElementById('mk-title').value.trim();
  const desc  = document.getElementById('mk-desc').value.trim();
  const cat   = document.getElementById('mk-cat').value;
  const yes   = document.getElementById('mk-yes').value;

  if (!title) return showMsg('mk-msg', 'Title is required.', 'error');

  const r = await fetch('/api/markets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, description: desc, category: cat, yes_price: yes })
  });

  if (r.ok) {
    showMsg('mk-msg', 'Market created!', 'success');
    document.getElementById('mk-title').value = '';
    document.getElementById('mk-desc').value  = '';
    document.getElementById('mk-yes').value   = '50';
    loadMarkets();
  } else {
    const d = await r.json();
    showMsg('mk-msg', d.error || 'Error creating market.', 'error');
  }
};

/* Edit market modal */
function openEditMkt(id) {
  const m = allMarkets.find(x => x.id === id);
  if (!m) return;
  document.getElementById('em-id').value     = m.id;
  document.getElementById('em-title').value  = m.title;
  document.getElementById('em-desc').value   = m.description || '';
  document.getElementById('em-yes').value    = m.yes_price;
  document.getElementById('em-status').value = m.status;
  openModal('edit-mkt-modal');
}

document.getElementById('em-save').onclick = async () => {
  const id     = document.getElementById('em-id').value;
  const title  = document.getElementById('em-title').value.trim();
  const desc   = document.getElementById('em-desc').value.trim();
  const yes    = document.getElementById('em-yes').value;
  const status = document.getElementById('em-status').value;

  const r = await fetch(`/api/markets/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, description: desc, yes_price: yes, status })
  });

  if (r.ok) { closeModal('edit-mkt-modal'); loadMarkets(); }
};

/* Settle modal */
function openSettle(id) {
  const m = allMarkets.find(x => x.id === id);
  if (!m) return;
  document.getElementById('settle-id').value             = id;
  document.getElementById('settle-mkt-name').textContent = m.title;
  openModal('settle-modal');
}

async function doSettle(result) {
  const id = document.getElementById('settle-id').value;
  const r  = await fetch(`/api/markets/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ result })
  });
  if (r.ok) { closeModal('settle-modal'); loadMarkets(); }
}

/* Delete market */
async function deleteMkt(id) {
  const m = allMarkets.find(x => x.id === id);
  if (!m) return;
  if (!confirm(`Delete "${m.title}"? This cannot be undone.`)) return;
  await fetch(`/api/markets/${id}`, { method: 'DELETE' });
  loadMarkets();
}

/* ══════════════════════════════════════════════════════════════════════════════
   USERS
══════════════════════════════════════════════════════════════════════════════ */
async function loadUsers() {
  const r = await fetch('/api/admin/users');
  allUsers = await r.json();
  renderUsersTable();
}

function renderUsersTable() {
  const el = document.getElementById('users-table');
  if (!allUsers.length) {
    el.innerHTML = '<p style="color:var(--text-3);font-size:0.85rem;">No users yet.</p>';
    return;
  }

  el.innerHTML = `
    <div style="overflow-x:auto;">
    <table class="data-table">
      <thead>
        <tr>
          <th>Username</th>
          <th>Role</th>
          <th>Credits</th>
          <th>Created</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        ${allUsers.map(u => `
          <tr>
            <td style="font-weight:600;">${esc(u.username)}</td>
            <td>
              ${u.is_admin
                ? '<span class="badge badge-admin">Admin</span>'
                : '<span class="badge badge-closed">User</span>'}
            </td>
            <td style="font-weight:700;color:var(--green);">$${parseFloat(u.credits).toFixed(2)}</td>
            <td style="color:var(--text-3);font-size:0.78rem;">${new Date(u.created_at).toLocaleDateString()}</td>
            <td>
              <div class="tbl-actions">
                <button class="btn btn-secondary btn-sm" onclick="openEditUser(${u.id})">Edit</button>
                ${!u.is_admin
                  ? `<button class="btn btn-danger btn-sm" onclick="deleteUser(${u.id})">Delete</button>`
                  : ''}
              </div>
            </td>
          </tr>
        `).join('')}
      </tbody>
    </table>
    </div>`;
}

/* Create user */
document.getElementById('u-create-btn').onclick = async () => {
  const name    = document.getElementById('u-name').value.trim();
  const pass    = document.getElementById('u-pass').value;
  const credits = document.getElementById('u-credits').value;

  if (!name || !pass) return showMsg('u-msg', 'Username and password are required.', 'error');

  const r = await fetch('/api/admin/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: name, password: pass, credits })
  });

  if (r.ok) {
    showMsg('u-msg', `User "${name}" created!`, 'success');
    document.getElementById('u-name').value    = '';
    document.getElementById('u-pass').value    = '';
    document.getElementById('u-credits').value = '1000';
    loadUsers();
  } else {
    const d = await r.json();
    showMsg('u-msg', d.error || 'Error creating user.', 'error');
  }
};

/* Edit user modal */
function openEditUser(id) {
  const u = allUsers.find(x => x.id === id);
  if (!u) return;
  document.getElementById('eu-id').value      = u.id;
  document.getElementById('eu-name').value    = u.username;
  document.getElementById('eu-credits').value = u.credits;
  document.getElementById('eu-pass').value    = '';
  document.getElementById('eu-msg').innerHTML = '';
  openModal('edit-user-modal');
}

document.getElementById('eu-save').onclick = async () => {
  const id      = document.getElementById('eu-id').value;
  const name    = document.getElementById('eu-name').value.trim();
  const credits = document.getElementById('eu-credits').value;
  const pass    = document.getElementById('eu-pass').value;

  const body = { username: name, credits };
  if (pass) body.password = pass;

  const r = await fetch(`/api/admin/users/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  if (r.ok) { closeModal('edit-user-modal'); loadUsers(); }
  else {
    const d = await r.json();
    showMsg('eu-msg', d.error || 'Error saving user.', 'error');
  }
};

/* Delete user */
async function deleteUser(id) {
  const u = allUsers.find(x => x.id === id);
  if (!u) return;
  if (!confirm(`Delete user "${u.username}"? This cannot be undone.`)) return;
  await fetch(`/api/admin/users/${id}`, { method: 'DELETE' });
  loadUsers();
}

/* ══════════════════════════════════════════════════════════════════════════════
   PROFIT
══════════════════════════════════════════════════════════════════════════════ */
async function loadProfit() {
  const r    = await fetch('/api/admin/profit');
  const data = await r.json();

  document.getElementById('profit-total').textContent  = `$${parseFloat(data.total_fees || 0).toFixed(2)}`;
  document.getElementById('profit-trades').textContent = data.trade_count || 0;

  const el = document.getElementById('profit-table');
  if (!data.recent.length) {
    el.innerHTML = '<p style="color:var(--text-3);font-size:0.85rem;">No trades yet.</p>';
    return;
  }

  el.innerHTML = `
    <div style="overflow-x:auto;">
    <table class="data-table">
      <thead>
        <tr>
          <th>Date</th>
          <th>User</th>
          <th>Market</th>
          <th>Position</th>
          <th>Shares</th>
          <th>Price</th>
          <th>Fee Collected</th>
        </tr>
      </thead>
      <tbody>
        ${data.recent.map(t => `
          <tr>
            <td style="color:var(--text-3);font-size:0.78rem;white-space:nowrap;">${new Date(t.created_at).toLocaleDateString()}</td>
            <td style="font-weight:600;">${esc(t.username)}</td>
            <td style="max-width:200px;">${esc(t.title)}</td>
            <td>
              <span class="badge ${t.position === 'yes' ? 'badge-open' : 'badge-settled'}">
                ${t.position.toUpperCase()}
              </span>
            </td>
            <td>${t.shares}</td>
            <td style="color:var(--text-2);">${t.price}¢</td>
            <td style="font-weight:700;color:var(--yellow);">$${parseFloat(t.fee || 0).toFixed(4)}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
    </div>`;
}

/* ══════════════════════════════════════════════════════════════════════════════
   HELPERS
══════════════════════════════════════════════════════════════════════════════ */
function openModal(id)  { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

document.querySelectorAll('.modal-bg').forEach(bg => {
  bg.addEventListener('click', e => { if (e.target === bg) bg.classList.add('hidden'); });
});

function showMsg(containerId, msg, type) {
  const el = document.getElementById(containerId);
  el.innerHTML = `<div class="alert alert-${type}" style="margin:0.75rem 0 0;">${esc(msg)}</div>`;
  setTimeout(() => { el.innerHTML = ''; }, 4000);
}

function esc(s) {
  return String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
