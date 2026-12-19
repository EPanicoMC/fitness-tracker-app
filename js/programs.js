import { requireAuth, loadSmart } from './app.js';
import {
  db, getUserId, collection, doc, getDoc, getDocs, addDoc, setDoc, deleteDoc,
  query, where, orderBy, limit
} from './firebase-config.js';
import { showToast, showModal, DAYS_IT, DAY_ORDER } from './app.js';
import { AutoComplete, saveToLibrary } from './autocomplete.js';
import { getUserPhaseConfig, getCurrentPhaseWeek, getCurrentBlock, calcE1RM } from './phase-config.js';
import { svgDivergentBars, statusDot, COLORS } from './widgets.js';

let programs    = [];
let appSettings = null;
let editingId   = null;
let formSched   = {};

// ── Load & render ──────────────────────────────────────────
async function loadPrograms() {
  const el = document.getElementById('prg-list');
  if (!el) return;

  const userId = getUserId();
  if (!userId) {
    console.warn("User ID is not defined yet.");
    return;
  }

  const coll = collection(db, 'users', userId, 'programs');
  const settRef = doc(db, 'users', userId, 'settings', 'app');

  const render = (snap, settSnap) => {
    programs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    programs.sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0));
    if (settSnap?.exists()) appSettings = settSnap.data();
    renderList();
  };

  el.innerHTML = '<div class="spin"></div>';

  try {
    await loadSmart([coll, settRef], (snaps) => {
      const [snap, settSnap] = snaps;
      render(snap, settSnap);
    });
  } catch (e) {
    console.error('loadPrograms error:', e);
    el.innerHTML = `<div class="empty"><span class="ei">⚠️</span><p>Errore caricamento schede.<br><button class="btn btn-ghost btn-sm" onclick="window.loadPrograms()">↺ Riprova</button></p></div>`;
  }
}
window.loadPrograms = loadPrograms;

function renderList() {
  const el = document.getElementById('prg-list');
  if (!programs.length) {
    el.innerHTML = '<div class="empty"><span class="ei">💪</span><p>Nessuna scheda ancora.<br>Crea il tuo primo programma!</p></div>';
    return;
  }
  const objLabel = { recomposizione:'⚖️ Ricomp.', cut:'✂️ Cut', bulk:'📈 Bulk', maintenance:'🔄 Maint.' };
  el.innerHTML = programs.map(p => {
    const days = DAY_ORDER.filter(d => p.schedule?.[d]);
    const dayLabels = days.map(d => DAYS_IT[d].substring(0,3)).join(', ');
    const weeks = p.weeks ? ` · ${p.weeks} sett.` : '';
    const dates = p.start_date ? ` · ${p.start_date}` : '';
    const objBadge = p.objective ? `<span class="badge badge-v" style="margin-left:6px;font-size:10px">${objLabel[p.objective]||p.objective}</span>` : '';
    return `
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:flex-start">
          <div style="flex:1">
            <div style="font-size:17px;font-weight:800">${p.name}${objBadge}</div>
            <div style="font-size:12px;color:var(--t2);margin-top:3px">${dayLabels||'Nessun giorno'}${weeks}${dates}</div>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            ${p.active ? '<span class="badge badge-g">✓ Attivo</span>' : ''}
            <button class="btn-del" onclick="deleteProgram('${p.id}')">🗑️</button>
          </div>
        </div>
        <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">
          ${!p.active ? `<button class="btn btn-ghost btn-sm" onclick="activateProgram('${p.id}')">⚡ Attiva</button>` : ''}
          <button class="btn btn-flat btn-sm" onclick="openEdit('${p.id}')">✏️ Modifica</button>
          <button class="btn btn-flat btn-sm" onclick="toggleDetail('${p.id}')">📋 Dettaglio</button>
          <button class="btn btn-flat btn-sm" onclick="cloneProgram('${p.id}')">📋 Clona</button>
        </div>
        <div id="pdet-${p.id}" style="display:none;margin-top:12px;padding-top:12px;border-top:1px solid var(--border)">
          ${days.map(d => {
            const s = p.schedule[d];
            return `<div style="margin-bottom:10px">
              <div style="font-size:12px;font-weight:800;color:var(--accent);margin-bottom:4px">${DAYS_IT[d]} — ${s.name}</div>
              ${(s.exercises||[]).map(ex => {
                const isBlock = Array.isArray(ex.componenti) && ex.componenti.length > 0;
                const ord = ex.ordine ? `<span style="color:var(--t3);font-weight:700">${ex.ordine}</span> ` : '';
                const pair = ex.abbinato_con ? ` <span style="font-size:10px;color:var(--accent)">⇄ ${ex.abbinato_con}</span>` : '';
                const detail = isBlock ? `${ex.durata_min ? ex.durata_min + ' min' : 'blocco'} (${ex.componenti.join(', ')})` : `${ex.sets}×${ex.reps}${ex.per_lato ? '/lato' : ''}`;
                return `<div style="font-size:13px;color:var(--t2);padding:2px 0">💪 ${ord}${ex.name}${pair} · ${detail}</div>`;
              }).join('')}
              ${s.cardio ? `<div style="font-size:12px;color:var(--blue);margin-top:4px">🏃 ${s.cardio.type} ${s.cardio.duration_minutes}min</div>` : ''}
            </div>`;
          }).join('')}
          ${(p.extra_sessions||[]).length ? `
            <div style="margin-top:10px;padding-top:8px;border-top:1px dashed var(--border)">
              <div style="font-size:10px;font-weight:800;color:var(--t3);letter-spacing:1px;margin-bottom:6px">SESSIONI OPZIONALI / ALTERNATIVE</div>
              ${p.extra_sessions.map(s => `
                <div style="margin-bottom:8px">
                  <div style="font-size:12px;font-weight:800;color:var(--orange);margin-bottom:2px">${s.session_id || ''} — ${s.name}${s.durata_stimata_min ? ` (${s.durata_stimata_min}')` : ''}</div>
                  ${s.quando ? `<div style="font-size:11px;color:var(--t3);margin-bottom:4px">${s.quando}</div>` : ''}
                  ${(s.exercises||[]).map(ex => `<div style="font-size:12px;color:var(--t2);padding:1px 0">• ${ex.name} · ${ex.sets}×${ex.reps}${ex.per_lato ? '/lato' : ''}</div>`).join('')}
                </div>
              `).join('')}
            </div>` : ''}
          ${p.progression_rule ? `<div style="font-size:12px;color:var(--t3);margin-top:8px;font-style:italic;white-space:pre-line">${p.progression_rule}</div>` : ''}
        </div>
      </div>`;
  }).join('');
}

window.toggleDetail = function(id) {
  const el = document.getElementById(`pdet-${id}`);
  if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none';
};

window.activateProgram = async function(id) {
  try {
    for (const p of programs.filter(p => p.active))
      await setDoc(doc(db,'users',getUserId(),'programs',p.id), { active: false }, { merge: true });
    await setDoc(doc(db,'users',getUserId(),'programs',id), { active: true }, { merge: true });
    showToast('✅ Scheda attivata!');
    await loadPrograms();
  } catch(e) { showToast('Errore', 'err'); }
};

window.deleteProgram = function(id) {
  showModal({
    title: 'Elimina scheda', text: 'Vuoi eliminare questa scheda?',
    confirmLabel: 'Elimina',
    onConfirm: async () => {
      await deleteDoc(doc(db,'users',getUserId(),'programs',id));
      showToast('Scheda eliminata');
      await loadPrograms();
    }
  });
};

window.cloneProgram = async function(id) {
  const p = programs.find(x => x.id === id);
  if (!p) return;
  try {
    const clone = JSON.parse(JSON.stringify(p));
    delete clone.id;
    clone.name = `${clone.name} (copia)`;
    clone.active = false;
    await addDoc(collection(db, 'users', getUserId(), 'programs'), clone);
    showToast('✅ Scheda clonata!');
    await loadPrograms();
  } catch(e) { showToast('Errore clonazione', 'err'); }
};

// ── Form ───────────────────────────────────────────────────
window.openNew = function() {
  editingId = null; formSched = {};
  renderForm(null);
};

window.openEdit = function(id) {
  const p = programs.find(x => x.id === id);
  if (!p) return;
  editingId = id;
  formSched = {};
  for (const [day, s] of Object.entries(p.schedule || {})) {
    if (!s) continue;
    formSched[day] = {
      name: s.name||'', time: s.time||'',
      cardio: s.cardio || null,
      exercises: (s.exercises||[]).map(ex => ({
        name: ex.name,
        sets: typeof ex.sets === 'number' ? ex.sets : (ex.sets?.length||3),
        reps: ex.reps||'8',
        weight_per_set: ex.weight_per_set || [],
        rest_seconds: ex.rest_seconds||90,
        notes: ex.notes||''
      }))
    };
  }
  renderForm(p);
};

function renderForm(prog) {
  document.getElementById('prg-list').style.display = 'none';
  document.querySelector('.ph').style.display = 'none';
  const fw = document.getElementById('prg-form');
  fw.style.display = 'block';
  fw.innerHTML = `
    <div class="ph" style="padding-top:8px">
      <button class="btn-icon" onclick="closeForm()">←</button>
      <h1>${prog ? 'Modifica' : 'Nuova Scheda'}</h1>
    </div>
    <div class="card">
      <div class="fg"><label class="fl">Nome scheda</label>
        <input class="fi" id="pf-name" placeholder="HIT Forza Primavera…" value="${prog?.name||''}"></div>
      <div class="grid2">
        <div class="fg" style="margin:0"><label class="fl">Data inizio</label>
          <input type="date" class="fi" id="pf-start" value="${prog?.start_date||''}"></div>
        <div class="fg" style="margin:0"><label class="fl">Settimane</label>
          <input type="number" class="fi" id="pf-weeks" placeholder="4" value="${prog?.weeks||''}"></div>
      </div>
      <div class="fg"><label class="fl">Obiettivo</label>
        <select class="fi" id="pf-objective">
          <option value="recomposizione" ${(prog?.objective||'recomposizione')==='recomposizione'?'selected':''}>⚖️ Ricomposizione corporea</option>
          <option value="cut" ${prog?.objective==='cut'?'selected':''}>✂️ Cut (definizione)</option>
          <option value="bulk" ${prog?.objective==='bulk'?'selected':''}>📈 Bulk (massa)</option>
          <option value="maintenance" ${prog?.objective==='maintenance'?'selected':''}>🔄 Mantenimento</option>
        </select></div>
      <div class="fg"><label class="fl">Regola progressione</label>
        <textarea class="fi" id="pf-prog" rows="2" placeholder="Es. +0.5kg a settimana…">${prog?.progression_rule||''}</textarea></div>
    </div>
    <div class="card">
      <span class="clabel">Giorni di allenamento</span>
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px">
        ${DAY_ORDER.map(d => {
          const active = !!formSched[d];
          return `<button class="btn btn-sm ${active ? 'btn-v' : 'btn-ghost'}" id="dbtn-${d}"
            onclick="toggleDay('${d}')">${DAYS_IT[d].substring(0,3)}</button>`;
        }).join('')}
      </div>
      <div id="days-secs">
        ${DAY_ORDER.filter(d => formSched[d]).map(d => renderDaySec(d)).join('')}
      </div>
    </div>
    <div class="grid2" style="margin-top:8px">
      <button class="btn btn-flat" onclick="closeForm()">Annulla</button>
      <button class="btn btn-v" onclick="saveProgram()">💾 Salva</button>
    </div>`;
  DAY_ORDER.filter(d => formSched[d]).forEach(d => initAC(d));
}

window.closeForm = function() {
  document.getElementById('prg-form').style.display = 'none';
  document.getElementById('prg-list').style.display = 'block';
  document.querySelector('.ph').style.display = 'flex';
};

window.toggleDay = function(day) {
  if (formSched[day]) {
    delete formSched[day];
  } else {
    formSched[day] = { name:'', time:'', cardio: null, exercises: [] };
  }
  const btn = document.getElementById(`dbtn-${day}`);
  if (btn) btn.className = `btn btn-sm ${formSched[day] ? 'btn-v' : 'btn-ghost'}`;
  document.getElementById('days-secs').innerHTML =
    DAY_ORDER.filter(d => formSched[d]).map(d => renderDaySec(d)).join('');
  DAY_ORDER.filter(d => formSched[d]).forEach(d => initAC(d));
};

function renderDaySec(day) {
  const s = formSched[day];
  const cardioOn = s.cardio?.enabled || false;
  return `
    <div class="card card-dark" style="margin-bottom:10px" id="dsec-${day}">
      <div style="font-size:13px;font-weight:800;color:var(--accent);margin-bottom:10px">${DAYS_IT[day]}</div>
      <div class="grid2">
        <div class="fg" style="margin:0"><label class="fl">Nome sessione</label>
          <input class="fi" placeholder="Es. Dorso & Spalle…" value="${s.name||''}"
            oninput="formSched['${day}'].name=this.value"></div>
        <div class="fg" style="margin:0"><label class="fl">Ora</label>
          <input type="time" class="fi" value="${s.time||''}"
            oninput="formSched['${day}'].time=this.value"></div>
      </div>
      <div class="trow" style="margin:10px 0 8px">
        <div><div style="font-weight:700;font-size:14px">Cardio</div>
          <div style="font-size:12px;color:var(--t2)">Sessione cardio finale</div></div>
        <label class="tgl"><input type="checkbox" ${cardioOn?'checked':''}
          onchange="toggleCardio('${day}',this.checked)"><span class="tgl-s"></span></label>
      </div>
      <div id="cardio-wrap-${day}" style="display:${cardioOn?'block':'none'}">
        <div class="grid2">
          <div class="fg" style="margin:0"><label class="fl">Tipo</label>
            <input class="fi" placeholder="Tapis Roulant…" value="${s.cardio?.type||''}"
              oninput="if(!formSched['${day}'].cardio)formSched['${day}'].cardio={};formSched['${day}'].cardio.type=this.value;formSched['${day}'].cardio.enabled=true"></div>
          <div class="fg" style="margin:0"><label class="fl">Durata (min)</label>
            <input type="number" class="fi" placeholder="15" value="${s.cardio?.duration_minutes||''}"
              oninput="if(!formSched['${day}'].cardio)formSched['${day}'].cardio={};formSched['${day}'].cardio.duration_minutes=+this.value;formSched['${day}'].cardio.enabled=true"></div>
        </div>
        <div class="fg"><label class="fl">Note cardio</label>
          <input class="fi" placeholder="Pendenza 10%, vel 5 km/h…" value="${s.cardio?.notes||''}"
            oninput="if(!formSched['${day}'].cardio)formSched['${day}'].cardio={};formSched['${day}'].cardio.notes=this.value"></div>
      </div>
      <p class="sdiv" style="margin-top:12px">Esercizi</p>
      <div id="exwrap-${day}">
        ${(s.exercises||[]).map((ex,ei) => renderExRow(day,ei,ex)).join('')}
      </div>
      <button class="btn btn-ghost btn-sm" onclick="addEx('${day}')" style="margin-top:8px">＋ Esercizio</button>
    </div>`;
}

window.toggleCardio = function(day, on) {
  if (!formSched[day].cardio) formSched[day].cardio = {};
  formSched[day].cardio.enabled = on;
  const w = document.getElementById(`cardio-wrap-${day}`);
  if (w) w.style.display = on ? 'block' : 'none';
};

function renderExRow(day, ei, ex) {
  return `
    <div class="ex-card" id="exrow-${day}-${ei}">
      <div class="ex-head">
        <input class="fi ex-name-inp" placeholder="Nome esercizio" value="${ex.name||''}"
          data-day="${day}" data-ei="${ei}" style="flex:1;padding:8px;font-size:14px;font-weight:700">
        <button class="btn-del" onclick="removeEx('${day}',${ei})">🗑️</button>
      </div>
      <div class="grid3" style="margin-top:8px">
        <div class="fg" style="margin:0"><label class="fl">Serie</label>
          <input type="number" class="fi" placeholder="3" value="${ex.sets||''}" style="padding:8px;text-align:center"
            oninput="formSched['${day}'].exercises[${ei}].sets=+this.value"></div>
        <div class="fg" style="margin:0"><label class="fl">Reps</label>
          <input class="fi" placeholder="6-8" value="${ex.reps||''}" style="padding:8px;text-align:center"
            oninput="formSched['${day}'].exercises[${ei}].reps=this.value"></div>
        <div class="fg" style="margin:0"><label class="fl">Rec. (s)</label>
          <input type="number" class="fi" placeholder="90" value="${ex.rest_seconds||''}" style="padding:8px;text-align:center"
            oninput="formSched['${day}'].exercises[${ei}].rest_seconds=+this.value"></div>
      </div>
      <div class="fg" style="margin-top:8px"><label class="fl">Note tecniche</label>
        <input class="fi" placeholder="Eccentrica 3s, schiena dritta…" value="${ex.notes||''}" style="padding:8px;font-size:13px"
          oninput="formSched['${day}'].exercises[${ei}].notes=this.value"></div>
    </div>`;
}

function initAC(day) {
  const wrap = document.getElementById(`exwrap-${day}`);
  if (!wrap) return;
  wrap.querySelectorAll('input.ex-name-inp:not([data-ac])').forEach(inp => {
    inp.setAttribute('data-ac','1');
    const ei = parseInt(inp.dataset.ei);
    new AutoComplete(inp, 'exercise_library', {
      onSelect: item => { if (formSched[day]?.exercises?.[ei]) formSched[day].exercises[ei].name = item.name; },
      onCustom: async name => {
        if (formSched[day]?.exercises?.[ei]) formSched[day].exercises[ei].name = name;
        await saveToLibrary('exercise_library', { name });
      }
    });
  });
}

window.addEx = function(day) {
  if (!formSched[day]) return;
  formSched[day].exercises.push({ name:'', sets:3, reps:'8', weight_per_set:[], rest_seconds:90, notes:'' });
  reRenderExes(day);
};

window.removeEx = function(day, ei) {
  formSched[day]?.exercises?.splice(ei, 1);
  reRenderExes(day);
};

function reRenderExes(day) {
  const w = document.getElementById(`exwrap-${day}`);
  if (w) w.innerHTML = (formSched[day]?.exercises||[]).map((ex,ei) => renderExRow(day,ei,ex)).join('');
  initAC(day);
}

// ── Save ───────────────────────────────────────────────────
window.saveProgram = async function() {
  const name = document.getElementById('pf-name')?.value.trim();
  if (!name) { showToast('Inserisci il nome', 'err'); return; }

  const schedule = {};
  for (const day of DAY_ORDER) schedule[day] = formSched[day] || null;

  const data = {
    name,
    objective: document.getElementById('pf-objective')?.value || 'recomposizione',
    start_date: document.getElementById('pf-start')?.value || null,
    weeks: +document.getElementById('pf-weeks')?.value || null,
    progression_rule: document.getElementById('pf-prog')?.value.trim() || '',
    schedule,
    active: editingId ? (programs.find(p => p.id === editingId)?.active || false) : false
  };

  try {
    delete data.id;
    if (editingId) {
      await setDoc(doc(db,'users',getUserId(),'programs',editingId), data);
    } else {
      await addDoc(collection(db,'users',getUserId(),'programs'), data);
    }
    showToast('✅ Scheda salvata!');
    closeForm();
    await loadPrograms();
  } catch(e) {
    console.error('Errore salvataggio programma:', e);
    showToast('❌ Errore: ' + e.message, 'err');
  }
};

// ── Widget forza vs baseline (SOLO per utenti con phase_config su Firestore) ──
async function buildProgWidgets() {
  const box = document.getElementById('prog-widgets');
  if (!box) return;
  const uid = getUserId();
  if (!uid) return;

  const activeP = programs.find(p => p.active) || null;
  const userPhase = getUserPhaseConfig({ program: activeP, settings: appSettings });
  if (!userPhase) {
    box.innerHTML = '';
    return;
  }

  try {
    const pad = n => String(n).padStart(2, '0');
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}`;
    const weekNum = getCurrentPhaseWeek(todayStr, userPhase);
    const block = getCurrentBlock(weekNum, userPhase);
    const refExercises = userPhase.reference_exercises || [];
    const isPreBaseline = userPhase.baseline_week_end ? now < new Date(userPhase.baseline_week_end + 'T23:59:59') : false;

    // Carica last_sessions
    const lsSnap = await getDocs(collection(db, 'users', uid, 'last_sessions'));

    // Per ogni esercizio di riferimento, trova il dato piu' recente
    const exData = {};
    lsSnap.forEach(d => {
      const session = d.data();
      if (!session.exercises) return;
      for (const ex of session.exercises) {
        if (!refExercises.includes(ex.name)) continue;
        let bestE1RM = 0, bestW = 0, bestR = 0;
        for (const s of (ex.sets || [])) {
          if (s.done === false) continue;
          const e = calcE1RM(s.weight, s.reps);
          if (e > bestE1RM) { bestE1RM = e; bestW = s.weight; bestR = s.reps; }
        }
        if (bestE1RM > 0) {
          const prev = exData[ex.name];
          if (!prev || (session.completed_date || '') > (prev.date || '')) {
            exData[ex.name] = { date: session.completed_date || '', e1rm: bestE1RM, w: bestW, r: bestR };
          }
        }
      }
    });

    // Cerca dati baseline
    const baselineData = {};
    if (!isPreBaseline && userPhase.baseline_week_start && userPhase.baseline_week_end) {
      lsSnap.forEach(d => {
        const session = d.data();
        const sd = session.completed_date || '';
        if (sd < userPhase.baseline_week_start || sd > userPhase.baseline_week_end) return;
        if (!session.exercises) return;
        for (const ex of session.exercises) {
          if (!refExercises.includes(ex.name)) continue;
          let best = 0;
          for (const s of (ex.sets || [])) {
            if (s.done === false) continue;
            best = Math.max(best, calcE1RM(s.weight, s.reps));
          }
          if (best > (baselineData[ex.name] || 0)) baselineData[ex.name] = best;
        }
      });
    }

    // Riga info blocco
    const totalW = userPhase.weeks || activeP?.weeks || 12;
    const blockInfo = block
      ? `settimana ${weekNum} di ${totalW} · ${block.label.toLowerCase()} · RPE fond ${block.rpe_fond}, iso ${block.rpe_iso}${block.intensification ? ' · intensificazione attiva' : ''}`
      : weekNum === 0 ? 'fase non ancora iniziata' : `settimana ${weekNum} di ${totalW}`;

    // Abbreviazioni nomi esercizi
    const shortName = n => {
      const map = {
        'Trazioni alla sbarra': 'Trazioni',
        'Row machine appoggio pettorale': 'Row machine',
        'Pulley basso barra lunga presa larga': 'Pulley lungo',
        'Hack squat': 'Hack squat',
        'Pressa 45 gradi': 'Pressa 45',
        'Lat machine presa neutra media': 'Lat machine',
        'Lat machine barra presa neutra angolata': 'Lat machine',
        'Alzate laterali ai cavi': 'Alzate cavi',
        'Panca piana manubri': 'Panca manubri',
        'Spider curl': 'Spider curl',
      };
      return map[n] || n.split(' ').slice(0, 2).join(' ');
    };

    // Modalità transizione (es. Fase 4 Enrico): mostra i riferimenti del 17/12/2026 (palestra di casa)
    if (userPhase.mode === 'transition' && userPhase.reference_values_17_12) {
      const rows = Object.entries(userPhase.reference_values_17_12).map(([name, val]) => `
        <div class="w-row">
          <span style="font-size:12px;color:var(--t2)">${shortName(name)}</span>
          <span class="w-val">${val}</span>
        </div>`).join('');
      box.innerHTML = `
        <div style="font-size:11px;color:var(--t2);padding-bottom:12px;margin-bottom:12px;border-bottom:1px solid var(--border)">${blockInfo}</div>
        <div class="w-card">
          <div class="w-section">RIFERIMENTI FORZA · 17/12/2026 (CASA)</div>
          <div class="w-status" style="margin-top:0;margin-bottom:12px">
            ${statusDot('warn')}
            <span>palestra fuori casa: carichi esclusi dalla progressione (riparte il 04/01)</span>
          </div>
          ${rows}
        </div>`;
      return;
    }

    if (!refExercises.length) {
      box.innerHTML = '';
      return;
    }

    // Pre-baseline: mostra valori grezzi
    if (isPreBaseline && userPhase.baseline_week_start) {
      const baselineStart = new Date(userPhase.baseline_week_start + 'T00:00:00');
      const daysTo = Math.max(0, Math.ceil((baselineStart - now) / 86400000));

      const rows = refExercises.map(name => {
        const d = exData[name];
        return `<div class="w-row">
          <span style="font-size:12px;color:var(--t2)">${shortName(name)}</span>
          <span class="w-val">${d ? `${d.w}kg x ${d.r}` : '—'}</span>
        </div>`;
      }).join('');

      box.innerHTML = `
        <div style="font-size:11px;color:var(--t2);padding-bottom:12px;margin-bottom:12px;border-bottom:1px solid var(--border)">${blockInfo}</div>
        <div class="w-card">
          <div class="w-section">FORZA vs BASELINE</div>
          <div class="w-status" style="margin-top:0;margin-bottom:12px">
            ${statusDot('off')}
            <span>baseline in costruzione${daysTo > 0 ? ` · tra ${daysTo} giorni` : ''}</span>
          </div>
          ${rows}
        </div>`;
      return;
    }

    // Post-baseline: barre divergenti
    const hasBaseline = Object.keys(baselineData).length > 0;
    const items = refExercises.filter(n => exData[n]).map(name => {
      const cur = exData[name].e1rm;
      const base = baselineData[name] || cur;
      const delta = base > 0 ? ((cur - base) / base) * 100 : 0;
      return { label: name, shortLabel: shortName(name), value: delta };
    });

    let content = '';
    if (items.length > 0 && hasBaseline) {
      content = `<div class="w-chart">${svgDivergentBars({ items, maxPct: 15 })}</div>`;
    }

    // Dettaglio kg x rip sotto le barre
    const detail = refExercises.map(name => {
      const d = exData[name];
      const b = baselineData[name];
      return d ? `<div class="w-row">
        <span style="font-size:11px;color:var(--t2)">${shortName(name)}</span>
        <span class="w-val">${d.w}kg x ${d.r}${b ? ` <span class="w-unit">(base: ${Math.round(b)})</span>` : ''}</span>
      </div>` : '';
    }).join('');

    box.innerHTML = `
      <div style="font-size:11px;color:var(--t2);padding-bottom:12px;margin-bottom:12px;border-bottom:1px solid var(--border)">${blockInfo}</div>
      <div class="w-card">
        <div class="w-section">FORZA vs BASELINE</div>
        ${!hasBaseline ? `<div class="w-status" style="margin-top:0;margin-bottom:12px">${statusDot('off')}<span>nessun dato baseline dalla settimana 3</span></div>` : ''}
        ${content}
        ${detail}
      </div>`;
  } catch (e) {
    console.warn('buildProgWidgets error:', e);
  }
}

// ── Widget prossima seduta ────────────────────────────────
async function buildNextSession() {
  const box = document.getElementById('prog-widgets');
  if (!box) return;
  const uid = getUserId();
  if (!uid) return;

  try {
    const activeP = programs.find(p => p.active);
    if (!activeP || !activeP.schedule) {
      box.insertAdjacentHTML('beforeend', `<div class="w-card"><div class="w-section">PROSSIMA SEDUTA</div><div class="w-empty">Nessuna scheda attiva</div></div>`);
      return;
    }

    // Trova prossimo giorno schedulato (usando DAY_ORDER inglese coerente con schedule)
    const today = new Date();
    const dow = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'][today.getDay()];
    let nextDay = dow;
    let nextSession = activeP.schedule[dow];

    // Se oggi non è schedulato, cerca nei prossimi 7 giorni
    if (!nextSession) {
      const todayIdx = DAY_ORDER.indexOf(dow);
      for (let i = 1; i <= 7; i++) {
        const checkDay = DAY_ORDER[(todayIdx + i) % 7];
        if (activeP.schedule[checkDay]) {
          nextDay = checkDay;
          nextSession = activeP.schedule[checkDay];
          break;
        }
      }
    }

    if (!nextSession || !nextSession.exercises || nextSession.exercises.length === 0) {
      box.insertAdjacentHTML('beforeend', `<div class="w-card"><div class="w-section">PROSSIMA SEDUTA</div><div class="w-empty">Nessun esercizio programmato</div></div>`);
      return;
    }

    // Carica last_sessions per trovare gli ultimi carichi
    const lsSnap = await getDocs(collection(db, 'users', uid, 'last_sessions'));
    const lastData = {};
    lsSnap.forEach(d => {
      const session = d.data();
      if (!session.exercises) return;
      for (const ex of session.exercises) {
        if (!ex.sets || ex.sets.length === 0) continue;
        const lastSet = ex.sets.filter(s => s.done !== false).pop();
        if (lastSet && lastSet.weight > 0) {
          if (!lastData[ex.name] || session.completed_date > (lastData[ex.name].date || '')) {
            lastData[ex.name] = {
              weight: lastSet.weight,
              reps: lastSet.reps,
              rpe: lastSet.rpe || null,
              date: session.completed_date || ''
            };
          }
        }
      }
    });

    // Settimana corrente (solo se l'utente ha una phase_config propria)
    const userPhase = getUserPhaseConfig({ program: activeP, settings: appSettings });
    const pad = n => String(n).padStart(2, '0');
    const todayStr = `${today.getFullYear()}-${pad(today.getMonth()+1)}-${pad(today.getDate())}`;
    const weekNum = userPhase ? getCurrentPhaseWeek(todayStr, userPhase) : 0;

    // Niente incrementi solo se palestra fuori casa o fase utente con no_progression
    const isNoProgression = activeP.palestra_default === 'fuori' || !!userPhase?.no_progression;
    const noIncrements = isNoProgression || (userPhase && (weekNum <= 2 || weekNum === 7));

    const exRows = nextSession.exercises.map(ex => {
      const isBlock = Array.isArray(ex.componenti) && ex.componenti.length > 0;
      const last = lastData[ex.name];
      let decision = isBlock
        ? (ex.componenti.join(' · '))
        : (isNoProgression
          ? `palestra fuori: scegli carico per ${ex.reps} rip @ RPE ${ex.rpe_target || 8}`
          : 'nessun dato precedente');

      if (!isBlock && last && !isNoProgression) {
        const repsStr = String(ex.reps || '8');
        const repsRange = repsStr.includes('-')
          ? repsStr.split('-').map(r => parseInt(r.trim()))
          : [parseInt(repsStr), parseInt(repsStr)];
        const [minR, maxR] = repsRange;

        if (noIncrements) {
          decision = 'nessun incremento (settimana di adattamento/scarico)';
        } else if (last.reps >= maxR) {
          decision = `+incremento, riparti da ${minR}`;
        } else if (last.reps >= minR) {
          decision = `stesso carico, cerca ${maxR}`;
        } else {
          decision = '−5%, segnala al check';
        }
      }

      const ordLabel = ex.ordine ? `${ex.ordine} · ` : '';
      const pairTag = ex.abbinato_con ? ` <span style="color:var(--accent);font-size:10px">⇄ ${ex.abbinato_con}</span>` : '';

      return `
        <div style="padding:8px 0;border-top:1px solid var(--border)">
          <div class="w-row">
            <span style="font-size:12px;color:var(--t1);font-weight:600">${ordLabel}${ex.name}${pairTag}</span>
            <span class="w-val">${isBlock ? `${ex.durata_min || 4} min` : (last ? `${last.weight}kg × ${last.reps}` : `${ex.sets}×${ex.reps}`)}</span>
          </div>
          <div style="font-size:11px;color:var(--t3);margin-top:2px">${decision}</div>
        </div>`;
    }).join('');

    // Evita duplicazione della card PROSSIMA SEDUTA su refresh ripetuti
    box.querySelectorAll('[data-next-session-card]').forEach(n => n.remove());
    box.insertAdjacentHTML('beforeend', `
      <div class="w-card" data-next-session-card="1">
        <div class="w-section">PROSSIMA SEDUTA</div>
        <div class="w-row" style="margin-bottom:8px">
          <span class="w-label">${DAYS_IT[nextDay]} · ${nextSession.name || 'Allenamento'}</span>
        </div>
        ${exRows}
      </div>`);
  } catch (e) {
    console.warn('buildNextSession error:', e);
  }
}


(async function() {
  await requireAuth();
  await loadPrograms();
  await buildProgWidgets();
  await buildNextSession();
})();
