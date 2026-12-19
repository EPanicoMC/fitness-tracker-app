import { requireAuth, loadSmart } from './app.js';
import {
  db, getUserId, collection, doc, getDoc, getDocs, setDoc, query, orderBy, limit
} from './firebase-config.js';
import { getTodayString, getDayOfWeek, showToast, showModal, fmtTimer, DAYS_IT, DAY_ORDER } from './app.js';

function calcTotalVolume() {
  return exState.reduce((total, ex) =>
    total + ex.sets.reduce((s, set) => {
      if (!set.done) return s;
      const w = parseFloat(set.actual_weight) || 0;
      const r = parseInt(set.actual_reps) || parseInt(set.reps_target) || 0;
      return s + (w * r);
    }, 0), 0);
}
import { AutoComplete, saveToLibrary } from './autocomplete.js';
import { generateSessionFeedbackAI, generateExerciseTipsAI } from './gemini.js';

const TODAY = getTodayString();
let programData      = null;
let sessionData      = null;
let exState          = [];
let sessionSec       = 0;
let sessionStartTime = 0;
let sessionPausedMs  = 0;
let sessionPausedAt  = 0;
let sessionInt       = null;
let restSec          = 0;
let restEndTime      = 0;
let restInt          = null;
let isPaused         = false;
let sessionStarted   = false;
let wakeLock         = null;
let customExList     = [];

// ── Wake Lock ──────────────────────────────────────────────
async function requestWakeLock() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch(e) {}
}
function releaseWakeLock() { if (wakeLock) { wakeLock.release(); wakeLock = null; } }

// ── Persistenza sessione attiva (anti-kill) ─────────────────
const ACTIVE_SESSION_KEY = 'fittracker_active_session_v1';
let _restNextLabel = '';
// Quando la sessione è terminata/abbandonata NON bisogna più salvarla in background
// (altrimenti pagehide/visibilitychange la riscrivono e al riavvio risulta ancora aperta).
let _sessionClosed = false;

function saveActiveSessionState() {
  if (_sessionClosed) return;
  if (!sessionData || !exState?.length) return;
  try {
    const cardioDone = document.getElementById('cardio-done')?.checked || false;
    const soundChecked = document.getElementById('sound-tgl')?.checked ?? true;
    const payload = {
      savedAt: Date.now(),
      date: TODAY,
      userId: getUserId() || null,
      sessionData,
      exState,
      sessionStarted,
      sessionStartTime,
      sessionPausedMs,
      sessionPausedAt,
      isPaused,
      restEndTime,
      restNextLabel: _restNextLabel,
      cardioDone,
      soundChecked
    };
    localStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify(payload));
  } catch (e) {
    console.warn('saveActiveSessionState error:', e);
  }
}

function clearActiveSessionState() {
  try {
    localStorage.removeItem(ACTIVE_SESSION_KEY);
  } catch (e) {}
}

function tryRestoreActiveSession() {
  try {
    const raw = localStorage.getItem(ACTIVE_SESSION_KEY);
    if (!raw) return false;
    const saved = JSON.parse(raw);
    if (!saved || saved.date !== TODAY || !saved.sessionData || !Array.isArray(saved.exState) || !saved.exState.length) {
      clearActiveSessionState();
      return false;
    }
    const uid = getUserId();
    if (saved.userId && uid && saved.userId !== uid) return false;

    sessionData = saved.sessionData;
    exState = saved.exState;

    const weekNum = getCurrentWeek();
    const totalWeeks = programData?.weeks || 12;
    const weekLabel = weekNum && sessionData.dayKey !== 'custom' ? ` · Sett. ${weekNum}/${totalWeeks}` : '';
    const subLabel = sessionData.dayKey === 'custom'
      ? `${exState.length} esercizi`
      : `${DAYS_IT[sessionData.dayKey] || ''} · ${exState.length} esercizi${weekLabel}`;

    launchActive(sessionData.name, subLabel, true);

    if (saved.cardioDone && document.getElementById('cardio-done')) {
      document.getElementById('cardio-done').checked = true;
    }
    if (saved.soundChecked !== undefined && document.getElementById('sound-tgl')) {
      document.getElementById('sound-tgl').checked = saved.soundChecked;
    }

    if (saved.sessionStarted) {
      sessionStarted   = true;
      sessionStartTime = saved.sessionStartTime || Date.now();
      sessionPausedMs  = saved.sessionPausedMs || 0;
      sessionPausedAt  = saved.sessionPausedAt || 0;
      isPaused         = !!saved.isPaused;

      const startBtn = document.getElementById('start-btn');
      const pauseBtn = document.getElementById('pause-btn');
      const liveEl   = document.getElementById('live-badge');
      const hintEl   = document.getElementById('s-hint');
      if (startBtn) startBtn.style.display = 'none';
      if (pauseBtn) {
        pauseBtn.style.display = 'inline-flex';
        pauseBtn.textContent = isPaused ? '▶️ Riprendi' : '⏸ Pausa';
      }
      if (liveEl) liveEl.style.display = 'inline-flex';
      if (hintEl) hintEl.style.display = 'none';

      const effectiveNow = isPaused && sessionPausedAt ? sessionPausedAt : Date.now();
      sessionSec = Math.max(0, Math.floor((effectiveNow - sessionStartTime - sessionPausedMs) / 1000));
      setT('s-timer', fmtTimer(sessionSec));

      sessionInt = setInterval(() => {
        if (!isPaused) {
          sessionSec = Math.floor((Date.now() - sessionStartTime - sessionPausedMs) / 1000);
          setT('s-timer', fmtTimer(sessionSec));
        }
      }, 500);

      requestWakeLock();
      renderExercises();
      updateVolume();

      if (saved.restEndTime && saved.restEndTime > Date.now()) {
        const remSec = Math.ceil((saved.restEndTime - Date.now()) / 1000);
        startRest(remSec, saved.restNextLabel || 'Prossima serie', saved.restEndTime);
      }
      showToast('🔄 Sessione in corso ripristinata!');
    }
    return true;
  } catch (e) {
    console.warn('tryRestoreActiveSession error:', e);
    return false;
  }
}

// ── Notification helpers (disabilitate durante l'allenamento) ─
function postToSW(_msg) {
  // Notifiche durante l'allenamento disabilitate su richiesta
}
async function requestNotifPermission() {
  // Disabilitato
}

// ── Load select screen ─────────────────────────────────────
async function loadSessionSelect() {
  const userId = getUserId();
  if (!userId) {
    console.warn("User ID is not defined yet.");
    return;
  }
  const refs = [
    collection(db, 'users', userId, 'programs'),
    query(collection(db, 'users', userId, 'daily_logs'), orderBy('date', 'desc'), limit(30))
  ];

  try {
    await loadSmart(refs, (snaps) => {
      const [progSnap, logsSnap] = snaps;
      const activeDoc = progSnap.docs.find(d => d.data().active);
      if (!activeDoc) {
        document.getElementById('all-sessions').innerHTML =
          '<div class="empty"><span class="ei">💪</span><p>Nessun programma attivo.<br><a href="programs.html" style="color:var(--accent)">Crea un programma</a></p></div>';
        return;
      }
      programData = { id: activeDoc.id, ...activeDoc.data() };

      const dow       = getDayOfWeek(TODAY);
      const todayLog  = logsSnap.docs.find(d => d.data().date === TODAY)?.data();
      const lastDone  = todayLog?.workout?.completed
        ? todayLog
        : logsSnap.docs.find(d => d.data().date !== TODAY && d.data().workout?.completed)?.data();

      // Suggested session: next after last done (only main rotation days advance rotation)
      const days = DAY_ORDER.filter(d => programData.schedule?.[d]);
      let suggested = days.find(d => d === dow) || days[0];
      if (lastDone?.workout?.session_day && days.includes(lastDone.workout.session_day)) {
        const lastIdx = days.indexOf(lastDone.workout.session_day);
        suggested = days[(lastIdx + 1) % days.length] || days[0];
      }

      if (suggested && programData.schedule[suggested]) {
        const s = programData.schedule[suggested];
        document.getElementById('sug-name').textContent = s.name;
        document.getElementById('sug-meta').textContent =
          `${s.session_id ? s.session_id + ' · ' : ''}${DAYS_IT[suggested]} · ${s.exercises?.length || 0} esercizi${s.durata_stimata_min ? ' · ~' + s.durata_stimata_min + ' min' : ''}${s.cardio ? ' + ' + s.cardio.type : ''}`;
        document.getElementById('suggested-card').style.display = 'block';
        document.getElementById('sug-btn').onclick = () => startWithSession(suggested);
      }

      // All sessions list (main rotation + optional extra_sessions)
      const listEl = document.getElementById('all-sessions');
      const mainHtml = days.map(d => {
        const s = programData.schedule[d];
        const isToday = d === dow;
        return `
          <div class="ss-card ${isToday ? 'card-o' : ''}" onclick="startWithSession('${d}')">
            <div>
              <div class="ss-name">${s.session_id ? `<span style="color:var(--accent);font-size:12px;margin-right:6px">${s.session_id}</span>` : ''}${s.name}</div>
              <div class="ss-meta">${DAYS_IT[d]}${s.time ? ' · ' + s.time : ''} · ${s.exercises?.length||0} esercizi${s.durata_stimata_min ? ' · ~' + s.durata_stimata_min + ' min' : ''}${s.cardio ? ' · 🏃 ' + s.cardio.type : ''}</div>
              ${s.se_hai_poco_tempo ? `<div style="font-size:11px;color:var(--t3);margin-top:3px">⏱ ${s.se_hai_poco_tempo}</div>` : ''}
            </div>
            <button class="btn btn-o btn-sm" style="flex-shrink:0">▶️</button>
          </div>`;
      }).join('');

      const extras = Array.isArray(programData.extra_sessions) ? programData.extra_sessions : [];
      const extraHtml = extras.length ? `
        <div class="sdiv" style="margin-top:16px">Opzionali / Alternative</div>
        ${extras.map((s, idx) => `
          <div class="ss-card" onclick="startExtraSession(${idx})" style="border-left:3px solid var(--orange)">
            <div>
              <div class="ss-name"><span style="color:var(--orange);font-size:12px;margin-right:6px">${s.session_id || 'EXTRA'}</span>${s.name}</div>
              <div class="ss-meta">${s.exercises?.length||0} esercizi${s.durata_stimata_min ? ' · ~' + s.durata_stimata_min + ' min' : ''}</div>
              ${s.quando ? `<div style="font-size:11px;color:var(--t3);margin-top:3px">${s.quando}</div>` : ''}
            </div>
            <button class="btn btn-ghost btn-sm" style="flex-shrink:0">▶️</button>
          </div>`).join('')}` : '';

      listEl.innerHTML = mainHtml + extraHtml;

      if (!sessionData) {
        // Se la stessa sessione risulta già completata oggi, lo stato locale è un residuo: scartalo
        try {
          const raw = localStorage.getItem(ACTIVE_SESSION_KEY);
          const saved = raw ? JSON.parse(raw) : null;
          const doneToday = todayLog?.workout?.completed && saved?.sessionData?.dayKey
            && todayLog.workout.session_day === saved.sessionData.dayKey;
          if (doneToday) {
            clearActiveSessionState();
            return;
          }
        } catch (e) { /* ignora */ }
        tryRestoreActiveSession();
      }
    });
  } catch (e) {
    console.error('loadSessionSelect error:', e);
    showToast('Errore caricamento sessioni dal cloud', 'err');
  }
}

// ── Start session ──────────────────────────────────────────
window.startWithSession = async function(dayKey) {
  const session = programData?.schedule?.[dayKey];
  if (!session) { showToast('Sessione non trovata', 'err'); return; }

  // Load last session for weight pre-fill (from last_sessions first, then daily_logs)
  let prevLog = null;
  const lastDocRef = doc(db, 'users', getUserId(), 'last_sessions', dayKey);
  const dailyLogsQuery = query(collection(db, 'users', getUserId(), 'daily_logs'), orderBy('date', 'desc'), limit(20));

  let exerciseTips = [];
  let progressionTips = [];
  let lastCoachSummary = null;
  try {
    const lastSnap = await getDoc(lastDocRef);
    if (lastSnap.exists()) {
      const lastData = lastSnap.data();
      prevLog = { workout: { exercises: lastData.exercises } };
      exerciseTips = lastData.exercise_tips || [];
      progressionTips = lastData.progression_tips || [];
      lastCoachSummary = lastData.last_coach_summary || null;
    } else {
      const snap = await getDocs(dailyLogsQuery);
      for (const d of snap.docs) {
        const ld = d.data();
        if (ld.date !== TODAY && ld.workout?.session_day === dayKey && ld.workout?.exercises?.length) {
          prevLog = ld; break;
        }
      }
    }
  } catch(e) {
    console.warn('Pre-fill load error:', e.message);
  }

  buildExState(session, dayKey, prevLog, exerciseTips, progressionTips);
  sessionData = {
    dayKey,
    name: session.name,
    session_id: session.session_id || session.id || null,
    cardio: session.cardio || null,
    lastCoachSummary,
    palestra: programData?.palestra_default || 'casa',
    isExtra: false
  };
  const weekNum = getCurrentWeek();
  const totalWeeks = programData?.weeks || 12;
  const weekLabel = weekNum ? ` · Sett. ${weekNum}/${totalWeeks}` : '';
  launchActive(session.name, `${DAYS_IT[dayKey]} · ${session.exercises?.length||0} esercizi${weekLabel}`);
};

window.startExtraSession = async function(extraIdx) {
  const session = programData?.extra_sessions?.[extraIdx];
  if (!session) { showToast('Sessione non trovata', 'err'); return; }
  const extraKey = session.session_id || `extra_${extraIdx}`;
  let prevLog = null;
  try {
    const lastSnap = await getDoc(doc(db, 'users', getUserId(), 'last_sessions', extraKey));
    if (lastSnap.exists()) {
      prevLog = { workout: { exercises: lastSnap.data().exercises } };
    }
  } catch (e) {}

  buildExState(session, extraKey, prevLog, [], []);
  sessionData = {
    dayKey: extraKey,
    name: session.name,
    session_id: session.session_id || extraKey,
    cardio: session.cardio || null,
    lastCoachSummary: null,
    palestra: programData?.palestra_default || 'fuori',
    isExtra: true,
    keepDayOff: session.session_id === 'MICRO-DELT'
  };
  launchActive(session.name, `${session.session_id || 'Opzionale'} · ${session.exercises?.length||0} esercizi${session.durata_stimata_min ? ' · ~' + session.durata_stimata_min + ' min' : ''}`);
};

function buildExState(session, dayKey, prevLog, tips, progTips) {
  exState = (session.exercises || []).map(ex => {
    const prevEx   = prevLog?.workout?.exercises?.find(e => e.name === ex.name);
    const tip      = (tips || []).find(t => t.exercise_name?.toLowerCase() === ex.name?.toLowerCase()) || null;
    const progTip  = (progTips || []).find(t => t.exercise_name?.toLowerCase() === ex.name?.toLowerCase()) || null;
    const setCount = typeof ex.sets === 'number' ? ex.sets : (ex.sets?.length || 3);

    // Range ripetizioni (Fase 3: rip_min/rip_max; Fase 1: reps stringa)
    const ripMin = ex.rip_min || null;
    const ripMax = ex.rip_max || null;
    const repsLabel = ripMin && ripMax
      ? (ripMin === ripMax ? `${ripMin}` : `${ripMin}-${ripMax}`)
      : (ex.reps || '8');

    // Blocchi componenti (APT, Core) — niente serie, solo checklist
    const isBlock = Array.isArray(ex.componenti) && ex.componenti.length > 0;

    return {
      name: ex.name,
      ordine: ex.ordine || null,
      abbinato_con: ex.abbinato_con || null,
      muscoli: ex.muscoli || null,
      descrizione: ex.descrizione || null,
      errori_da_evitare: ex.errori_da_evitare || null,
      rest_seconds: ex.rest_seconds || 90,
      notes: ex.notes || '',
      tip,
      progression_tip: progTip,
      rpe_target:       ex.rpe_target ?? ex.rpe ?? null,
      rip_min:          ripMin,
      rip_max:          ripMax,
      variante_sicura:  ex.variante_sicura || null,
      intensificazione: ex.intensificazione || null,
      incremento_kg:    ex.incremento_kg || null,
      per_lato:         ex.per_lato || false,
      superset:         ex.superset || false,
      componenti:       isBlock ? ex.componenti : null,
      durata_min:       ex.durata_min || null,
      rip_min_b:        ex.rip_min_b || null,
      rip_max_b:        ex.rip_max_b || null,
      user_note:        prevEx?.user_note || '',
      variante_usata:   false,
      sets: isBlock ? [] : Array.from({ length: setCount }, (_, i) => {
        const prevSet = prevEx?.sets?.[i];
        let w = prevSet?.weight ?? (ex.weight_per_set?.[i] || 0);
        // Se il tip dice di aumentare (e non siamo in palestra fuori casa), pre-compila il nuovo peso
        if (programData?.palestra_default !== 'fuori' && progTip?.action === 'increase' && progTip.new_weight && w > 0) {
          w = progTip.new_weight;
        }
        return {
          reps_target:   repsLabel,
          ref_weight:    w,
          actual_weight: w,
          actual_reps:   '',
          last_weight:   prevSet?.weight || 0,
          last_reps:     prevSet?.reps   || repsLabel,
          done:          false
        };
      })
    };
  });
}

// Guida metodologia della fase corrente
window.showMethodGuide = function() {
  const regole = programData?.regole_globali;
  const blocchi = programData?.blocchi_settimanali;

  if (!regole) {
    showModal({ title: 'ℹ️ Guida', text: '<p style="color:var(--t2)">Nessuna guida disponibile per questa scheda.</p>', confirmLabel: 'OK' });
    return;
  }

  // Determina blocco corrente in base alla data
  let bloccoCorrente = null;
  if (blocchi?.length) {
    const today = new Date(TODAY + 'T12:00:00');
    for (const b of blocchi) {
      if (b.date) {
        const parts = b.date.split('-');
        if (parts.length === 2) {
          const [startStr] = parts;
          const [dd, mm] = startStr.split('/');
          const startDate = new Date(today.getFullYear(), parseInt(mm) - 1, parseInt(dd));
          if (today >= startDate) bloccoCorrente = b;
        }
      }
    }
  }

  const bc = bloccoCorrente;
  const bloccoHtml = bc ? `
    <div style="background:rgba(124,111,255,0.08);border-radius:10px;padding:12px;margin-bottom:14px;border:1px solid rgba(124,111,255,0.15)">
      <div style="font-size:10px;font-weight:800;color:var(--accent);letter-spacing:1px;margin-bottom:4px">BLOCCO ATTUALE</div>
      <div style="font-size:14px;font-weight:700">Sett. ${bc.settimane} · ${bc.modalita}</div>
      <div style="font-size:12px;color:var(--t2);margin-top:4px">RPE fondamentali: <b>${bc.rpe_fondamentali}</b> · RPE isolamento: <b>${bc.rpe_isolamento}</b></div>
      <div style="font-size:12px;color:var(--t2)">Intensificazione: <b>${bc.intensificazione ? 'SÌ (myo-reps/drop set)' : 'NO'}</b></div>
      ${bc.nota ? `<div style="font-size:11px;color:var(--orange);margin-top:4px">📌 ${bc.nota}</div>` : ''}
      ${bc.carichi ? `<div style="font-size:11px;color:var(--t3);margin-top:2px">${bc.carichi}</div>` : ''}
    </div>` : '';

  const avanzHtml = regole.avanzamento?.length ? `
    <div style="margin-bottom:14px">
      <div style="font-size:10px;font-weight:800;color:var(--t3);letter-spacing:1px;margin-bottom:6px">PROGRESSIONE CARICHI</div>
      ${regole.avanzamento.map(r => `<div style="font-size:12px;color:var(--t2);padding:3px 0;line-height:1.4">→ ${r}</div>`).join('')}
    </div>` : '';

  const intHtml = (bc?.intensificazione) ? `
    <div style="margin-bottom:14px">
      <div style="font-size:10px;font-weight:800;color:var(--t3);letter-spacing:1px;margin-bottom:6px">TECNICHE INTENSIFICAZIONE</div>
      ${regole.myo_reps ? `<div style="font-size:12px;color:var(--t2);padding:3px 0"><b>Myo-reps:</b> ${regole.myo_reps}</div>` : ''}
      ${regole.drop_set ? `<div style="font-size:12px;color:var(--t2);padding:3px 0"><b>Drop set:</b> ${regole.drop_set}</div>` : ''}
      ${regole.intensificazione ? `<div style="font-size:11px;color:var(--orange);padding:3px 0">⚡ ${regole.intensificazione}</div>` : ''}
    </div>` : '';

  const sicurHtml = `
    <div style="margin-bottom:14px">
      <div style="font-size:10px;font-weight:800;color:var(--t3);letter-spacing:1px;margin-bottom:6px">SICUREZZA</div>
      ${regole.cervicale ? `<div style="font-size:12px;color:var(--t2);padding:3px 0">🦴 <b>Cervicale:</b> ${regole.cervicale}</div>` : ''}
      ${regole.coccige ? `<div style="font-size:12px;color:var(--t2);padding:3px 0">🦴 <b>Coccige:</b> ${regole.coccige}</div>` : ''}
      ${regole.stop ? `<div style="font-size:12px;color:var(--red);padding:3px 0;font-weight:600">🛑 ${regole.stop}</div>` : ''}
    </div>`;

  const setsHtml = regole.straight_sets ? `
    <div style="margin-bottom:14px">
      <div style="font-size:10px;font-weight:800;color:var(--t3);letter-spacing:1px;margin-bottom:6px">REGOLA SERIE & ABBINAMENTI</div>
      <div style="font-size:12px;color:var(--t2);margin-bottom:6px">${regole.straight_sets}</div>
      ${regole.abbinamenti ? `<div style="font-size:12px;color:var(--t2);margin-bottom:6px"><b>Abbinamenti (2a/2b, 3a/3b):</b> ${regole.abbinamenti}</div>` : ''}
      ${regole.unilaterali ? `<div style="font-size:12px;color:var(--t2)"><b>Unilaterali:</b> ${regole.unilaterali}</div>` : ''}
    </div>` : '';

  const donHtml = regole.dopo_la_donazione ? `
    <div style="margin-bottom:14px;padding:10px;background:rgba(255,69,58,0.08);border:1px solid rgba(255,69,58,0.2);border-radius:8px">
      <div style="font-size:10px;font-weight:800;color:var(--red);letter-spacing:1px;margin-bottom:4px">🩸 DOPO LA DONAZIONE (21/12)</div>
      <div style="font-size:12px;color:var(--t2)">${regole.dopo_la_donazione}</div>
    </div>` : '';

  const esclHtml = regole.esclusi ? `
    <div style="margin-bottom:14px">
      <div style="font-size:10px;font-weight:800;color:var(--t3);letter-spacing:1px;margin-bottom:6px">ESERCIZI ESCLUSI</div>
      <div style="font-size:12px;color:var(--t2)">${regole.esclusi}</div>
    </div>` : '';

  const riscHtml = programData?.riscaldamento?.mattina?.step?.length ? `
    <div style="margin-bottom:14px">
      <div style="font-size:10px;font-weight:800;color:var(--t3);letter-spacing:1px;margin-bottom:6px">RISCALDAMENTO (${programData.riscaldamento.mattina.durata_min || 8} MIN)</div>
      ${programData.riscaldamento.mattina.step.map(s => `<div style="font-size:12px;color:var(--t2);padding:2px 0">• ${s}</div>`).join('')}
    </div>` : '';

  showModal({
    title: `ℹ️ Guida ${programData?.fase || 'Scheda'}`,
    text: `${bloccoHtml}${donHtml}${setsHtml}${avanzHtml}${intHtml}${riscHtml}${sicurHtml}${esclHtml}`,
    confirmLabel: 'OK, capito!'
  });
};

// Calcola settimana corrente dalla start_date del programma
function getCurrentWeek() {
  if (!programData?.start_date) return null;
  const start = new Date(programData.start_date + 'T00:00:00');
  const today = new Date(TODAY + 'T00:00:00');
  const diffDays = Math.floor((today - start) / 86400000);
  if (diffDays < 0) return null;
  const week = Math.floor(diffDays / 7) + 1;
  const totalWeeks = programData.weeks || 12;
  return Math.min(week, totalWeeks);
}

// Determina blocco corrente dalla settimana
function getCurrentBlock(weekNum) {
  if (!programData?.blocchi_settimanali || !weekNum) return null;
  for (const b of programData.blocchi_settimanali) {
    const [startW, endW] = b.settimane.includes('-')
      ? b.settimane.split('-').map(Number)
      : [Number(b.settimane), Number(b.settimane)];
    if (weekNum >= startW && weekNum <= endW) return b;
  }
  return null;
}

function launchActive(title, sub, isRestore = false) {
  document.getElementById('st-sel').style.display = 'none';
  document.getElementById('st-act').style.display = 'block';
  document.getElementById('s-title').textContent = title;
  document.getElementById('s-sub').innerHTML = sub + ` &nbsp; <label style="font-size:12px;background:var(--bg3);padding:2px 6px;border-radius:4px;cursor:pointer"><input type="checkbox" id="sound-tgl" checked onchange="window._onSessionInputChanged && window._onSessionInputChanged()"> 🔔 Suono</label>`;

  if (sessionData?.cardio?.type) {
    const c = sessionData.cardio;
    document.getElementById('s-cardio').style.display = 'block';
    document.getElementById('s-cardio-card').innerHTML = `
      <div style="display:flex;align-items:center;gap:12px">
        <span style="font-size:24px">🏃</span>
        <div><div style="font-weight:700">${c.type}</div>
        <div style="font-size:12px;color:var(--t2)">${c.duration_minutes} min · ${c.notes||''}</div></div>
        <label class="tgl" style="margin-left:auto"><input type="checkbox" id="cardio-done" onchange="window._onSessionInputChanged && window._onSessionInputChanged()"><span class="tgl-s"></span></label>
      </div>`;
  }

  if (!isRestore) {
    sessionSec       = 0;
    sessionStartTime = 0;
    sessionPausedMs  = 0;
    sessionPausedAt  = 0;
    sessionStarted   = false;
    setT('s-timer', '00:00');
  }

  const startBtn = document.getElementById('start-btn');
  const pauseBtn = document.getElementById('pause-btn');
  const liveEl   = document.getElementById('live-badge');
  const hintEl   = document.getElementById('s-hint');
  if (startBtn) startBtn.style.display = 'inline-flex';
  if (pauseBtn) pauseBtn.style.display = 'none';
  if (liveEl)   liveEl.style.display   = 'none';
  if (hintEl)   hintEl.style.display   = 'block';

  // Mostra feedback coach della sessione precedente (se disponibile)
  const existingCoachCard = document.getElementById('last-coach-card');
  if (existingCoachCard) existingCoachCard.remove();
  const coachContainer = document.getElementById('s-exercises');
  if (sessionData?.lastCoachSummary) {
    const cs = sessionData.lastCoachSummary;
    const coachCard = document.createElement('div');
    coachCard.id = 'last-coach-card';
    coachCard.innerHTML = `
      <div style="margin-bottom:12px;padding:10px 14px;background:rgba(124,111,255,0.06);border:1px solid rgba(124,111,255,0.12);border-radius:10px">
        <div style="cursor:pointer;display:flex;align-items:center;gap:8px" onclick="const d=document.getElementById('lc-detail');d.style.display=d.style.display==='none'?'block':'none';this.querySelector('.lc-arr').textContent=d.style.display==='none'?'▼':'▲'">
          <span style="font-size:14px">📋</span>
          <span style="font-size:12px;font-weight:700;color:var(--accent)">Feedback ultima sessione</span>
          <span class="lc-arr" style="font-size:11px;color:var(--t3);margin-left:auto">▼</span>
        </div>
        <div id="lc-detail" style="display:none;margin-top:8px">
          <div style="font-size:13px;font-weight:700;color:var(--t1);margin-bottom:4px">${cs.summary_title}</div>
          ${cs.prossima_sessione ? `<div style="font-size:12px;color:var(--t2)">📌 ${cs.prossima_sessione}</div>` : ''}
        </div>
      </div>`;
    coachContainer.before(coachCard);
  }

  _sessionClosed = false;
  renderExercises();
  if (!isRestore) saveActiveSessionState();
}

window._onSessionInputChanged = function() {
  saveActiveSessionState();
};

window.startSession = function() {
  if (sessionStarted) return;
  sessionStarted = true;

  const startBtn = document.getElementById('start-btn');
  const pauseBtn = document.getElementById('pause-btn');
  const liveEl   = document.getElementById('live-badge');
  const hintEl   = document.getElementById('s-hint');
  if (startBtn) startBtn.style.display = 'none';
  if (pauseBtn) pauseBtn.style.display = 'inline-flex';
  if (liveEl)   liveEl.style.display   = 'inline-flex';
  if (hintEl)   hintEl.style.display   = 'none';

  sessionStartTime = Date.now();
  sessionPausedMs  = 0;
  sessionInt = setInterval(() => {
    if (!isPaused) {
      sessionSec = Math.floor((Date.now() - sessionStartTime - sessionPausedMs) / 1000);
      setT('s-timer', fmtTimer(sessionSec));
    }
  }, 500);

  renderExercises();
  requestWakeLock();
  saveActiveSessionState();
};

function setT(id, v) { const e = document.getElementById(id); if (e) e.textContent = v; }

let globalAudioCtx = null;
function getAudioContext() {
  if (!globalAudioCtx) {
    globalAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (globalAudioCtx.state === 'suspended') {
    globalAudioCtx.resume().catch(() => {});
  }
  return globalAudioCtx;
}

function beep() {
  try {
    const audioCtx = getAudioContext();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.35, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.35);
    osc.start(audioCtx.currentTime);
    osc.stop(audioCtx.currentTime + 0.35);
    // Sospendi il contesto audio subito dopo il beep per non interferire con la musica su iOS/Android
    setTimeout(() => {
      try { if (globalAudioCtx && globalAudioCtx.state === 'running') globalAudioCtx.suspend().catch(() => {}); } catch(_) {}
    }, 450);
  } catch(e) {}
}

// NOTA: Rimosso loop <audio> silenzioso e MediaSession perché su iOS/Android rubano l'audio focus
// interrompendo Spotify / Apple Music dell'utente. Il timer usa timestamp assoluti (restEndTime)
// e la sessione è salvata in localStorage a ogni modifica per resistere al kill della PWA.
function enableBackgroundAudioKeepAlive() {}
function disableBackgroundAudioKeepAlive() {}

function triggerRestDoneEffects(_label = '') {
  showToast('⚡ Recupero terminato!');
  if (document.getElementById('sound-tgl')?.checked) {
    beep();
    setTimeout(beep, 250);
  }
  if (navigator.vibrate) navigator.vibrate([300, 150, 300, 150, 400]);
  // Notifiche push/sistema disabilitate durante l'allenamento
}

function onVisibilityChange() {
  if (document.visibilityState === 'hidden') {
    if (sessionData) saveActiveSessionState();
    return;
  }
  if (!sessionStarted) return;
  requestWakeLock();
  if (!isPaused) {
    sessionSec = Math.floor((Date.now() - sessionStartTime - sessionPausedMs) / 1000);
    setT('s-timer', fmtTimer(sessionSec));
  }
  if (restEndTime > 0) {
    restSec = Math.max(0, Math.ceil((restEndTime - Date.now()) / 1000));
    updateRestDisplay();
    if (restSec <= 0) {
      clearInterval(restInt);
      hideRest();
      triggerRestDoneEffects();
      restEndTime = 0;
      saveActiveSessionState();
    }
  }
}
document.addEventListener('visibilitychange', onVisibilityChange);
window.addEventListener('pagehide', () => { if (sessionData) saveActiveSessionState(); });

// ── Render exercises ───────────────────────────────────────
function renderExercises() {
  const total = exState.length;
  const done = exState.filter((ex) => {
    const isBlock = Array.isArray(ex.componenti) && ex.componenti.length > 0;
    return isBlock ? (ex._compDone || []).length >= ex.componenti.length : ex.sets.every(s => s.done);
  }).length;

  const progressHtml = `
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;padding:8px 12px;background:var(--bg2);border-radius:10px;border:1px solid var(--border)">
      <div style="font-size:12px;font-weight:800;color:var(--t1)">Esercizio ${Math.min(done + 1, total)}/${total}</div>
      <div style="flex:1;height:4px;background:var(--bg3);border-radius:2px;overflow:hidden">
        <div style="height:100%;width:${(done / total) * 100}%;background:var(--accent);border-radius:2px;transition:width .3s"></div>
      </div>
      <div style="font-size:11px;color:var(--t3)">${done} ✓</div>
    </div>`;

  // Banner blocco corrente con descrizione contestuale
  let blockHtml = '';
  const weekNum = getCurrentWeek();
  const block = getCurrentBlock(weekNum);
  if (block && weekNum) {
    const totalW = programData?.weeks || 12;
    const modLabel = block.modalita || '';

    // Frase contestuale per settimana
    const BLOCK_HINTS = {
      '1-2': 'Carichi fissi 85-90%. Focus tecnica, nessun aumento.',
      '3': 'Baseline forza. RPE sale a 8/9. Myo-reps e drop set partono.',
      '4-6': 'Regola avanzamento attiva: tetto range raggiunto → +incremento.',
      '7': 'SCARICO — 2 serie, RPE 6, niente intensificazione.',
      '8-12': 'Ripresa dai pesi sett. 6. Stessa regola avanzamento.'
    };
    const hint = BLOCK_HINTS[block.settimane] || block.nota || '';

    blockHtml = `
      <div style="padding:10px 12px;background:rgba(124,111,255,0.06);border-radius:8px;border:1px solid rgba(124,111,255,0.1);margin-bottom:12px">
        <div style="font-size:10px;font-weight:800;color:var(--accent);letter-spacing:1px">SETT. ${weekNum}/${totalW} · ${modLabel.toUpperCase()}</div>
        ${hint ? `<div style="font-size:11px;color:var(--t2);margin-top:4px;line-height:1.4">${hint}</div>` : ''}
      </div>`;
  }

  document.getElementById('s-exercises').innerHTML =
    progressHtml + blockHtml + exState.map((ex, ei) => renderExCard(ex, ei)).join('');
}

function renderExCard(ex, ei) {
  const isBlock = Array.isArray(ex.componenti) && ex.componenti.length > 0;
  const allDone = isBlock
    ? (ex._compDone || []).length >= ex.componenti.length
    : ex.sets.every(s => s.done);
  const rpeVal = ex.rpe || '';

  // Barra info: serie × reps · RPE target · incremento
  const setCount = ex.sets?.length || 0;
  const repsLabel = ex.rip_min && ex.rip_max
    ? (ex.rip_min === ex.rip_max ? `${ex.rip_min}` : `${ex.rip_min}-${ex.rip_max}`)
    : (ex.sets?.[0]?.reps_target || '');
  const metaParts = [];
  if (!isBlock && setCount > 0 && repsLabel) {
    let repStr = `${setCount}×${repsLabel}`;
    if (ex.per_lato) repStr += '/lato';
    metaParts.push(repStr);
  }
  if (ex.rpe_target) metaParts.push(`RPE ${ex.rpe_target}`);
  if (ex.durata_min && isBlock) metaParts.push(`${ex.durata_min} min`);

  // Superset: range reps parte B
  let supersetInfo = '';
  if (ex.superset && ex.rip_min_b && ex.rip_max_b) {
    supersetInfo = `<span style="font-size:11px;color:var(--orange);font-weight:600;margin-left:4px">(B: ${ex.rip_min_b}-${ex.rip_max_b} rip)</span>`;
  }

  const hasInfo = !!(ex.notes || ex.descrizione || ex.errori_da_evitare || ex.muscoli);
  const ordDisplay = ex.ordine ? ex.ordine : `#${ei + 1}`;
  const infoBodyParts = [];
  if (ex.muscoli) infoBodyParts.push(`<div style="font-size:11px;color:var(--accent);font-weight:700;margin-bottom:4px">🎯 ${ex.muscoli}</div>`);
  if (ex.descrizione) infoBodyParts.push(`<div style="margin-bottom:6px">${ex.descrizione}</div>`);
  if (ex.errori_da_evitare) infoBodyParts.push(`<div style="color:var(--orange);margin-bottom:4px"><b>⚠️ Errori da evitare:</b> ${ex.errori_da_evitare}</div>`);
  if (ex.notes) infoBodyParts.push(`<div style="color:var(--t2)"><b>📝 Nota:</b> ${ex.notes}</div>`);

  return `
    <div class="ex-live ${allDone ? 'completed' : ''}" id="exlive-${ei}">
      <div class="ex-head">
        <span class="ex-name"><span style="color:var(--t3);font-weight:800;margin-right:5px">${ordDisplay}</span>${ex.name}</span>
        <div style="display:flex;gap:8px;align-items:center">
          ${hasInfo ? `<button class="btn-icon" style="width:34px;height:34px;font-size:14px" onclick="toggleNote(${ei})">ℹ️</button>` : ''}
          ${ex.variante_sicura ? `<button class="btn-icon" style="width:34px;height:34px;font-size:13px" onclick="window.toggleVariant(${ei})">🔄</button>` : ''}
          ${allDone ? '<span class="badge badge-g">✓</span>' : `<span style="font-size:12px;color:var(--t2)">⏱ ${ex.rest_seconds}s</span>`}
        </div>
      </div>

      ${metaParts.length || ex.abbinato_con ? `
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:4px 0 8px;font-size:12px;color:var(--t2)">
        ${metaParts.length ? `<span style="font-weight:700;color:var(--t1)">${metaParts.join(' · ')}</span>` : ''}
        ${ex.abbinato_con ? `<span style="font-size:10px;padding:1px 6px;background:rgba(124,111,255,0.12);border:1px solid rgba(124,111,255,0.3);border-radius:4px;color:var(--accent);font-weight:700">⇄ ALTERNA CON ${ex.abbinato_con}</span>` : ''}
        ${ex.superset ? '<span style="font-size:10px;padding:1px 6px;background:rgba(255,165,0,0.12);border:1px solid rgba(255,165,0,0.25);border-radius:4px;color:var(--orange);font-weight:700">SUPERSET</span>' : ''}
        ${ex.per_lato ? '<span style="font-size:10px;padding:1px 6px;background:rgba(20,184,166,0.1);border:1px solid rgba(20,184,166,0.2);border-radius:4px;color:rgb(20,184,166);font-weight:700">/LATO</span>' : ''}
        ${supersetInfo}
      </div>` : ''}

      ${ex.intensificazione ? `
      <div style="margin:4px 0 8px;padding:6px 10px;background:rgba(255,107,53,0.08);border:1px solid rgba(255,107,53,0.2);border-radius:8px;font-size:12px;color:var(--orange);font-weight:600;display:flex;align-items:center;gap:6px">
        <span>⚡</span><span>${ex.intensificazione}</span>
      </div>` : ''}

      ${!isBlock ? `
      <!-- RPE fatica (con target) -->
      <div style="display:flex;align-items:center;justify-content:space-between;margin:8px 0 12px;padding:6px 12px;background:rgba(255,255,255,0.02);border-radius:8px;border:1px solid rgba(255,255,255,0.05)">
        <span style="font-size:12px;color:var(--t2);font-weight:700">😮 RPE Fatica${ex.rpe_target ? ` <span style="color:var(--t3);font-weight:500">(target: ${ex.rpe_target})</span>` : ''}</span>
        <select class="fi" id="ex-rpe-${ei}" onchange="window.onRpeChange(${ei}, this.value)" style="width:65px;height:28px;font-size:12px;padding:2px;background:var(--bg3);border:1px solid var(--border2);border-radius:6px;color:var(--t1);outline:none">
          <option value="">--</option>
          ${[1,2,3,4,5,6,7,8,9,10].map(v => `<option value="${v}" ${rpeVal == v ? 'selected' : ''}>${v}</option>`).join('')}
        </select>
      </div>` : ''}

      ${ex.tip ? `
      <div style="margin:6px 0 10px;padding:8px 12px;background:rgba(124,111,255,0.08);border:1px solid rgba(124,111,255,0.15);border-radius:8px;font-size:12px;color:var(--t2);display:flex;align-items:flex-start;gap:8px">
        <span style="font-size:14px;flex-shrink:0">🧠</span>
        <div>
          <div style="font-weight:700;color:var(--accent);font-size:11px;margin-bottom:2px">${ex.tip.suggestion_text}</div>
          <div style="font-size:11px;color:var(--t3)">${ex.tip.detail}</div>
        </div>
      </div>` : ''}

      ${ex.progression_tip?.action === 'increase' ? `
      <div style="padding:6px 10px;background:rgba(48,209,88,0.08);border-radius:6px;border:1px solid rgba(48,209,88,0.15);margin:4px 0 8px">
        <span style="font-size:11px;color:var(--green);font-weight:600">📈 +${ex.incremento_kg || 2.5} kg — riparti da ${ex.rip_min || 8} rip</span>
      </div>` : ''}
      ${ex.progression_tip?.action === 'warning' ? `
      <div style="padding:6px 10px;background:rgba(255,138,51,0.08);border-radius:6px;border:1px solid rgba(255,138,51,0.15);margin:4px 0 8px">
        <span style="font-size:11px;color:var(--orange);font-weight:600">⚠️ ${ex.progression_tip.message}</span>
      </div>` : ''}

      ${ex.variante_sicura ? `<div class="ex-note" id="evar-${ei}" style="display:none;border-left:2px solid var(--orange);padding-left:10px"><b style="color:var(--orange)">Variante sicura:</b> ${ex.variante_sicura}</div>` : ''}
      ${hasInfo ? `<div class="ex-note" id="enote-${ei}">${infoBodyParts.join('')}</div>` : ''}

      ${isBlock ? `
      <div style="margin:8px 0">
        ${ex.componenti.map((comp, ci) => `
          <div style="display:flex;align-items:center;gap:10px;padding:8px 12px;margin-bottom:4px;background:rgba(255,255,255,0.02);border-radius:8px;border:1px solid rgba(255,255,255,0.05)">
            <div class="set-done ${(ex._compDone||[]).includes(ci) ? 'done' : ''}" onclick="window.markCompDone(${ei},${ci})" style="${!sessionStarted ? 'opacity:0.4;pointer-events:none' : ''}">${(ex._compDone||[]).includes(ci) ? '✓' : ''}</div>
            <span style="font-size:13px;color:var(--t1)">${comp}</span>
          </div>`).join('')}
      </div>` : `
      <div id="sets-wrap-${ei}">
        ${ex.sets.map((s, si) => renderSetRow(ex, ei, si, s)).join('')}
      </div>
      <button class="btn btn-ghost btn-xs" style="margin-top:6px;width:100%" onclick="addSetToExercise(${ei})">＋ Serie</button>`}

      <div style="margin-top:8px">
        <button class="btn btn-ghost btn-xs" style="width:100%;font-size:11px" onclick="window.toggleExNote(${ei})">📝 ${ex.user_note ? 'Nota' : 'Aggiungi nota'}</button>
        <div id="exnote-wrap-${ei}" style="display:${ex.user_note ? 'block' : 'none'};margin-top:6px">
          <textarea class="fi" id="exnote-${ei}" rows="2" placeholder="Note per questo esercizio..." style="font-size:12px;background:var(--bg3);border:1px solid var(--border);border-radius:6px;padding:8px;width:100%;box-sizing:border-box" onblur="window.saveExNote(${ei},this.value)">${ex.user_note || ''}</textarea>
        </div>
      </div>
    </div>`;
}

function getProgArrow(actual, last) {
  if (!last || last <= 0 || actual == null) return '';
  const diff = parseFloat(actual) - last;
  if (Math.abs(diff) < 0.05) return `<span style="font-size:11px;color:var(--t3);font-weight:700">= stessa</span>`;
  const col = diff > 0 ? 'var(--green)' : 'var(--red)';
  const sign = diff > 0 ? '+' : '';
  return `<span style="font-size:11px;font-weight:800;color:${col}">${diff > 0 ? '↑' : '↓'} ${sign}${diff % 1 === 0 ? diff.toFixed(0) : diff.toFixed(1)}kg</span>`;
}

function renderSetRow(ex, ei, si, s) {
  const progHtml = s.last_weight > 0 && s.actual_weight ? getProgArrow(s.actual_weight, s.last_weight) : '';
  return `
    <div class="set-row" id="srow-${ei}-${si}">
      <span class="set-n">S${si+1}</span>
      <div>
        <input type="number" step="0.5" min="0" value="${s.actual_weight||''}" placeholder="kg"
          style="width:70px;padding:8px;text-align:center;font-size:15px;font-weight:700;
            background:var(--bg3);border:1px solid var(--border2);border-radius:8px;color:var(--t1);outline:none"
          oninput="onWeight(${ei},${si},this.value)">
        ${s.last_weight > 0 ? `<div class="set-prev">↩${s.last_weight}kg × ${s.last_reps}</div>` : s.ref_weight > 0 ? `<div class="set-prev">↩${s.ref_weight}kg</div>` : ''}
        <div id="prog-${ei}-${si}" style="min-height:14px">${progHtml}</div>
      </div>
      <input type="text" placeholder="${s.reps_target}" value="${s.actual_reps}"
        style="width:62px;padding:8px;text-align:center;font-size:15px;font-weight:700;
          background:var(--bg3);border:1px solid var(--border2);border-radius:8px;color:var(--t1);outline:none"
        oninput="onReps(${ei},${si},this.value)">
      <div class="set-done ${s.done ? 'done' : ''}" id="sd-${ei}-${si}"
           onclick="markDone(${ei},${si})"
           style="${!sessionStarted ? 'opacity:0.4;pointer-events:none;cursor:not-allowed' : ''}">
        ${s.done ? '✓' : ''}
      </div>
    </div>`;
}

window.toggleNote = function(ei) {
  const el = document.getElementById(`enote-${ei}`);
  if (el) el.classList.toggle('open');
};

window.toggleVariant = function(ei) {
  const el = document.getElementById(`evar-${ei}`);
  if (el) {
    const visible = el.style.display !== 'none';
    el.style.display = visible ? 'none' : 'block';
    if (exState[ei]) exState[ei].variante_usata = !visible;
    saveActiveSessionState();
  }
};

window.markCompDone = function(ei, ci) {
  const ex = exState[ei];
  if (!ex || !ex.componenti) return;
  if (!ex._compDone) ex._compDone = [];
  const idx = ex._compDone.indexOf(ci);
  if (idx >= 0) ex._compDone.splice(idx, 1);
  else ex._compDone.push(ci);
  renderExercises();
  saveActiveSessionState();
};

window.onRpeChange = function(ei, val) {
  if (exState[ei]) {
    exState[ei].rpe = parseInt(val) || null;
    saveActiveSessionState();
  }
};

window.toggleExNote = function(ei) {
  const wrap = document.getElementById(`exnote-wrap-${ei}`);
  if (wrap) wrap.style.display = wrap.style.display === 'none' ? 'block' : 'none';
};

window.saveExNote = function(ei, val) {
  if (exState[ei]) {
    exState[ei].user_note = val || '';
    saveActiveSessionState();
  }
};

window.addSetToExercise = function(ei) {
  const ex = exState[ei];
  if (!ex) return;
  const lastSet = ex.sets[ex.sets.length - 1];
  ex.sets.push({
    reps_target:   lastSet?.reps_target || '8',
    ref_weight:    lastSet?.actual_weight || 0,
    actual_weight: null,  // null = empty, 0 = explicitly zero
    actual_reps:   '',
    done:          false
  });
  const wrap = document.getElementById(`sets-wrap-${ei}`);
  if (wrap) wrap.innerHTML = ex.sets.map((s, si) => renderSetRow(ex, ei, si, s)).join('');
  saveActiveSessionState();
};

window.onWeight = function(ei, si, val) {
  const v = val === '' ? null : parseFloat(val);
  exState[ei].sets[si].actual_weight = v;

  const progEl = document.getElementById(`prog-${ei}-${si}`);
  if (progEl) progEl.innerHTML = getProgArrow(v, exState[ei].sets[si].last_weight);

  // Propagate only to sets that are still genuinely empty (null)
  for (let j = si + 1; j < exState[ei].sets.length; j++) {
    if (exState[ei].sets[j].actual_weight === null) {
      exState[ei].sets[j].actual_weight = v;
      const inp = document.querySelector(`#srow-${ei}-${j} input[type="number"]`);
      if (inp) inp.value = v ?? '';
      const pEl = document.getElementById(`prog-${ei}-${j}`);
      if (pEl) pEl.innerHTML = getProgArrow(v, exState[ei].sets[j].last_weight);
    }
  }
  saveActiveSessionState();
};

window.onReps = function(ei, si, val) {
  exState[ei].sets[si].actual_reps = val;
  saveActiveSessionState();
};

window.markDone = function(ei, si) {
  const s = exState[ei].sets[si];
  s.done = !s.done;
  const btn = document.getElementById(`sd-${ei}-${si}`);
  if (btn) { btn.className = 'set-done' + (s.done ? ' done' : ''); btn.textContent = s.done ? '✓' : ''; }

  if (s.done) {
    let nextLabel = 'Fine esercizio';
    const nextSet = exState[ei].sets.find((x, j) => j > si && !x.done);
    if (nextSet) {
      nextLabel = `${exState[ei].name} S${exState[ei].sets.indexOf(nextSet)+1}`;
    } else {
      const nextEx = exState.find((e, j) => j > ei && e.sets.some(x => !x.done));
      if (nextEx) nextLabel = nextEx.name;
    }
    if (exState[ei].rest_seconds > 0) startRest(exState[ei].rest_seconds, nextLabel);
  }

  const allDone = exState[ei].sets.every(x => x.done);
  const card = document.getElementById(`exlive-${ei}`);
  if (card) {
    if (allDone) card.classList.add('completed'); else card.classList.remove('completed');
  }
  updateVolume();
  saveActiveSessionState();
};

// ── Rest timer ─────────────────────────────────────────────
function startRest(sec, label, explicitEndTime = null) {
  clearInterval(restInt);
  restEndTime = explicitEndTime || (Date.now() + sec * 1000);
  restSec = Math.max(0, Math.ceil((restEndTime - Date.now()) / 1000));
  _restNextLabel = label || '';
  document.getElementById('rest-box').style.display = 'block';
  document.getElementById('rest-next').textContent = label;
  document.getElementById('rest-box').scrollIntoView({ behavior: 'smooth', block: 'center' });
  updateRestDisplay();
  saveActiveSessionState();

  restInt = setInterval(() => {
    restSec = Math.max(0, Math.ceil((restEndTime - Date.now()) / 1000));
    updateRestDisplay();

    if (restSec <= 0) {
      clearInterval(restInt);
      restEndTime = 0;
      hideRest();
      triggerRestDoneEffects(label);
      saveActiveSessionState();
    }
  }, 500);
}
function updateRestDisplay() {
  const el = document.getElementById('rest-num');
  if (!el) return;
  el.textContent = restSec;
  el.className = 'timer-rest ' + (restSec > 30 ? 'rest-g' : restSec > 10 ? 'rest-o' : 'rest-r');
}
function hideRest() {
  document.getElementById('rest-box').style.display = 'none';
}

window.skipRest = function() {
  clearInterval(restInt);
  restEndTime = 0;
  hideRest();
  saveActiveSessionState();
};
window.togglePause = function() {
  isPaused = !isPaused;
  if (isPaused) {
    sessionPausedAt = Date.now();
  } else {
    sessionPausedMs += Date.now() - sessionPausedAt;
  }
  document.getElementById('pause-btn').textContent = isPaused ? '▶️ Riprendi' : '⏸ Pausa';
  saveActiveSessionState();
};

function updateVolume() {
  const vol = exState.reduce((a, ex) =>
    a + ex.sets.reduce((b, s) => b + (s.done ? (parseFloat(s.actual_weight)||0) * (parseFloat(s.actual_reps)||1) : 0), 0), 0);
  setT('s-volume', Math.round(vol) + ' kg');
}

// ── Confirm exit ───────────────────────────────────────────
window.confirmExit = function() {
  showModal({
    title: 'Esci dalla sessione?',
    text: 'I progressi non salvati andranno persi.',
    confirmLabel: 'Esci', confirmClass: 'btn-r',
    onConfirm: () => {
      _sessionClosed = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      clearInterval(sessionInt); clearInterval(restInt); releaseWakeLock();
      postToSW({ type: 'cancel-rest' });
      restEndTime = 0;
      sessionStarted = false;
      sessionData = null;
      clearActiveSessionState();
      document.getElementById('st-act').style.display = 'none';
      document.getElementById('st-sel').style.display = 'block';
    }
  });
};

// ── Custom session ─────────────────────────────────────────
window.startCustom = function() {
  document.getElementById('custom-form').style.display = 'block';
  customExList = [];
  document.getElementById('custom-ex-list').innerHTML = '';
  addCustomEx();
};

window.addCustomEx = function() {
  const idx = customExList.length;
  customExList.push({ name:'', sets:3, reps:'8', rest_seconds:90 });
  const wrap = document.createElement('div');
  wrap.className = 'card card-dark';
  wrap.style.marginBottom = '10px';
  wrap.id = `cex-${idx}`;
  wrap.innerHTML = `
    <div class="grid2" style="margin-bottom:8px">
      <div class="fg" style="margin:0"><label class="fl">Esercizio</label>
        <input class="fi" id="cex-name-${idx}" placeholder="Nome esercizio"></div>
      <div class="fg" style="margin:0"><label class="fl">Recupero (s)</label>
        <input type="number" class="fi" value="90" oninput="customExList[${idx}].rest_seconds=+this.value"></div>
    </div>
    <div class="grid3">
      <div class="fg" style="margin:0"><label class="fl">Serie</label>
        <input type="number" class="fi" value="3" oninput="customExList[${idx}].sets=+this.value"></div>
      <div class="fg" style="margin:0"><label class="fl">Reps</label>
        <input class="fi" value="8" oninput="customExList[${idx}].reps=this.value"></div>
      <div class="fg" style="margin:0"><label class="fl">Peso</label>
        <input type="number" class="fi" step="0.5" placeholder="kg" oninput="customExList[${idx}].weight=+this.value"></div>
    </div>`;
  document.getElementById('custom-ex-list').appendChild(wrap);
  new AutoComplete(document.getElementById(`cex-name-${idx}`), 'exercise_library', {
    onSelect: item => { customExList[idx].name = item.name; },
    onCustom: name  => { customExList[idx].name = name; }
  });
};

window.launchCustom = function() {
  const valid = customExList.filter(e => e.name.trim());
  if (!valid.length) { showToast('Aggiungi almeno un esercizio', 'err'); return; }
  exState = valid.map(ex => ({
    name: ex.name,
    rest_seconds: ex.rest_seconds || 90,
    notes: '',
    sets: Array.from({ length: ex.sets || 3 }, () => ({
      reps_target: ex.reps || '8',
      ref_weight: ex.weight || 0,
      actual_weight: ex.weight || 0,
      actual_reps: '',
      done: false
    }))
  }));
  sessionData = { dayKey: 'custom', name: 'Sessione Custom', cardio: null };
  launchActive('Sessione Custom', `${exState.length} esercizi`);
};

// ── Progressione smart ────────────────────────────────────
function calcProgressionTips() {
  // Palestra fuori casa / transizione: i carichi NON entrano nella progressione
  if (programData?.palestra_default === 'fuori' || sessionData?.palestra === 'fuori') {
    return [];
  }
  const weekNum = getCurrentWeek();
  const noIncrease = (weekNum && (weekNum <= 2 || weekNum === 7));
  const tips = [];

  for (const ex of exState) {
    if (!ex.sets?.length || !ex.rip_max || ex.componenti) continue;

    const lastSet = ex.sets[ex.sets.length - 1];
    if (!lastSet.done) continue;

    const reps = parseInt(lastSet.actual_reps) || 0;
    const rpe = ex.rpe || null;
    const atTarget = rpe && ex.rpe_target && rpe <= ex.rpe_target;
    const inc = ex.incremento_kg || 2.5;

    if (reps >= ex.rip_max && atTarget && !noIncrease) {
      tips.push({
        exercise_name: ex.name,
        action: 'increase',
        new_weight: (parseFloat(lastSet.actual_weight) || 0) + inc,
        message: `Raggiunto ${reps} rip a RPE ${rpe}. Prossima: +${inc} kg, riparti da ${ex.rip_min} rip.`
      });
    } else if (reps < (ex.rip_min || 0) && rpe && rpe >= (ex.rpe_target || 8)) {
      tips.push({
        exercise_name: ex.name,
        action: 'warning',
        message: `Solo ${reps} rip a RPE ${rpe} (sotto ${ex.rip_min}-${ex.rip_max}). Se succede ancora: -5%.`
      });
    } else if (!noIncrease) {
      tips.push({
        exercise_name: ex.name,
        action: 'maintain',
        message: `${reps} rip a RPE ${rpe || '?'}. Stesso carico, obiettivo +1 rip.`
      });
    }
  }
  return tips;
}

// ── Finish session ─────────────────────────────────────────
window.finishSession = async function() {
  // Blocca subito ogni salvataggio in background (pagehide/visibilitychange) e pulisci lo stato locale:
  // la sessione è conclusa. Se il salvataggio cloud fallisce, lo stato viene ripristinato più sotto.
  _sessionClosed = true;
  const _backupSessionState = (() => { try { return localStorage.getItem(ACTIVE_SESSION_KEY); } catch (e) { return null; } })();
  clearActiveSessionState();
  document.removeEventListener('visibilitychange', onVisibilityChange);
  clearInterval(sessionInt); clearInterval(restInt); releaseWakeLock();
  postToSW({ type: 'cancel-rest' });
  restEndTime = 0;

  const cardioDone = document.getElementById('cardio-done')?.checked || false;
  const palestraVal = sessionData?.palestra || programData?.palestra_default || 'casa';
  const sessionNotesRaw = exState.map(ex => ex.user_note).filter(Boolean).join(' | ');
  const sessionNotes = palestraVal === 'fuori' && !sessionNotesRaw.toLowerCase().includes('palestra fuori')
    ? (sessionNotesRaw ? `palestra fuori | ${sessionNotesRaw}` : 'palestra fuori')
    : sessionNotesRaw;
  const workoutLog = {
    session_day:      sessionData.dayKey,
    session_name:     sessionData.name,
    session_id:       sessionData.session_id || null,
    palestra:         palestraVal,
    duration_seconds: sessionSec,
    notes:            sessionNotes,
    completed:        true,
    exercises: exState.map(ex => {
      const base = {
        name: ex.name,
        rpe:  ex.rpe || null,
        rpe_target: ex.rpe_target || null,
        rip_min: ex.rip_min || null,
        rip_max: ex.rip_max || null,
        incremento_kg: ex.incremento_kg || null,
        sets: (ex.sets || []).map(s => ({
          weight: parseFloat(s.actual_weight) || 0,
          reps:   s.actual_reps || s.reps_target,
          done:   s.done
        }))
      };
      if (ex.user_note) base.user_note = ex.user_note;
      if (ex.variante_usata) base.variante_usata = true;
      if (ex.componenti) base.componenti_done = ex._compDone || [];
      return base;
    }),
    cardio: sessionData.cardio ? { ...sessionData.cardio, done: cardioDone } : null
  };

  try {
    const logPayload = { workout: workoutLog, date: TODAY };
    // Le kcal seguono la seduta (tranne micro-seduta elastico giorni OFF)
    if (!sessionData?.keepDayOff) {
      logPayload.is_training_day = true;
    }
    await setDoc(doc(db, 'users', getUserId(), 'daily_logs', TODAY), logPayload, { merge: true });

    // Salva ultima sessione per pre-compilazione pesi
    await setDoc(doc(db, 'users', getUserId(), 'last_sessions', sessionData.dayKey), {
      session_day:      sessionData.dayKey,
      session_name:     sessionData.name,
      completed_date:   TODAY,
      duration_seconds: sessionSec,
      total_volume:     Math.round(calcTotalVolume()),
      session_notes:    exState.map(ex => ex.user_note).filter(Boolean).join(' | '),
      exercises: exState.map(ex => ({
        name: ex.name,
        rpe:  ex.rpe || null,
        rpe_target: ex.rpe_target || null,
        rip_min: ex.rip_min || null,
        rip_max: ex.rip_max || null,
        incremento_kg: ex.incremento_kg || null,
        user_note: ex.user_note || '',
        sets: ex.sets.map((s, i) => ({
          set_num: i + 1,
          weight:  parseFloat(s.actual_weight) || 0,
          reps:    s.actual_reps || s.reps_target,
          done:    s.done
        }))
      }))
    }, { merge: false });

    // Sessione salvata su Firestore: pulisci lo stato provvisorio locale
    clearActiveSessionState();

    for (const ex of exState) {
      await saveToLibrary('exercise_library', { name: ex.name, last_used: TODAY });
    }

    showToast('🏁 Sessione completata! 💪');

    // Calcola suggerimenti progressione per esercizio
    const progressionTips = calcProgressionTips();

    // Salva tips in last_sessions
    if (progressionTips.length) {
      await setDoc(doc(db, 'users', getUserId(), 'last_sessions', sessionData.dayKey),
        { progression_tips: progressionTips }, { merge: true });
    }

    // Riepilogo progressione nel modale
    let adviceTitle = "Allenamento Completato!";
    let adviceText = '';

    if (progressionTips.length) {
      const increases = progressionTips.filter(t => t.action === 'increase');
      const warnings = progressionTips.filter(t => t.action === 'warning');
      adviceTitle = increases.length ? "📈 Progressione carichi!" : "✅ Allenamento Completato!";

      adviceText = `<div style="font-size:10px;font-weight:800;color:var(--t3);letter-spacing:1px;margin-bottom:8px">PROSSIMA SESSIONE</div>`;
      adviceText += progressionTips.map(t => {
        if (t.action === 'increase') return `<div style="padding:4px 0;font-size:12px;color:var(--green)">📈 <b>${t.exercise_name}</b>: ${t.message}</div>`;
        if (t.action === 'warning') return `<div style="padding:4px 0;font-size:12px;color:var(--orange)">⚠️ <b>${t.exercise_name}</b>: ${t.message}</div>`;
        return `<div style="padding:4px 0;font-size:12px;color:var(--t2)">→ <b>${t.exercise_name}</b>: ${t.message}</div>`;
      }).join('');
    } else {
      adviceText = "Ottimo lavoro! Continua così per massimizzare la costanza.";
    }

    // ── Coach AI Feedback (best-effort, non blocca il salvataggio) ──
    let coachHtml = '';
    try {
      // Carica profilo e storico in parallelo
      const [profileSnap, historySnap] = await Promise.all([
        getDoc(doc(db, 'users', getUserId(), 'settings', 'app')),
        getDocs(query(collection(db, 'users', getUserId(), 'daily_logs'), orderBy('date', 'desc'), limit(30)))
      ]);
      const profile = profileSnap.exists() ? profileSnap.data() : {};

      // Storico sessioni dello stesso tipo (esclusa quella appena salvata)
      const sessionHistory = historySnap.docs
        .map(d => d.data())
        .filter(l => l.date !== TODAY && l.workout?.completed && l.workout?.session_day === sessionData.dayKey)
        .slice(0, 5);

      const previousSession = sessionHistory[0]?.workout || null;

      // Chiama entrambe le AI in parallelo con timeout 15s
      const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 15000));

      const [feedbackResult, tipsResult] = await Promise.race([
        Promise.all([
          generateSessionFeedbackAI({
            currentSession: workoutLog,
            previousSession,
            sessionHistory,
            profile,
            programObjective: programData?.objective || null,
            programName: programData?.name || null
          }),
          generateExerciseTipsAI({
            exercises: workoutLog.exercises,
            previousExercises: previousSession?.exercises || [],
            sessionHistory,
            programObjective: programData?.objective || null,
            profileWeight: profile?.current_weight || null
          })
        ]),
        timeoutPromise
      ]);

      // Salva feedback nel daily_log
      if (feedbackResult?.success && feedbackResult.feedback) {
        const fb = feedbackResult.feedback;
        fb.generated_at = new Date().toISOString();
        await setDoc(doc(db, 'users', getUserId(), 'daily_logs', TODAY),
          { workout: { coach_feedback: fb } }, { merge: true });

        // Costruisci HTML per il modale
        const ratingBadge = { eccellente: '🟢', buono: '🔵', sufficiente: '🟡', da_migliorare: '🟠' };
        coachHtml = `
          <div style="margin-top:16px;border-top:1px solid rgba(255,255,255,0.08);padding-top:14px">
            <div style="cursor:pointer;display:flex;align-items:center;gap:8px;margin-bottom:8px" onclick="document.getElementById('coach-fb-detail').style.display = document.getElementById('coach-fb-detail').style.display === 'none' ? 'block' : 'none'; this.querySelector('.fb-arrow').textContent = document.getElementById('coach-fb-detail').style.display === 'none' ? '▼' : '▲'">
              <span style="font-size:16px">🧠</span>
              <span style="font-size:14px;font-weight:800;color:var(--accent)">Coach Feedback</span>
              <span style="font-size:12px">${ratingBadge[fb.overall_rating] || '🔵'} ${fb.overall_rating}</span>
              <span class="fb-arrow" style="font-size:11px;color:var(--t3);margin-left:auto">▼</span>
            </div>
            <div style="font-size:13px;font-weight:700;margin-bottom:6px">${fb.summary_title}</div>
            <div id="coach-fb-detail" style="display:none">
              <div style="font-size:13px;color:var(--t2);line-height:1.6;margin-bottom:10px">${fb.body}</div>
              ${fb.positivi?.length ? fb.positivi.map(p => `<div style="font-size:12px;color:var(--green);padding:2px 0">✅ ${p}</div>`).join('') : ''}
              ${fb.da_migliorare?.length ? fb.da_migliorare.map(p => `<div style="font-size:12px;color:var(--orange);padding:2px 0">⚠️ ${p}</div>`).join('') : ''}
              ${fb.prossima_sessione ? `<div style="margin-top:8px;font-size:12px;color:var(--accent);font-weight:600">📌 ${fb.prossima_sessione}</div>` : ''}
            </div>
          </div>`;
      }

      // Salva tips e summary nel last_sessions
      if (tipsResult?.success && tipsResult.tips?.length) {
        const mergeData = { exercise_tips: tipsResult.tips };
        if (feedbackResult?.success && feedbackResult.feedback) {
          mergeData.last_coach_summary = {
            summary_title: feedbackResult.feedback.summary_title,
            prossima_sessione: feedbackResult.feedback.prossima_sessione
          };
        }
        await setDoc(doc(db, 'users', getUserId(), 'last_sessions', sessionData.dayKey),
          mergeData, { merge: true });
      }

    } catch(aiErr) {
      console.warn('Coach AI non disponibile:', aiErr.message);
    }

    // Calcola RPE medio esercizi come default per sRPE di sessione
    const exRpes = exState.map(e => e.rpe).filter(r => r != null && r > 0);
    const defaultSessionRpe = exRpes.length ? Math.round(exRpes.reduce((a, b) => a + b, 0) / exRpes.length) : 8;

    // Modale sRPE (Foster 2001) + sintomi (cervicale/coccige) — salvataggio separato merge:true
    const symptomsHtml = `
      <div style="margin-top:16px;border-top:1px solid rgba(255,255,255,0.08);padding-top:14px">
        <div style="margin-bottom:12px">
          <label style="font-size:12px;font-weight:700;color:var(--t1);display:block;margin-bottom:4px">🔥 RPE Globale Sessione (1-10, Foster sRPE)</label>
          <select class="fi" id="session-rpe-select" style="width:100%;height:34px;font-size:13px">
            ${[1,2,3,4,5,6,7,8,9,10].map(v => `<option value="${v}" ${v === defaultSessionRpe ? 'selected' : ''}>${v} — ${v <= 4 ? 'Leggera' : v <= 6 ? 'Moderata' : v <= 8 ? 'Impegnativa' : 'Massimale'}</option>`).join('')}
          </select>
        </div>
        <div style="font-size:12px;font-weight:700;color:var(--t2);margin-bottom:10px">Fastidio durante la seduta? (0 = nessuno, 10 = massimo)</div>
        <div style="display:flex;gap:8px">
          <div style="flex:1">
            <label style="font-size:11px;color:var(--t3);font-weight:600">Cervicale</label>
            <select class="fi" id="symptom-cervicale" style="width:100%;height:32px;font-size:13px;margin-top:4px">
              ${[0,1,2,3,4,5,6,7,8,9,10].map(v => `<option value="${v}">${v}</option>`).join('')}
            </select>
          </div>
          <div style="flex:1">
            <label style="font-size:11px;color:var(--t3);font-weight:600">Coccige</label>
            <select class="fi" id="symptom-coccige" style="width:100%;height:32px;font-size:13px;margin-top:4px">
              ${[0,1,2,3,4,5,6,7,8,9,10].map(v => `<option value="${v}">${v}</option>`).join('')}
            </select>
          </div>
          <div style="flex:1">
            <label style="font-size:11px;color:var(--t3);font-weight:600">Coscia</label>
            <select class="fi" id="symptom-coscia" style="width:100%;height:32px;font-size:13px;margin-top:4px">
              ${[0,1,2,3,4,5,6,7,8,9,10].map(v => `<option value="${v}">${v}</option>`).join('')}
            </select>
          </div>
        </div>
      </div>`;

    showModal({
      title: adviceTitle,
      text: adviceText + coachHtml + symptomsHtml,
      confirmLabel: 'Ok, andiamo! ⚡',
      onConfirm: async () => {
        const cervicale = parseInt(document.getElementById('symptom-cervicale')?.value) || 0;
        const coccige = parseInt(document.getElementById('symptom-coccige')?.value) || 0;
        const coscia = parseInt(document.getElementById('symptom-coscia')?.value) || 0;
        const sessionRpe = parseInt(document.getElementById('session-rpe-select')?.value) || defaultSessionRpe;
        try {
          const extraWorkoutFields = { session_rpe: sessionRpe };
          if (cervicale > 0 || coccige > 0 || coscia > 0) {
            extraWorkoutFields.cervicale_max = cervicale;
            extraWorkoutFields.coccige_max = coccige;
            extraWorkoutFields.coscia_max = coscia;
          }
          await setDoc(doc(db, 'users', getUserId(), 'daily_logs', TODAY), {
            workout: extraWorkoutFields
          }, { merge: true });
        } catch(e) { console.warn('Errore salvataggio sRPE/sintomi:', e); }
        window.location.href = 'index.html';
      }
    });

  } catch(e) {
    console.error('Errore salvataggio sessione:', e);
    // Salvataggio fallito: ripristina lo stato locale così l'allenamento non va perso
    _sessionClosed = false;
    try { if (_backupSessionState) localStorage.setItem(ACTIVE_SESSION_KEY, _backupSessionState); } catch (_) {}
    showToast('Errore salvataggio: ' + e.message, 'err');
  }
};

(async function() {
  await requireAuth();
  loadSessionSelect();
})();
