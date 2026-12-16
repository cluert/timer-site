'use strict';

/* =====================================================================
   Practice Tracker — a static, no-build app for GitHub Pages.
   All data lives in this browser's localStorage (nothing is uploaded).

   Data shape (STORE_KEY):
   {
     activities: [{ id, name, vars: [Var], phases: [Phase], subs: [{ id, name, vars: [Var] }] }],
                 Var = { id, name, type: 'number'|'text', unit }
                 Phase = { id, name, durationSec, color, alarm }  — optional timer phases
                 Activity-level vars are shared by every sub-activity, but their values
                 are still recorded per sub-activity session (keyed by var id).
     sessions:   [{ id, aid, sid, date: 'YYYY-MM-DD', start, durationSec, values: { varId: value }, notes }],
                 One record per sub-activity practised in an activity session.
     status:     { 'YYYY-MM-DD': { activityId: 'done' | 'skipped' } }
                 Daily completion is tracked per activity.
   }

   The in-progress activity session (TIMER_KEY) survives reloads:
   { aid, sid (current sub), day, running, runStart, startedAt, phaseIdx, phaseMs,
     bySid: { subId: ms }, values: { subId: { varId: value } }, notes: { subId: text }, touched: { subId: true } }
   While the timer runs, time is credited to the currently selected sub-activity.
   With phases, the timer counts down the current phase; when it runs out the alarm plays,
   the timer stops, and the next phase (wrapping to the first) waits to be started.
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
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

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
// Brings older saved data up to date. Safe to run on every load.
function migrateDb(d) {
  d = { activities: [], sessions: [], status: {}, ...d };
  const subToAct = {};
  for (const a of d.activities) {
    a.vars ||= [];
    a.phases ||= [];
    for (const s of a.subs || []) { s.vars ||= []; subToAct[s.id] = a.id; }
  }
  // Daily status used to be per sub-activity; it is now per activity.
  // A day counts as done for the activity if any of its sub-activities was done.
  for (const [k, day] of Object.entries(d.status || {})) {
    const out = {};
    for (const [id, v] of Object.entries(day)) {
      const aid = subToAct[id] || id;
      if (out[aid] !== 'done') out[aid] = v;
    }
    d.status[k] = out;
  }
  // One record per activity/sub-activity per day: merge older duplicates
  // (times add up; the latest values and notes win).
  const byKey = new Map();
  for (const x of [...d.sessions].sort((a, b) => a.start - b.start)) {
    x.sid ||= '';
    const k = `${x.date}|${x.aid}|${x.sid}`, keep = byKey.get(k);
    if (!keep) { byKey.set(k, x); continue; }
    keep.durationSec = (keep.durationSec || 0) + (x.durationSec || 0);
    keep.values = { ...keep.values, ...x.values };
    if (x.notes) keep.notes = x.notes;
  }
  d.sessions = [...byKey.values()];
  return d;
}
function loadDb() {
  try {
    const d = JSON.parse(localStorage.getItem(STORE_KEY));
    if (d && Array.isArray(d.activities)) return migrateDb(d);
  } catch (e) { /* fall through */ }
  return { activities: [], sessions: [], status: {} };
}
let db = loadDb();
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(db)); }
  catch (e) { toast('Could not save — storage may be full or disabled.'); }
}

function loadTimer() {
  let t;
  try { t = JSON.parse(localStorage.getItem(TIMER_KEY)); } catch (e) { return null; }
  if (!t) return null;
  if (!t.bySid) { // older single-sub-activity session format
    t = {
      aid: t.aid, sid: t.sid, day: t.day, running: t.running, runStart: t.runStart, startedAt: t.startedAt || null,
      bySid: { [t.sid]: t.elapsed || 0 }, values: { [t.sid]: t.values || {} },
      notes: { [t.sid]: t.notes || '' }, touched: { [t.sid]: true },
    };
  }
  t.phaseIdx ||= 0;
  t.phaseMs ||= 0;
  return t;
}
let timer = loadTimer();
function saveTimer() {
  if (timer) localStorage.setItem(TIMER_KEY, JSON.stringify(timer));
  else localStorage.removeItem(TIMER_KEY);
}
const liveMs = () => (timer?.running ? Date.now() - timer.runStart : 0);
const elapsedMs = () => !timer ? 0 : Object.values(timer.bySid).reduce((t, x) => t + x, 0) + liveMs();
const subElapsedMs = (sid) => !timer ? 0 : (timer.bySid[sid] || 0) + (timer.sid === sid ? liveMs() : 0);

// Credit the time since runStart to the current sub-activity (and the current phase).
function settle() {
  if (!timer?.running) return;
  const now = Date.now(), d = now - timer.runStart;
  timer.bySid[timer.sid] = (timer.bySid[timer.sid] || 0) + d;
  timer.phaseMs += d;
  timer.runStart = now;
}
function createTimer(aid, sid) {
  timer = {
    aid, sid, day: dayKey(), running: false, runStart: null, startedAt: null,
    phaseIdx: ui.phaseIdx[aid] || 0, phaseMs: 0,
    bySid: {}, values: {}, notes: {}, touched: {},
  };
  loadSub(sid);
}
// Fill a sub-activity's fields: today's record if it has one, else the last values.
function loadSub(sid) {
  if (timer.values[sid]) return;
  const rec = dayRecord(timer.aid, sid, timer.day);
  timer.values[sid] = rec ? { ...rec.values } : lastValues(timer.aid, sid);
}

/* ---------- Timer phases ---------- */
const phasesOf = (aid) => getAct(aid)?.phases || [];
const phaseName = (p, i) => p.name || `Phase ${i + 1}`;
function curPhase() {
  const ps = timer ? phasesOf(timer.aid) : [];
  return ps.length ? ps[Math.min(timer.phaseIdx, ps.length - 1)] : null;
}
const phaseElapsedMs = () => (timer ? timer.phaseMs + liveMs() : 0);
// Time left in a phase, rounded up so a fresh 5-minute phase shows 05:00.
const phaseLeftMs = (p, elapsed) => Math.ceil(Math.max(0, p.durationSec * 1000 - elapsed) / 1000) * 1000;

// Called by the tick when the running phase has used up its duration.
function phaseDone() {
  const ps = phasesOf(timer.aid), i = Math.min(timer.phaseIdx, ps.length - 1), p = ps[i];
  // Credit only up to the end of the phase, even if the tab was asleep and we noticed late.
  const left = Math.max(0, p.durationSec * 1000 - timer.phaseMs);
  timer.bySid[timer.sid] = (timer.bySid[timer.sid] || 0) + left;
  timer.running = false; timer.runStart = null;
  timer.phaseIdx = (i + 1) % ps.length; timer.phaseMs = 0;
  saveTimer(); syncWakeLock();
  playAlarm(p.alarm);
  const next = ps[timer.phaseIdx];
  toast(`${phaseName(p, i)} finished — ${phaseName(next, timer.phaseIdx)} is next. Tap Start when ready.`);
  render();
}

const PHASE_COLORS = [
  ['#4f8cff', 'Blue'], ['#2fbf71', 'Green'], ['#d9a53a', 'Amber'], ['#e5534b', 'Red'],
  ['#a371f7', 'Purple'], ['#2bb3b1', 'Teal'], ['#e05ba3', 'Pink'], ['#8b93a1', 'Gray'],
];

/* ---------- Alarm sounds (synthesised, so no audio files are needed) ---------- */
let audioCtx = null;
// Phones only allow sound after a tap, so this is also called from the Start button.
function audio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  audioCtx ||= new AC();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
function tone(c, freq, at, dur, type = 'sine', vol = 0.3) {
  const o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(vol, at + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(g).connect(c.destination);
  o.start(at); o.stop(at + dur + 0.05);
}
const ALARMS = {
  chime: { label: 'Chime', play: (c, t) => [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(c, f, t + i * 0.18, 0.7)) },
  beep: { label: 'Beep', play: (c, t) => { for (let i = 0; i < 3; i++) tone(c, 880, t + i * 0.3, 0.18, 'square', 0.12); } },
  bell: { label: 'Bell', play: (c, t) => { for (let i = 0; i < 3; i++) { tone(c, 1318.5, t + i * 0.9, 1.4, 'sine', 0.35); tone(c, 2637, t + i * 0.9, 0.7, 'sine', 0.08); } } },
  buzzer: { label: 'Buzzer', play: (c, t) => { for (let i = 0; i < 4; i++) tone(c, 180, t + i * 0.35, 0.25, 'sawtooth', 0.2); } },
  vibrate: { label: 'Vibrate only', play: null },
  none: { label: 'Silent', play: null },
};
function playAlarm(key) {
  const a = ALARMS[key] || ALARMS.chime;
  if (key !== 'none' && navigator.vibrate) navigator.vibrate([300, 150, 300, 150, 300]);
  if (!a.play) return;
  try { const c = audio(); if (c) a.play(c, c.currentTime + 0.05); } catch (e) { /* no sound available */ }
}
function switchSub(sid) {
  settle();
  timer.sid = sid;
  loadSub(sid);
  if (timer.running) timer.touched[sid] = true;
  saveTimer();
}

// Ask the browser not to evict our data under storage pressure (best effort).
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

/* ---------- Lookups ---------- */
const getAct = (aid) => db.activities.find((a) => a.id === aid);
const getSub = (aid, sid) => getAct(aid)?.subs.find((s) => s.id === sid);
const getStatus = (date, aid) => db.status[date]?.[aid] || null;
function setStatus(date, aid, val, force = false) {
  const day = db.status[date] || (db.status[date] = {});
  if (!force && day[aid] === val) delete day[aid];
  else day[aid] = val;
  if (!Object.keys(day).length) delete db.status[date];
  save();
}
// sid '' means "the activity itself" — practice recorded when it has no sub-activities.
const subSessions = (aid, sid) => db.sessions
  .filter((s) => s.aid === aid && (s.sid || '') === sid)
  .sort((a, b) => b.start - a.start);
function lastValues(aid, sid) {
  const last = subSessions(aid, sid)[0];
  return last ? { ...last.values } : {};
}
// The single record a sub-activity (or the activity itself, sid '') has for a day.
const dayRecord = (aid, sid, date) => db.sessions.find((x) => x.aid === aid && (x.sid || '') === sid && x.date === date);
const recordDay = (aid) => (timer?.aid === aid && timer.day) || dayKey();
function parseVal(v, raw) {
  raw = String(raw ?? '').trim();
  if (raw === '') return undefined;
  return v.type === 'number' && !isNaN(Number(raw)) ? Number(raw) : raw;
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
function statusToggle(date, aid) {
  const s = getStatus(date, aid);
  const b = (val, label) => `<button class="seg-btn ${s === val ? `on ${val}` : ''}" data-action="setStatus"
    data-date="${date}" data-aid="${aid}" data-val="${val}" aria-pressed="${s === val}">${label}</button>`;
  return `<div class="seg">${b('done', '✓ Done')}${b('skipped', '✕ Skipped')}</div>`;
}
function valueChips(vars, values) {
  const chips = vars
    .filter((v) => values?.[v.id] !== undefined && values[v.id] !== '')
    .map((v) => `<span class="chip"><b>${esc(v.name)}:</b> ${esc(values[v.id])}${v.unit ? ' ' + esc(v.unit) : ''}</span>`);
  return chips.length ? `<div class="chips">${chips.join('')}</div>` : '';
}
function varInput(v, aid, sid, value, disabled) {
  const ids = `data-aid="${aid}" data-sid="${sid}"`, dis = disabled ? 'disabled' : '';
  const val = esc(value ?? '');
  if (v.type === 'number') {
    return `<label>${esc(varLabel(v))}
      <div class="stepper">
        <button type="button" class="btn" data-action="step" ${ids} data-vid="${v.id}" data-dir="-1" aria-label="Decrease" ${dis}>−</button>
        <input type="number" inputmode="decimal" step="any" ${ids} data-var="${v.id}" value="${val}" ${dis}>
        <button type="button" class="btn" data-action="step" ${ids} data-vid="${v.id}" data-dir="1" aria-label="Increase" ${dis}>+</button>
      </div></label>`;
  }
  return `<label>${esc(varLabel(v))}<input type="text" ${ids} data-var="${v.id}" value="${val}" autocomplete="off" ${dis}></label>`;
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
// A field of type 'group' shows its own fields side by side under a small heading.
const fieldHtml = (f) => f.type === 'group'
  ? `<fieldset class="field-group"><legend>${f.color ? `<span class="swatch" style="background:${f.color}"></span>` : ''}${esc(f.label)}</legend>
      <div class="field-row">${f.fields.map(fieldHtml).join('')}</div></fieldset>`
  : f.type === 'select'
  ? `<label>${esc(f.label)}<select name="${f.name}">${f.options.map((o) =>
      `<option value="${esc(o.value)}" ${o.value === f.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`
  : `<label>${esc(f.label)}<input name="${f.name}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}"
      ${f.required ? 'required' : ''} ${f.inputmode ? `inputmode="${f.inputmode}"` : ''} autocomplete="off" maxlength="80"></label>`;
function openModal({ title, message, fields = [], ok = 'Save', danger = false }) {
  return new Promise((resolve) => {
    const dlg = $('#modal'), form = $('#modalForm');
    form.innerHTML = `<h2>${esc(title)}</h2>
      ${message ? `<p class="muted">${esc(message)}</p>` : ''}
      ${fields.map(fieldHtml).join('')}
      <div class="modal-actions">
        <button type="button" class="btn" data-cancel>Cancel</button>
        <button type="submit" class="btn ${danger ? 'danger' : 'primary'}">${esc(ok)}</button>
      </div>`;
    let settled = false;
    const finish = (v) => { if (settled) return; settled = true; dlg.close(); resolve(v); };
    form.onsubmit = (e) => {
      e.preventDefault();
      const fd = new FormData(form), out = {};
      const flat = fields.flatMap((f) => f.type === 'group' ? f.fields : [f]);
      for (const f of flat) out[f.name] = String(fd.get(f.name) || '').trim();
      if (flat.some((f) => f.required && !out[f.name])) return;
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

// Ask for a phase's name, duration, colour and alarm. Re-asks until the duration is valid.
async function phaseForm(title, p = {}) {
  let { name = '', durationSec = 0, color = PHASE_COLORS[0][0], alarm = 'chime' } = p;
  let min = durationSec ? String(Math.floor(durationSec / 60)) : '', sec = durationSec ? String(durationSec % 60) : '';
  let error = '';
  for (;;) {
    const r = await openModal({
      title, message: error,
      fields: [
        { name: 'name', label: 'Name (optional)', value: name, placeholder: 'e.g. Work, Rest, Warm-up' },
        { name: 'min', label: 'Minutes', value: min, placeholder: '0', inputmode: 'numeric' },
        { name: 'sec', label: 'Seconds', value: sec, placeholder: '0', inputmode: 'numeric' },
        { name: 'color', label: 'Colour', type: 'select', value: color, options: PHASE_COLORS.map(([value, label]) => ({ value, label })) },
        { name: 'alarm', label: 'Alarm when it ends', type: 'select', value: alarm,
          options: Object.entries(ALARMS).map(([value, a]) => ({ value, label: a.label })) },
      ],
    });
    if (!r) return null;
    ({ name, min, sec, color, alarm } = r);
    const total = (parseInt(min, 10) || 0) * 60 + (parseInt(sec, 10) || 0);
    if (total > 0) return { name, durationSec: total, color, alarm };
    error = 'Give the phase a duration of at least 1 second.';
  }
}

/* Phase presets: each lists the kinds of phase it uses (with default minutes, colour
   and alarm, all adjustable when adding it) and the order they run in. */
const PHASE_PRESETS = {
  pomodoro: {
    label: 'Pomodoro',
    kinds: {
      work: { name: 'Work', min: 25, color: '#e5534b', alarm: 'bell' },
      short: { name: 'Short Rest', min: 5, color: '#2fbf71', alarm: 'chime' },
      long: { name: 'Long Rest', min: 15, color: '#4f8cff', alarm: 'chime' },
    },
    order: ['work', 'short', 'work', 'short', 'work', 'long'],
  },
  fivebyfive: {
    label: 'Lifting 5x5',
    kinds: {
      rest: { name: 'Rest', min: 5, color: '#4f8cff', alarm: 'bell' },
    },
    order: ['rest', 'rest', 'rest', 'rest', 'rest'],
  },
};
const presetSummary = (pr) => pr.order.map((k) => pr.kinds[k].name).join(' → ');

// Pick a preset, adjust its phases, then add them (replacing or after the current ones).
async function presetForm(aid) {
  const a = getAct(aid), existing = (a.phases || []).length;
  const pick = await openModal({
    title: 'Add preset',
    fields: [
      { name: 'preset', label: 'Preset', type: 'select', value: Object.keys(PHASE_PRESETS)[0],
        options: Object.entries(PHASE_PRESETS).map(([value, pr]) => ({ value, label: `${pr.label} · ${plural(pr.order.length, 'phase', 'phases')}` })) },
      ...(existing ? [{ name: 'mode', label: `Existing phases (${existing})`, type: 'select', value: 'replace',
        options: [{ value: 'replace', label: 'Replace them' }, { value: 'append', label: 'Keep them and add after' }] }] : []),
    ],
    ok: 'Next',
  });
  if (!pick) return null;
  const pr = PHASE_PRESETS[pick.preset];
  if (!pr) return null;
  const cur = Object.fromEntries(Object.entries(pr.kinds).map(([k, d]) => [k, { min: String(d.min), color: d.color, alarm: d.alarm }]));
  let error = '';
  for (;;) {
    const r = await openModal({
      title: pr.label, message: error || presetSummary(pr),
      fields: Object.entries(pr.kinds).map(([k, d]) => ({
        type: 'group', label: d.name, color: cur[k].color,
        fields: [
          { name: `${k}_min`, label: 'Minutes', value: cur[k].min, inputmode: 'decimal' },
          { name: `${k}_color`, label: 'Colour', type: 'select', value: cur[k].color, options: PHASE_COLORS.map(([value, label]) => ({ value, label })) },
          { name: `${k}_alarm`, label: 'Alarm', type: 'select', value: cur[k].alarm,
            options: Object.entries(ALARMS).map(([value, al]) => ({ value, label: al.label })) },
        ],
      })),
      ok: `Add ${pr.order.length} phases`,
    });
    if (!r) return null;
    for (const k of Object.keys(pr.kinds)) cur[k] = { min: r[`${k}_min`], color: r[`${k}_color`], alarm: r[`${k}_alarm`] };
    const secs = Object.fromEntries(Object.keys(pr.kinds).map((k) => [k, Math.round((parseFloat(cur[k].min.replace(',', '.')) || 0) * 60)]));
    const bad = Object.keys(pr.kinds).find((k) => !(secs[k] > 0));
    if (bad) { error = `Give ${pr.kinds[bad].name} at least 1 second (e.g. 0.5 for 30 seconds).`; continue; }
    const phases = pr.order.map((k) => ({ id: uid(), name: pr.kinds[k].name, durationSec: secs[k], color: cur[k].color, alarm: cur[k].alarm }));
    return { phases, replace: pick.mode !== 'append' };
  }
}

/* =====================================================================
   Views — each returns { title, back, tab, body } or null (redirected)
   ===================================================================== */
const ui = { calYear: null, calMonth: null, calFilter: 'all', calSelected: dayKey(), calEdit: null, lastSub: {}, phaseIdx: {} };

const views = {
  home() {
    if (!db.activities.length) return redirect('#/setup', 'Create your first activity to get started.');
    const today = dayKey();
    const list = db.activities.map((a) => {
      const st = getStatus(today, a.id);
      const pill = timer?.aid === a.id ? '<span class="pill live">● In progress</span>'
        : st === 'done' ? '<span class="pill done">✓ Done</span>'
        : st === 'skipped' ? '<span class="pill skipped">Skipped</span>' : '';
      return `<a class="card row" href="#/a/${a.id}">
        <div class="grow">
          <div class="card-title">${esc(a.name)}</div>
          <div class="muted small">${a.subs.length ? esc(a.subs.map((s) => s.name).join(', ')) : 'No sub-activities yet'}</div>
        </div>
        ${pill}
        <span class="chev">›</span>
      </a>`;
    }).join('');
    return { title: 'Activities', tab: 'home', body: list };
  },

  /* Combined practice screen: timer → current sub-activity → today → sub-activity list.
     With no sub-activities, the session is recorded against the activity itself (sid ''). */
  a(aid, sidArg) {
    const a = getAct(aid);
    if (!a) return redirect('#/');
    const mine = !!timer && timer.aid === aid;
    const other = timer && !mine ? getAct(timer.aid) : null;
    const has = (id) => a.subs.some((s) => s.id === id);
    const sid = [sidArg, mine ? timer.sid : null, ui.lastSub[aid]].find(has) || (a.subs[0]?.id ?? '');
    ui.lastSub[aid] = sid;
    if (mine && timer.sid !== sid) switchSub(sid);

    const s = getSub(aid, sid), today = dayKey();
    const running = mine && timer.running, total = mine ? elapsedMs() : 0;
    const phases = a.phases || [];
    const pIdx = Math.min(mine ? timer.phaseIdx : (ui.phaseIdx[aid] || 0), Math.max(0, phases.length - 1));
    const phase = phases[pIdx] || null;
    const pEl = mine ? phaseElapsedMs() : 0;
    const started = mine && (total > 0 || pEl > 0);
    const vars = subVars(aid, sid);
    const rec = dayRecord(aid, sid, mine ? timer.day : today);
    const vals = (mine && timer.values[sid]) || (rec ? rec.values : lastValues(aid, sid));

    const timerCard = other
      ? `<div class="card">
          <h3>Another session is in progress</h3>
          <p class="muted small">${esc(other.name)} — <span data-timer>${fmtClock(elapsedMs())}</span>.
            Finish or discard it before practising ${esc(a.name)}.</p>
          <div class="btn-row">
            <a class="btn" href="#/a/${other.id}">Open ${esc(other.name)}</a>
            <button class="btn danger" data-action="discardSession">Discard it</button>
          </div>
        </div>`
      : phase
      // Phased timer: count down the current phase, show phases as coloured buttons.
      ? `<div class="card timer phased" style="--phase:${phase.color}">
          <div class="phase-label">${esc(phaseName(phase, pIdx))}</div>
          <div class="timer-display ${running ? 'running' : ''}" data-phase-left>${fmtClock(phaseLeftMs(phase, pEl))}</div>
          <div class="phase-bar"><span data-phase-bar style="width:${Math.min(100, pEl / (phase.durationSec * 10))}%"></span></div>
          <div class="muted small" style="margin-bottom:14px">Session total <span data-timer>${fmtClock(total)}</span></div>
          <div class="phases">${phases.map((p, i) => `<button class="phase-btn ${i === pIdx ? 'current' : ''}" style="--c:${p.color}"
              data-action="selectPhase" data-aid="${aid}" data-idx="${i}" aria-pressed="${i === pIdx}">
              <span>${esc(phaseName(p, i))}</span><small>${fmtClock(p.durationSec * 1000)}</small></button>`).join('')}</div>
          <div class="btn-row">
            <button class="btn big ${running ? '' : 'primary'}" data-action="timerToggle" data-aid="${aid}" data-sid="${sid}">
              ${running ? '❚❚ Stop' : pEl ? '▶ Resume' : '▶ Start'}</button>
            ${started ? '<button class="btn big" data-action="timerReset" style="flex:.5">Reset</button>' : ''}
          </div>
        </div>`
      : `<div class="card timer">
          <div class="timer-display ${running ? 'running' : ''}" data-timer>${fmtClock(total)}</div>
          <div class="btn-row">
            <button class="btn big ${running ? '' : 'primary'}" data-action="timerToggle" data-aid="${aid}" data-sid="${sid}">
              ${running ? '❚❚ Stop' : total ? '▶ Resume' : '▶ Start'}</button>
            ${total ? '<button class="btn big" data-action="timerReset" style="flex:.5">Reset</button>' : ''}
          </div>
        </div>`;

    const current = `<div class="card">
        <div class="row" style="margin-bottom:12px">
          <h3 class="grow" style="margin:0">${s ? esc(s.name) : 'This session'}</h3>
          ${mine && timer.touched[sid] && s ? `<span class="pill done" data-subtimer="${sid}">${fmtClock(subElapsedMs(sid))}</span>` : ''}
        </div>
        ${rec ? '<p class="muted small" style="margin:-6px 0 12px">Recorded today · changes update the record</p>' : ''}
        ${vars.map((v) => varInput(v, aid, sid, vals[v.id], !!other)).join('')
          || `<p class="muted small">No variables. <a href="${s ? `#/setup/s/${aid}/${sid}` : `#/setup/a/${aid}`}" style="color:var(--accent)">Add some in Setup</a>.</p>`}
      </div>`;

    const actionsHtml = other ? '' : `<button class="btn success block big" data-action="finishSession" data-aid="${aid}">✓ Finish &amp; mark today done</button>
      ${mine ? '<button class="btn ghost block" data-action="discardSession">Discard session</button>' : ''}`;

    const list = a.subs.map((x) => {
      const last = subSessions(aid, x.id)[0];
      return `<button class="sub-item ${x.id === sid ? 'current' : ''}" data-action="selectSub" data-aid="${aid}" data-sid="${x.id}">
        <span class="grow">
          <span class="sub-name">${esc(x.name)}</span>
          <span class="muted small">${last ? `Last: ${fmtDate(last.date)}` : 'Not practised yet'}</span>
        </span>
        ${mine && timer.touched[x.id] ? `<span class="pill done" data-subtimer="${x.id}">${fmtClock(subElapsedMs(x.id))}</span>` : ''}
      </button>`;
    }).join('');

    return {
      title: a.name, back: '#/', tab: 'home',
      body: `${timerCard}${current}${actionsHtml}
        <h2>Sub-activities</h2>
        ${list ? `<div class="card sub-list">${list}</div>`
          : `<div class="card"><p class="muted small" style="margin:0">No sub-activities yet. You can split ${esc(a.name)} into
              sub-activities (like “Bench press” or “Answering e-mails”) in the
              <a href="#/setup/a/${aid}" style="color:var(--accent)">Setup tab</a>.</p></div>`}`,
    };
  },

  // Old addresses from earlier versions now open the combined screen.
  s(aid, sid) { return redirect(`#/a/${aid}/${sid}`); },
  session(aid, sid) { return redirect(`#/a/${aid}/${sid}`); },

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

  calendar() {
    const now = new Date();
    if (ui.calYear === null) { ui.calYear = now.getFullYear(); ui.calMonth = now.getMonth(); }
    if (ui.calFilter !== 'all' && !getAct(ui.calFilter)) ui.calFilter = 'all';
    const y = ui.calYear, m = ui.calMonth, f = ui.calFilter;
    const today = dayKey();
    const inFilter = (aid) => !!getAct(aid) && (f === 'all' || aid === f);

    const dayStats = (k) => {
      let done = 0, skipped = 0;
      for (const [aid, v] of Object.entries(db.status[k] || {})) {
        if (!inFilter(aid)) continue;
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
      const cnt = f === 'all' && (st.done || st.skipped)
        ? `<span class="cnt">${[st.done && `${st.done}✓`, st.skipped && `${st.skipped}✕`].filter(Boolean).join(' ')}</span>` : '';
      cells += `<button class="cal-day ${cls} ${k === today ? 'today' : ''} ${k === ui.calSelected ? 'selected' : ''} ${k > today ? 'future' : ''}"
        data-action="selectDay" data-date="${k}" aria-label="${fmtDate(k)}">${d}${cnt}</button>`;
    }

    // Month session totals
    const monthPrefix = `${y}-${pad(m + 1)}`;
    const monthSessions = db.sessions.filter((x) => x.date.startsWith(monthPrefix) && inFilter(x.aid));
    const monthSec = monthSessions.reduce((t, x) => t + (x.durationSec || 0), 0);

    // Current streak of days with at least one activity done
    let streak = 0;
    const cur = new Date();
    if (!dayStats(dayKey(cur)).done) cur.setDate(cur.getDate() - 1);
    while (dayStats(dayKey(cur)).done) { streak++; cur.setDate(cur.getDate() - 1); }

    // Selected day details: activity status + what was practised
    const sel = ui.calSelected;
    const details = db.activities.filter((a) => f === 'all' || a.id === f).map((a) => {
      const rows = db.sessions.filter((x) => x.aid === a.id && x.date === sel).map((x) => {
        const s = x.sid ? getSub(a.id, x.sid) : null;
        if (x.sid && !s) return '';
        const vars = subVars(a.id, x.sid || ''), editing = ui.calEdit === x.id;
        const head = `<div class="row"><div class="grow">${s ? esc(s.name) : 'Session'}</div><span class="muted small">${fmtDur(x.durationSec)}</span>
              ${editing ? '' : `<button class="x-btn edit" data-action="editEntry" data-id="${x.id}" aria-label="Edit values">✎</button>`}
              <button class="x-btn" data-action="deleteSession" data-id="${x.id}" aria-label="Delete entry">✕</button></div>`;
        if (!editing) return `<div class="day-sub">${head}${valueChips(vars, x.values)}</div>`;
        // Edit mode: every variable as a plain text box (empty ones too), then Save / Cancel.
        return `<div class="day-sub editing" data-entry="${x.id}">${head}
            ${vars.map((v) => `<label>${esc(varLabel(v))}<input type="${v.type === 'number' ? 'number' : 'text'}"
                ${v.type === 'number' ? 'inputmode="decimal" step="any"' : 'autocomplete="off"'}
                data-edit-var="${v.id}" value="${esc(x.values?.[v.id] ?? '')}"></label>`).join('')
              || '<p class="muted small">This entry has no variables.</p>'}
            <div class="btn-row">
              <button class="btn primary" data-action="saveEntry" data-id="${x.id}">✓ Save</button>
              <button class="btn" data-action="cancelEntry">Cancel</button>
            </div>
          </div>`;
      }).join('');
      return `<div class="card"><h3>${esc(a.name)}</h3>${statusToggle(sel, a.id)}${rows}</div>`;
    }).join('');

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
            ${f === 'all' ? '<span><i style="background:var(--partial)"></i>Some skipped</span>' : ''}
            <span><i style="background:var(--skip)"></i>Skipped</span>
          </div>
        </div>
        <div class="stats">
          <div class="stat"><div class="num">${doneDays}</div><div class="lbl">days practiced</div></div>
          <div class="stat"><div class="num">${skippedDays}</div><div class="lbl">days skipped</div></div>
          <div class="stat"><div class="num">${fmtDur(monthSec)}</div><div class="lbl">practice time</div></div>
          <div class="stat"><div class="num">${streak}</div><div class="lbl">day streak</div></div>
        </div>
        <h2>${fmtDate(sel, { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
        ${details || empty('Nothing to show', 'Add activities in Setup first.')}`,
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
          <p class="small">${plural(nAct, 'activity', 'activities')} · ${plural(nSes, 'session', 'sessions')} saved</p>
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

      <h2>Timer phases</h2>
      <div class="card">
        ${(a.phases || []).map((p, i) => `<div class="var-row">
          <span class="swatch" style="background:${p.color}"></span>
          <button class="grow var-edit" data-action="editPhase" data-aid="${aid}" data-idx="${i}">
            ${esc(phaseName(p, i))}
            <span class="muted small">· ${fmtClock(p.durationSec * 1000)} · ${esc(ALARMS[p.alarm]?.label || 'Chime')}</span>
          </button>
          <button class="x-btn" data-action="testAlarm" data-alarm="${p.alarm}" aria-label="Play alarm">🔔</button>
          ${i ? `<button class="x-btn" data-action="movePhase" data-aid="${aid}" data-idx="${i}" aria-label="Move up">↑</button>` : ''}
          <button class="x-btn" data-action="deletePhase" data-aid="${aid}" data-idx="${i}" aria-label="Delete phase">✕</button>
        </div>`).join('')}
        <p class="muted small" style="margin:${(a.phases || []).length ? '10px' : '0'} 0 0">Optional. The timer counts down each phase,
          plays its alarm when it ends, then moves to the next phase and waits for you to press Start. After the last phase it goes back to the first.
          Without phases, the timer simply counts up.</p>
        <div class="btn-row">
          <button class="btn small" data-action="addPhase" data-aid="${aid}">+ Add phase</button>
          <button class="btn small" data-action="addPreset" data-aid="${aid}">+ Add preset</button>
        </div>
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
      <a class="btn block" href="#/a/${aid}/${sid}">Practise ${esc(s.name)} ›</a>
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
  renderBanner(view, args);
  if (location.hash !== lastHash) { window.scrollTo(0, 0); lastHash = location.hash; }
}
window.addEventListener('hashchange', render);

// Shows the running session on every screen except that activity's own.
function renderBanner(view, args) {
  const banner = $('#banner');
  const act = timer && getAct(timer.aid);
  const show = act && !(view === 'a' && args[0] === timer.aid);
  banner.hidden = !show;
  document.body.classList.toggle('has-banner', !!show);
  if (!show) return;
  const s = getSub(timer.aid, timer.sid);
  banner.href = `#/a/${timer.aid}/${timer.sid}`;
  banner.innerHTML = `<span class="rec ${timer.running ? '' : 'paused'}"></span>
    <span class="grow">${esc(act.name)}${s ? ` · ${esc(s.name)}` : ''} — <span data-timer>${fmtClock(elapsedMs())}</span></span><strong>Open ›</strong>`;
}

/* ---------- Timer tick + screen wake lock ---------- */
setInterval(() => {
  if (!timer) return;
  const p = curPhase();
  if (p && timer.running && phaseElapsedMs() >= p.durationSec * 1000) { phaseDone(); return; }
  if (p) {
    const el = phaseElapsedMs(), left = fmtClock(phaseLeftMs(p, el));
    document.querySelectorAll('[data-phase-left]').forEach((n) => { if (n.textContent !== left) n.textContent = left; });
    document.querySelectorAll('[data-phase-bar]').forEach((n) => { n.style.width = `${Math.min(100, el / (p.durationSec * 10))}%`; });
  }
  const t = fmtClock(elapsedMs());
  document.querySelectorAll('[data-timer]').forEach((el) => { if (el.textContent !== t) el.textContent = t; });
  document.querySelectorAll('[data-subtimer]').forEach((el) => {
    const v = fmtClock(subElapsedMs(el.dataset.subtimer));
    if (el.textContent !== v) el.textContent = v;
  });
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

// Record a value for a sub-activity in the current session, starting one if needed.
// If the sub-activity already has a record for the session's day, the edit goes
// straight into it; otherwise it starts (or joins) the current session.
function setVar(aid, sid, vid, value) {
  if (timer && timer.aid !== aid) return;
  const rec = dayRecord(aid, sid, recordDay(aid));
  if (rec) {
    const v = subVars(aid, sid).find((x) => x.id === vid), val = v ? parseVal(v, value) : undefined;
    if (val === undefined) delete rec.values[vid]; else rec.values[vid] = val;
    save();
    if (!timer) return;
  }
  if (!timer) createTimer(aid, sid);
  loadSub(sid);
  timer.values[sid][vid] = value;
  if (!rec) timer.touched[sid] = true;
  saveTimer();
}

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
    db.sessions = db.sessions.filter((x) => x.aid !== aid);
    for (const k of Object.keys(db.status)) {
      delete db.status[k][aid];
      if (!Object.keys(db.status[k]).length) delete db.status[k];
    }
    db.activities = db.activities.filter((x) => x.id !== aid);
    if (timer?.aid === aid) { timer = null; saveTimer(); syncWakeLock(); }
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
    if (!await confirmBox(`Delete “${s.name}”?`, 'This removes its session history. It cannot be undone.')) return;
    db.sessions = db.sessions.filter((x) => x.sid !== sid);
    a.subs = a.subs.filter((x) => x.id !== sid);
    if (timer?.aid === aid) {
      if (timer.sid === sid && timer.running) timer.runStart = Date.now();
      for (const k of ['bySid', 'values', 'notes', 'touched']) delete timer[k][sid];
      if (timer.sid === sid) { timer.sid = a.subs[0]?.id ?? ''; loadSub(timer.sid); }
      saveTimer(); syncWakeLock();
    }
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
  setStatus({ date, aid, val }) { setStatus(date, aid, val); render(); },

  selectSub({ aid, sid }) {
    if (timer?.aid === aid) switchSub(sid);
    ui.lastSub[aid] = sid;
    const h = `#/a/${aid}/${sid}`;
    if (location.hash === h) render(); else location.replace(h);
  },
  timerToggle({ aid, sid }) {
    if (timer && timer.aid !== aid) return;
    if (!timer) createTimer(aid, sid);
    if (timer.running) { settle(); timer.running = false; timer.runStart = null; }
    else {
      audio(); // unlock sound now, while we have a tap, so the phase alarm can play later
      timer.running = true; timer.runStart = Date.now();
      timer.startedAt ||= Date.now();
      timer.touched[timer.sid] = true;
    }
    saveTimer(); syncWakeLock(); render();
  },
  async timerReset() {
    if (!await confirmBox('Reset timer?', 'All time in this session goes back to 00:00. Values you entered are kept.', 'Reset')) return;
    timer.bySid = {}; timer.running = false; timer.runStart = null;
    timer.phaseIdx = 0; timer.phaseMs = 0;
    saveTimer(); syncWakeLock(); render();
  },
  selectPhase({ aid, idx }) {
    if (timer && timer.aid !== aid) return;
    if (timer) { settle(); timer.phaseIdx = Number(idx); timer.phaseMs = 0; saveTimer(); }
    else ui.phaseIdx[aid] = Number(idx);
    render();
  },

  async addPhase({ aid }) {
    const p = await phaseForm('New phase');
    if (!p) return;
    (getAct(aid).phases ||= []).push({ id: uid(), ...p });
    save(); render();
  },
  async addPreset({ aid }) {
    const r = await presetForm(aid);
    if (!r) return;
    const a = getAct(aid);
    a.phases = r.replace ? r.phases : [...(a.phases || []), ...r.phases];
    // A running session on this activity starts the new phases from the top.
    if (r.replace) { ui.phaseIdx[aid] = 0; if (timer?.aid === aid) { settle(); timer.phaseIdx = 0; timer.phaseMs = 0; saveTimer(); } }
    save(); toast(`${plural(r.phases.length, 'phase', 'phases')} added ✓`); render();
  },
  async editPhase({ aid, idx }) {
    const p = getAct(aid).phases[idx];
    const r = await phaseForm('Edit phase', p);
    if (!r) return;
    Object.assign(p, r);
    save(); render();
  },
  async deletePhase({ aid, idx }) {
    const a = getAct(aid), p = a.phases[idx];
    if (!await confirmBox(`Delete “${phaseName(p, Number(idx))}”?`, 'It will be removed from this activity\'s timer.')) return;
    a.phases.splice(idx, 1);
    save(); render();
  },
  movePhase({ aid, idx }) {
    const ps = getAct(aid).phases, i = Number(idx);
    [ps[i - 1], ps[i]] = [ps[i], ps[i - 1]];
    save(); render();
  },
  testAlarm({ alarm }) { playAlarm(alarm); },
  step({ aid, sid, vid, dir }) {
    const input = document.querySelector(`input[data-var="${vid}"]`);
    const n = (parseFloat(input.value) || 0) + Number(dir);
    input.value = Math.round(n * 1000) / 1000;
    setVar(aid, sid, vid, input.value);
  },
  finishSession({ aid }) {
    let n = 0, date = dayKey();
    if (timer?.aid === aid) {
      settle();
      date = timer.day || date;
      // '' = practice recorded against the activity itself (no sub-activity).
      for (const sid of ['', ...getAct(aid).subs.map((s) => s.id)]) {
        if (!timer.touched[sid]) continue;
        const values = {};
        for (const v of subVars(aid, sid)) {
          const val = parseVal(v, timer.values[sid]?.[v.id]);
          if (val !== undefined) values[v.id] = val;
        }
        const secs = Math.round((timer.bySid[sid] || 0) / 1000);
        const rec = dayRecord(aid, sid, date);
        if (rec) { rec.durationSec = (rec.durationSec || 0) + secs; rec.values = values; }
        else db.sessions.push({ id: uid(), aid, sid, date, start: (timer.startedAt || Date.now()) + n, durationSec: secs, values });
        n++;
      }
      timer = null; saveTimer(); syncWakeLock();
    }
    setStatus(date, aid, 'done', true);
    toast(n ? `Session saved · marked done ✓` : 'Today marked done ✓');
    render();
  },
  async discardSession() {
    if (!await confirmBox('Discard this session?', 'The time and values entered in this session will be lost.', 'Discard')) return;
    timer = null; saveTimer(); syncWakeLock(); render();
  },
  async deleteSession({ id }) {
    if (!await confirmBox('Delete this entry?', 'It will be removed from the history. The day\'s done/skipped mark is kept.')) return;
    db.sessions = db.sessions.filter((x) => x.id !== id);
    save(); render();
  },

  calMove({ dir }) {
    const d = new Date(ui.calYear, ui.calMonth + Number(dir), 1);
    ui.calYear = d.getFullYear(); ui.calMonth = d.getMonth(); render();
  },
  selectDay({ date }) { ui.calSelected = date; ui.calEdit = null; render(); },
  editEntry({ id }) {
    ui.calEdit = id; render();
    document.querySelector(`[data-entry="${id}"] input`)?.focus();
  },
  cancelEntry() { ui.calEdit = null; render(); },
  saveEntry({ id }) {
    const x = db.sessions.find((e) => e.id === id);
    if (!x) return;
    const values = {};
    for (const v of subVars(x.aid, x.sid || '')) {
      const input = document.querySelector(`[data-entry="${id}"] [data-edit-var="${v.id}"]`);
      const val = parseVal(v, input ? input.value : x.values?.[v.id]);
      if (val !== undefined) values[v.id] = val;
    }
    x.values = values;
    // Keep an open session on this record's day in step with the edit.
    if (timer?.aid === x.aid && timer.day === x.date && timer.values[x.sid || '']) timer.values[x.sid || ''] = { ...values };
    ui.calEdit = null;
    save(); saveTimer(); toast('Entry updated ✓'); render();
  },

  exportData() {
    const blob = new Blob([JSON.stringify({ app: 'practice-tracker', version: 2, exported: new Date().toISOString(), ...db }, null, 2)],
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
    save(); saveTimer(); syncWakeLock(); location.hash = '#/'; render();
  },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || !actions[el.dataset.action]) return;
  e.preventDefault();
  actions[el.dataset.action]({ ...el.dataset }, el);
});

document.addEventListener('input', (e) => {
  const { aid, sid, var: vid } = e.target.dataset;
  if (!aid || sid === undefined || !vid) return;
  setVar(aid, sid, vid, e.target.value);
});

document.addEventListener('change', (e) => {
  if (e.target.dataset.change === 'calFilter') { ui.calFilter = e.target.value; render(); }
  // Preset dialog: keep a group's colour swatch in step with its colour choice.
  if (e.target.name?.endsWith('_color')) {
    const sw = e.target.closest('.field-group')?.querySelector('legend .swatch');
    if (sw) sw.style.background = e.target.value;
  }
});

$('#importFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const d = JSON.parse(await file.text());
    if (!Array.isArray(d.activities) || !Array.isArray(d.sessions) || typeof d.status !== 'object') throw new Error('bad');
    if (!await confirmBox('Replace current data?',
      `The backup has ${plural(d.activities.length, 'activity', 'activities')} and ${plural(d.sessions.length, 'session', 'sessions')}. It will replace everything on this device.`, 'Replace')) return;
    db = migrateDb({ activities: d.activities, sessions: d.sessions, status: d.status || {} });
    timer = null; saveTimer(); syncWakeLock();
    save(); toast('Backup imported ✓'); location.hash = '#/'; render();
  } catch (err) {
    toast('That file is not a valid Practice Tracker backup.');
  }
});

// Drop a saved session whose activity no longer exists.
if (timer && !getAct(timer.aid)) { timer = null; saveTimer(); }
render();
syncWakeLock();
