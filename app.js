'use strict';

/* =====================================================================
   Practice Tracker — a static, no-build app for GitHub Pages.
   All data lives in this browser's localStorage (nothing is uploaded).

   Data shape (STORE_KEY):
   {
     activities: [{ id, name, vars: [Var], subs: [{ id, name, vars: [Var] }] }],
                 Var = { id, name, type: 'number'|'text', unit }
                 Activity-level vars are shared by every sub-activity, but their values
                 are still recorded per sub-activity session (keyed by var id).
     sessions:   [{ id, aid, sid, date: 'YYYY-MM-DD', start, durationSec, values: { varId: value }, notes }],
     status:     { 'YYYY-MM-DD': { subId: 'done' | 'skipped' } }
   }
   The in-progress session (timer) is stored separately under TIMER_KEY so it
   survives page reloads and phones killing the tab in the background.
   ===================================================================== */

const STORE_KEY = 'practice-tracker.data.v1';
const TIMER_KEY = 'practice-tracker.timer.v1';

/* ---------- Helpers ---------- */
const $ = (sel, el = document) => el.querySelector(sel);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseDay = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function fmtClock(ms) {
  const t = Math.floor(ms / 1000), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
function fmtDur(sec) {
  sec = Math.round(sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (h) return `${h}h ${pad(m)}m`;
  if (m) return `${m}m ${pad(s)}s`;
  return `${s}s`;
}
function fmtDate(k, opts = { weekday: 'short', month: 'short', day: 'numeric' }) {
  return parseDay(k).toLocaleDateString(undefined, opts);
}

/* ---------- Storage ---------- */
function loadDb() {
  try {
    const d = JSON.parse(localStorage.getItem(STORE_KEY));
    if (d && Array.isArray(d.activities)) return { activities: [], sessions: [], status: {}, ...d };
  } catch (e) { /* fall through */ }
  return { activities: [], sessions: [], status: {} };
}
let db = loadDb();
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(db)); }
  catch (e) { toast('Could not save — storage may be full or disabled.'); }
}

let timer = (() => { try { return JSON.parse(localStorage.getItem(TIMER_KEY)); } catch (e) { return null; } })();
function saveTimer() {
  if (timer) localStorage.setItem(TIMER_KEY, JSON.stringify(timer));
  else localStorage.removeItem(TIMER_KEY);
}
const elapsedMs = () => !timer ? 0 : timer.elapsed + (timer.running ? Date.now() - timer.runStart : 0);

// Ask the browser not to evict our data under storage pressure (best effort).
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

/* ---------- Lookups ---------- */
const getAct = (aid) => db.activities.find((a) => a.id === aid);
const getSub = (aid, sid) => getAct(aid)?.subs.find((s) => s.id === sid);
function subIndex() {
  const idx = {};
  for (const a of db.activities) for (const s of a.subs) idx[s.id] = { act: a, sub: s };
  return idx;
}
const getStatus = (date, sid) => db.status[date]?.[sid] || null;
function setStatus(date, sid, val, force = false) {
  const day = db.status[date] || (db.status[date] = {});
  if (!force && day[sid] === val) delete day[sid];
  else day[sid] = val;
  if (!Object.keys(day).length) delete db.status[date];
  save();
}
const subSessions = (sid) => db.sessions.filter((s) => s.sid === sid).sort((a, b) => b.start - a.start);
function lastValues(sid) {
  const last = subSessions(sid)[0];
  return last ? { ...last.values } : {};
}
const varLabel = (v) => v.unit ? `${v.name} (${v.unit})` : v.name;
// Everything a sub-activity records: its activity's shared variables first, then its own.
const subVars = (aid, sid) => [...(getAct(aid)?.vars || []), ...(getSub(aid, sid)?.vars || [])];
// A variable belongs to a sub-activity when sid is given, otherwise to the activity.
const varOwner = (aid, sid) => (sid ? getSub(aid, sid) : getAct(aid));

/* ---------- UI bits ---------- */
function empty(title, text) {
  return `<div class="empty"><strong>${esc(title)}</strong>${esc(text)}</div>`;
}
function statusToggle(date, sid) {
  const s = getStatus(date, sid);
  const b = (val, label) => `<button class="seg-btn ${s === val ? `on ${val}` : ''}" data-action="setStatus"
    data-date="${date}" data-sid="${sid}" data-val="${val}" aria-pressed="${s === val}">${label}</button>`;
  return `<div class="seg">${b('done', '✓ Done')}${b('skipped', '✕ Skipped')}</div>`;
}
function valueChips(vars, values) {
  const chips = vars
    .filter((v) => values?.[v.id] !== undefined && values[v.id] !== '')
    .map((v) => `<span class="chip"><b>${esc(v.name)}:</b> ${esc(values[v.id])}${v.unit ? ' ' + esc(v.unit) : ''}</span>`);
  return chips.length ? `<div class="chips">${chips.join('')}</div>` : '';
}
let toastTimer;
function toast(msg) {
  document.querySelector('.toast')?.remove();
  const el = document.createElement('div');
  el.className = 'toast'; el.textContent = msg;
  document.body.appendChild(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), 2400);
}

/* ---------- Modal (replaces prompt/confirm, which are clumsy on phones) ---------- */
function openModal({ title, message, fields = [], ok = 'Save', danger = false }) {
  return new Promise((resolve) => {
    const dlg = $('#modal'), form = $('#modalForm');
    form.innerHTML = `<h2>${esc(title)}</h2>
      ${message ? `<p class="muted">${esc(message)}</p>` : ''}
      ${fields.map((f) => f.type === 'select'
        ? `<label>${esc(f.label)}<select name="${f.name}">${f.options.map((o) =>
            `<option value="${esc(o.value)}" ${o.value === f.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`
        : `<label>${esc(f.label)}<input name="${f.name}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}"
            ${f.required ? 'required' : ''} autocomplete="off" maxlength="80"></label>`).join('')}
      <div class="modal-actions">
        <button type="button" class="btn" data-cancel>Cancel</button>
        <button type="submit" class="btn ${danger ? 'danger' : 'primary'}">${esc(ok)}</button>
      </div>`;
    let settled = false;
    const finish = (v) => { if (settled) return; settled = true; dlg.close(); resolve(v); };
    form.onsubmit = (e) => {
      e.preventDefault();
      const fd = new FormData(form), out = {};
      for (const f of fields) out[f.name] = String(fd.get(f.name) || '').trim();
      if (fields.some((f) => f.required && !out[f.name])) return;
      finish(out);
    };
    $('[data-cancel]', form).onclick = () => finish(null);
    dlg.oncancel = (e) => { e.preventDefault(); finish(null); };
    dlg.showModal();
    const first = $('input', form);
    if (first) { first.focus(); first.select(); }
  });
}
const confirmBox = (title, message, ok = 'Delete') =>
  openModal({ title, message, ok, danger: true }).then((v) => v !== null);

/* =====================================================================
   Views — each returns { title, back, tab, body } or null (redirected)
   ===================================================================== */
const ui = { calYear: null, calMonth: null, calFilter: 'all', calSelected: dayKey() };

const views = {
  home() {
    if (!db.activities.length) return redirect('#/setup', 'Create your first activity to get started.');
    const today = dayKey();
    const list = db.activities.map((a) => {
      const total = a.subs.length;
      const done = a.subs.filter((s) => getStatus(today, s.id) === 'done').length;
      return `<a class="card row" href="#/a/${a.id}">
        <div class="grow">
          <div class="card-title">${esc(a.name)}</div>
          <div class="muted small">${total} sub-activit${total === 1 ? 'y' : 'ies'}</div>
        </div>
        ${total ? `<span class="pill ${done === total ? 'done' : ''}">${done}/${total} today</span>` : ''}
        <span class="chev">›</span>
      </a>`;
    }).join('');
    return {
      title: 'Activities', tab: 'home',
      body: list,
    };
  },

  a(aid) {
    const a = getAct(aid);
    if (!a) return redirect('#/');
    if (!a.subs.length) return redirect(`#/setup/a/${aid}`, `Add a sub-activity to “${a.name}” first.`);
    const today = dayKey();
    const list = a.subs.map((s) => {
      const last = subSessions(s.id)[0];
      return `<div class="card sub-card">
        <a class="link row" href="#/s/${a.id}/${s.id}">
          <div class="grow">
            <div class="card-title">${esc(s.name)}</div>
            <div class="muted small">${last ? `Last: ${fmtDate(last.date)} · ${fmtDur(last.durationSec)}` : 'No sessions yet'}</div>
          </div>
          <span class="chev">›</span>
        </a>
        ${statusToggle(today, s.id)}
      </div>`;
    }).join('');
    return {
      title: a.name, back: '#/', tab: 'home',
      body: `<h2>Today · ${fmtDate(today)}</h2>${list}`,
    };
  },

  s(aid, sid) {
    const a = getAct(aid), s = getSub(aid, sid);
    if (!s) return redirect(a ? `#/a/${aid}` : '#/');
    const today = dayKey();
    const active = timer && timer.sid === sid;
    const sessions = subSessions(sid);
    const history = sessions.slice(0, 50).map((x) => `<div class="card">
        <div class="row">
          <div class="grow"><strong>${fmtDate(x.date)}</strong> <span class="muted">· ${fmtDur(x.durationSec)}</span></div>
          <button class="x-btn" data-action="deleteSession" data-id="${x.id}" aria-label="Delete session">✕</button>
        </div>
        ${valueChips(subVars(aid, sid), x.values)}
        ${x.notes ? `<div class="notes">${esc(x.notes)}</div>` : ''}
      </div>`).join('');
    const totalSec = sessions.reduce((t, x) => t + (x.durationSec || 0), 0);

    return {
      title: s.name, back: `#/a/${aid}`, tab: 'home',
      body: `<div class="card">
          <h3>Today · ${fmtDate(today)}</h3>
          ${statusToggle(today, sid)}
        </div>
        <button class="btn ${active ? 'success' : 'primary'} block big" data-action="startSession" data-aid="${aid}" data-sid="${sid}">
          ${active ? '▶ Resume session' : '▶ Start practice session'}
        </button>

        <h2>History${sessions.length ? ` · ${sessions.length} session${sessions.length === 1 ? '' : 's'} · ${fmtDur(totalSec)}` : ''}</h2>
        ${history || '<p class="muted small" style="margin:0 4px">No sessions recorded yet.</p>'}`,
    };
  },

  /* ---------- Setup tab: all configuration lives here ---------- */
  setup(kind, aid, sid) {
    if (kind === 'a') return setupActivity(aid);
    if (kind === 's') return setupSub(aid, sid);
    const list = db.activities.map((a) => `<a class="card row" href="#/setup/a/${a.id}">
        <div class="grow">
          <div class="card-title">${esc(a.name)}</div>
          <div class="muted small">${a.subs.length ? esc(a.subs.map((s) => s.name).join(', ')) : 'No sub-activities yet'}</div>
        </div>
        <span class="chev">›</span>
      </a>`).join('');
    return {
      title: 'Setup', tab: 'setup',
      body: `<p class="muted small" style="margin:0 4px 12px">Define your activities, their sub-activities, and the variables recorded with each session.</p>
        ${list || empty('No activities yet', 'Create one, like “Weightlifting”, “Drawing practice” or “Work”.')}
        <button class="btn primary block" data-action="addActivity">+ New activity</button>`,
    };
  },

  session(aid, sid) {
    const s = getSub(aid, sid);
    if (!s) return redirect('#/');
    if (!timer || timer.sid !== sid) return redirect(`#/s/${aid}/${sid}`);
    const running = timer.running;

    const inputs = subVars(aid, sid).map((v) => {
      const val = esc(timer.values[v.id] ?? '');
      if (v.type === 'number') {
        return `<label>${esc(varLabel(v))}
          <div class="stepper">
            <button type="button" class="btn" data-action="step" data-vid="${v.id}" data-dir="-1" aria-label="Decrease">−</button>
            <input type="number" inputmode="decimal" step="any" data-var="${v.id}" value="${val}">
            <button type="button" class="btn" data-action="step" data-vid="${v.id}" data-dir="1" aria-label="Increase">+</button>
          </div></label>`;
      }
      return `<label>${esc(varLabel(v))}<input type="text" data-var="${v.id}" value="${val}" autocomplete="off"></label>`;
    }).join('');

    return {
      title: s.name, back: `#/s/${aid}/${sid}`, tab: 'home',
      body: `<div class="card timer">
          <div class="timer-display ${running ? 'running' : ''}" data-timer>${fmtClock(elapsedMs())}</div>
          <div class="btn-row">
            <button class="btn big ${running ? '' : 'primary'}" data-action="timerToggle">${running ? '❚❚ Stop' : (timer.elapsed ? '▶ Resume' : '▶ Start')}</button>
            <button class="btn big" data-action="timerReset" style="flex:.5">Reset</button>
          </div>
        </div>
        <div class="card">
          <h3>This session</h3>
          ${inputs || `<p class="muted small">No variables yet. <a href="#/setup/s/${aid}/${sid}" style="color:var(--accent)">Add some in Setup</a> to track reps, weights, subjects…</p>`}
          <label>Notes<textarea data-field="notes" placeholder="Optional">${esc(timer.notes || '')}</textarea></label>
        </div>
        <button class="btn success block big" data-action="saveSession">✓ Save session &amp; mark done</button>
        <button class="btn ghost block" data-action="discardSession">Discard session</button>`,
    };
  },

  calendar() {
    const now = new Date();
    if (ui.calYear === null) { ui.calYear = now.getFullYear(); ui.calMonth = now.getMonth(); }
    if (ui.calFilter !== 'all' && !getAct(ui.calFilter)) ui.calFilter = 'all';
    const y = ui.calYear, m = ui.calMonth, f = ui.calFilter;
    const idx = subIndex(), today = dayKey();
    const inFilter = (sid) => idx[sid] && (f === 'all' || idx[sid].act.id === f);

    const dayStats = (k) => {
      let done = 0, skipped = 0;
      for (const [sid, v] of Object.entries(db.status[k] || {})) {
        if (!inFilter(sid)) continue;
        if (v === 'done') done++; else if (v === 'skipped') skipped++;
      }
      return { done, skipped };
    };

    // Month grid (weeks start Monday)
    const first = new Date(y, m, 1), daysIn = new Date(y, m + 1, 0).getDate();
    const offset = (first.getDay() + 6) % 7;
    let cells = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => `<div class="cal-dow">${d}</div>`).join('');
    cells += '<div></div>'.repeat(offset);
    let doneDays = 0, skippedDays = 0;
    for (let d = 1; d <= daysIn; d++) {
      const k = dayKey(new Date(y, m, d)), st = dayStats(k);
      let cls = '';
      if (st.done && st.skipped) cls = 'partial';
      else if (st.done) cls = 'done';
      else if (st.skipped) cls = 'skipped';
      if (st.done) doneDays++; else if (st.skipped) skippedDays++;
      cells += `<button class="cal-day ${cls} ${k === today ? 'today' : ''} ${k === ui.calSelected ? 'selected' : ''} ${k > today ? 'future' : ''}"
        data-action="selectDay" data-date="${k}" aria-label="${fmtDate(k)}">
        ${d}${st.done || st.skipped ? `<span class="cnt">${[st.done && `${st.done}✓`, st.skipped && `${st.skipped}✕`].filter(Boolean).join(' ')}</span>` : ''}</button>`;
    }

    // Month session totals
    const monthPrefix = `${y}-${pad(m + 1)}`;
    const monthSessions = db.sessions.filter((x) => x.date.startsWith(monthPrefix) && inFilter(x.sid));
    const monthSec = monthSessions.reduce((t, x) => t + (x.durationSec || 0), 0);

    // Current streak of days with at least one "done"
    let streak = 0;
    const cur = new Date();
    if (!dayStats(dayKey(cur)).done) cur.setDate(cur.getDate() - 1);
    while (dayStats(dayKey(cur)).done) { streak++; cur.setDate(cur.getDate() - 1); }

    // Selected day details
    const sel = ui.calSelected;
    const acts = db.activities.filter((a) => f === 'all' || a.id === f);
    const details = acts.filter((a) => a.subs.length).map((a) => `<div class="card">
        <h3>${esc(a.name)}</h3>
        ${a.subs.map((s) => {
          const ses = db.sessions.filter((x) => x.sid === s.id && x.date === sel);
          return `<div class="day-sub">
            <div class="row"><div class="grow">${esc(s.name)}</div>
              ${ses.length ? `<span class="muted small">${ses.length}× · ${fmtDur(ses.reduce((t, x) => t + x.durationSec, 0))}</span>` : ''}</div>
            ${ses.map((x) => valueChips(subVars(a.id, s.id), x.values)).join('')}
            ${statusToggle(sel, s.id)}
          </div>`;
        }).join('')}
      </div>`).join('');

    return {
      title: 'Calendar', tab: 'calendar',
      body: `<label style="margin-bottom:12px">Show
          <select data-change="calFilter">
            <option value="all">All activities</option>
            ${db.activities.map((a) => `<option value="${a.id}" ${a.id === f ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
          </select></label>
        <div class="card">
          <div class="cal-head">
            <button class="btn small" data-action="calMove" data-dir="-1" aria-label="Previous month">‹</button>
            <strong>${MONTHS[m]} ${y}</strong>
            <button class="btn small" data-action="calMove" data-dir="1" aria-label="Next month">›</button>
          </div>
          <div class="cal-grid">${cells}</div>
          <div class="legend">
            <span><i style="background:var(--done)"></i>Completed</span>
            <span><i style="background:var(--partial)"></i>Some skipped</span>
            <span><i style="background:var(--skip)"></i>Skipped</span>
          </div>
        </div>
        <div class="stats">
          <div class="stat"><div class="num">${doneDays}</div><div class="lbl">days practiced</div></div>
          <div class="stat"><div class="num">${skippedDays}</div><div class="lbl">days skipped</div></div>
          <div class="stat"><div class="num">${fmtDur(monthSec)}</div><div class="lbl">${monthSessions.length} timed session${monthSessions.length === 1 ? '' : 's'}</div></div>
          <div class="stat"><div class="num">${streak}</div><div class="lbl">day streak</div></div>
        </div>
        <h2>${fmtDate(sel, { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
        ${details || empty('Nothing to show', 'Add activities and sub-activities first.')}`,
    };
  },

  data() {
    const nAct = db.activities.length, nSes = db.sessions.length;
    return {
      title: 'Data', tab: 'data',
      body: `<div class="card">
          <h3>Where your data lives</h3>
          <p class="muted small">Everything is saved only in this browser on this device (localStorage). Nothing is sent to GitHub or any server,
          so data does not sync between devices or browsers.</p>
          <p class="muted small">Clearing site data — or, on iPhone, not opening the site for several weeks — can erase it.
          Adding the page to your Home Screen helps, and exporting a backup now and then is the safest option.</p>
          <p class="small">${nAct} activities · ${nSes} sessions saved</p>
        </div>
        <button class="btn primary block" data-action="exportData">⇩ Export backup (.json)</button>
        <button class="btn block" data-action="importData">⇧ Import backup</button>
        <button class="btn danger block" style="margin-top:36px" data-action="eraseAll">Erase all data</button>`,
    };
  },
};

// Editable variable rows. sid = '' means the variables belong to the activity.
function varRows(vars, aid, sid = '') {
  return vars.map((v) => `<div class="var-row">
      <button class="grow var-edit" data-action="editVar" data-aid="${aid}" data-sid="${sid}" data-vid="${v.id}">
        ${esc(varLabel(v))} <span class="tag">${v.type === 'number' ? 'number' : 'text'}</span>
      </button>
      <button class="x-btn" data-action="deleteVar" data-aid="${aid}" data-sid="${sid}" data-vid="${v.id}" aria-label="Delete variable">✕</button>
    </div>`).join('');
}

function setupActivity(aid) {
  const a = getAct(aid);
  if (!a) return redirect('#/setup');
  const list = a.subs.map((s) => {
    const vars = subVars(aid, s.id);
    return `<a class="card row" href="#/setup/s/${a.id}/${s.id}">
      <div class="grow">
        <div class="card-title">${esc(s.name)}</div>
        <div class="muted small">${vars.length ? esc(vars.map(varLabel).join(', ')) : 'No variables'}</div>
      </div>
      <span class="chev">›</span>
    </a>`;
  }).join('');
  return {
    title: a.name, back: '#/setup', tab: 'setup',
    body: `<h2>Sub-activities</h2>
      ${list || empty('No sub-activities yet', 'Add one, like “Bench press” or “Answering e-mails”.')}
      <button class="btn primary block" data-action="addSub" data-aid="${a.id}">+ New sub-activity</button>

      <h2>Shared variables</h2>
      <div class="card">
        ${varRows(a.vars || [], aid) || ''}
        <p class="muted small" style="margin:${(a.vars || []).length ? '10px' : '0'} 0 0">Every sub-activity of “${esc(a.name)}” records these,
          each with its own values — e.g. “Sets” for all lifts, or “Location” for all drawing.</p>
        <button class="btn small block" data-action="addVar" data-aid="${aid}" data-sid="">+ Add shared variable</button>
      </div>

      <div class="btn-row" style="margin-top:28px">
        <button class="btn small" data-action="renameActivity" data-aid="${a.id}">Rename activity</button>
        <button class="btn small danger" data-action="deleteActivity" data-aid="${a.id}">Delete activity</button>
      </div>`,
  };
}

function setupSub(aid, sid) {
  const s = getSub(aid, sid);
  if (!s) return redirect(getAct(aid) ? `#/setup/a/${aid}` : '#/setup');
  const a = getAct(aid), shared = a.vars || [];
  const sharedRows = shared.map((v) => `<div class="var-row">
      <div class="grow muted">${esc(varLabel(v))} <span class="tag">shared</span></div>
    </div>`).join('');
  return {
    title: s.name, back: `#/setup/a/${aid}`, tab: 'setup',
    body: `${shared.length ? `<h2>Shared from ${esc(a.name)}</h2>
      <div class="card">
        ${sharedRows}
        <a class="btn small block" href="#/setup/a/${aid}">Edit shared variables ›</a>
      </div>` : ''}
      <h2>${shared.length ? `Only for ${esc(s.name)}` : 'Variables'}</h2>
      <div class="card">
        ${varRows(s.vars, aid, sid) || '<p class="muted small">Optional. Variables are filled in with each session — e.g. “Reps”, “Weight”, or “Subject”.</p>'}
        <button class="btn small block" data-action="addVar" data-aid="${aid}" data-sid="${sid}">+ Add variable</button>
      </div>
      <a class="btn block" href="#/s/${aid}/${sid}">Go to ${esc(s.name)} ›</a>
      <div class="btn-row" style="margin-top:28px">
        <button class="btn small" data-action="renameSub" data-aid="${aid}" data-sid="${sid}">Rename</button>
        <button class="btn small danger" data-action="deleteSub" data-aid="${aid}" data-sid="${sid}">Delete</button>
      </div>`,
  };
}

function redirect(hash, msg) { if (msg) toast(msg); location.replace(hash); return null; }

/* ---------- Router ---------- */
let lastHash = null;
function render() {
  const [view = 'home', ...args] = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const out = (views[view] || views.home)(...args);
  if (!out) return;
  document.title = `${out.title} · Practice Tracker`;
  $('#title').textContent = out.title;
  const back = $('#back');
  back.hidden = !out.back;
  if (out.back) back.href = out.back;
  $('#main').innerHTML = out.body;
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === out.tab));
  renderBanner(view);
  if (location.hash !== lastHash) { window.scrollTo(0, 0); lastHash = location.hash; }
}
window.addEventListener('hashchange', render);

function renderBanner(view) {
  const banner = $('#banner');
  const show = timer && view !== 'session' && getSub(timer.aid, timer.sid);
  banner.hidden = !show;
  document.body.classList.toggle('has-banner', !!show);
  if (!show) return;
  const s = getSub(timer.aid, timer.sid);
  banner.href = `#/session/${timer.aid}/${timer.sid}`;
  banner.innerHTML = `<span class="rec ${timer.running ? '' : 'paused'}"></span>
    <span class="grow">${esc(s.name)} — <span data-timer>${fmtClock(elapsedMs())}</span></span><strong>Open ›</strong>`;
}

/* ---------- Timer tick + screen wake lock ---------- */
setInterval(() => {
  if (!timer) return;
  const t = fmtClock(elapsedMs());
  document.querySelectorAll('[data-timer]').forEach((el) => { if (el.textContent !== t) el.textContent = t; });
}, 250);

let wakeLock = null;
async function syncWakeLock() {
  try {
    if (timer?.running && document.visibilityState === 'visible' && 'wakeLock' in navigator) {
      if (!wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    } else if (wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) { wakeLock = null; }
}
document.addEventListener('visibilitychange', () => { syncWakeLock(); if (document.visibilityState === 'visible') render(); });

/* =====================================================================
   Actions (event delegation on [data-action])
   ===================================================================== */
const nameField = (label, value, placeholder) => [{ name: 'name', label, value, placeholder, required: true }];

const actions = {
  async addActivity() {
    const v = await openModal({ title: 'New activity', fields: nameField('Name', '', 'e.g. Weightlifting'), ok: 'Create' });
    if (!v) return;
    const a = { id: uid(), name: v.name, vars: [], subs: [] };
    db.activities.push(a); save();
    location.hash = `#/setup/a/${a.id}`;
  },
  async renameActivity({ aid }) {
    const a = getAct(aid);
    const v = await openModal({ title: 'Rename activity', fields: nameField('Name', a.name) });
    if (!v) return;
    a.name = v.name; save(); render();
  },
  async deleteActivity({ aid }) {
    const a = getAct(aid);
    if (!await confirmBox(`Delete “${a.name}”?`, 'This removes all of its sub-activities, sessions and calendar marks. It cannot be undone.')) return;
    for (const s of a.subs) removeSubData(s.id);
    db.activities = db.activities.filter((x) => x.id !== aid);
    save(); location.hash = '#/setup';
  },
  async addSub({ aid }) {
    const v = await openModal({ title: 'New sub-activity', fields: nameField('Name', '', 'e.g. Bench press'), ok: 'Create' });
    if (!v) return;
    const s = { id: uid(), name: v.name, vars: [] };
    getAct(aid).subs.push(s); save();
    location.hash = `#/setup/s/${aid}/${s.id}`;
  },
  async renameSub({ aid, sid }) {
    const s = getSub(aid, sid);
    const v = await openModal({ title: 'Rename sub-activity', fields: nameField('Name', s.name) });
    if (!v) return;
    s.name = v.name; save(); render();
  },
  async deleteSub({ aid, sid }) {
    const a = getAct(aid), s = getSub(aid, sid);
    if (!await confirmBox(`Delete “${s.name}”?`, 'This removes its sessions and calendar marks. It cannot be undone.')) return;
    removeSubData(sid);
    a.subs = a.subs.filter((x) => x.id !== sid);
    save(); location.hash = `#/setup/a/${aid}`;
  },
  async addVar({ aid, sid }) {
    const v = await openModal({
      title: sid ? 'New variable' : 'New shared variable',
      message: sid ? 'Recorded with each practice session.'
        : `Recorded separately for every sub-activity of “${getAct(aid).name}”.`,
      fields: [
        { name: 'name', label: 'Name', placeholder: 'e.g. Reps, Weight, Subject', required: true },
        { name: 'type', label: 'Type', type: 'select', value: 'number', options: [
          { value: 'number', label: 'Number (reps, weight, minutes…)' },
          { value: 'text', label: 'Text (subject, notes, location…)' }] },
        { name: 'unit', label: 'Unit (optional)', placeholder: 'e.g. kg, lb, pages' },
      ],
      ok: 'Add',
    });
    if (!v) return;
    const owner = varOwner(aid, sid);
    (owner.vars ||= []).push({ id: uid(), name: v.name, type: v.type === 'text' ? 'text' : 'number', unit: v.unit });
    save(); render();
  },
  async editVar({ aid, sid, vid }) {
    const v = varOwner(aid, sid).vars.find((x) => x.id === vid);
    const r = await openModal({
      title: 'Edit variable',
      fields: [
        { name: 'name', label: 'Name', value: v.name, required: true },
        { name: 'unit', label: 'Unit (optional)', value: v.unit || '', placeholder: 'e.g. kg, lb, pages' },
      ],
    });
    if (!r) return;
    v.name = r.name; v.unit = r.unit;
    save(); render();
  },
  async deleteVar({ aid, sid, vid }) {
    const owner = varOwner(aid, sid), v = owner.vars.find((x) => x.id === vid);
    if (!await confirmBox(`Delete variable “${v.name}”?`, sid
      ? 'Values already saved in past sessions will no longer be shown.'
      : 'It will be removed from every sub-activity, and values already saved in past sessions will no longer be shown.')) return;
    owner.vars = owner.vars.filter((x) => x.id !== vid);
    save(); render();
  },
  setStatus({ date, sid, val }) { setStatus(date, sid, val); render(); },

  async startSession({ aid, sid }) {
    if (timer && timer.sid !== sid && getSub(timer.aid, timer.sid)) {
      const other = getSub(timer.aid, timer.sid);
      if (!await confirmBox('Session already in progress',
        `You have an unsaved “${other.name}” session (${fmtClock(elapsedMs())}). Discard it and start a new one?`, 'Discard & start')) return;
      timer = null;
    }
    if (!timer || timer.sid !== sid) {
      timer = { aid, sid, day: dayKey(), elapsed: 0, running: false, runStart: null, values: lastValues(sid), notes: '' };
      saveTimer();
    }
    location.hash = `#/session/${aid}/${sid}`;
  },
  timerToggle() {
    if (timer.running) { timer.elapsed += Date.now() - timer.runStart; timer.running = false; timer.runStart = null; }
    else { timer.running = true; timer.runStart = Date.now(); if (!timer.startedAt) timer.startedAt = Date.now(); }
    saveTimer(); syncWakeLock(); render();
  },
  async timerReset() {
    if (elapsedMs() > 0 && !await confirmBox('Reset timer?', 'The timer will go back to 00:00.', 'Reset')) return;
    timer.elapsed = 0; timer.running = false; timer.runStart = null;
    saveTimer(); syncWakeLock(); render();
  },
  step({ vid, dir }) {
    const input = document.querySelector(`[data-var="${vid}"]`);
    const n = (parseFloat(input.value) || 0) + Number(dir);
    input.value = Math.round(n * 1000) / 1000;
    timer.values[vid] = input.value; saveTimer();
  },
  saveSession() {
    const values = {};
    for (const v of subVars(timer.aid, timer.sid)) {
      const raw = String(timer.values[v.id] ?? '').trim();
      if (raw !== '') values[v.id] = v.type === 'number' && !isNaN(Number(raw)) ? Number(raw) : raw;
    }
    const date = timer.day || dayKey();
    db.sessions.push({
      id: uid(), aid: timer.aid, sid: timer.sid, date,
      start: timer.startedAt || Date.now(), durationSec: Math.round(elapsedMs() / 1000),
      values, notes: (timer.notes || '').trim(),
    });
    setStatus(date, timer.sid, 'done', true);
    const back = `#/s/${timer.aid}/${timer.sid}`;
    timer = null; saveTimer(); syncWakeLock();
    toast('Session saved ✓');
    location.hash = back;
  },
  async discardSession() {
    if (!await confirmBox('Discard this session?', 'The timer and values you entered will be lost.', 'Discard')) return;
    const back = `#/s/${timer.aid}/${timer.sid}`;
    timer = null; saveTimer(); syncWakeLock();
    location.hash = back;
  },
  async deleteSession({ id }) {
    if (!await confirmBox('Delete this session?', 'It will be removed from the history. The day\'s done/skipped mark is kept.')) return;
    db.sessions = db.sessions.filter((x) => x.id !== id);
    save(); render();
  },

  calMove({ dir }) {
    const d = new Date(ui.calYear, ui.calMonth + Number(dir), 1);
    ui.calYear = d.getFullYear(); ui.calMonth = d.getMonth(); render();
  },
  selectDay({ date }) { ui.calSelected = date; render(); },

  exportData() {
    const blob = new Blob([JSON.stringify({ app: 'practice-tracker', version: 1, exported: new Date().toISOString(), ...db }, null, 2)],
      { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `practice-tracker-${dayKey()}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
  importData() { $('#importFile').click(); },
  async eraseAll() {
    if (!await confirmBox('Erase all data?', 'Every activity, session and calendar mark on this device will be deleted. Export a backup first if unsure.', 'Erase everything')) return;
    db = { activities: [], sessions: [], status: {} }; timer = null;
    save(); saveTimer(); location.hash = '#/'; render();
  },
};

function removeSubData(sid) {
  db.sessions = db.sessions.filter((x) => x.sid !== sid);
  for (const k of Object.keys(db.status)) {
    delete db.status[k][sid];
    if (!Object.keys(db.status[k]).length) delete db.status[k];
  }
  if (timer?.sid === sid) { timer = null; saveTimer(); }
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || !actions[el.dataset.action]) return;
  e.preventDefault();
  actions[el.dataset.action]({ ...el.dataset }, el);
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (!timer) return;
  if (t.dataset.var) { timer.values[t.dataset.var] = t.value; saveTimer(); }
  else if (t.dataset.field === 'notes') { timer.notes = t.value; saveTimer(); }
});

document.addEventListener('change', (e) => {
  if (e.target.dataset.change === 'calFilter') { ui.calFilter = e.target.value; render(); }
});

$('#importFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const d = JSON.parse(await file.text());
    if (!Array.isArray(d.activities) || !Array.isArray(d.sessions) || typeof d.status !== 'object') throw new Error('bad');
    if (!await confirmBox('Replace current data?',
      `The backup has ${d.activities.length} activities and ${d.sessions.length} sessions. It will replace everything on this device.`, 'Replace')) return;
    db = { activities: d.activities, sessions: d.sessions, status: d.status || {} };
    save(); toast('Backup imported ✓'); location.hash = '#/'; render();
  } catch (err) {
    toast('That file is not a valid Practice Tracker backup.');
  }
});

render();
syncWakeLock();
