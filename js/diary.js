import { requireAuth, loadSmart } from './app.js';
import {
  db, getUserId, collection, doc, getDoc, getDocs, setDoc, deleteDoc, deleteField, query, where, orderBy, limit
} from './firebase-config.js';
import { getTodayString, getDayOfWeek, formatDateIT, formatDateShort, showToast, DAYS_IT, DAY_ORDER } from './app.js';
import { generateWeeklyCoachReportAI, calcMacrosFromText, analyzeFoodImageAI } from './gemini.js';
import { analyzeWeeklyData, buildAISummary, generateLocalFallback, buildExportModel, validateAIResponse } from './insights-engine.js';
import { generatePDF, generateCSV, generateJSON } from './export-engine.js';
import {
  runPredictivePipeline,
  getOrGenerateCoachReport,
  generateDemo90DaysData,
  compileMissingDataWithAI,
  saveGuidedMissingData,
  confirmWeeklyCheckinDecision
} from './predictive-core.js';
import { renderAndamentoDashboardHTML, renderAllenamentoDashboardHTML } from './predictive-ui.js';

const TODAY = getTodayString();
let currentMonth = new Date(TODAY + 'T12:00:00');
currentMonth.setDate(1);
let programData  = null;
let monthLogs    = {};
let allRecentLogs = {};
let selectedDate = null;
let settingsData = null;
let _dietPlanCache = null;
let latestCheckWeight = null;
let calendarEvents = [];
let _predictiveState = null;
let _predictiveCoachReport = null;
let _isDemo90Active = false;
let _isLoadingCoachAI = false;

const EVENTO_COLORI = {
  micro_check: '#3a86ff', check_completo: '#3a86ff',
  cancello: '#ffc300',
  fase: '#b5179e',
  traguardo: '#30d158',
  pasto_libero: '#ff9f0a',
  viaggio: '#64d2ff',
  donazione: '#ff453a',
  blocco_scheda: '#bf5af2',
  scadenza: '#5e5ce6'
};

const EVENTO_ICONE = {
  micro_check: '📋', check_completo: '📸',
  cancello: '🚪', fase: '🏁',
  traguardo: '🏆',
  pasto_libero: '🍽️',
  viaggio: '🚗',
  donazione: '🩸',
  blocco_scheda: '🔄',
  scadenza: '📦'
};

const FASE_COLORI = {
  'cut': '#ff453a', 'transizione': '#ffc300',
  'costruzione': '#30d158', 'lean bulk': '#30d158',
  'definizione': '#3a86ff', 'ricarica': '#a855f7'
};

async function init() {
  const userId = getUserId();
  if (!userId) {
    console.warn("User ID is not defined yet.");
    return;
  }

  // Se l'URL ha #andamento o #allenamento apri direttamente quella tab
  const hashTab = (window.location.hash || '').replace('#', '');
  if (['andamento', 'allenamento', 'week', 'cal'].includes(hashTab)) {
    setTimeout(() => window.showTab(hashTab), 0);
  }

  // Render immediato (sincrono/offline) per evitare qualsiasi spinner bloccato mentre Firestore risponde
  refreshPredictiveDashboards({ persist: false }).catch(() => {});

  // Intervallo ultimi 120 giorni su __name__ ASC (usa l'indice nativo Firestore senza richiedere indici compositi)
  const cutoffDate = new Date(TODAY + 'T12:00:00');
  cutoffDate.setDate(cutoffDate.getDate() - 120);
  const cutoff120Str = cutoffDate.toISOString().split('T')[0];

  const refs = [
    collection(db, 'users', userId, 'programs'),
    query(
      collection(db, 'users', userId, 'daily_logs'),
      where('__name__', '>=', cutoff120Str)
    ),
    doc(db, 'users', userId, 'settings', 'app'),
    collection(db, 'users', userId, 'diet_plans')
  ];

  try {
    await loadSmart(refs, (snaps) => {
      const [progSnap, logsSnap, settSnap, dietSnap] = snaps;
      const activeDoc = progSnap?.docs?.find(d => d.data()?.active);
      if (activeDoc) programData = activeDoc.data();
      settingsData = settSnap?.exists() ? settSnap.data() : {};
      const activeDiets = (dietSnap?.docs || [])
        .map(d => d.data())
        .filter(d => d?.active);
      activeDiets.sort((a, b) => new Date(b.updated_at || 0) - new Date(a.updated_at || 0));
      _dietPlanCache = activeDiets[0] || null;

      const sortedLogDocs = [...(logsSnap?.docs || [])].sort((a, b) => b.id.localeCompare(a.id));
      sortedLogDocs.forEach(d => {
        const data = d.data();
        const dt = data?.date || d.id;
        if (data && /^\d{4}-\d{2}-\d{2}$/.test(dt)) {
          allRecentLogs[dt] = { ...data, date: dt };
        }
      });

      const lastCompleted = sortedLogDocs
        .map(d => d.data())
        .find(d => d && d.workout?.completed);

      try { renderNextSession(lastCompleted); } catch(e) { console.error('renderNextSession error:', e); }
      try { buildWeekView(); } catch(e) { console.error('buildWeekView error:', e); }
      try { loadCalendar(); } catch(e) { console.error('loadCalendar error:', e); }
      try { refreshPredictiveDashboards({ persist: true }); } catch(e) { console.error('refreshPredictiveDashboards error:', e); }
    });


    // Carica eventi calendario in background
    try {
      const evSnap = await getDocs(query(
        collection(db, 'users', getUserId(), 'calendar_events'),
        orderBy('data')
      ));
      calendarEvents = evSnap.docs
        .filter(d => !d.id.startsWith('_ricorrenze') && d.data().active !== false)
        .map(d => ({ ...d.data(), _id: d.id }));
      renderGrid(currentMonth.getFullYear(), currentMonth.getMonth());
    } catch(e) { /* non-critical */ }

    // Load latest body checks in background (collection reale: 'checks')
    try {
      const userId = getUserId();
      const checkSnap = await getDocs(query(
        collection(db, 'users', userId, 'checks'),
        orderBy('date', 'desc'),
        limit(30)
      ));
      if (!checkSnap.empty) {
        latestCheckWeight = checkSnap.docs[0].data().weight || null;
        window._recentBodyChecks = checkSnap.docs.map(d => ({ id: d.id, ...d.data() }));
        refreshPredictiveDashboards({ persist: false }).catch(() => {});
      }
    } catch(e) { /* non-critical */ }

  } catch (e) {
    console.error('diary init error:', e);
    showToast('Errore caricamento diario dal cloud', 'err');
    refreshPredictiveDashboards({ persist: false }).catch(() => {});
  }
}

// ── Prossima sessione ──────────────────────────────────────
function renderNextSession(lastLog) {
  const el = document.getElementById('next-session');
  if (!el) return;
  if (!programData?.schedule) { el.innerHTML = ''; return; }

  const trainingDays = DAY_ORDER.filter(d => programData.schedule[d]);
  if (!trainingDays.length) { el.innerHTML = ''; return; }

  let nextDay;
  if (lastLog?.workout?.session_day && trainingDays.includes(lastLog.workout.session_day)) {
    const lastIdx = trainingDays.indexOf(lastLog.workout.session_day);
    nextDay = trainingDays[(lastIdx + 1) % trainingDays.length];
  } else {
    const todayDowIdx = DAY_ORDER.indexOf(getDayOfWeek(TODAY));
    nextDay = trainingDays.find(d => DAY_ORDER.indexOf(d) >= todayDowIdx) || trainingDays[0];
  }

  const session  = programData.schedule[nextDay];
  const nextDate = getNextDateForDay(nextDay);

  el.innerHTML = `
    <div class="card card-o" style="margin-bottom:14px">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div>
          <div style="font-size:11px;color:var(--t2);font-weight:700;letter-spacing:1px;text-transform:uppercase;margin-bottom:4px">📌 Prossima sessione</div>
          <div style="font-size:16px;font-weight:800">${session.name}</div>
          <div style="font-size:12px;color:var(--t2);margin-top:3px">${DAYS_IT[nextDay]} · ${formatDateShort(nextDate)} · ${session.exercises?.length || 0} esercizi</div>
        </div>
        <a href="session.html" class="btn btn-o btn-sm" style="text-decoration:none;flex-shrink:0">▶️ Vai</a>
      </div>
    </div>`;
}

function getNextDateForDay(targetDow) {
  const targetIdx  = DAY_ORDER.indexOf(targetDow);
  const todayDowIdx = DAY_ORDER.indexOf(getDayOfWeek(TODAY));
  let diff = targetIdx - todayDowIdx;
  if (diff <= 0) diff += 7;
  const base = new Date(TODAY + 'T12:00:00');
  base.setDate(base.getDate() + diff);
  return base.toISOString().split('T')[0];
}

// ── Calendar ───────────────────────────────────────────────
async function loadCalendar() {
  const y = currentMonth.getFullYear();
  const m = currentMonth.getMonth();
  const monthStr = `${y}-${String(m + 1).padStart(2, '0')}`;

  document.getElementById('month-label').textContent =
    currentMonth.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });

  monthLogs = {};
  const q = query(
    collection(db, 'users', getUserId(), 'daily_logs'),
    where('__name__', '>=', `${monthStr}-01`),
    where('__name__', '<=', `${monthStr}-31`)
  );

  const render = (snap) => {
    snap.docs.forEach(d => {
      const data = d.data();
      const dt = data?.date || d.id;
      if (dt) monthLogs[dt] = { ...data, date: dt };
    });
    renderGrid(y, m);
  };

  try {
    const snap = await getDocs(q);
    render(snap);
  } catch (e) {
    console.warn('loadCalendar error:', e.message);
    if (Object.keys(monthLogs).length === 0) renderGrid(y, m);
  }
}

function renderGrid(year, month) {
  const el = document.getElementById('cal-grid');
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const firstDay    = new Date(year, month, 1).getDay();
  const offset      = firstDay === 0 ? 6 : firstDay - 1;

  // Barre fasi sopra la griglia
  const monthStart = `${year}-${String(month + 1).padStart(2, '0')}-01`;
  const monthEnd = `${year}-${String(month + 1).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;
  const monthFasi = calendarEvents.filter(e =>
    e.tipo === 'fase' && e.data_fine && e.data <= monthEnd && e.data_fine >= monthStart
  );

  let phaseBarHtml = '';
  for (const f of monthFasi) {
    if (!f || !f.titolo) continue;
    const titleLow = (f.titolo || '').toLowerCase();
    let color = '#6e6e73';
    for (const [key, c] of Object.entries(FASE_COLORI)) { if (titleLow.includes(key)) { color = c; break; } }
    const startD = (f.data && f.data > monthStart) ? f.data.split('-')[2].replace(/^0/, '') : '1';
    const endD = (f.data_fine && f.data_fine < monthEnd) ? f.data_fine.split('-')[2].replace(/^0/, '') : daysInMonth;
    const shortTitle = (f.titolo || '').replace(/^FASE \d+[b]?\s*—\s*/, '');

    phaseBarHtml += `
      <div style="margin-bottom:8px;padding:8px 12px;border-radius:8px;background:${color}10;border-left:3px solid ${color}">
        <div style="font-size:10px;font-weight:800;letter-spacing:1px;color:${color}">${f.titolo}</div>
        <div style="font-size:11px;color:var(--t2)">${startD}–${endD} ${new Date(year, month).toLocaleDateString('it-IT', { month: 'short' })}${f.esito ? ' · ' + f.esito : ''}</div>
      </div>`;
  }

  const phaseContainer = document.getElementById('phase-bars') || (() => {
    const div = document.createElement('div');
    div.id = 'phase-bars';
    el.parentNode.insertBefore(div, el);
    return div;
  })();
  phaseContainer.innerHTML = phaseBarHtml;

  let html = '';
  for (let i = 0; i < offset; i++) html += '<div class="cal-day empty"></div>';

  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const log     = monthLogs[dateStr];
    const dow     = getDayOfWeek(dateStr);
    const isOn    = !!(programData?.schedule?.[dow]);
    const isToday = dateStr === TODAY;

    let cls = 'cal-day';
    if (isToday) cls += ' today';
    if (dateStr === selectedDate) cls += ' selected';

    // Dot workout
    let workoutDot = '';
    if (log) {
      const c = log.workout?.completed ? 'var(--green)' : 'var(--t3)';
      workoutDot = `<span class="cal-dot" style="background:${c}"></span>`;
    } else if (dateStr < TODAY && isOn) {
      workoutDot = `<span class="cal-dot" style="background:var(--red)"></span>`;
    } else if (dateStr > TODAY && isOn) {
      workoutDot = `<span class="cal-dot" style="background:var(--accent)"></span>`;
    }

    // Dot eventi (escludi fase — mostrata come barra)
    const dayEvents = calendarEvents.filter(e =>
      e.tipo !== 'fase' && (e.data === dateStr || (e.data_fine && e.data <= dateStr && e.data_fine >= dateStr))
    );
    const eventColors = [...new Set(dayEvents.map(e => EVENTO_COLORI[e.tipo] || '#6e6e73'))];
    const eventDots = eventColors.slice(0, 2).map(c => `<span class="cal-dot" style="background:${c}"></span>`).join('');

    html += `<div class="${cls}" onclick="showDay('${dateStr}')"><span class="cal-num">${d}</span><div class="cal-dots">${workoutDot}${eventDots}</div></div>`;
  }

  el.innerHTML = html;
}

// ── Helper: eventi di un giorno ────────────────────────────
function getEventsForDate(dateStr) {
  return calendarEvents.filter(e =>
    e.data === dateStr || (e.data_fine && e.data <= dateStr && e.data_fine >= dateStr)
  );
}

function renderDayEvents(dateStr) {
  const evts = getEventsForDate(dateStr);
  if (!evts.length) return '';
  return `
    <div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border)">
      <div style="font-size:10px;font-weight:800;color:var(--t3);letter-spacing:1.5px;margin-bottom:8px">EVENTI</div>
      ${evts.map(ev => `
        <div style="margin-bottom:8px;padding:10px;background:rgba(255,255,255,0.02);border-radius:8px;border-left:3px solid ${EVENTO_COLORI[ev.tipo] || '#6e6e73'}">
          <div style="display:flex;align-items:center;gap:6px">
            <span style="font-size:14px">${EVENTO_ICONE[ev.tipo] || '📌'}</span>
            <span style="font-size:13px;font-weight:700;color:var(--t1)">${ev.titolo}</span>
          </div>
          ${ev.descrizione ? `<div style="font-size:11px;color:var(--t2);margin-top:4px;line-height:1.5">${ev.descrizione}</div>` : ''}
          ${ev.azione ? `<div style="font-size:11px;color:var(--accent);margin-top:4px;font-weight:600">📋 ${ev.azione}</div>` : ''}
        </div>
      `).join('')}
    </div>`;
}

// ── Day detail ─────────────────────────────────────────────
window.closeDay = function() {
  document.getElementById('day-detail').style.display = 'none';
  selectedDate = null;
  renderGrid(currentMonth.getFullYear(), currentMonth.getMonth());
};

window.toggleCoachFeedback = function(dateStr) {
  const body = document.getElementById(`fb-body-${dateStr}`);
  const toggle = document.getElementById(`fb-toggle-${dateStr}`);
  if (body && toggle) {
    const show = body.style.display === 'none';
    body.style.display = show ? 'block' : 'none';
    toggle.textContent = show ? '▲ Nascondi' : '▼ Mostra';
  }
};

window.showDay = async function(dateStr) {
  const det = document.getElementById('day-detail');

  // Toggle: click same day again to close
  if (selectedDate === dateStr && det.style.display !== 'none') {
    det.style.display = 'none';
    selectedDate = null;
    renderGrid(currentMonth.getFullYear(), currentMonth.getMonth());
    return;
  }

  selectedDate = dateStr;
  renderGrid(currentMonth.getFullYear(), currentMonth.getMonth());

  det.style.display = 'block';
  det.innerHTML = '<div class="spin"></div>';
  setTimeout(() => { det.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, 100);

  const log = monthLogs[dateStr];
  const dow = getDayOfWeek(dateStr);
  const isOn = !!(programData?.schedule?.[dow]);
  const isFuture = dateStr > TODAY;
  const isPast   = dateStr < TODAY;
  const session  = programData?.schedule?.[dow];
  const X = `<button onclick="closeDay()" style="float:right;background:none;border:none;color:var(--t2);font-size:20px;cursor:pointer;line-height:1;padding:0">✕</button>`;

  // Futuro pianificato
  if (isFuture && !log && isOn && session) {
    det.innerHTML = `
      <div class="diary-card">
        ${X}
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
          <p style="font-size:15px;font-weight:700">${formatDateIT(dateStr)}</p>
          <div style="display:flex;gap:6px;align-items:center">
            <span class="badge" style="background:rgba(124,111,255,.2);color:var(--accent)">📅 Pianificato</span>
            <button class="btn btn-ghost btn-xs" onclick="openEditDay('${dateStr}')">✏️</button>
          </div>
        </div>
        <div style="font-size:14px;font-weight:700;color:var(--accent)">${session.name}</div>
        ${session.time ? `<div style="font-size:12px;color:var(--t2);margin-top:4px">🕐 ${session.time}</div>` : ''}
        <div style="margin-top:10px">
          ${(session.exercises || []).map(ex => {
            const detail = Array.isArray(ex.componenti) && ex.componenti.length
              ? `${ex.durata_min || 4} min (${ex.componenti.join(', ')})`
              : `${ex.sets}×${ex.reps}${ex.per_lato ? '/lato' : ''}`;
            return `<div style="font-size:13px;color:var(--t2);padding:3px 0">💪 ${ex.ordine ? ex.ordine + ' · ' : ''}${ex.name} · ${detail}</div>`;
          }).join('')}
          ${session.cardio ? `<div style="font-size:12px;color:var(--blue);margin-top:4px">🏃 ${session.cardio.type} ${session.cardio.duration_minutes}min</div>` : ''}
        </div>
        ${renderDayEvents(dateStr)}
      </div>`;
    return;
  }

  // Passato senza log e con sessione pianificata = saltata
  if (isPast && !log && isOn) {
    det.innerHTML = `
      <div class="diary-card">
        ${X}
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
          <p style="font-size:15px;font-weight:700">${formatDateIT(dateStr)}</p>
          <div style="display:flex;gap:6px;align-items:center">
            <span class="badge badge-r">❌ Saltata</span>
            <button class="btn btn-ghost btn-xs" onclick="openEditDay('${dateStr}')">✏️</button>
          </div>
        </div>
        <div style="font-size:14px;font-weight:700;color:var(--red)">Sessione saltata: ${session?.name || 'Allenamento'}</div>
        ${session ? `
          <div style="margin-top:10px">
            ${(session.exercises || []).map(ex => {
              const detail = Array.isArray(ex.componenti) && ex.componenti.length
                ? `${ex.durata_min || 4} min`
                : `${ex.sets}×${ex.reps}`;
              return `<div style="font-size:13px;color:var(--t3);padding:2px 0">💪 ${ex.name} · ${detail}</div>`;
            }).join('')}
          </div>` : ''}
        <button class="btn btn-ghost btn-sm" style="margin-top:12px;width:100%" onclick="openRecoverDay('${dateStr}')">📋 Recupera questa giornata</button>
        ${renderDayEvents(dateStr)}
      </div>`;
    return;
  }

  // Nessun dato
  if (!log) {
    det.innerHTML = `
      <div class="diary-card">
        ${X}
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
          <p style="font-size:15px;font-weight:700">${formatDateIT(dateStr)}</p>
          <button class="btn btn-ghost btn-xs" onclick="openEditDay('${dateStr}')">✏️</button>
        </div>
        <p style="color:var(--t2);font-size:14px">Nessun dato registrato</p>
        <div style="display:flex;gap:8px;margin-top:12px">
          <button class="btn btn-ghost btn-sm" onclick="window.openAddMealForDate('${dateStr}')" style="flex:1">＋ Pasto</button>
          <button class="btn btn-ghost btn-sm" onclick="window.openAddMealWithCameraForDate('${dateStr}')" style="flex:1">📸 Scanner</button>
        </div>
        ${isPast ? `<button class="btn btn-ghost btn-sm" style="margin-top:10px;width:100%" onclick="openRecoverDay('${dateStr}')">📋 Recupera questa giornata</button>` : ''}
        ${renderDayEvents(dateStr)}
      </div>`;
    return;
  }

  // Log esistente — riepilogo completo
  const tots = log.nutrition?.totals || {};
  const dietPlan = await getActiveDietPlan();
  const plan = isOn ? dietPlan?.day_on : dietPlan?.day_off;

  let workoutHtml = '';
  if (log.workout?.completed) {
    const w   = log.workout;
    const dur = Math.round((w.duration_seconds || 0) / 60);
    const vol = (w.exercises || []).reduce((a, ex) =>
      a + ex.sets.reduce((b, s) => b + (parseFloat(s.weight) || 0) * (parseFloat(s.reps) || 1), 0), 0);
    const notesHtml = w.notes ? `<div style="font-size:12px;color:var(--t3);margin-top:4px;font-style:italic">"${w.notes}"</div>` : '';
    // Coach feedback collassabile
    let feedbackHtml = '';
    if (w.coach_feedback) {
      const fb = w.coach_feedback;
      const ratingBadge = { eccellente: '🟢', buono: '🔵', sufficiente: '🟡', da_migliorare: '🟠' };
      feedbackHtml = `
        <div style="margin-top:10px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.05)">
          <div style="cursor:pointer;display:flex;align-items:center;gap:8px" onclick="window.toggleCoachFeedback('${dateStr}')">
            <span style="font-size:14px">🧠</span>
            <span style="font-size:12px;font-weight:700;color:var(--accent)">Coach Feedback</span>
            <span style="font-size:11px">${ratingBadge[fb.overall_rating] || '🔵'} ${fb.overall_rating}</span>
            <span id="fb-toggle-${dateStr}" style="font-size:11px;color:var(--t3);margin-left:auto">▼ Mostra</span>
          </div>
          <div id="fb-body-${dateStr}" style="display:none;margin-top:8px;padding:10px;background:rgba(124,111,255,0.04);border-radius:8px;border:1px solid rgba(124,111,255,0.1)">
            <div style="font-size:13px;font-weight:800;margin-bottom:6px">${fb.summary_title}</div>
            <div style="font-size:12px;color:var(--t2);line-height:1.6;margin-bottom:8px">${fb.body}</div>
            ${fb.positivi?.length ? `<div style="margin-bottom:6px">${fb.positivi.map(p => `<div style="font-size:11px;color:var(--green);padding:1px 0">✅ ${p}</div>`).join('')}</div>` : ''}
            ${fb.da_migliorare?.length ? `<div style="margin-bottom:6px">${fb.da_migliorare.map(p => `<div style="font-size:11px;color:var(--orange);padding:1px 0">⚠️ ${p}</div>`).join('')}</div>` : ''}
            ${fb.prossima_sessione ? `<div style="font-size:11px;color:var(--accent);font-weight:600">📌 ${fb.prossima_sessione}</div>` : ''}
          </div>
        </div>`;
    }

    workoutHtml = `
      <div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border)">
        <div style="display:flex;justify-content:space-between;align-items:flex-start">
          <div style="flex:1">
            <div style="font-weight:700;font-size:14px">💪 ${w.session_name || 'Allenamento'}</div>
            <div style="font-size:12px;color:var(--t2);margin-top:3px">⏱ ${dur} min · 🏋️ ${Math.round(vol)} kg vol.</div>
            ${notesHtml}
          </div>
          <div style="display:flex;gap:6px;align-items:center">
            <span class="badge badge-g">✅</span>
            <button class="btn-del" style="padding:5px 10px;font-size:11px" onclick="confirmDeleteWorkout('${dateStr}')">🗑️</button>
          </div>
        </div>
        ${feedbackHtml}
      </div>`;
  } else if (isOn) {
    workoutHtml = `<div style="margin-top:12px;font-size:13px;color:var(--orange)">⚠️ Sessione non completata</div>`;
  }

  const badgeHtml = computeDayBadge(log, plan, isOn);

  det.innerHTML = `
    <div class="diary-card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <p style="font-size:16px;font-weight:800">${formatDateShort(dateStr)}</p>
        <div style="display:flex;gap:8px;align-items:center">
          <span class="badge ${isOn ? 'badge-g' : ''}" style="${!isOn ? 'background:rgba(120,120,160,.15);color:var(--t2)' : ''}">${isOn ? '💪 ON' : '😴 OFF'}</span>
          <button class="btn btn-ghost btn-xs" onclick="openEditDay('${dateStr}')">✏️</button>
          ${X}
        </div>
      </div>
      ${badgeHtml}
      ${tots.kcal ? (() => {
        const diffKcal = plan?.kcal ? Math.round(tots.kcal - plan.kcal) : null;
        const diffPro  = plan?.protein ? Math.round((tots.protein || 0) - plan.protein) : null;
        const diffCarb = plan?.carbs ? Math.round((tots.carbs || 0) - plan.carbs) : null;
        const diffFat  = plan?.fats ? Math.round((tots.fats || 0) - plan.fats) : null;

        const fmtDiff = (val, unit='') => {
          if (val === null) return '';
          const sign = val > 0 ? '+' : '';
          const col = val > 0 ? '#ff453a' : val < 0 ? '#0a84ff' : 'var(--t3)';
          return ` <span style="color:${col};font-weight:700;font-size:11px">(${sign}${val}${unit})</span>`;
        };

        const fmtDiffPro = (val) => {
          if (val === null) return '';
          const sign = val > 0 ? '+' : '';
          const col = val >= 0 ? '#30d158' : '#ff453a';
          return ` <span style="color:${col};font-weight:700;font-size:11px">(${sign}${val}g)</span>`;
        };

        const fmtDiffCarbFat = (val) => {
          if (val === null) return '';
          const sign = val > 0 ? '+' : '';
          const col = val > 0 ? '#ff9f0a' : val < 0 ? '#0a84ff' : 'var(--t3)';
          return ` <span style="color:${col};font-weight:700;font-size:11px">(${sign}${val}g)</span>`;
        };

        const kcalDiffStr = diffKcal !== null ? fmtDiff(diffKcal, ' kcal') : '';
        const proDiffStr  = diffPro !== null ? fmtDiffPro(diffPro) : '';
        const carbDiffStr = diffCarb !== null ? fmtDiffCarbFat(diffCarb) : '';
        const fatDiffStr  = diffFat !== null ? fmtDiffCarbFat(diffFat) : '';

        return `
          <div class="mrow">
            <span class="mlabel">🔥 Kcal</span>
            <span class="mval">${Math.round(tots.kcal)} ${plan?.kcal ? '/ ' + plan.kcal : ''}${kcalDiffStr}</span>
          </div>
          <div class="pbb h4" style="margin-bottom:8px">
            <div class="pbf pb-v" style="width:${plan?.kcal ? Math.min(100, (tots.kcal / plan.kcal * 100)) : 0}%"></div>
          </div>
          <div style="display:flex;gap:12px;font-size:13px;color:var(--t2);flex-wrap:wrap">
            <span>🥩 ${Math.round(tots.protein || 0)}g${proDiffStr}</span>
            <span>🌾 ${Math.round(tots.carbs || 0)}g${carbDiffStr}</span>
            <span>🧈 ${Math.round(tots.fats || 0)}g${fatDiffStr}</span>
            ${tots.saturatedFat != null ? `<span>🥓 Sat: ${Math.round(tots.saturatedFat)}g${!tots.saturatedFatComplete ? ' (inc)' : ''}</span>` : ''}
            ${tots.alcohol != null && tots.alcohol > 0 ? `<span style="color:#f472b6;font-weight:700">🍷 Alcol: ${Math.round(tots.alcohol)}g (${tots.alcoholDrinks||1}d)</span>` : ''}
          </div>`;
      })() : '<p style="color:var(--t3);font-size:13px">Nessun dato nutrizionale</p>'}
      ${log.weight_kg   ? `<div style="margin-top:8px;font-size:13px;color:var(--orange);font-weight:700">⚖️ Peso: ${log.weight_kg} kg</div>` : ''}
      ${log.steps       ? `<div style="margin-top:${log.weight_kg ? '4px' : '8px'};font-size:13px;color:var(--t2)">👟 ${log.steps.toLocaleString('it-IT')} passi</div>` : ''}
      ${log.burned_kcal ? `<div style="font-size:13px;color:var(--t2)">🔥 ${log.burned_kcal} kcal bruciate</div>` : ''}
      ${log.daily_note  ? `<div style="margin-top:10px;font-size:13px;color:var(--t2);font-style:italic">"${log.daily_note}"</div>` : ''}
      
      <div style="display:flex;gap:8px;margin-top:12px">
        <button class="btn btn-ghost btn-sm" onclick="window.openAddMealForDate('${dateStr}')" style="flex:1">＋ Pasto Extra</button>
        <button class="btn btn-ghost btn-sm" onclick="window.openAddMealWithCameraForDate('${dateStr}')" style="flex:1">📸 Scanner Pasto</button>
      </div>

      ${workoutHtml}
      ${renderDayEvents(dateStr)}
    </div>`;
};


async function getActiveDietPlan() {

  if (_dietPlanCache) return _dietPlanCache;
  const coll = collection(db, 'users', getUserId(), 'diet_plans');
  try {
    const snap = await getDocs(coll);
    _dietPlanCache = snap.docs.find(d => d.data().active)?.data() || null;
  } catch (e) {
    console.warn('getActiveDietPlan error:', e.message);
  }
  return _dietPlanCache;
}

function computeDayBadge(log, plan, isOn) {
  const kcal    = log.nutrition?.totals?.kcal    || 0;
  const protein = log.nutrition?.totals?.protein || 0;
  const steps   = log.steps || 0;
  const workoutDone = !!log.workout?.completed;

  // Pasti (40pt) — FitScore 2.0
  let pastiPt = 0;
  if (plan?.kcal > 0 && kcal > 0) {
    let scoreKcal = 0, scoreFats = 0, scoreCarbs = 0;
    
    // Kcal (max 20)
    const ratioKcal = kcal / plan.kcal;
    if (ratioKcal >= 0.95 && ratioKcal <= 1.05) scoreKcal = 20;
    else if (ratioKcal < 0.95) scoreKcal = Math.max(0, 20 - (1 - ratioKcal) * 40);
    else scoreKcal = Math.max(0, 20 - (ratioKcal - 1) * 50); // Penalty for overeating
    
    // Fats (max 10) - Heavy penalty for overeating
    const fats = log.nutrition?.totals?.fats || 0;
    if (plan.fats > 0) {
      const ratioFats = fats / plan.fats;
      if (ratioFats <= 1.05) scoreFats = 10;
      else scoreFats = Math.max(0, 10 - (ratioFats - 1) * 30); // Steep penalty
    } else scoreFats = 10;
    
    // Carbs (max 10) - Moderate penalty
    const carbs = log.nutrition?.totals?.carbs || 0;
    if (plan.carbs > 0) {
      const ratioCarbs = carbs / plan.carbs;
      if (ratioCarbs <= 1.10) scoreCarbs = 10;
      else scoreCarbs = Math.max(0, 10 - (ratioCarbs - 1) * 15);
    } else scoreCarbs = 10;
    
    pastiPt = Math.round(scoreKcal + scoreFats + scoreCarbs);
  } else if (kcal > 0) {
    pastiPt = 20;
  }

  // Allenamento (35pt)
  let allenamPt = 0;
  if (!isOn) allenamPt = 35;
  else if (workoutDone) allenamPt = 35;

  // Passi (15pt)
  const stepsGoal = settingsData?.steps_goal || 0;
  let passiPt = 0;
  if (stepsGoal <= 0) {
    passiPt = 15;
  } else if (steps > 0) {
    const r = steps / stepsGoal;
    if (r >= 1) passiPt = 15;
    else if (r >= 0.75) passiPt = 10;
    else if (r >= 0.5) passiPt = 5;
  }

  // Proteine (10pt) - Heavy penalty for under-eating
  let protPt = 0;
  const planPro = plan?.protein || 0;
  if (planPro > 0 && protein > 0) {
    const ratioPro = protein / planPro;
    if (ratioPro >= 0.9) protPt = 10;
    else protPt = Math.max(0, 10 - (1 - ratioPro) * 20);
  } else if (protein > 0) {
    protPt = 5;
  }
  protPt = Math.round(protPt);

  const score = pastiPt + allenamPt + passiPt + protPt;
  const col = score >= 90 ? '#00dc78' : score >= 75 ? '#4ade80' : score >= 55 ? '#fbbf24' : score >= 35 ? '#ff6a00' : '#ff3b3b';
  const label = score >= 90 ? 'Eccellente' : score >= 75 ? 'Ottimo' : score >= 55 ? 'Nella media' : score >= 35 ? 'Da migliorare' : 'Critico';

  const r = 22, cx = 27, cy = 27;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - score / 100);

  const breakdown = [
    { label: 'Pasti', pts: pastiPt, max: 40, ok: pastiPt >= 30 },
    { label: 'Gym',   pts: allenamPt, max: 35, ok: allenamPt >= 25 },
    { label: 'Passi', pts: passiPt,   max: 15, ok: passiPt >= 10 },
    { label: 'Pro',   pts: protPt,    max: 10, ok: protPt >= 7 }
  ];
  const dots = breakdown.map(b =>
    `<span style="color:${b.ok ? '#4ade80' : 'var(--t3)'};font-size:11px">${b.label}: ${b.pts}/${b.max}</span>`
  ).join(' · ');

  return `
    <div style="display:flex;align-items:center;gap:12px;padding:10px 12px;background:rgba(255,255,255,.03);border:1px solid var(--border);border-radius:10px;margin-bottom:12px">
      <svg width="54" height="54" viewBox="0 0 54 54" style="flex-shrink:0">
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="5"/>
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${col}" stroke-width="5"
          stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" stroke-linecap="round"
          transform="rotate(-90 ${cx} ${cy})" style="filter:drop-shadow(0 0 4px ${col}80)"/>
        <text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central"
          font-size="13" font-weight="900" fill="${col}">${score}</text>
      </svg>
      <div style="flex:1;min-width:0">
        <div style="font-size:13px;font-weight:800;color:${col};margin-bottom:2px">${label}</div>
        <div style="font-size:10px;color:var(--t3);margin-bottom:6px">SmartScore / 100</div>
        <div style="line-height:1.9">${dots}</div>
      </div>
    </div>`;
}

// ── Tab switcher ───────────────────────────────────────────
window.showTab = function(tab) {
  const andEl = document.getElementById('andamento-view');
  const allEl = document.getElementById('allenamento-view');
  const wkEl  = document.getElementById('week-view');
  const calEl = document.getElementById('cal-view');
  const nextEl = document.getElementById('next-session');
  const recEl  = document.getElementById('recent-recap');

  if (andEl) andEl.style.display = tab === 'andamento'   ? 'block' : 'none';
  if (allEl) allEl.style.display = tab === 'allenamento' ? 'block' : 'none';
  if (wkEl)  wkEl.style.display  = tab === 'week'        ? 'block' : 'none';
  if (calEl) calEl.style.display = tab === 'cal'         ? 'block' : 'none';

  // Mostra Prossima Sessione e Focus di Oggi solo nelle viste Calendario / 7 Giorni per tenere puliti i Modelli
  const showClassicHeaders = (tab === 'cal' || tab === 'week');
  if (nextEl) nextEl.style.display = showClassicHeaders ? 'block' : 'none';
  if (recEl)  recEl.style.display  = showClassicHeaders ? 'block' : 'none';

  document.querySelectorAll('.tab-btn').forEach(btn => {
    const t = btn.getAttribute('data-tab');
    btn.classList.toggle('tab-active', t === tab);
  });
};

// ── Dashboards Predittive (Modello 1, Modello 2, Regole & Coach) ──
async function refreshPredictiveDashboards({ persist = true } = {}) {
  try {
    if (_isDemo90Active) {
      _predictiveState = await generateDemo90DaysData({ persistToFirestore: false });
      _predictiveCoachReport = _predictiveState.deterministicCoach;
      renderPredictiveViews();
      return;
    }

    const logsArray = Object.values(allRecentLogs || {});
    _predictiveState = await runPredictivePipeline({
      dailyLogs: logsArray,
      checks: window._recentBodyChecks || [],
      settings: settingsData || {},
      activeDiet: _dietPlanCache,
      activeProgram: programData,
      persistToFirestore: persist
    });

    // Imposta subito il Coach deterministico (sincrono/offline)
    _predictiveCoachReport = _predictiveState.deterministicCoach;
    renderPredictiveViews();

    // Avvia in background il check settimanale automatico Gemini Flash (max 1/settimana, cached per hash)
    if (persist) {
      getOrGenerateCoachReport(_predictiveState, { manualTrigger: false })
        .then(rep => {
          if (rep) {
            _predictiveCoachReport = rep;
            renderPredictiveViews();
          }
        })
        .catch(() => {});
    }
  } catch (err) {
    console.error('refreshPredictiveDashboards error:', err);
    const andEl = document.getElementById('andamento-view');
    if (andEl) {
      andEl.innerHTML = `<div class="card" style="padding:16px;text-align:center"><p style="color:var(--t2);font-size:13px">Impossibile inizializzare la vista predittiva: ${err?.message || 'Errore sconosciuto'}</p><button class="btn btn-v btn-sm" style="margin-top:8px" onclick="window.toggleDemo90Days()">🌱 Avvia Demo 90gg</button></div>`;
    }
  }
}

function renderPredictiveViews() {
  const andEl = document.getElementById('andamento-view');
  const allEl = document.getElementById('allenamento-view');
  if (!_predictiveState) return;

  if (andEl) {
    andEl.innerHTML = renderAndamentoDashboardHTML(_predictiveState, _predictiveCoachReport, {
      isDemo: _isDemo90Active,
      isLoadingCoach: _isLoadingCoachAI
    });
  }
  if (allEl) {
    allEl.innerHTML = renderAllenamentoDashboardHTML(_predictiveState);
  }
}

window.askPredictiveCoach = async function() {
  if (!_predictiveState || _isLoadingCoachAI) return;
  const qInput = document.getElementById('coach-free-question');
  const question = qInput ? qInput.value.trim() : '';

  _isLoadingCoachAI = true;
  renderPredictiveViews();

  try {
    const rep = await getOrGenerateCoachReport(_predictiveState, {
      userQuestion: question,
      manualTrigger: true,
      forceRefresh: true
    });
    if (rep) {
      _predictiveCoachReport = rep;
      showToast(rep.source === 'gemini_flash' ? '🤖 Risposta Coach aggiornata!' : '⚙️ Risposta calcolata dal motore di regole (offline)');
    }
  } catch (err) {
    showToast('Uso insight deterministici (rete non disponibile)', 'info');
  } finally {
    _isLoadingCoachAI = false;
    renderPredictiveViews();
  }
};

window.toggleDemo90Days = async function() {
  _isDemo90Active = !_isDemo90Active;
  await refreshPredictiveDashboards();
  showToast(_isDemo90Active ? '🌱 Caricati 90 giorni di dati demo!' : '🔄 Ripristinati i tuoi dati reali');
};

window.toggleWeeklyCheckinCustom = function() {
  const el = document.getElementById('weekly-checkin-custom-box');
  if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none';
};

window.handleWeeklyCheckinAction = async function(decision) {
  if (!_predictiveState?.weeklyCheckinProposal) return;
  const proposal = _predictiveState.weeklyCheckinProposal;
  if (decision === 'reopen') {
    proposal.status = 'pending';
    renderPredictiveViews();
    return;
  }
  let customKcal = null;
  if (decision === 'modified') {
    customKcal = parseFloat(document.getElementById('weekly-checkin-custom-kcal')?.value);
    if (!customKcal || customKcal < 1000) {
      showToast('Inserisci un valore calorico valido (≥ 1200 kcal)', 'err');
      return;
    }
  }
  try {
    const confirmed = await confirmWeeklyCheckinDecision(proposal, decision, customKcal);
    _predictiveState.weeklyCheckinProposal = confirmed;
    await refreshPredictiveDashboards({ persist: false });
    showToast(`✅ Target settimanale confermato: ${confirmed?.confirmedTarget?.kcal || proposal.currentTargetKcal} kcal/giorno`);
  } catch (e) {
    console.error('handleWeeklyCheckinAction error:', e);
    showToast('Errore salvataggio check-in settimanale', 'err');
  }
};

window.autoFillMissingWithAI = async function(saveImmediately = false) {
  const txtEl = document.getElementById('guided-ai-text');
  const noteEl = document.getElementById('guided-ai-note');
  const userText = txtEl ? txtEl.value.trim() : '';

  showToast('🤖 L\'AI sta estraendo i tuoi dati...', 'info');
  if (noteEl) noteEl.textContent = '⏳ Elaborazione con Gemini Flash in corso...';

  try {
    const rawLogs = Object.values(allRecentLogs || {});
    const res = await compileMissingDataWithAI(userText, _predictiveState, rawLogs);
    const c = res.compiled || {};

    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el && val != null && val !== '') el.value = val;
    };
    setVal('gm-sex', c.sex);
    setVal('gm-height', c.height);
    setVal('gm-dob', c.dob);
    setVal('gm-activity', c.activity_level);
    setVal('gm-goal', c.goal_type);
    setVal('gm-target-w', c.weight_target);
    setVal('gm-rate', c.target_rate_kg_week);
    setVal('gm-today-w', c.today_weight_kg);
    setVal('gm-today-sleep', c.today_sleep_hours);
    setVal('gm-today-complete', c.today_diary_complete);

    if (noteEl) {
      noteEl.innerHTML = `<span style="color:#30d158;font-weight:700">✅ ${res.aiNote || 'Campi estratti! Controlla e clicca Salva.'}</span>`;
    }

    if (saveImmediately) {
      await window.saveGuidedMissingForm(c.default_session_rpe || 7.5);
    } else {
      showToast('🪄 Campi compilati! Verifica i valori e clicca "Salva i tuoi dati reali".');
    }
  } catch (e) {
    console.error('autoFillMissingWithAI error:', e);
    showToast('Errore durante la compilazione AI', 'err');
  }
};

window.saveGuidedMissingForm = async function(defaultSessionRpe = 7.5) {
  const val = (id) => document.getElementById(id)?.value;
  const profileUpdates = {
    sex: val('gm-sex') || null,
    height: parseFloat(val('gm-height')) || null,
    dob: val('gm-dob') || null,
    activity_level: val('gm-activity') || null,
    goal_type: val('gm-goal') || null,
    weight_target: parseFloat(val('gm-target-w')) || null,
    target_rate_kg_week: parseFloat(val('gm-rate')) || null
  };
  const todayUpdates = {
    weight_kg: parseFloat(val('gm-today-w')) || null,
    sleep_hours: parseFloat(val('gm-today-sleep')) || null,
    diary_complete: val('gm-today-complete') || 'yes'
  };
  const backfillWorkoutsRpe = document.getElementById('gm-backfill-rpe')?.checked === true;

  try {
    showToast('💾 Salvataggio dati e calibrazione modelli...', 'info');
    const rawLogs = Object.values(allRecentLogs || {});
    const saved = await saveGuidedMissingData({
      profileUpdates,
      todayUpdates,
      backfillWorkoutsRpe,
      defaultSessionRpe,
      rawLogs
    });

    // Aggiorna la cache locale in memoria per ricalcolo istantaneo
    settingsData = { ...(settingsData || {}), ...saved.settingsPayload };
    if (allRecentLogs[TODAY]) {
      allRecentLogs[TODAY] = { ...allRecentLogs[TODAY], ...saved.todayPayload };
    } else {
      allRecentLogs[TODAY] = saved.todayPayload;
    }
    if (saved.updatedLogsMap) {
      Object.assign(allRecentLogs, saved.updatedLogsMap);
    }

    await refreshPredictiveDashboards();
    showToast(`✅ Profilo, giornata e ${saved.backfilledWorkouts || 0} allenamenti calibrati!`);
  } catch (e) {
    console.error('saveGuidedMissingForm error:', e);
    showToast('Errore salvataggio dati guidati', 'err');
  }
};

// ── WeeklySmartScore algorithm ─────────────────────────────
function calcWeeklySmartScore(dates, logs, programData, dietPlan, settings) {
  const today = getTodayString();

  // ── Workout pillar (40%) ───────────────────────────────────
  const workoutDays = [];
  let wPoints = 0, wMax = 0;

  for (let i = 0; i < dates.length; i++) {
    const dateStr = dates[i];
    if (dateStr > today) continue;

    const log = logs[dateStr];
    const dow = getDayOfWeek(dateStr);
    let isTraining = !!(programData?.schedule?.[dow]);
    if (log?.is_training_day != null) isTraining = log.is_training_day;

    if (!isTraining) {
      workoutDays.push({ date: dateStr, status: 'rest', label: 'Riposo', pct: 100 });
      wPoints += 100; wMax += 100;
      continue;
    }

    if (log?.workout?.completed) {
      const isRecov = log.workout.recovered;
      workoutDays.push({ date: dateStr, status: isRecov ? 'recovered-logged' : 'done', label: log.workout.session_name || 'Allenamento', pct: 100 });
      wPoints += 100; wMax += 100;
    } else {
      // Cerca recupero nei 2 giorni successivi
      let recovered = false, recoveredLate = false;
      for (let j = 1; j <= 2; j++) {
        const nextDate = dates[i + j];
        if (!nextDate || nextDate > today) break;
        const nextLog = logs[nextDate];
        if (!nextLog?.workout?.completed) continue;
        // Conta come recupero solo se il giorno successivo era riposo o l'allenamento è esplicitamente marked
        const nextDow = getDayOfWeek(nextDate);
        let nextIsTraining = !!(programData?.schedule?.[nextDow]);
        if (nextLog.is_training_day != null) nextIsTraining = nextLog.is_training_day;
        if (nextLog.workout.recovered || !nextIsTraining) {
          if (j === 1) recovered = true;
          else recoveredLate = true;
          break;
        }
      }
      if (recovered) {
        workoutDays.push({ date: dateStr, status: 'recovered', label: 'Recuperato', pct: 80 });
        wPoints += 80; wMax += 100;
      } else if (recoveredLate) {
        workoutDays.push({ date: dateStr, status: 'recovered-late', label: 'Rec. tardivo', pct: 65 });
        wPoints += 65; wMax += 100;
      } else {
        workoutDays.push({ date: dateStr, status: 'missed', label: 'Saltato', pct: 0 });
        wPoints += 0; wMax += 100;
      }
    }
  }
  const workoutScore = wMax > 0 ? Math.round((wPoints / wMax) * 100) : null;

  // ── Nutrition pillar (40%) ─────────────────────────────────
  const nutritionDays = [];
  let nScoreSum = 0, nDays = 0;

  for (const dateStr of dates) {
    if (dateStr > today) continue;
    const log = logs[dateStr];
    if (!log) continue;
    const kcal    = log.nutrition?.totals?.kcal    || 0;
    const protein = log.nutrition?.totals?.protein || 0;
    if (kcal <= 0 && protein <= 0) continue;

    const isOn = log.is_training_day != null
      ? log.is_training_day
      : !!(programData?.schedule?.[getDayOfWeek(dateStr)]);
    const plan = isOn ? dietPlan?.day_on : dietPlan?.day_off;

    let kcalScore = 25, proteinScore = 25, fatsScore = 25, carbsScore = 25;
    let kcalRatio = null, proteinRatio = null;

    if (plan?.kcal > 0 && kcal > 0) {
      kcalRatio = kcal / plan.kcal;
      if (kcalRatio >= 0.95 && kcalRatio <= 1.05) kcalScore = 100;
      else if (kcalRatio < 0.95) kcalScore = Math.max(0, 100 - (1 - kcalRatio) * 200);
      else kcalScore = Math.max(0, 100 - (kcalRatio - 1) * 250);
    }
    
    if (plan?.protein > 0 && protein > 0) {
      proteinRatio = protein / plan.protein;
      if (proteinRatio >= 0.90) proteinScore = 100;
      else proteinScore = Math.max(0, 100 - (1 - proteinRatio) * 200);
    }

    const fats = log.nutrition?.totals?.fats || 0;
    if (plan?.fats > 0 && fats > 0) {
      const ratioFats = fats / plan.fats;
      if (ratioFats <= 1.05) fatsScore = 100;
      else fatsScore = Math.max(0, 100 - (ratioFats - 1) * 300); // Steep penalty for fats
    }

    const carbs = log.nutrition?.totals?.carbs || 0;
    if (plan?.carbs > 0 && carbs > 0) {
      const ratioCarbs = carbs / plan.carbs;
      if (ratioCarbs <= 1.10) carbsScore = 100;
      else carbsScore = Math.max(0, 100 - (ratioCarbs - 1) * 150); // Moderate penalty for carbs
    }

    const dayScore = kcal > 0 ? (kcalScore * 0.4 + proteinScore * 0.3 + fatsScore * 0.2 + carbsScore * 0.1) : proteinScore;
    nutritionDays.push({ date: dateStr, kcal, protein, kcalTarget: plan?.kcal || 0, proteinTarget: plan?.protein || 0, kcalRatio, proteinRatio, dayScore });
    nScoreSum += dayScore; nDays++;
  }
  const nutritionScore = nDays > 0 ? Math.round(nScoreSum / nDays) : null;

  // ── Consistency pillar (20%) ───────────────────────────────
  const pastDates = dates.filter(d => d <= today);
  const daysWithData = pastDates.filter(d => {
    const l = logs[d];
    return l && (l.nutrition?.totals?.kcal > 0 || l.workout?.completed || l.steps > 0);
  });
  const consistencyScore = pastDates.length > 0
    ? Math.round((daysWithData.length / pastDates.length) * 100)
    : null;

  // ── Final weighted score ──────────────────────────────────
  let finalScore = null;
  const components = [];
  if (workoutScore !== null)     components.push({ score: workoutScore, weight: 0.40 });
  if (nutritionScore !== null)   components.push({ score: nutritionScore, weight: 0.40 });
  if (consistencyScore !== null) components.push({ score: consistencyScore, weight: 0.20 });
  if (components.length > 0) {
    const totalWeight = components.reduce((s, c) => s + c.weight, 0);
    finalScore = Math.round(components.reduce((s, c) => s + c.score * c.weight, 0) / totalWeight);
  }

  const tips = generateWeeklyTips({ workoutDays, nutritionDays, dates, today, workoutScore, nutritionScore, consistencyScore, pastDates });
  return { finalScore, workoutScore, nutritionScore, consistencyScore, workoutDays, nutritionDays, tips };
}

function generateWeeklyTips({ workoutDays, nutritionDays, dates, today, workoutScore, nutritionScore, consistencyScore, pastDates }) {
  const tips = [];

  // Workout tips
  const missedWorkouts = workoutDays.filter(d => d.status === 'missed');
  const recoveredWorkouts = workoutDays.filter(d => d.status === 'recovered' || d.status === 'recovered-late');

  if (recoveredWorkouts.length > 0 && missedWorkouts.length === 0) {
    tips.push({ type: 'positive', icon: '💪', title: 'Recupero perfetto!', text: `Hai recuperato ${recoveredWorkouts.length} session${recoveredWorkouts.length > 1 ? 'i' : 'e'} saltata. Questa flessibilità è la chiave della consistenza a lungo termine.` });
  } else if (missedWorkouts.length > 0) {
    const remainingDays = dates.filter(d => d > today).length;
    if (remainingDays > 0) {
      tips.push({ type: 'warning', icon: '⏰', title: `${missedWorkouts.length} session${missedWorkouts.length > 1 ? 'i' : 'e'} da recuperare`, text: `Hai ancora ${remainingDays} giorn${remainingDays > 1 ? 'i' : 'o'} questa settimana. Aggiungila ai giorni liberi per chiudere in parità.` });
    } else {
      tips.push({ type: 'alert', icon: '❌', title: 'Settimana di allenamento incompleta', text: `Hai saltato ${missedWorkouts.length} allenament${missedWorkouts.length > 1 ? 'i' : 'o'} senza recupero. Inizia la prossima con più margine nei giorni liberi.` });
    }
  }

  // Nutrition tips (per singolo giorno, non media)
  if (nutritionDays.length > 0) {
    const overDays  = nutritionDays.filter(d => d.kcalRatio && d.kcalRatio > 1.15);
    const underDays = nutritionDays.filter(d => d.kcalRatio && d.kcalRatio < 0.85);
    if (overDays.length >= 2) {
      const maxOver = overDays.reduce((m, d) => d.kcalRatio > m.kcalRatio ? d : m, overDays[0]);
      tips.push({ type: 'warning', icon: '🔥', title: `Calorie in eccesso per ${overDays.length} giorni`, text: `Picco massimo: +${Math.round((maxOver.kcalRatio - 1) * 100)}% sopra il target. Identifica i pasti extra e sostituiscili con opzioni più leggere.` });
    } else if (underDays.length >= 2) {
      tips.push({ type: 'warning', icon: '📉', title: `Apporto calorico basso per ${underDays.length} giorni`, text: `Mangiare stabilmente sotto l'85% del target rallenta metabolismo e recupero muscolare. Aggiungi uno spuntino nutriente.` });
    }
    const lowProteinDays = nutritionDays.filter(d => d.proteinTarget > 0 && d.proteinRatio && d.proteinRatio < 0.80);
    if (lowProteinDays.length >= 2) {
      const avgPro = Math.round(nutritionDays.reduce((s, d) => s + d.protein, 0) / nutritionDays.length);
      const target = nutritionDays.find(d => d.proteinTarget > 0)?.proteinTarget || 0;
      tips.push({ type: 'alert', icon: '🥩', title: `Proteine sotto target per ${lowProteinDays.length} giorni`, text: `Media settimanale: ${avgPro}g${target > 0 ? ` / ${target}g obiettivo` : ''}. Aggiungi ricotta, uova o petto di pollo come spuntino pomeridiano.` });
    }
  }

  // Consistency tip
  if (consistencyScore !== null && consistencyScore < 70) {
    const loggedDays = Math.round(consistencyScore / 100 * pastDates.length);
    tips.push({ type: 'alert', icon: '📋', title: 'Tracciamento da migliorare', text: `Dati registrati per ${loggedDays} giorn${loggedDays !== 1 ? 'i' : 'o'} su ${pastDates.length}. Trackare ogni giorno ti aiuta a capire cosa funziona per te.` });
  }

  // Positive tip se tutto va bene
  if (tips.length === 0 || (workoutScore >= 90 && nutritionScore !== null && nutritionScore >= 80)) {
    if (!tips.find(t => t.type === 'positive')) {
      tips.push({ type: 'positive', icon: '🚀', title: 'Settimana eccellente!', text: 'Allenamenti e alimentazione in linea con gli obiettivi. La costanza porta risultati concreti!' });
    }
  }

  const order = { alert: 0, warning: 1, positive: 2 };
  return tips.sort((a, b) => (order[a.type] || 0) - (order[b.type] || 0)).slice(0, 3);
}

// ── 2-Week view ────────────────────────────────────────────
function buildWeekView() {
  const el = document.getElementById('week-view');
  if (!el) return;

  // Compute last 7 days
  const todayDate = new Date(TODAY + 'T12:00:00');
  const startDate = new Date(todayDate);
  startDate.setDate(todayDate.getDate() - 6);

  const dates = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(startDate);
    d.setDate(startDate.getDate() + i);
    dates.push(d.toISOString().split('T')[0]);
  }

  // Analyze data with pure Insights Engine
  const report = analyzeWeeklyData(dates, allRecentLogs, programData, _dietPlanCache, settingsData, TODAY);
  const m = report.metrics;

  // 1. Render #recent-recap: Hero "IL TUO QUADRO"
  const recapEl = document.getElementById('recent-recap');
  if (recapEl) {
    const primary = report.rankedInsights.primary;
    const title = primary ? primary.title : 'Andamento Regolare';
    const severityBadge = primary && primary.severity >= 3
      ? `<span class="insight-pill" style="background:rgba(255,106,0,0.15);color:var(--accent)">ALIMENTAZIONE DA RIEQUILIBRARE</span>`
      : `<span class="insight-pill" style="background:rgba(111,168,138,0.15);color:var(--ok)">TUTTO REGOLARE</span>`;

    const deltaSign = m.calories.averageDelta > 0 ? '+' : '';
    const deltaText = `${deltaSign}${m.calories.averageDelta} kcal/giorno`;
    const actionText = primary ? primary.recommendedAction : 'Mantieni questo ritmo costante e bilanciato!';

    const fatSign = m.fat.avgDelta > 0 ? '+' : '';
    const proSign = m.protein.avgDelta > 0 ? '+' : '';

    recapEl.innerHTML = `
      <div class="card insight-focus" style="margin-bottom:16px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
          <span style="font-size:11px;font-weight:800;color:var(--t2);letter-spacing:1px">📌 IL TUO QUADRO</span>
          ${severityBadge}
        </div>
        <div style="font-size:18px;font-weight:900;color:var(--t1);margin-bottom:4px">${title}</div>
        <div style="font-size:11px;color:var(--t3);margin-bottom:14px">Media giornaliera, ultimi ${m.daysLogged} giorni registrati su ${m.totalDays}</div>

        <div style="background:rgba(0,0,0,0.25);border-radius:12px;padding:14px;margin-bottom:12px;display:flex;align-items:center;justify-content:space-between">
          <div>
            <div style="font-size:20px;font-weight:900;color:${m.calories.averageDelta > 100 ? 'var(--accent)' : 'var(--t1)'}">${deltaText}</div>
            <div style="font-size:11px;color:var(--t3)">media (${m.calories.averageActual} / ${m.calories.averageTarget} target)</div>
          </div>
          <div style="text-align:right;font-size:11px;font-weight:700;color:var(--t2)">
            <div>Grassi: <span style="color:${m.fat.avgDelta > 5 ? 'var(--accent)' : 'var(--t1)'}">${fatSign}${m.fat.avgDelta} g/gg</span></div>
            <div>Proteine: <span style="color:${m.protein.avgDelta < -5 ? 'var(--alert)' : 'var(--t1)'}">${proSign}${m.protein.avgDelta} g/gg</span></div>
          </div>
        </div>

        <div style="font-size:12px;color:var(--accent2);font-weight:600;line-height:1.4">
          ➡️ ${actionText}
        </div>
      </div>`;
  }

  // 2. Render 7-Day SVG Calorie Bar Chart
  const svgWidth = 320;
  const svgHeight = 120;
  const barWidth = 26;
  const gap = 16;
  const maxKcal = Math.max(2800, ...report.allDays.map(d => (d.nut?.kcal || 0)));

  const svgBars = report.allDays.map((d, i) => {
    const x = 20 + i * (barWidth + gap);
    const dayName = new Date(d.date + 'T12:00:00').toLocaleDateString('it-IT', { weekday: 'short' }).substring(0, 3);
    const isToday = d.date === TODAY;

    if (!d.isLogged) {
      // Missing day: dashed outline, no zero bar!
      return `
        <g transform="translate(${x}, 0)">
          <rect x="0" y="20" width="${barWidth}" height="70" rx="4" fill="none" stroke="rgba(255,255,255,0.1)" stroke-dasharray="3 3"/>
          <text x="${barWidth/2}" y="55" text-anchor="middle" font-size="8" fill="var(--t3)">N/D</text>
          <text x="${barWidth/2}" y="105" text-anchor="middle" font-size="10" font-weight="${isToday ? '800' : '500'}" fill="${isToday ? 'var(--accent)' : 'var(--t3)'}">${dayName}</text>
        </g>`;
    }

    const kcal = d.nut.kcal;
    const targetKcal = d.target.kcal || 2000;
    const barHeight = Math.min(70, Math.round((kcal / maxKcal) * 70));
    const y = 90 - barHeight;

    const isOver = kcal > targetKcal * 1.05;
    const barColor = isOver ? 'var(--accent)' : 'var(--ok)';

    return `
      <g transform="translate(${x}, 0)">
        <rect x="0" y="${y}" width="${barWidth}" height="${barHeight}" rx="4" fill="${barColor}" opacity="0.9"/>
        <text x="${barWidth/2}" y="${Math.max(15, y - 4)}" text-anchor="middle" font-size="8" font-weight="700" fill="var(--t2)">${kcal}</text>
        <text x="${barWidth/2}" y="105" text-anchor="middle" font-size="10" font-weight="${isToday ? '800' : '500'}" fill="${isToday ? 'var(--accent)' : 'var(--t3)'}">${dayName}</text>
      </g>`;
  }).join('');

  const chartHtml = `
    <div class="card" style="margin-bottom:16px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
        <span style="font-size:11px;font-weight:800;color:var(--t2);letter-spacing:1px">📊 CALORIE (ULTIMI 7 GIORNI)</span>
        <span style="font-size:10px;color:var(--t3)">Target ~${m.calories.averageTarget} kcal</span>
      </div>
      <div style="width:100%;overflow-x:auto">
        <svg viewBox="0 0 320 120" style="width:100%;max-width:400px;display:block;margin:0 auto">
          <!-- Target reference line -->
          <line x1="10" y1="${90 - Math.round((m.calories.averageTarget / maxKcal) * 70)}" x2="310" y2="${90 - Math.round((m.calories.averageTarget / maxKcal) * 70)}" stroke="rgba(255,255,255,0.2)" stroke-dasharray="4 4" stroke-width="1"/>
          ${svgBars}
        </svg>
      </div>
    </div>`;

  // 3. Render Macro Balance Horizontal Bars
  const pDeltaSign = m.protein.avgDelta > 0 ? '+' : '';
  const fDeltaSign = m.fat.avgDelta > 0 ? '+' : '';
  const cDeltaSign = m.carbs.avgDelta > 0 ? '+' : '';

  const macroHtml = `
    <div class="card" style="margin-bottom:16px">
      <div style="font-size:11px;font-weight:800;color:var(--t2);letter-spacing:1px;margin-bottom:12px">🥩 BILANCIO MACRONUTRIENTI (MEDIA GIORNALIERA)</div>

      <div style="margin-bottom:12px">
        <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;margin-bottom:4px">
          <span>PROTEINE</span>
          <span>${m.protein.avgActual} / ${m.protein.avgTarget} g <span style="font-size:11px;color:${m.protein.avgDelta < -5 ? 'var(--alert)' : 'var(--t3)'}">(${pDeltaSign}${m.protein.avgDelta} g)</span></span>
        </div>
        <div class="pbb h6"><div class="pbf" style="width:${Math.min(100, Math.round((m.protein.avgActual / (m.protein.avgTarget || 1)) * 100))}%;background:${m.protein.avgDelta < -5 ? 'var(--alert)' : 'var(--ok)'}"></div></div>
      </div>

      <div style="margin-bottom:12px">
        <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;margin-bottom:4px">
          <span>GRASSI</span>
          <span>${m.fat.avgActual} / ${m.fat.avgTarget} g <span style="font-size:11px;color:${m.fat.avgDelta > 5 ? 'var(--accent)' : 'var(--t3)'}">(${fDeltaSign}${m.fat.avgDelta} g)</span></span>
        </div>
        <div class="pbb h6"><div class="pbf" style="width:${Math.min(100, Math.round((m.fat.avgActual / (m.fat.avgTarget || 1)) * 100))}%;background:${m.fat.avgDelta > 5 ? 'var(--accent)' : 'var(--ok)'}"></div></div>
      </div>

      <div>
        <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;margin-bottom:4px">
          <span>CARBOIDRATI</span>
          <span>${m.carbs.avgActual} / ${m.carbs.avgTarget} g <span style="font-size:11px;color:var(--t3)">(${cDeltaSign}${m.carbs.avgDelta} g)</span></span>
        </div>
        <div class="pbb h6"><div class="pbf" style="width:${Math.min(100, Math.round((m.carbs.avgActual / (m.carbs.avgTarget || 1)) * 100))}%;background:var(--ok)"></div></div>
      </div>
    </div>`;

  // 4. Render Action Plan
  const actionPlanItems = report.actionPlan.map(act => `
    <div class="action-plan-item" style="padding:6px 0">
      <div>
        <div style="font-size:11px;font-weight:800;color:var(--t2);text-transform:uppercase;letter-spacing:1px">${act.timeframe}</div>
        <div style="font-size:13px;font-weight:600;color:var(--t1);margin-top:2px">${act.text}</div>
      </div>
    </div>`).join('');

  const actionPlanHtml = `
    <div class="card action-plan" style="margin-bottom:16px">
      <div style="font-size:11px;font-weight:800;color:var(--t2);letter-spacing:1px;margin-bottom:10px">📋 PIANO AZIONE CONTESTUALE</div>
      ${actionPlanItems}
    </div>`;

  // 5. Render Secondary Successes Strip
  const secondarySuccessHtml = `
    <div style="display:flex;gap:8px;margin-bottom:16px">
      <div style="flex:1;background:rgba(111,168,138,0.08);border:1px solid rgba(111,168,138,0.2);border-radius:12px;padding:10px;text-align:center;font-size:11px;font-weight:700;color:var(--ok)">
        💪 ${m.training.completedCount}/${m.training.plannedCount} Allenamenti
      </div>
      <div style="flex:1;background:rgba(255,255,255,0.03);border:1px solid var(--border);border-radius:12px;padding:10px;text-align:center;font-size:11px;font-weight:700;color:var(--t2)">
        📋 ${m.daysLogged}/${m.totalDays} Giorni Registrati
      </div>
    </div>`;

  // 6. Local Fallback text & AI Coach Card
  const fallbackText = generateLocalFallback(report);

  el.innerHTML = `
    ${chartHtml}
    ${macroHtml}
    ${actionPlanHtml}
    ${secondarySuccessHtml}

    <div class="card ai-insight">
      <div class="ai-insight-header">
        <span style="font-size:11px;font-weight:800;color:var(--accent);letter-spacing:0.5px">🤖 AI WEEKLY COACH</span>
        <span class="diary-insight-pill">ANALISI AI</span>
      </div>
      <div style="font-size:12px;color:var(--t2);line-height:1.5;margin-bottom:12px">
        ${fallbackText}
      </div>
      <button class="btn btn-v btn-sm" onclick="window.generateWeeklyCoachReport()" style="width:100%;font-weight:700">
        🧠 Genera Feedback AI Approfondito
      </button>
    </div>`;
}

// ── Export Modal Handlers ──────────────────────────────────
let _exportDateFrom = TODAY;
let _exportDateTo = TODAY;

window.openExportModal = function() {
  const existing = document.getElementById('export-modal-overlay');
  if (existing) existing.remove();

  // Set default dates: last 30 days
  const dTo = new Date(TODAY + 'T12:00:00');
  const dFrom = new Date(dTo);
  dFrom.setDate(dTo.getDate() - 29);

  _exportDateFrom = dFrom.toISOString().split('T')[0];
  _exportDateTo = TODAY;

  const modalHtml = `
    <div class="export-modal-overlay" id="export-modal-overlay" onclick="if(event.target===this) window.closeExportModal()">
      <div class="export-modal-card">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px">
          <span style="font-size:16px;font-weight:800;color:var(--t1)">📤 Esporta Andamento</span>
          <button class="btn-icon" onclick="window.closeExportModal()">✕</button>
        </div>

        <div style="font-size:12px;color:var(--t2);margin-bottom:16px">
          Seleziona l'intervallo per generare un report PDF o CSV completo con metriche, grafici e tabella dettagliata.
        </div>

        <!-- Presets -->
        <div class="export-preset-btns">
          <button class="export-preset-btn" onclick="window.setExportPreset(7)">7 Giorni</button>
          <button class="export-preset-btn active" onclick="window.setExportPreset(30)">30 Giorni</button>
          <button class="export-preset-btn" onclick="window.setExportPreset('month')">Mese</button>
          <button class="export-preset-btn" onclick="window.setExportPreset(90)">3 Mesi</button>
        </div>

        <!-- Date Range Inputs -->
        <div style="display:flex;gap:12px;margin-bottom:20px">
          <div style="flex:1">
            <label style="font-size:10px;font-weight:800;color:var(--t3);text-transform:uppercase">Da</label>
            <input type="date" id="export-date-from" class="fi" value="${_exportDateFrom}" style="margin-top:4px;font-size:13px" onchange="window.onExportDateChange()">
          </div>
          <div style="flex:1">
            <label style="font-size:10px;font-weight:800;color:var(--t3);text-transform:uppercase">A</label>
            <input type="date" id="export-date-to" class="fi" value="${_exportDateTo}" style="margin-top:4px;font-size:13px" onchange="window.onExportDateChange()">
          </div>
        </div>

        <div id="export-range-info" style="font-size:11px;color:var(--t3);margin-bottom:20px;text-align:center"></div>

        <!-- Action Buttons -->
        <div style="display:flex;gap:8px">
          <button class="btn btn-v" onclick="window.triggerExportPDF()" style="flex:1.5;font-weight:700">
            📄 PDF
          </button>
          <button class="btn btn-ghost" onclick="window.triggerExportCSV()" style="flex:1;font-weight:700">
            📊 CSV
          </button>
          <button class="btn btn-ghost" onclick="window.triggerExportJSON()" style="flex:1;font-weight:700">
            📦 JSON
          </button>
        </div>
        <a href="export.html" style="display:block;text-align:center;font-size:12px;color:var(--accent);margin-top:14px;font-weight:700;text-decoration:none">
          📋 Apri visualizzatore &amp; tabelle AI (export.html) &rarr;
        </a>
      </div>
    </div>`;

  document.body.insertAdjacentHTML('beforeend', modalHtml);
  window.updateExportRangeInfo();
};

window.closeExportModal = function() {
  const modal = document.getElementById('export-modal-overlay');
  if (modal) modal.remove();
};

window.setExportPreset = function(preset) {
  const dTo = new Date(TODAY + 'T12:00:00');
  let dFrom = new Date(dTo);

  if (preset === 'month') {
    dFrom.setDate(1);
  } else {
    const days = parseInt(preset, 10) || 30;
    dFrom.setDate(dTo.getDate() - (days - 1));
  }

  _exportDateFrom = dFrom.toISOString().split('T')[0];
  _exportDateTo = TODAY;

  document.getElementById('export-date-from').value = _exportDateFrom;
  document.getElementById('export-date-to').value = _exportDateTo;

  document.querySelectorAll('.export-preset-btn').forEach(btn => btn.classList.remove('active'));
  window.updateExportRangeInfo();
};

window.onExportDateChange = function() {
  _exportDateFrom = document.getElementById('export-date-from').value;
  _exportDateTo = document.getElementById('export-date-to').value;
  window.updateExportRangeInfo();
};

window.updateExportRangeInfo = function() {
  const infoEl = document.getElementById('export-range-info');
  if (!infoEl) return;

  if (_exportDateFrom > _exportDateTo) {
    infoEl.innerHTML = `<span style="color:var(--alert)">⚠️ Data di inizio posteriore alla data di fine</span>`;
    return;
  }

  const d1 = new Date(_exportDateFrom + 'T12:00:00');
  const d2 = new Date(_exportDateTo + 'T12:00:00');
  const totalDays = Math.round((d2 - d1) / (1000 * 60 * 60 * 24)) + 1;

  infoEl.innerHTML = `Periodo selezionato: <b>${totalDays} giorni</b> (inclusivi)`;
};

window.triggerExportPDF = async function() {
  if (_exportDateFrom > _exportDateTo) return showToast('Intervallo date non valido', 'err');

  showToast('⏳ Generazione PDF in corso...', 'info');

  try {
    const dates = [];
    const curr = new Date(_exportDateFrom + 'T12:00:00');
    const end = new Date(_exportDateTo + 'T12:00:00');

    while (curr <= end) {
      dates.push(curr.toISOString().split('T')[0]);
      curr.setDate(curr.getDate() + 1);
    }

    let periodChecks = [];
    try {
      const checksSnap = await getDocs(collection(db, 'users', getUserId(), 'checks'));
      periodChecks = checksSnap.docs.map(d => {
        const data = d.data() || {};
        let date = data.date;
        if (!date && d.id.startsWith('check_')) {
          const s = d.id.replace('check_', '');
          if (s.length >= 8) date = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
        }
        return { id: d.id, ...data, date: date || data.date || '' };
      });
      periodChecks.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    } catch (err) {
      console.warn('Checks fetch for PDF export failed:', err);
    }

    const report = analyzeWeeklyData(dates, allRecentLogs, programData, _dietPlanCache, settingsData, TODAY);
    const exportModel = buildExportModel(
      report.metrics,
      report.rankedInsights,
      report.actionPlan,
      report.validDays,
      dates,
      _exportDateFrom,
      _exportDateTo,
      {
        allDays: report.allDays,
        checks: periodChecks
      }
    );

    const filename = await generatePDF(exportModel);
    showToast(`✅ PDF scaricato: ${filename}`);
    window.closeExportModal();
  } catch (e) {
    showToast('Errore generazione PDF: ' + e.message, 'err');
    console.error(e);
  }
};

window.triggerExportCSV = async function() {
  if (_exportDateFrom > _exportDateTo) return showToast('Intervallo date non valido', 'err');

  try {
    const dates = [];
    const curr = new Date(_exportDateFrom + 'T12:00:00');
    const end = new Date(_exportDateTo + 'T12:00:00');

    while (curr <= end) {
      dates.push(curr.toISOString().split('T')[0]);
      curr.setDate(curr.getDate() + 1);
    }

    let periodChecks = [];
    try {
      const checksSnap = await getDocs(collection(db, 'users', getUserId(), 'checks'));
      periodChecks = checksSnap.docs.map(d => {
        const data = d.data() || {};
        let date = data.date;
        if (!date && d.id.startsWith('check_')) {
          const s = d.id.replace('check_', '');
          if (s.length >= 8) date = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
        }
        return { id: d.id, ...data, date: date || data.date || '' };
      });
      periodChecks.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    } catch (err) {
      console.warn('Checks fetch for CSV export failed:', err);
    }

    const report = analyzeWeeklyData(dates, allRecentLogs, programData, _dietPlanCache, settingsData, TODAY);
    const exportModel = buildExportModel(
      report.metrics,
      report.rankedInsights,
      report.actionPlan,
      report.validDays,
      dates,
      _exportDateFrom,
      _exportDateTo,
      {
        allDays: report.allDays,
        checks: periodChecks
      }
    );

    const filename = generateCSV(exportModel);
    showToast(`✅ CSV scaricato: ${filename}`);
    window.closeExportModal();
  } catch (e) {
    showToast('Errore generazione CSV: ' + e.message, 'err');
    console.error(e);
  }
};

window.triggerExportJSON = async function() {
  if (_exportDateFrom > _exportDateTo) return showToast('Intervallo date non valido', 'err');

  try {
    const dates = [];
    const curr = new Date(_exportDateFrom + 'T12:00:00');
    const end = new Date(_exportDateTo + 'T12:00:00');

    while (curr <= end) {
      dates.push(curr.toISOString().split('T')[0]);
      curr.setDate(curr.getDate() + 1);
    }

    let periodChecks = [];
    try {
      const checksSnap = await getDocs(collection(db, 'users', getUserId(), 'checks'));
      periodChecks = checksSnap.docs.map(d => {
        const data = d.data() || {};
        let date = data.date;
        if (!date && d.id.startsWith('check_')) {
          const s = d.id.replace('check_', '');
          if (s.length >= 8) date = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
        }
        return { id: d.id, ...data, date: date || data.date || '' };
      });
      periodChecks.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    } catch (err) {
      console.warn('Checks fetch for JSON export failed:', err);
    }

    const report = analyzeWeeklyData(dates, allRecentLogs, programData, _dietPlanCache, settingsData, TODAY);
    const exportModel = buildExportModel(
      report.metrics,
      report.rankedInsights,
      report.actionPlan,
      report.validDays,
      dates,
      _exportDateFrom,
      _exportDateTo,
      {
        allDays: report.allDays,
        checks: periodChecks
      }
    );

    const filename = generateJSON(exportModel);
    showToast(`✅ JSON scaricato: ${filename}`);
    window.closeExportModal();
  } catch (e) {
    showToast('Errore generazione JSON: ' + e.message, 'err');
    console.error(e);
  }
};



// Naviga al giorno selezionato nella heatmap: switcha al calendario e apre il detail
window.selectWeekDay = function(dateStr) {
  const [y, m] = dateStr.split('-').map(Number);
  const target = new Date(y, m - 1, 1);
  const needsMonthChange = target.getFullYear() !== currentMonth.getFullYear() || target.getMonth() !== currentMonth.getMonth();

  showTab('cal');

  if (needsMonthChange) {
    currentMonth = new Date(target);
    loadCalendar().then(() => showDay(dateStr));
  } else {
    showDay(dateStr);
  }
};

window.changeMonth = function(delta) {
  currentMonth.setMonth(currentMonth.getMonth() + delta);
  selectedDate = null;
  document.getElementById('day-detail').style.display = 'none';
  loadCalendar();
};

// ── Pannello eventi calendario (CRUD) ─────────────────────
window.showEventsPanel = function() {
  const panel = document.getElementById('events-panel');
  const calView = document.getElementById('cal-view');
  const weekView = document.getElementById('week-view');
  const tabSw = document.querySelector('.tab-sw');

  if (panel.style.display !== 'none') {
    panel.style.display = 'none';
    calView.style.display = 'block';
    if (tabSw) tabSw.style.display = '';
    return;
  }

  calView.style.display = 'none';
  weekView.style.display = 'none';
  if (tabSw) tabSw.style.display = 'none';
  panel.style.display = 'block';

  const today = getTodayString();

  // Separa fasi dagli altri eventi
  const fasi = calendarEvents.filter(e => e.tipo === 'fase').sort((a, b) => a.data.localeCompare(b.data));
  const nonFasi = calendarEvents.filter(e => e.tipo !== 'fase');
  const future = nonFasi.filter(e => e.data >= today).sort((a, b) => a.data.localeCompare(b.data));
  const past = nonFasi.filter(e => e.data < today).sort((a, b) => b.data.localeCompare(a.data));

  const renderEvt = (ev) => {
    const col = EVENTO_COLORI[ev.tipo] || '#6e6e73';
    const ico = EVENTO_ICONE[ev.tipo] || '📌';
    const dStr = new Date(ev.data + 'T12:00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
    return `
      <div style="padding:12px;background:var(--bg2);border-radius:10px;border-left:3px solid ${col};margin-bottom:8px">
        <div style="display:flex;justify-content:space-between;align-items:flex-start">
          <div style="flex:1">
            <div style="font-size:10px;color:var(--t3);font-weight:700">${dStr} · ${ev.tipo.replace(/_/g, ' ')}</div>
            <div style="font-size:13px;font-weight:700;color:var(--t1);margin-top:2px">${ico} ${ev.titolo}</div>
            ${ev.descrizione ? `<div style="font-size:11px;color:var(--t2);margin-top:4px;line-height:1.4">${ev.descrizione.substring(0, 120)}${ev.descrizione.length > 120 ? '…' : ''}</div>` : ''}
          </div>
          <button onclick="window.deleteEvent('${ev._id}')" style="background:none;border:none;color:var(--red);font-size:16px;cursor:pointer;padding:4px 8px;flex-shrink:0">✕</button>
        </div>
      </div>`;
  };

  // Render fase card con colore e editing
  const renderFase = (f) => {
    const titleLow = (f.titolo || '').toLowerCase();
    let color = '#b5179e';
    for (const [key, c] of Object.entries(FASE_COLORI)) { if (titleLow.includes(key)) { color = c; break; } }
    const dStart = new Date(f.data + 'T12:00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
    const dEnd = f.data_fine ? new Date(f.data_fine + 'T12:00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }) : '—';
    return `
      <div style="padding:12px;background:var(--bg2);border-radius:12px;border-left:4px solid ${color};margin-bottom:8px">
        <div style="display:flex;justify-content:space-between;align-items:flex-start">
          <div style="flex:1">
            <div style="font-size:10px;color:var(--t3);font-weight:700">${dStart} → ${dEnd}</div>
            <div style="font-size:14px;font-weight:800;color:${color};margin-top:2px">🏁 ${f.titolo}</div>
            ${f.descrizione ? `<div style="font-size:11px;color:var(--t2);margin-top:4px;line-height:1.4">${f.descrizione}</div>` : ''}
            ${f.esito ? `<div style="font-size:11px;color:var(--t1);margin-top:4px">📊 Esito: ${f.esito}</div>` : ''}
          </div>
          <div style="display:flex;gap:4px;flex-shrink:0">
            <button onclick="window.editFase('${f._id}')" style="background:none;border:none;color:var(--accent);font-size:14px;cursor:pointer;padding:4px">✏️</button>
            <button onclick="window.deleteEvent('${f._id}')" style="background:none;border:none;color:var(--red);font-size:14px;cursor:pointer;padding:4px">✕</button>
          </div>
        </div>
      </div>`;
  };

  panel.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
      <h2 style="font-size:18px;font-weight:800">📋 Eventi calendario</h2>
      <button class="btn btn-ghost btn-sm" onclick="window.showEventsPanel()">← Calendario</button>
    </div>

    <div style="font-size:10px;font-weight:800;color:var(--t3);letter-spacing:1.5px;margin-bottom:8px">🏁 PIANO GENERALE</div>
    ${fasi.length ? fasi.map(renderFase).join('') : '<p style="color:var(--t3);font-size:13px;margin-bottom:8px">Nessuna fase definita</p>'}
    <button class="btn btn-ghost btn-sm" style="width:100%;margin-bottom:20px" onclick="window.showAddFaseForm()">＋ Aggiungi fase</button>
    <div id="add-fase-form" style="display:none"></div>

    <div style="border-top:1px solid var(--border);padding-top:16px;margin-bottom:8px">
      <div style="font-size:10px;font-weight:800;color:var(--t3);letter-spacing:1.5px;margin-bottom:8px">📌 APPUNTAMENTI</div>
    </div>
    <button class="btn btn-v btn-sm" style="width:100%;margin-bottom:16px" onclick="window.showAddEventForm()">➕ Nuovo evento</button>
    <div id="add-event-form" style="display:none"></div>
    ${future.length ? `
      <div style="font-size:10px;font-weight:800;color:var(--t3);letter-spacing:1.5px;margin-bottom:8px">PROSSIMI (${future.length})</div>
      ${future.map(renderEvt).join('')}
    ` : '<p style="color:var(--t3);font-size:13px;margin-bottom:12px">Nessun evento futuro</p>'}
    ${past.length ? `
      <details style="margin-top:16px">
        <summary style="font-size:10px;font-weight:800;color:var(--t3);letter-spacing:1.5px;cursor:pointer">PASSATI (${past.length})</summary>
        <div style="margin-top:8px">${past.map(renderEvt).join('')}</div>
      </details>
    ` : ''}
  `;
};

window.showAddEventForm = function() {
  const form = document.getElementById('add-event-form');
  if (form.style.display !== 'none') { form.style.display = 'none'; return; }

  const tipi = Object.keys(EVENTO_COLORI).map(t =>
    `<option value="${t}">${t.replace(/_/g, ' ')}</option>`
  ).join('');

  form.style.display = 'block';
  form.innerHTML = `
    <div style="padding:14px;background:var(--bg2);border-radius:12px;border:1px solid var(--border);margin-bottom:16px">
      <div style="font-size:12px;font-weight:700;margin-bottom:10px">Nuovo evento</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px">
        <div>
          <label style="font-size:10px;color:var(--t3)">Data</label>
          <input type="date" id="evt-date" class="fi" value="${getTodayString()}" style="font-size:13px">
        </div>
        <div>
          <label style="font-size:10px;color:var(--t3)">Tipo</label>
          <select id="evt-tipo" class="fi" style="font-size:13px">${tipi}</select>
        </div>
      </div>
      <div style="margin-bottom:8px">
        <label style="font-size:10px;color:var(--t3)">Titolo</label>
        <input type="text" id="evt-titolo" class="fi" placeholder="Titolo evento" style="font-size:13px">
      </div>
      <div style="margin-bottom:10px">
        <label style="font-size:10px;color:var(--t3)">Descrizione (opzionale)</label>
        <textarea id="evt-desc" class="fi" rows="2" placeholder="Dettagli..." style="font-size:13px;resize:vertical"></textarea>
      </div>
      <div style="display:flex;gap:8px">
        <button class="btn btn-v btn-sm" style="flex:1" onclick="window.saveNewEvent()">💾 Salva</button>
        <button class="btn btn-ghost btn-sm" style="flex:1" onclick="document.getElementById('add-event-form').style.display='none'">Annulla</button>
      </div>
    </div>
  `;
};

window.saveNewEvent = async function() {
  const data = document.getElementById('evt-date').value;
  const tipo = document.getElementById('evt-tipo').value;
  const titolo = document.getElementById('evt-titolo').value.trim();
  const desc = document.getElementById('evt-desc').value.trim();

  if (!data || !titolo) { showToast('Data e titolo obbligatori', 'err'); return; }

  const userId = getUserId();
  const docId = `${data}_${tipo}`;
  const eventDoc = { data, tipo, titolo, descrizione: desc || null, azione: null, data_fine: null };

  try {
    await setDoc(doc(db, 'users', userId, 'calendar_events', docId), eventDoc);
    calendarEvents.push({ ...eventDoc, _id: docId });
    calendarEvents.sort((a, b) => a.data.localeCompare(b.data));
    showToast('Evento salvato');
    window.showEventsPanel();
  } catch(e) {
    showToast('Errore salvataggio: ' + e.message, 'err');
  }
};

window.deleteEvent = async function(eventId) {
  if (!confirm('Eliminare questo evento?')) return;
  const userId = getUserId();
  try {
    await deleteDoc(doc(db, 'users', userId, 'calendar_events', eventId));
    calendarEvents = calendarEvents.filter(e => e._id !== eventId);
    showToast('Evento eliminato');
    window.showEventsPanel();
  } catch(e) {
    showToast('Errore eliminazione: ' + e.message, 'err');
  }
};

// ── Form aggiungi/modifica fase ───────────────────────────
window.showAddFaseForm = function(editData) {
  const form = document.getElementById('add-fase-form');
  if (!editData && form.style.display !== 'none') { form.style.display = 'none'; return; }

  const isEdit = !!editData;
  const today = getTodayString();

  form.style.display = 'block';
  form.innerHTML = `
    <div style="padding:14px;background:var(--bg2);border-radius:12px;border:1px solid var(--border);margin-bottom:16px">
      <div style="font-size:12px;font-weight:700;margin-bottom:10px">${isEdit ? '✏️ Modifica fase' : '🏁 Nuova fase'}</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px">
        <div>
          <label style="font-size:10px;color:var(--t3)">Data inizio</label>
          <input type="date" id="fase-data" class="fi" value="${editData?.data || today}" style="font-size:13px">
        </div>
        <div>
          <label style="font-size:10px;color:var(--t3)">Data fine</label>
          <input type="date" id="fase-data-fine" class="fi" value="${editData?.data_fine || ''}" style="font-size:13px">
        </div>
      </div>
      <div style="margin-bottom:8px">
        <label style="font-size:10px;color:var(--t3)">Titolo (es. Cut, Lean Bulk, Transizione...)</label>
        <input type="text" id="fase-titolo" class="fi" placeholder="Es: Mini Cut 8 settimane" value="${editData?.titolo || ''}" style="font-size:13px">
      </div>
      <div style="margin-bottom:8px">
        <label style="font-size:10px;color:var(--t3)">Descrizione (opzionale)</label>
        <textarea id="fase-desc" class="fi" rows="2" placeholder="Obiettivo, strategia..." style="font-size:13px;resize:vertical">${editData?.descrizione || ''}</textarea>
      </div>
      <div style="margin-bottom:10px">
        <label style="font-size:10px;color:var(--t3)">Esito / Target (opzionale)</label>
        <input type="text" id="fase-esito" class="fi" placeholder="Es: -3kg, 78kg target" value="${editData?.esito || ''}" style="font-size:13px">
      </div>
      <input type="hidden" id="fase-edit-id" value="${editData?._id || ''}">
      <div style="display:flex;gap:8px">
        <button class="btn btn-v btn-sm" style="flex:1" onclick="window.saveFase()">💾 Salva</button>
        <button class="btn btn-ghost btn-sm" style="flex:1" onclick="document.getElementById('add-fase-form').style.display='none'">Annulla</button>
      </div>
    </div>
  `;
};

window.editFase = function(faseId) {
  const fase = calendarEvents.find(e => e._id === faseId);
  if (!fase) return;
  window.showAddFaseForm(fase);
};

window.saveFase = async function() {
  const data = document.getElementById('fase-data').value;
  const dataFine = document.getElementById('fase-data-fine').value;
  const titolo = document.getElementById('fase-titolo').value.trim();
  const desc = document.getElementById('fase-desc').value.trim();
  const esito = document.getElementById('fase-esito').value.trim();
  const editId = document.getElementById('fase-edit-id').value;

  if (!data || !titolo) { showToast('Data e titolo obbligatori', 'err'); return; }

  const userId = getUserId();
  const docId = editId || `${data}_fase`;
  const eventDoc = {
    data,
    data_fine: dataFine || null,
    tipo: 'fase',
    titolo,
    descrizione: desc || null,
    esito: esito || null,
    azione: null
  };

  try {
    // Se stiamo modificando e la data è cambiata, rimuovi il vecchio doc
    if (editId && editId !== docId) {
      await deleteDoc(doc(db, 'users', userId, 'calendar_events', editId));
      calendarEvents = calendarEvents.filter(e => e._id !== editId);
    }

    await setDoc(doc(db, 'users', userId, 'calendar_events', docId), eventDoc);

    // Aggiorna array locale
    const existIdx = calendarEvents.findIndex(e => e._id === docId);
    if (existIdx >= 0) {
      calendarEvents[existIdx] = { ...eventDoc, _id: docId };
    } else {
      calendarEvents.push({ ...eventDoc, _id: docId });
    }
    calendarEvents.sort((a, b) => a.data.localeCompare(b.data));

    showToast('Fase salvata');
    window.showEventsPanel();
  } catch(e) {
    showToast('Errore salvataggio: ' + e.message, 'err');
  }
};

// ── Recupero giornata passata ──────────────────────────────
window.openRecoverDay = function(dateStr) {
  const sessionOpts = Object.entries(programData?.schedule || {})
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `<option value="${k}">${v.name} (${DAYS_IT[k]})</option>`)
    .join('');

  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.id = 'recover-modal';
  bg.innerHTML = `
    <div class="modal" style="max-height:80vh;overflow-y:auto">
      <div class="modal-handle"></div>
      <h3>📋 Recupera Giornata</h3>
      <p style="color:var(--t2);font-size:13px;margin-bottom:14px">${formatDateIT(dateStr)}</p>
      <div class="fg">
        <label class="fl">Kcal totali consumate</label>
        <input type="number" class="fi" id="rec-kcal" placeholder="Es. 2650">
      </div>
      <div class="grid2">
        <div class="fg"><label class="fl">Proteine (g)</label>
          <input type="number" class="fi" id="rec-pro" placeholder="0" step="0.1"></div>
        <div class="fg"><label class="fl">Carboidrati (g)</label>
          <input type="number" class="fi" id="rec-carb" placeholder="0" step="0.1"></div>
      </div>
      <div class="grid2">
        <div class="fg"><label class="fl">Grassi (g)</label>
          <input type="number" class="fi" id="rec-fat" placeholder="0" step="0.1"></div>
        <div class="fg"><label class="fl">Grassi Saturi (g)</label>
          <input type="number" class="fi" id="rec-sat-fat" placeholder="opzionale" step="0.1"></div>
      </div>
      <div class="grid2">
        <div class="fg"><label class="fl">Alcol etanolo (g)</label>
          <input type="number" class="fi" id="rec-alcohol" placeholder="opzionale" step="0.1"></div>
        <div class="fg"><label class="fl">Passi</label>
          <input type="number" class="fi" id="rec-steps" placeholder="0"></div>
      </div>
      <div class="fg">
        <label class="fl">Ti sei allenato?</label>
        <select class="fi" id="rec-workout">
          <option value="no">No, giorno di riposo</option>
          <option value="yes">Sì, mi sono allenato</option>
        </select>
      </div>
      <div id="rec-session-select" style="display:none" class="fg">
        <label class="fl">Quale sessione?</label>
        <select class="fi" id="rec-session">${sessionOpts}</select>
      </div>
      <div class="fg">
        <label class="fl">Note</label>
        <textarea class="fi" id="rec-note" rows="2" placeholder="Come è andata..."></textarea>
      </div>
      <div class="modal-btns">
        <button class="btn btn-flat" onclick="document.getElementById('recover-modal').remove()">Annulla</button>
        <button class="btn btn-v" onclick="saveRecoveredDay('${dateStr}')">💾 Salva</button>
      </div>
    </div>`;
  document.body.appendChild(bg);

  document.getElementById('rec-workout').onchange = function() {
    document.getElementById('rec-session-select').style.display =
      this.value === 'yes' ? 'block' : 'none';
  };
  bg.onclick = e => { if (e.target === bg) bg.remove(); };
};

window.saveRecoveredDay = async function(dateStr) {
  const kcal       = parseFloat(document.getElementById('rec-kcal')?.value)   || 0;
  const protein    = parseFloat(document.getElementById('rec-pro')?.value)     || 0;
  const carbs      = parseFloat(document.getElementById('rec-carb')?.value)    || 0;
  const fats       = parseFloat(document.getElementById('rec-fat')?.value)     || 0;
  const satFatVal  = parseFloat(document.getElementById('rec-sat-fat')?.value);
  const saturatedFat = !isNaN(satFatVal) ? satFatVal : null;
  const alcVal     = parseFloat(document.getElementById('rec-alcohol')?.value);
  const alcohol    = !isNaN(alcVal) ? alcVal : null;
  const alcoholDrinks = (alcohol != null && alcohol > 0) ? Math.round(alcohol / 12) || 1 : null;
  const steps      = parseInt(document.getElementById('rec-steps')?.value)     || null;
  const note       = document.getElementById('rec-note')?.value                || '';
  const didWorkout = document.getElementById('rec-workout')?.value             === 'yes';
  const sessionDay = document.getElementById('rec-session')?.value             || null;

  const data = {
    date: dateStr,
    is_training_day: didWorkout,
    steps, daily_note: note, recovered: true,
    nutrition: { totals: { kcal, protein, carbs, fats, saturatedFat, alcohol, alcoholDrinks } }
  };
  if (didWorkout && sessionDay && programData?.schedule?.[sessionDay]) {
    data.workout = {
      completed: true, recovered: true,
      session_day: sessionDay,
      session_name: programData.schedule[sessionDay].name
    };
  }

  try {
    // FIX B3: use merge: true to avoid deleting meals_state, weight, sleep_hours, etc.
    await setDoc(doc(db, 'users', getUserId(), 'daily_logs', dateStr), data, { merge: true });
    document.getElementById('recover-modal')?.remove();
    if (!monthLogs[dateStr]) monthLogs[dateStr] = {};
    Object.assign(monthLogs[dateStr], data);
    renderGrid(currentMonth.getFullYear(), currentMonth.getMonth());
    document.getElementById('day-detail').style.display = 'none';
    showToast('✅ Giornata recuperata!');
  } catch(e) {
    showToast('Errore salvataggio', 'err');
  }
};

// ── Edit day modal ─────────────────────────────────────────
window.openEditDay = function(dateStr) {
  const log = monthLogs[dateStr] || {};
  const tots = log.nutrition?.totals || {};

  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.id = 'edit-day-modal';
  bg.innerHTML = `
    <div class="modal" style="max-height:85vh;overflow-y:auto">
      <div class="modal-handle"></div>
      <h3>✏️ Modifica giornata</h3>
      <p style="font-size:13px;color:var(--t2);margin-bottom:14px">${formatDateIT(dateStr)}</p>
      <div class="grid2">
        <div class="fg"><label class="fl">Passi</label>
          <input type="number" class="fi" id="ed-steps" value="${log.steps || ''}" placeholder="0"></div>
        <div class="fg"><label class="fl">Kcal bruciate</label>
          <input type="number" class="fi" id="ed-burned" value="${log.burned_kcal || ''}" placeholder="0"></div>
      </div>
      <span class="clabel" style="margin-top:12px">😴 Stile di vita</span>
      <div class="grid2" style="margin-bottom:4px">
        <div class="fg"><label class="fl">Ore di sonno</label>
          <input type="number" class="fi" id="ed-sleep" value="${log.sleep_hours || ''}" placeholder="0" step="0.5" min="0" max="14"></div>
        <div class="fg"><label class="fl">Drink alcolici</label>
          <input type="number" class="fi" id="ed-drinks" value="${log.drinks || ''}" placeholder="0" min="0"></div>
      </div>
      <div class="fg"><label class="fl">Pasti fuori</label>
        <input type="number" class="fi" id="ed-meals-out" value="${log.meals_out || ''}" placeholder="0" min="0"></div>
      <div class="fg"><label class="fl">Note</label>
        <textarea class="fi" id="ed-note" rows="2">${log.daily_note || ''}</textarea>
      </div>
      <span class="clabel">🔥 Nutrizione</span>
      <div class="grid2">
        <div class="fg"><label class="fl">Kcal totali</label>
          <input type="number" class="fi" id="ed-kcal" value="${Math.round(tots.kcal || 0)}" placeholder="0"></div>
        <div class="fg"><label class="fl">Proteine (g)</label>
          <input type="number" class="fi" id="ed-pro" value="${Math.round(tots.protein || 0)}" placeholder="0" step="0.1"></div>
        <div class="fg"><label class="fl">Carboidrati (g)</label>
          <input type="number" class="fi" id="ed-carb" value="${Math.round(tots.carbs || 0)}" placeholder="0" step="0.1"></div>
        <div class="fg"><label class="fl">Grassi (g)</label>
          <input type="number" class="fi" id="ed-fat" value="${Math.round(tots.fats || 0)}" placeholder="0" step="0.1"></div>
        <div class="fg"><label class="fl">Grassi Saturi (g)</label>
          <input type="number" class="fi" id="ed-sat-fat" value="${tots.saturatedFat != null ? Math.round(tots.saturatedFat) : ''}" placeholder="opzionale" step="0.1"></div>
        <div class="fg"><label class="fl">Alcol etanolo (g)</label>
          <input type="number" class="fi" id="ed-alcohol" value="${tots.alcohol != null ? tots.alcohol : ''}" placeholder="opzionale" step="0.1"></div>
      </div>
      <div class="modal-btns">
        <button class="btn btn-flat" onclick="document.getElementById('edit-day-modal').remove()">Annulla</button>
        <button class="btn btn-v" onclick="saveEditDay('${dateStr}')">💾 Salva</button>
      </div>
    </div>`;
  document.body.appendChild(bg);
  bg.onclick = e => { if (e.target === bg) bg.remove(); };
};

window.saveEditDay = async function(dateStr) {
  const steps      = parseInt(document.getElementById('ed-steps')?.value)  || null;
  const burned     = parseInt(document.getElementById('ed-burned')?.value) || null;
  const note       = document.getElementById('ed-note')?.value || '';
  const kcal       = parseFloat(document.getElementById('ed-kcal')?.value)  || 0;
  const protein    = parseFloat(document.getElementById('ed-pro')?.value)   || 0;
  const carbs      = parseFloat(document.getElementById('ed-carb')?.value)  || 0;
  const fats       = parseFloat(document.getElementById('ed-fat')?.value)   || 0;
  const satFatVal  = parseFloat(document.getElementById('ed-sat-fat')?.value);
  const saturatedFat = !isNaN(satFatVal) ? satFatVal : null;
  const alcVal     = parseFloat(document.getElementById('ed-alcohol')?.value);
  const alcohol    = !isNaN(alcVal) ? alcVal : null;
  const alcoholDrinks = (alcohol != null && alcohol > 0) ? Math.round(alcohol / 12) || 1 : null;
  const sleep      = parseFloat(document.getElementById('ed-sleep')?.value) || null;
  const drinks     = parseInt(document.getElementById('ed-drinks')?.value)  || null;
  const mealsOut   = parseInt(document.getElementById('ed-meals-out')?.value) || null;

  try {
    const payload = {
      steps,
      burned_kcal: burned,
      daily_note: note,
      sleep_hours: sleep,
      drinks: drinks,
      meals_out: mealsOut,
      nutrition: { totals: { kcal, protein, carbs, fats, saturatedFat, alcohol, alcoholDrinks } }
    };
    await setDoc(doc(db, 'users', getUserId(), 'daily_logs', dateStr), payload, { merge: true });

    // FIX B4: If editing today's log, sync changes to localStorage so daily_state doesn't overwrite them
    if (typeof TODAY !== 'undefined' && dateStr === TODAY) {
      try {
        const rawState = localStorage.getItem('kova_today_state');
        if (rawState) {
          const parsedState = JSON.parse(rawState);
          if (sleep != null) parsedState.sleep_hours = sleep;
          if (drinks != null) parsedState.drinks = drinks;
          if (mealsOut != null) parsedState.meals_out = mealsOut;
          if (steps != null) parsedState.steps = steps;
          if (burned != null) parsedState.burned_kcal = burned;
          if (note != null) parsedState.daily_note = note;
          localStorage.setItem('kova_today_state', JSON.stringify(parsedState));
        }
      } catch(e) { console.warn('LocalStorage sync error:', e); }
    }

    // Aggiorna cache locale (crea se non esiste)
    if (!monthLogs[dateStr]) monthLogs[dateStr] = {};
    Object.assign(monthLogs[dateStr], payload);

    document.getElementById('edit-day-modal')?.remove();
    showToast('✅ Giornata aggiornata!');
    showDay(dateStr);
  } catch(e) {
    showToast('Errore salvataggio', 'err');
  }
};

window.confirmDeleteWorkout = function(dateStr) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `
    <div class="modal">
      <div class="modal-handle"></div>
      <h3>🗑️ Elimina allenamento</h3>
      <p style="color:var(--t2);font-size:13px;margin-bottom:16px">Vuoi rimuovere i dati di allenamento da questa giornata? I dati di nutrizione e passi rimarranno.</p>
      <div class="modal-btns">
        <button class="btn btn-flat" onclick="this.closest('.modal-bg').remove()">Annulla</button>
        <button class="btn btn-r" onclick="deleteWorkout('${dateStr}',this.closest('.modal-bg'))">🗑️ Elimina</button>
      </div>
    </div>`;
  document.body.appendChild(bg);
  bg.onclick = e => { if (e.target === bg) bg.remove(); };
};

window.deleteWorkout = async function(dateStr, modalBg) {
  try {
    await setDoc(doc(db, 'users', getUserId(), 'daily_logs', dateStr),
      { workout: deleteField() }, { merge: true });
    if (monthLogs[dateStr]) delete monthLogs[dateStr].workout;
    modalBg?.remove();
    showToast('✅ Allenamento rimosso');
    renderGrid(currentMonth.getFullYear(), currentMonth.getMonth());
    showDay(dateStr);
  } catch(e) {
    showToast('Errore eliminazione', 'err');
  }
};

window.generateWeeklyCoachReport = async function() {
  // Check API key
  const keySnap = await getDoc(doc(db, 'users', getUserId(), 'settings', 'gemini'));
  if (!keySnap.exists() || !keySnap.data().api_key) {
    showToast('⚠️ Per favore, imposta la tua Gemini API Key nelle Impostazioni!', 'err');
    return;
  }

  // Check cache (6 hours)
  const CACHE_KEY = `kova_weekly_report_${TODAY}`;
  const CACHE_TS_KEY = `${CACHE_KEY}_ts`;
  const cachedReport = localStorage.getItem(CACHE_KEY);
  const cachedTs = parseInt(localStorage.getItem(CACHE_TS_KEY) || '0');
  if (cachedReport && (Date.now() - cachedTs) < 6 * 60 * 60 * 1000) {
    showWeeklyReportModal(cachedReport);
    return;
  }

  showToast('⏳ Analisi dati settimanali...', 'info');

  const todayDate = new Date(TODAY + 'T12:00:00');
  const startDate = new Date(todayDate);
  startDate.setDate(todayDate.getDate() - 6);

  const DAYS_IT_SHORT = { mon: 'Lun', tue: 'Mar', wed: 'Mer', thu: 'Gio', fri: 'Ven', sat: 'Sab', sun: 'Dom' };

  const dates = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(startDate);
    d.setDate(startDate.getDate() + i);
    dates.push(d.toISOString().split('T')[0]);
  }

  let totalKcal = 0, totalProtein = 0, totalCarbs = 0, totalFats = 0;
  let loggedDays = 0;
  let totalSteps = 0, stepDays = 0;
  let completedWorkouts = 0, totalWorkoutsPlanned = 0;
  let totalCalorieAdherenceSum = 0;

  const dailyBreakdown = [];

  dates.forEach(dateStr => {
    const log = allRecentLogs[dateStr];
    if (log && log.steps > 0) { totalSteps += log.steps; stepDays++; }

    const dow = getDayOfWeek(dateStr);
    let isTrainingPlanned = !!(programData?.schedule?.[dow]);
    if (log?.is_training_day != null) isTrainingPlanned = log.is_training_day;
    if (isTrainingPlanned) {
      totalWorkoutsPlanned++;
      if (log?.workout?.completed) completedWorkouts++;
    }

    const targetDayPlan = isTrainingPlanned ? _dietPlanCache?.day_on : _dietPlanCache?.day_off;
    const targetKcal = targetDayPlan?.kcal || 0;
    const targetProtein = targetDayPlan?.protein || 0;

    let dayKcal = 0, dayPro = 0, dayCarb = 0, dayFat = 0;
    if (log && log.nutrition?.totals?.kcal > 0) {
      dayKcal = Math.round(log.nutrition.totals.kcal);
      dayPro = Math.round(log.nutrition.totals.protein || 0);
      dayCarb = Math.round(log.nutrition.totals.carbs || 0);
      dayFat = Math.round(log.nutrition.totals.fats || 0);
      totalKcal += dayKcal;
      totalProtein += dayPro;
      totalCarbs += dayCarb;
      totalFats += dayFat;
      loggedDays++;
      if (targetKcal > 0) {
        const ratio = dayKcal / targetKcal;
        const diff = Math.abs(1 - ratio);
        totalCalorieAdherenceSum += Math.max(0, Math.round((1 - diff) * 100));
      }
    }

    dailyBreakdown.push({
      date: dateStr,
      dayLabel: DAYS_IT_SHORT[dow] || dow,
      kcal: dayKcal,
      kcalTarget: targetKcal,
      protein: dayPro,
      proteinTarget: targetProtein,
      isTraining: isTrainingPlanned,
      workoutDone: !!(log?.workout?.completed),
      workoutName: log?.workout?.session_name || null,
      steps: log?.steps || 0,
      note: log?.daily_note || null,
    });
  });

  const avgCalories = loggedDays > 0 ? Math.round(totalKcal / loggedDays) : 0;
  const avgProtein = loggedDays > 0 ? Math.round(totalProtein / loggedDays) : 0;
  const avgCarbs = loggedDays > 0 ? Math.round(totalCarbs / loggedDays) : 0;
  const avgFats = loggedDays > 0 ? Math.round(totalFats / loggedDays) : 0;
  const avgSteps = stepDays > 0 ? Math.round(totalSteps / stepDays) : 0;
  const avgCalorieAdherence = loggedDays > 0 ? Math.round(totalCalorieAdherenceSum / loggedDays) : 0;

  const isTodayTraining = !!(programData?.schedule?.[getDayOfWeek(TODAY)]);
  const defaultTargetPlan = isTodayTraining ? _dietPlanCache?.day_on : _dietPlanCache?.day_off;
  const targetCalories = defaultTargetPlan?.kcal || 2000;
  const targetProtein = defaultTargetPlan?.protein || 0;

  const wss = calcWeeklySmartScore(dates, allRecentLogs, programData, _dietPlanCache, settingsData);
  const weeklyScore = wss.finalScore || 0;

  const profile = settingsData?.profile || {};

  const dataForAI = {
    // Aggregati
    avgCalorieAdherence,
    avgCalories,
    targetCalories,
    targetProtein,
    avgProtein,
    avgCarbs,
    avgFats,
    totalSteps,
    avgSteps,
    completedWorkouts,
    totalWorkoutsPlanned,
    loggedDays,
    weeklyScore,
    // Profilo
    userName: profile.name || null,
    weightTarget: profile.weight_target || null,
    currentWeight: latestCheckWeight || null,
    // Piano
    programName: programData?.name || null,
    dietName: _dietPlanCache?.name || null,
    // Breakdown giornaliero
    dailyBreakdown,
  };

  showToast('🧠 AI Coach sta elaborando il report...', 'info');

  try {
    const aiResult = await generateWeeklyCoachReportAI(dataForAI);
    if (!aiResult.success) {
      showToast(aiResult.error, 'err');
      return;
    }

    // Validate response against local metrics to prevent contradictory advice
    const reportObj = analyzeWeeklyData(dates, allRecentLogs, programData, _dietPlanCache, settingsData, TODAY);
    const validation = validateAIResponse(aiResult.report, reportObj.metrics, reportObj.rankedInsights);

    let finalReportText = aiResult.report;
    if (!validation.valid) {
      console.warn('AI Response rejected by anti-contradiction filter:', validation.reason);
      finalReportText = `⚠️ **Nota Coach**: ${validation.reason}.\n\n` + generateLocalFallback(reportObj);
    }

    // Cache the result
    try {
      localStorage.setItem(CACHE_KEY, finalReportText);
      localStorage.setItem(CACHE_TS_KEY, Date.now().toString());
    } catch(e) { /* storage full, ignore */ }
    showWeeklyReportModal(finalReportText);
  } catch(e) {
    showToast('Errore generazione report', 'err');
    console.error(e);
  }

};

function markdownToHtml(md) {
  if (!md) return '';
  // Normalize newlines and strip markdown code blocks
  let text = md.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  text = text.replace(/```markdown/gi, '').replace(/```/g, '').trim();
  
  // Parse paragraphs
  const paragraphs = text.split(/\n\n+/);
  return paragraphs.map(p => {
    p = p.trim();
    if (!p) return '';
    
    // Headers
    if (p.startsWith('### ')) {
      return `<h4 style="color:var(--accent);margin-top:16px;margin-bottom:8px;font-weight:700">${p.substring(4)}</h4>`;
    }
    if (p.startsWith('## ')) {
      return `<h3 style="color:var(--accent);margin-top:18px;margin-bottom:10px;font-weight:800">${p.substring(3)}</h3>`;
    }
    if (p.startsWith('# ')) {
      return `<h2 style="color:var(--accent);margin-top:20px;margin-bottom:12px;font-weight:900">${p.substring(2)}</h2>`;
    }
    
    // Bullet points
    if (p.startsWith('- ') || p.startsWith('* ')) {
      const items = p.split(/\n[-*]\s+/);
      const listHtml = items.map((item, idx) => {
        let cleanItem = item;
        if (idx === 0) {
          cleanItem = item.replace(/^[-*]\s+/, '');
        }
        // Bold tags inside list item
        cleanItem = cleanItem.replace(/\*\*(.*?)\*\*/g, '<b>$1</b>');
        return `<li style="margin-left:14px;margin-bottom:6px;font-size:13px;line-height:1.55;color:var(--t2)">${cleanItem}</li>`;
      }).join('');
      return `<ul style="margin-bottom:12px;padding-left:10px">${listHtml}</ul>`;
    }
    
    // Regular text (with bold formatting)
    let processed = p.replace(/\*\*(.*?)\*\*/g, '<b>$1</b>');
    processed = processed.replace(/\n/g, '<br>');
    return `<p style="margin-bottom:12px;font-size:13px;line-height:1.55;color:var(--t2)">${processed}</p>`;
  }).filter(html => html !== '').join('');
}

function showWeeklyReportModal(reportMarkdown) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.id = 'weekly-report-modal';
  
  let htmlContent = markdownToHtml(reportMarkdown);

  bg.innerHTML = `
    <div class="modal" style="max-height:85vh;overflow-y:auto;padding:24px;border:1px solid rgba(255,255,255,0.08);background:rgba(18,18,20,0.95);backdrop-filter:blur(20px);border-radius:24px">
      <div class="modal-handle"></div>
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:16px">
        <div style="background:rgba(124,111,255,0.15);width:40px;height:40px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:20px">🧠</div>
        <div>
          <h2 style="font-size:18px;font-weight:900;color:var(--t1);margin:0">Report AI Weekly Coach</h2>
          <span style="font-size:10px;color:var(--purple);font-weight:800;letter-spacing:0.5px;text-transform:uppercase">KOVA. Intelligenza Artificiale</span>
        </div>
      </div>
      
      <div style="background:rgba(255,255,255,0.01);border:1px solid rgba(255,255,255,0.04);border-radius:16px;padding:16px;margin-bottom:20px;text-align:left">
        ${htmlContent}
      </div>
      
      <div style="display:block;margin-top:20px">
        <button class="btn btn-v" style="width:100%" onclick="document.getElementById('weekly-report-modal').remove()">
          Ho capito, grazie Coach! 💪
        </button>
      </div>
    </div>
  `;
  document.body.appendChild(bg);
  bg.onclick = e => { if (e.target === bg) bg.remove(); };
}

window.openAddMealForDate = function(dateStr, prefillData) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.id = 'add-meal-modal';
  bg.innerHTML = `
    <div class="modal" style="max-height:85vh;overflow-y:auto">
      <div class="modal-handle"></div>
      <h3>${prefillData ? 'Copia Pasto' : '+ Aggiungi Pasto'}</h3>
 
      <div class="fg">
        <label class="fl">Nome pasto</label>
        <input type="text" class="fi" id="am-name" placeholder="Es. Snack, Extra proteine..." value="${prefillData?.name || ''}">
      </div>
 
      <div class="fg">
        <label class="fl">Ingredienti</label>
        <textarea class="fi" id="am-ingredients" rows="3"
          placeholder="Es: 150g pollo, 100g riso, 10g olio&#10;Oppure inserisci macro manualmente sotto">${prefillData?.ingredients || ''}</textarea>
        <div style="display:flex;gap:8px;margin-top:8px">
          <button class="btn btn-ghost btn-sm" onclick="window.calcAIMealForDate()" style="flex:1">
            ✨ Calcola con AI
          </button>
          <button class="btn btn-ghost btn-sm" onclick="window.startFoodCameraForDate()" style="flex:1">
            📸 Scansiona Cibo
          </button>
        </div>
      </div>
 
      <!-- Video camera preview area -->
      <div id="am-camera-container" style="display:none;margin-bottom:16px;flex-direction:column;gap:8px;align-items:center">
        <video id="am-video" autoplay playsinline style="width:100%;max-width:320px;border-radius:12px;background:#000"></video>
        <div style="display:flex;gap:8px;width:100%;max-width:320px">
          <button class="btn btn-flat btn-sm" onclick="window.stopFoodCameraForDate()" style="flex:1">Annulla</button>
          <button class="btn btn-v btn-sm" onclick="window.captureFoodImageForDate()" style="flex:1">📸 Scatta e Analizza</button>
        </div>
        <canvas id="am-canvas" style="display:none"></canvas>
      </div>
 
      <div class="fmp" id="am-macro-preview" style="margin-bottom:16px">
        <div class="fmp-item">
          <input type="number" class="fi" id="am-kcal" placeholder="Kcal" min="0" value="${prefillData?.kcal || ''}">
          <div class="fmp-l">Kcal</div>
        </div>
        <div class="fmp-item">
          <input type="number" class="fi" id="am-protein" placeholder="0" min="0" step="0.1" value="${prefillData?.protein || ''}">
          <div class="fmp-l">Proteine g</div>
        </div>
        <div class="fmp-item">
          <input type="number" class="fi" id="am-carbs" placeholder="0" min="0" step="0.1" value="${prefillData?.carbs || ''}">
          <div class="fmp-l">Carbo g</div>
        </div>
        <div class="fmp-item">
          <input type="number" class="fi" id="am-fats" placeholder="0" min="0" step="0.1" value="${prefillData?.fats || ''}">
          <div class="fmp-l">Grassi g</div>
        </div>
      </div>
 
      <div class="fg">
        <label class="fl">Tipo pasto</label>
        <select class="fi" id="am-type">
          <option value="extra">Extra / Fuori piano</option>
          <option value="colazione">Colazione</option>
          <option value="spuntino">Spuntino</option>
          <option value="pranzo">Pranzo</option>
          <option value="merenda">Merenda</option>
          <option value="cena">Cena</option>
        </select>
      </div>
 
      <div class="modal-btns">
        <button class="btn btn-flat" onclick="document.getElementById('add-meal-modal').remove()">
          Annulla
        </button>
        <button class="btn btn-g" onclick="window.saveExtraMealForDate('${dateStr}')">
          💾 Salva
        </button>
      </div>
    </div>
  `;
  document.body.appendChild(bg);
  bg.onclick = e => { if (e.target === bg) bg.remove(); };
};

window.openAddMealWithCameraForDate = function(dateStr) {
  window.openAddMealForDate(dateStr);
  setTimeout(() => {
    window.startFoodCameraForDate();
  }, 250);
};

window.calcAIMealForDate = async function() {
  const text = document.getElementById('am-ingredients')?.value?.trim();
  if (!text) return showToast('Inserisci gli ingredienti', 'err');
  showToast('⏳ Calcolo in corso...', 'info');
  const r = await calcMacrosFromText(text);
  if (!r.success) return showToast('Errore AI: ' + r.error, 'err');
  document.getElementById('am-kcal').value    = r.kcal;
  document.getElementById('am-protein').value = r.protein;
  document.getElementById('am-carbs').value   = r.carbs;
  document.getElementById('am-fats').value    = r.fats;
  if (r.saturatedFat != null && document.getElementById('am-sat-fat')) {
    document.getElementById('am-sat-fat').value = r.saturatedFat;
  }
  showToast('✅ Macro calcolati!');
};

window.saveExtraMealForDate = async function(dateStr) {
  const name    = document.getElementById('am-name')?.value?.trim();
  const kcal    = parseFloat(document.getElementById('am-kcal')?.value)    || 0;
  const protein = parseFloat(document.getElementById('am-protein')?.value) || 0;
  const carbs   = parseFloat(document.getElementById('am-carbs')?.value)   || 0;
  const fats    = parseFloat(document.getElementById('am-fats')?.value)    || 0;
  const satFatVal = parseFloat(document.getElementById('am-sat-fat')?.value);
  const saturatedFat = !isNaN(satFatVal) ? satFatVal : null;
  const type    = document.getElementById('am-type')?.value || 'extra';
  const ingredients = document.getElementById('am-ingredients')?.value?.trim() || '';

  if (!name) return showToast('Inserisci il nome del pasto', 'err');
  if (kcal === 0 && protein === 0) return showToast('Inserisci almeno le kcal', 'err');

  let log = monthLogs[dateStr] || { nutrition: { totals: { kcal: 0, protein: 0, carbs: 0, fats: 0, saturatedFat: null } }, extra_meals: [] };
  if (!log.extra_meals) log.extra_meals = [];

  log.extra_meals.push({
    name, type, kcal, protein, carbs, fats, saturatedFat, ingredients,
    time: new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }),
    added_at: new Date().toISOString()
  });

  const totals = log.nutrition?.totals || { kcal: 0, protein: 0, carbs: 0, fats: 0, saturatedFat: null };
  totals.kcal += kcal;
  totals.protein += protein;
  totals.carbs += carbs;
  totals.fats += fats;
  if (saturatedFat != null) {
    totals.saturatedFat = (totals.saturatedFat || 0) + saturatedFat;
  }

  if (!log.nutrition) log.nutrition = {};
  log.nutrition.totals = totals;

  try {
    showToast('💾 Salvataggio in corso...', 'info');
    await setDoc(doc(db, 'users', getUserId(), 'daily_logs', dateStr), log, { merge: true });
    
    monthLogs[dateStr] = log;
    document.getElementById('add-meal-modal')?.remove();
    showToast('✅ Pasto aggiunto!');
    
    renderGrid(currentMonth.getFullYear(), currentMonth.getMonth());
    showDay(dateStr);
  } catch(e) {
    showToast('Errore salvataggio', 'err');
    console.error(e);
  }
};

let diaryCameraStream = null;

window.startFoodCameraForDate = async function() {
  const container = document.getElementById('am-camera-container');
  const video = document.getElementById('am-video');
  if (!container || !video) return;

  showToast('🎥 Avvio fotocamera...', 'info');

  try {
    diaryCameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' },
      audio: false
    });
    video.srcObject = diaryCameraStream;
    video.style.transform = 'none';
    container.style.display = 'flex';
  } catch(e) {
    showToast('Impossibile accedere alla fotocamera', 'err');
    console.error(e);
  }
};

window.stopFoodCameraForDate = function() {
  const container = document.getElementById('am-camera-container');
  if (container) container.style.display = 'none';

  if (diaryCameraStream) {
    diaryCameraStream.getTracks().forEach(track => track.stop());
    diaryCameraStream = null;
  }
};

window.captureFoodImageForDate = async function() {
  const video = document.getElementById('am-video');
  const canvas = document.getElementById('am-canvas');
  if (!video || !canvas || !diaryCameraStream) return;

  const ctx = canvas.getContext('2d');
  canvas.width = video.videoWidth || 640;
  canvas.height = video.videoHeight || 480;

  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  window.stopFoodCameraForDate();

  showToast('⏳ Analisi immagine cibo con AI...', 'info');

  try {
    const base64Image = canvas.toDataURL('image/jpeg').split(',')[1];
    const r = await analyzeFoodImageAI(base64Image, 'image/jpeg');

    if (!r.success) {
      showToast(r.error, 'err');
      return;
    }

    if (document.getElementById('am-name')) document.getElementById('am-name').value = r.name;
    if (document.getElementById('am-ingredients')) document.getElementById('am-ingredients').value = r.ingredients;
    if (document.getElementById('am-kcal')) document.getElementById('am-kcal').value = r.kcal;
    if (document.getElementById('am-protein')) document.getElementById('am-protein').value = r.protein;
    if (document.getElementById('am-carbs')) document.getElementById('am-carbs').value = r.carbs;
    if (document.getElementById('am-fats')) document.getElementById('am-fats').value = r.fats;

    showToast('🥗 Cibo scansionato con successo!');
  } catch(e) {
    showToast('Errore durante la scansione', 'err');
    console.error(e);
  }
};

(async function() {
  await requireAuth();
  init();
})();
