import { requireAuth, loadSmart } from './app.js';
import {
  db, getUserId, collection, doc, getDocs, addDoc, setDoc, deleteDoc,
  query, where
} from './firebase-config.js';
import { showToast, showModal } from './app.js';
import { AutoComplete, saveToLibrary } from './autocomplete.js';
import { calcMacrosFromText } from './gemini.js';
import { PHASE_CONFIG } from './phase-config.js';
import { statusDot, getStatus, COLORS } from './widgets.js';


let diets     = [];
let editingId = null;
let formData  = { name:'', day_on: buildEmptyDay(), day_off: buildEmptyDay() };
window.formData = formData;

function buildEmptyDay() {
  return { kcal:0, protein:0, carbs:0, fats:0, meals:[] };
}

// ── Load & render ──────────────────────────────────────────
async function loadDiets() {
  const el = document.getElementById('diet-list');
  if (!el) return;

  const userId = getUserId();
  if (!userId) {
    console.warn("User ID is not defined yet.");
    return;
  }

  const coll = collection(db, 'users', userId, 'diet_plans');

  const processAndRender = (snap) => {
    diets = snap.docs.map(d => {
      const data = d.data();
      let updated = false;
      ['day_on', 'day_off'].forEach(dk => {
        if (!data[dk]) return;
        const meals = data[dk].meals || [];
        const sum = meals.reduce((a, m) => ({
          kcal: a.kcal + (Number(m.kcal)||0), protein: a.protein + (Number(m.protein)||0),
          carbs: a.carbs + (Number(m.carbs)||0), fats: a.fats + (Number(m.fats)||0)
        }), { kcal:0, protein:0, carbs:0, fats:0 });
        if (data[dk].kcal !== sum.kcal || data[dk].protein !== sum.protein || data[dk].carbs !== sum.carbs || data[dk].fats !== sum.fats) {
          data[dk].kcal = sum.kcal; data[dk].protein = sum.protein;
          data[dk].carbs = sum.carbs; data[dk].fats = sum.fats;
          updated = true;
        }
      });
      if (updated) {
        setDoc(doc(db, 'users', getUserId(), 'diet_plans', d.id), data).catch(e => console.warn('setDoc diet totals error:', e));
      }
      return { id: d.id, ...data };
    });
    diets.sort((a, b) => (b.active?1:0) - (a.active?1:0));
    renderList();
    buildDietWidgets();
  };

  el.innerHTML = '<div class="spin"></div>';

  try {
    await loadSmart([coll], async (snaps) => {
      const [snap] = snaps;
      await processAndRender(snap);
    });
  } catch (e) {
    console.error('loadDiets error:', e);
    el.innerHTML = `<div class="empty"><span class="ei">⚠️</span><p>Errore caricamento piani.<br><button class="btn btn-ghost btn-sm" onclick="window.loadDiets()">↺ Riprova</button></p></div>`;
  }
}
window.loadDiets = loadDiets;

function renderList() {
  const el = document.getElementById('diet-list');
  if (!diets.length) {
    el.innerHTML = '<div class="empty"><span class="ei">🥗</span><p>Nessun piano dieta.<br>Crea il tuo primo piano!</p></div>';
    return;
  }
  el.innerHTML = diets.map(d => `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:flex-start">
        <div style="flex:1">
          <div style="font-size:17px;font-weight:800">${d.name}</div>
          <div style="font-size:12px;color:var(--t2);margin-top:3px">
            💪 ON: ${d.day_on?.kcal||0} kcal · 😴 OFF: ${d.day_off?.kcal||0} kcal
          </div>
        </div>
        <div style="display:flex;gap:8px;align-items:center">
          ${d.active ? '<span class="badge badge-g">✓ Attivo</span>' : ''}
          <button class="btn-del" onclick="deleteDiet('${d.id}')">🗑️</button>
        </div>
      </div>
      <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">
        ${!d.active ? `<button class="btn btn-ghost btn-sm" onclick="activateDiet('${d.id}')">⚡ Attiva</button>` : ''}
        <button class="btn btn-flat btn-sm" onclick="openEdit('${d.id}')">✏️ Modifica</button>
        <button class="btn btn-flat btn-sm" onclick="toggleDietDetail('${d.id}')">📋 Pasti</button>
        <button class="btn btn-flat btn-sm" onclick="cloneDiet('${d.id}')">📋 Clona</button>
      </div>
      <div id="ddet-${d.id}" style="display:none;margin-top:12px;padding-top:12px;border-top:1px solid var(--border)">
        ${renderDietPreview(d)}
      </div>
    </div>`).join('');
}

function renderDietPreview(d) {
  const renderMeals = (meals, dayKey) => (meals||[]).map((m, mi) => {
    const detId = `dm-${d.id}-${dayKey}-${mi}`;
    const hasDetails = m.items || m.variants?.length || m.kcal > 0 || m.protein > 0 || m.carbs > 0 || m.fats > 0;
    return `
      <div style="border-bottom:1px solid var(--border)">
        <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;font-size:13px${hasDetails ? ';cursor:pointer' : ''}"
          ${hasDetails ? `onclick="toggleDietMealDetail('${detId}')"` : ''}>
          <span style="flex:1">${m.label||m.type} ${m.time ? `<span style="color:var(--t3)">${m.time}</span>` : ''}</span>
          <div style="display:flex;align-items:center;gap:6px">
            <span style="color:var(--green);font-weight:700">${m.kcal} kcal</span>
            ${hasDetails ? `<span id="chev-${detId}" style="color:var(--t3);font-size:11px;transition:transform 0.2s;display:inline-block">▼</span>` : ''}
          </div>
        </div>
        ${hasDetails ? `<div id="${detId}" style="display:none;padding:0 0 12px;font-size:12px;color:var(--t2)">
          ${m.items ? `<div style="margin-bottom:8px;line-height:1.6;color:var(--t2)">${m.items}</div>` : ''}
          ${(m.protein || m.carbs || m.fats) ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">
            <span style="background:rgba(255,255,255,0.06);padding:4px 10px;border-radius:8px">P: <b style="color:var(--t1)">${m.protein||0}g</b></span>
            <span style="background:rgba(255,255,255,0.06);padding:4px 10px;border-radius:8px">C: <b style="color:var(--t1)">${m.carbs||0}g</b></span>
            <span style="background:rgba(255,255,255,0.06);padding:4px 10px;border-radius:8px">G: <b style="color:var(--t1)">${m.fats||0}g</b></span>
          </div>` : ''}
          ${Array.isArray(m.variants) && m.variants.length ? `<div style="font-size:11px;font-weight:800;color:var(--t3);letter-spacing:0.5px;margin-bottom:4px">VARIANTI</div>
            ${m.variants.map(v => {
              const vl = typeof v === 'string' ? v : v.label;
              const vd = typeof v === 'string' ? '' : v.detail;
              const vm = (typeof v === 'object' && v.kcal != null) ? ` <span style="color:var(--green);font-weight:600">(${v.kcal} kcal · P:${v.protein}g C:${v.carbs}g G:${v.fats}g)</span>` : '';
              return `<div style="padding:3px 0;font-size:12px">• <span style="color:var(--t1)">${vl}</span>${vd ? `<span style="color:var(--t3)"> — ${vd}</span>` : ''}${vm}</div>`;
            }).join('')}` : ''}
        </div>` : ''}
      </div>`;
  }).join('');

  return `
    <div style="font-size:12px;font-weight:800;color:var(--accent);margin-bottom:6px">💪 Giorno ON</div>
    ${renderMeals(d.day_on?.meals, 'on')}
    <div style="font-size:12px;font-weight:800;color:var(--blue);margin:12px 0 6px">😴 Giorno OFF</div>
    ${renderMeals(d.day_off?.meals, 'off')}`;
}

window.toggleDietMealDetail = function(id) {
  const el = document.getElementById(id);
  const chev = document.getElementById('chev-' + id);
  if (!el) return;
  const open = el.style.display !== 'none';
  el.style.display = open ? 'none' : 'block';
  if (chev) chev.style.transform = open ? '' : 'rotate(180deg)';
};

window.toggleDietDetail = function(id) {
  const el = document.getElementById(`ddet-${id}`);
  if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none';
};

window.activateDiet = async function(id) {
  try {
    for (const d of diets.filter(d => d.active))
      await setDoc(doc(db,'users',getUserId(),'diet_plans',d.id), { active: false }, { merge: true });
    await setDoc(doc(db,'users',getUserId(),'diet_plans',id), { active: true }, { merge: true });
    showToast('✅ Piano attivato!');
    await loadDiets();
  } catch(e) { showToast('Errore', 'err'); }
};

window.deleteDiet = function(id) {
  showModal({
    title: 'Elimina piano', text: 'Vuoi eliminare questo piano alimentare?',
    confirmLabel: 'Elimina',
    onConfirm: async () => {
      await deleteDoc(doc(db,'users',getUserId(),'diet_plans',id));
      showToast('Piano eliminato');
      await loadDiets();
    }
  });
};

window.cloneDiet = async function(id) {
  const d = diets.find(x => x.id === id);
  if (!d) return;
  try {
    const clone = JSON.parse(JSON.stringify(d));
    delete clone.id;
    clone.name = `${clone.name} (copia)`;
    clone.active = false;
    await addDoc(collection(db, 'users', getUserId(), 'diet_plans'), clone);
    showToast('✅ Piano clonato!');
    await loadDiets();
  } catch(e) { showToast('Errore clonazione', 'err'); }
};

// ── Form ───────────────────────────────────────────────────
window.openNewDiet = function() {
  editingId = null;
  formData  = { name:'', day_on: buildEmptyDay(), day_off: buildEmptyDay() };
  window.formData = formData;
  renderDietForm(null);
};

window.openEdit = function(id) {
  const d = diets.find(x => x.id === id);
  if (!d) return;
  editingId = id;
  formData  = JSON.parse(JSON.stringify(d));
  window.formData = formData;
  renderDietForm(d);
  recalcTotals('day_on');
  recalcTotals('day_off');
};

function renderDietForm(diet) {
  document.getElementById('diet-list').style.display = 'none';
  document.querySelector('.ph').style.display = 'none';
  const fw = document.getElementById('diet-form');
  fw.style.display = 'block';
  fw.innerHTML = `
    <div class="ph" style="padding-top:8px">
      <button class="btn-icon" onclick="closeDietForm()">←</button>
      <h1>${diet ? 'Modifica' : 'Nuovo Piano'}</h1>
    </div>
    <div class="card">
      <div class="fg"><label class="fl">Nome piano</label>
        <input class="fi" id="df-name" placeholder="Bulk Primavera 2025…" value="${formData.name||''}"></div>
    </div>
    ${renderDayForm('day_on', '💪 Giorno ON', formData.day_on)}
    ${renderDayForm('day_off', '😴 Giorno OFF', formData.day_off)}
    <div class="grid2" style="margin-top:8px;margin-bottom:30px">
      <button class="btn btn-flat" onclick="closeDietForm()">Annulla</button>
      <button class="btn btn-v" onclick="saveDiet()">💾 Salva</button>
    </div>`;
}

function renderDayForm(dk, title, day) {
  return `
    <div class="card">
      <span class="clabel">${title}</span>
      <div class="grid3" style="margin-bottom:16px">
        <div class="fg" style="margin:0"><label class="fl">Kcal</label>
          <input type="number" class="fi" id="${dk}-kcal-input" value="${day.kcal||0}" readonly style="background:transparent;border-color:transparent;color:var(--t1);font-weight:bold;padding:0"></div>
        <div class="fg" style="margin:0"><label class="fl">Pro (g)</label>
          <input type="number" class="fi" id="${dk}-pro-input" value="${day.protein||0}" readonly style="background:transparent;border-color:transparent;color:var(--t1);font-weight:bold;padding:0"></div>
        <div class="fg" style="margin:0"><label class="fl">Carb (g)</label>
          <input type="number" class="fi" id="${dk}-carb-input" value="${day.carbs||0}" readonly style="background:transparent;border-color:transparent;color:var(--t1);font-weight:bold;padding:0"></div>
      </div>
      <div id="meal-list-${dk}">
        ${(day.meals||[]).map((m,mi) => renderMealForm(dk,mi,m)).join('')}
      </div>
      <button class="btn btn-ghost btn-sm" onclick="addMeal('${dk}')" style="margin-top:8px">＋ Aggiungi Pasto</button>
      <div id="totals-${dk}" style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border);font-size:13px;color:var(--t2)"></div>
    </div>`;
}

function renderMealForm(dk, mi, m) {
  const varsText = (Array.isArray(m.variants) ? m.variants : []).map(v =>
    typeof v === 'object' ? `${v.label}: ${v.detail}` : v
  ).join('\n');
  return `
    <div class="ex-card" id="mform-${dk}-${mi}">
      <div class="ex-head">
        <select class="fi" style="flex:1;padding:8px;font-size:13px"
          onchange="formData.${dk}.meals[${mi}].type=this.value">
          ${['colazione','pre_workout','post_workout','spuntino','pranzo','merenda','cena'].map(t =>
            `<option value="${t}" ${m.type===t?'selected':''}>${t}</option>`).join('')}
        </select>
        <button class="btn-del" onclick="removeMeal('${dk}',${mi})">🗑️</button>
      </div>
      <div class="grid2" style="margin-top:8px">
        <div class="fg" style="margin:0"><label class="fl">Label</label>
          <input class="fi" value="${m.label||''}" placeholder="Es. Pranzo" style="padding:8px"
            oninput="formData.${dk}.meals[${mi}].label=this.value"></div>
        <div class="fg" style="margin:0"><label class="fl">Orario</label>
          <input type="time" class="fi" value="${m.time||''}" style="padding:8px"
            oninput="formData.${dk}.meals[${mi}].time=this.value"></div>
      </div>
      <div class="fg" style="margin-top:8px"><label class="fl">Ingredienti</label>
        <textarea class="fi" rows="2" style="font-size:13px"
          oninput="formData.${dk}.meals[${mi}].items=this.value">${m.items||''}</textarea></div>
      <div class="grid3" style="margin-top:8px">
        <div class="fg" style="margin:0"><label class="fl">Kcal</label>
          <input type="number" class="fi" value="${m.kcal||''}" id="mkcal-${dk}-${mi}" style="padding:8px;text-align:center"
            oninput="formData.${dk}.meals[${mi}].kcal=+this.value;recalcTotals('${dk}')"></div>
        <div class="fg" style="margin:0"><label class="fl">Pro (g)</label>
          <input type="number" class="fi" value="${m.protein||''}" id="mpro-${dk}-${mi}" style="padding:8px;text-align:center"
            oninput="formData.${dk}.meals[${mi}].protein=+this.value"></div>
        <div class="fg" style="margin:0"><label class="fl">Carb (g)</label>
          <input type="number" class="fi" value="${m.carbs||''}" id="mcarb-${dk}-${mi}" style="padding:8px;text-align:center"
            oninput="formData.${dk}.meals[${mi}].carbs=+this.value"></div>
      </div>
      <div class="grid2" style="margin-top:8px">
        <div class="fg" style="margin:0"><label class="fl">Grassi (g)</label>
          <input type="number" class="fi" value="${m.fats||''}" id="mfat-${dk}-${mi}" style="padding:8px;text-align:center"
            oninput="formData.${dk}.meals[${mi}].fats=+this.value;recalcTotals('${dk}')"></div>
        <div class="fg" style="margin:0"><label class="fl">Saturi (g)</label>
          <input type="number" class="fi" value="${m.saturatedFat ?? ''}" id="msatfat-${dk}-${mi}" placeholder="opz" style="padding:8px;text-align:center"
            oninput="formData.${dk}.meals[${mi}].saturatedFat=this.value!==''?+this.value:null;recalcTotals('${dk}')"></div>
      </div>
      <button class="btn btn-ghost btn-sm" onclick="aiCalcMeal('${dk}',${mi})" style="margin-top:6px">✨ Calcola da testo con AI</button>
      <div class="fg" style="margin-top:10px"><label class="fl">Varianti (una per riga: Label: Dettaglio)</label>
        <textarea class="fi" rows="3" style="font-size:12px"
          oninput="parseVariants('${dk}',${mi},this.value)">${varsText}</textarea></div>
    </div>`;
}

window.addMeal = function(dk) {
  formData[dk].meals.push({ type:'pranzo', label:'', time:'', items:'', kcal:0, protein:0, carbs:0, fats:0, saturatedFat:null, variants:null });
  reRenderMeals(dk);
};

window.removeMeal = function(dk, mi) {
  formData[dk].meals.splice(mi, 1);
  reRenderMeals(dk);
};

function reRenderMeals(dk) {
  const el = document.getElementById(`meal-list-${dk}`);
  if (el) el.innerHTML = (formData[dk].meals||[]).map((m,mi) => renderMealForm(dk,mi,m)).join('');
  recalcTotals(dk);
}

window.aiCalcMeal = async function(dk, mi) {
  const m = formData[dk].meals[mi];
  if (!m.items?.trim()) { showToast('Scrivi prima gli ingredienti', 'err'); return; }
  showToast('⏳ Calcolo AI...', 'info');
  const r = await calcMacrosFromText(m.items);
  if (!r.success) { showToast('Errore AI: ' + r.error, 'err'); return; }
  formData[dk].meals[mi].kcal    = r.kcal;
  formData[dk].meals[mi].protein = r.protein;
  formData[dk].meals[mi].carbs   = r.carbs;
  formData[dk].meals[mi].fats    = r.fats;
  if (r.saturatedFat != null) {
    formData[dk].meals[mi].saturatedFat = r.saturatedFat;
  }
  const setVal = (id, val) => { const e = document.getElementById(id); if (e) e.value = val; };
  setVal(`mkcal-${dk}-${mi}`, r.kcal);
  setVal(`mpro-${dk}-${mi}`,  r.protein);
  setVal(`mcarb-${dk}-${mi}`, r.carbs);
  setVal(`mfat-${dk}-${mi}`,  r.fats);
  if (r.saturatedFat != null) {
    setVal(`msatfat-${dk}-${mi}`, r.saturatedFat);
  }
  recalcTotals(dk);
  showToast('✅ Macro calcolati!');
};

window.parseVariants = function(dk, mi, text) {
  formData[dk].meals[mi].variants = text.split('\n').map(line => {
    const colon = line.indexOf(':');
    if (colon > 0) return { label: line.slice(0, colon).trim(), detail: line.slice(colon+1).trim() };
    return line.trim() || null;
  }).filter(Boolean);
};

window.recalcTotals = function(dk) {
  const meals = formData[dk].meals || [];
  let satFatSum = 0, satFatKnown = 0;
  const sum = meals.reduce((a, m) => {
    if (m.saturatedFat != null) {
      satFatSum += Number(m.saturatedFat) || 0;
      satFatKnown++;
    }
    return {
      kcal:    a.kcal    + (m.kcal||0),
      protein: a.protein + (m.protein||0),
      carbs:   a.carbs   + (m.carbs||0),
      fats:    a.fats    + (m.fats||0)
    };
  }, { kcal:0, protein:0, carbs:0, fats:0 });

  formData[dk].kcal = Math.round(sum.kcal);
  formData[dk].protein = parseFloat(sum.protein.toFixed(1));
  formData[dk].carbs = parseFloat(sum.carbs.toFixed(1));
  formData[dk].fats = parseFloat(sum.fats.toFixed(1));
  formData[dk].saturatedFat = satFatKnown > 0 ? parseFloat(satFatSum.toFixed(1)) : null;

  const kIn = document.getElementById(`${dk}-kcal-input`);
  const pIn = document.getElementById(`${dk}-pro-input`);
  const cIn = document.getElementById(`${dk}-carb-input`);
  if (kIn) kIn.value = sum.kcal;
  if (pIn) pIn.value = sum.protein;
  if (cIn) cIn.value = sum.carbs;

  const el = document.getElementById(`totals-${dk}`);
  if (el) {
    const sfStr = formData[dk].saturatedFat != null ? ` · Saturi: ${formData[dk].saturatedFat}g` : '';
    el.innerHTML = `Totale pasti: ${sum.kcal} kcal · P:${sum.protein}g C:${sum.carbs}g F:${sum.fats}g${sfStr}`;
  }
};

window.closeDietForm = function() {
  document.getElementById('diet-form').style.display = 'none';
  document.getElementById('diet-list').style.display = 'block';
  document.querySelector('.ph').style.display = 'flex';
};

window.saveDiet = async function() {
  const nameVal = document.getElementById('df-name')?.value?.trim();
  if (!nameVal) { showToast('Inserisci il nome', 'err'); return; }
  try {
    const sanitizeMeals = meals => (meals || []).map(m => ({
      type:         m.type    || 'pranzo',
      label:        m.label   || '',
      time:         m.time    || '',
      items:        m.items   || '',
      kcal:         Number(m.kcal)    || 0,
      protein:      Number(m.protein) || 0,
      carbs:        Number(m.carbs)   || 0,
      fats:         Number(m.fats)    || 0,
      saturatedFat: m.saturatedFat != null ? Number(m.saturatedFat) : null,
      variants:     m.variants || null
    }));
    
    const sumMeals = (meals) => {
      const s = sanitizeMeals(meals);
      let satFatSum = 0, satFatKnown = 0;
      const raw = s.reduce((a, m) => {
        if (m.saturatedFat != null) {
          satFatSum += Number(m.saturatedFat) || 0;
          satFatKnown++;
        }
        return {
          kcal: a.kcal + m.kcal,
          protein: a.protein + m.protein,
          carbs: a.carbs + m.carbs,
          fats: a.fats + m.fats
        };
      }, { kcal: 0, protein: 0, carbs: 0, fats: 0 });
      return {
        kcal: Math.round(raw.kcal),
        protein: parseFloat(raw.protein.toFixed(1)),
        carbs: parseFloat(raw.carbs.toFixed(1)),
        fats: parseFloat(raw.fats.toFixed(1)),
        saturatedFat: satFatKnown > 0 ? parseFloat(satFatSum.toFixed(1)) : null
      };
    };

    const dayOnTotals = sumMeals(formData.day_on?.meals);
    const dayOffTotals = sumMeals(formData.day_off?.meals);

    const existingDiet = editingId ? diets.find(d => d.id === editingId) : null;
    const preservedMeta = {};
    if (existingDiet) {
      for (const k of [
        'fase', 'meta', 'valori_riferimento_per_100g', 'target_giornalieri',
        'regola_grassi', 'nota_miele', 'calendario', 'pasti_liberi',
        'giorno_pasto_libero', 'metodo_del_piatto', 'kit_contenimento',
        'quanto_vale', 'viaggio', 'giorno_donazione', 'alcol', 'integratori',
        'lista_spesa_fuori_casa_settimanale', 'lista_spesa_settimanale',
        'pasti_fuori_casa', 'protocollo_weekend_alcol', 'export_per_check'
      ]) {
        if (existingDiet[k] !== undefined) preservedMeta[k] = existingDiet[k];
      }
    }

    const dataToSave = {
      ...preservedMeta,
      name:       nameVal,
      active:     editingId ? (existingDiet?.active || false) : false,
      updated_at: new Date().toISOString(),
      day_on: {
        kcal:         dayOnTotals.kcal,
        protein:      dayOnTotals.protein,
        carbs:        dayOnTotals.carbs,
        fats:         dayOnTotals.fats,
        saturatedFat: dayOnTotals.saturatedFat,
        meals:        sanitizeMeals(formData.day_on?.meals)
      },
      day_off: {
        kcal:         dayOffTotals.kcal,
        protein:      dayOffTotals.protein,
        carbs:        dayOffTotals.carbs,
        fats:         dayOffTotals.fats,
        saturatedFat: dayOffTotals.saturatedFat,
        meals:        sanitizeMeals(formData.day_off?.meals)
      }
    };
    console.log('Salvataggio dieta:', JSON.stringify(dataToSave).slice(0, 500));
    if (editingId) {
      await setDoc(doc(db,'users',getUserId(),'diet_plans',editingId), dataToSave);
    } else {
      await addDoc(collection(db,'users',getUserId(),'diet_plans'), dataToSave);
    }
    showToast('✅ Piano salvato!');
    closeDietForm();
    await loadDiets();
  } catch(e) {
    console.error('ERRORE salvataggio dieta:', e);
    console.error('Stack:', e.stack);
    showToast('❌ Errore: ' + e.message, 'err');
  }
};

// ── Widget giornata dieta — macro residui ─────────────────
function buildDietWidgets() {
  const box = document.getElementById('diet-widgets');
  if (!box) return;

  const diet = diets.find(d => d.active);
  if (!diet) {
    box.innerHTML = `<div class="w-card"><div class="w-section">GIORNATA</div><div class="w-empty">Nessun piano dieta attivo</div></div>`;
    return;
  }

  // Tipo giorno: impostato da daily_state.js sul body
  const dayType = document.body.dataset.dayType || 'off';
  const dayKey = dayType === 'on' ? 'day_on' : 'day_off';
  const target = diet[dayKey] || diet.day_off || {};

  // Consumo dal DOM (popolato da daily_state.js)
  const rd = id => parseInt(document.getElementById(id)?.textContent) || 0;
  const satText = document.getElementById('recap-sat-fat')?.textContent || '—';
  const hasSatData = satText !== '—';
  const con = {
    kcal: rd('recap-kcal'),
    protein: rd('recap-pro'),
    carbs: rd('recap-carb'),
    fats: rd('recap-fat'),
    saturatedFat: hasSatData ? parseInt(satText) || 0 : null
  };

  // Target rigorosamente dal piano dieta attivo dell'utente (nessun valore di altri utenti)
  const tK = target.kcal || 0;
  const tP = target.protein || 0;
  const tC = target.carbs || 0;
  const tF = target.fats || 0;
  const tSF = target.saturatedFat || PHASE_CONFIG.saturatedFatMax || 20;

  // Banda proteine dinamica basata sul piano attivo dell'utente
  const explicitMinP = diet.target_giornalieri?.proteine_minimo_ogni_giorno_g;
  const protBandMin = explicitMinP != null ? Number(explicitMinP) : Math.round(tP * 0.9);
  const protBandMax = explicitMinP != null ? Math.max(tP + 8, protBandMin) : Math.round(tP * 1.1);

  // Percentuali e residui
  const pK = tK > 0 ? con.kcal / tK : 0;
  const pP = tP > 0 ? con.protein / tP : 0;
  const pC = tC > 0 ? con.carbs / tC : 0;
  const pF = tF > 0 ? con.fats / tF : 0;
  const pSF = tSF > 0 && hasSatData ? con.saturatedFat / tSF : 0;

  const rK = Math.max(0, tK - con.kcal);
  const rP = Math.max(0, Math.round(tP - con.protein));
  const rC = Math.max(0, Math.round(tC - con.carbs));
  const rF = Math.max(0, Math.round(tF - con.fats));
  const rSF = Math.max(0, Math.round(tSF - (con.saturatedFat || 0)));

  // Colore barra: ok/warn/alert
  const bCol = (p, isProt) => {
    if (isProt) {
      if (con.protein >= protBandMin && con.protein <= protBandMax) return COLORS.ok;
      if (p > 1.1) return COLORS.alert;
      return COLORS.t1;
    }
    if (p > 1.1) return COLORS.alert;
    if (p > 0.95) return COLORS.warn;
    return COLORS.t1;
  };

  const bar = (label, pct, residual, unit, color, h = 8) => `
    <div class="w-macro-bar">
      <div class="w-macro-label" ${h > 8 ? 'style="color:var(--t1);font-weight:700"' : ''}>${label}</div>
      <div class="w-macro-track" style="height:${h}px">
        <div class="w-macro-fill" style="width:${Math.min(100, pct * 100).toFixed(0)}%;background:${color};height:100%"></div>
      </div>
      <div class="w-macro-vals" ${h > 8 ? 'style="color:var(--t1);font-weight:600"' : ''}>${residual}${unit} rim</div>
    </div>`;

  const dayLabel = dayType === 'on' ? 'GIORNO ON' : 'GIORNO OFF';
  const otherLabel = dayType === 'on' ? 'OFF' : 'ON';

  // Stato proteine rispetto alla banda dell'utente
  const protState = getStatus(con.protein, protBandMin, { tolerance: Math.max(10, protBandMax - protBandMin) });

  // Guida contestuale Fase 4 (se il piano attivo ha schemi speciali / kit contenimento / viaggio / donazione)
  let guideHtml = '';
  if (diet.kit_contenimento || diet.giorno_pasto_libero || diet.viaggio || diet.giorno_donazione) {
    const sections = [];
    if (diet.regola_grassi?.regole?.length) {
      sections.push(`<details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px;font-weight:700;color:var(--t1)">🥜 ${diet.regola_grassi.titolo || 'Burro d\'arachidi e mandorle'}</summary><div style="margin-top:6px;font-size:11px;color:var(--t2);line-height:1.5">${diet.regola_grassi.regole.map(r => `• ${r}`).join('<br>')}</div></details>`);
    }
    if (diet.giorno_pasto_libero) {
      const pl = diet.giorno_pasto_libero.pranzo_libero;
      const cl = diet.giorno_pasto_libero.cena_libera;
      const fmtSchema = (title, s) => {
        if (!s) return '';
        const rows = (s.pasti || []).map(p => {
          if (p.tipo) return `• <b>${p.pasto}</b>: ${p.tipo}`;
          if (p.se_seduta) return `• <b>${p.pasto}</b>: ON ${p.se_seduta} · OFF Yogurt greco 250g + Whey 20g + Frutti bosco 100g (${p.se_riposo?.kcal || 274} kcal, P ${p.se_riposo?.P || 43}g)`;
          if (p.opzioni) return `• <b>${p.pasto}</b>: ${p.opzioni.map(o => `(${o.id}) ${o.alimenti.map(a => `${a.nome} ${a.g ?? a.fette ?? a.n ?? ''}${a.g ? 'g' : a.fette ? ' fette' : ''}`).join(' + ')} [${o.kcal} kcal, P ${o.P}g${o.nota ? ', ' + o.nota : ''}]`).join(' · ')}`;
          if (p.alimenti) return `• <b>${p.pasto}</b>: ${p.alimenti.map(a => `${a.nome} ${a.g || ''}g`).join(' + ')} (${p.kcal} kcal, P ${p.P}g)`;
          return '';
        }).join('<br>');
        return `<div style="margin-bottom:8px"><div style="font-weight:700;color:var(--orange);margin-bottom:3px">${title} (${(s.date||[]).join(', ')})</div>${rows}<div style="color:var(--t3);margin-top:2px">Resto giornata: ${s.resto_giornata_kcal || ''}</div></div>`;
      };
      sections.push(`<details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px;font-weight:700;color:var(--t1)">🍽️ Giorni Pasto Libero (Pranzo / Cena)</summary><div style="margin-top:6px;font-size:11px;color:var(--t2);line-height:1.5">${fmtSchema('Pranzo libero', pl)}${fmtSchema('Cena libera', cl)}${diet.pasti_liberi?.regole ? '<div style="margin-top:6px;border-top:1px solid var(--border);padding-top:6px"><b>Regole:</b><br>' + diet.pasti_liberi.regole.map(r => `• ${r}`).join('<br>') + '</div>' : ''}</div></details>`);
    }
    if (diet.viaggio?.regole?.length) {
      sections.push(`<details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px;font-weight:700;color:var(--t1)">🚗 Giorni Viaggio (${(diet.viaggio.date||[]).join(', ')})</summary><div style="margin-top:6px;font-size:11px;color:var(--t2);line-height:1.5">${diet.viaggio.regole.map(r => `• ${r}`).join('<br>')}</div></details>`);
    }
    if (diet.giorno_donazione?.regole?.length) {
      sections.push(`<details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px;font-weight:700;color:var(--red)">🩸 Donazione Sangue (${diet.giorno_donazione.data || '21/12'})</summary><div style="margin-top:6px;font-size:11px;color:var(--t2);line-height:1.5">${diet.giorno_donazione.regole.map(r => `• ${r}`).join('<br>')}</div></details>`);
    }
    if (diet.metodo_del_piatto?.piatto?.length) {
      sections.push(`<details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px;font-weight:700;color:var(--t1)">🍽️ Metodo del Piatto (quando cucinano altri)</summary><div style="margin-top:6px;font-size:11px;color:var(--t2);line-height:1.5">${diet.metodo_del_piatto.piatto.map(r => `• ${r}`).join('<br>')}${diet.metodo_del_piatto.fissi_anche_fuori_casa ? `<div style="margin-top:4px;color:var(--accent)">${diet.metodo_del_piatto.fissi_anche_fuori_casa}</div>` : ''}</div></details>`);
    }
    if (diet.kit_contenimento?.leve?.length) {
      sections.push(`<details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px;font-weight:700;color:var(--t1)">🛡️ Kit Contenimento & Quanto Vale</summary><div style="margin-top:6px;font-size:11px;color:var(--t2);line-height:1.5">${diet.kit_contenimento.leve.map(l => `${l.ordine}. <b>${l.leva}</b> <span style="color:var(--t3)">(${l.vale_kcal})</span>`).join('<br>')}${diet.kit_contenimento.mai?.length ? `<div style="margin-top:6px;color:var(--red)"><b>MAI:</b> ${diet.kit_contenimento.mai.join(' · ')}</div>` : ''}${diet.quanto_vale?.length ? `<div style="margin-top:6px;border-top:1px solid var(--border);padding-top:6px"><b>Quanto vale:</b><br>${diet.quanto_vale.map(q => `• ${q.voce}: <b>${q.kcal} kcal</b>`).join('<br>')}</div>` : ''}</div></details>`);
    }
    if (diet.integratori?.length) {
      sections.push(`<details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px;font-weight:700;color:var(--t1)">💊 Integratori (${diet.integratori.length})</summary><div style="margin-top:6px;font-size:11px;color:var(--t2);line-height:1.5">${diet.integratori.map(i => `• <b>${i.nome}</b>: ${i.dose}${i.quando ? ` (${i.quando})` : ''}${i.note ? ` — ${i.note}` : ''}`).join('<br>')}</div></details>`);
    }
    if (diet.lista_spesa_fuori_casa_settimanale?.length) {
      sections.push(`<details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px;font-weight:700;color:var(--t1)">🛒 Lista Spesa Fuori Casa (settimanale)</summary><div style="margin-top:6px;font-size:11px;color:var(--t2);line-height:1.5">${diet.lista_spesa_fuori_casa_settimanale.map(s => `• ${s.alimento}: <b>${s.quantita}</b>`).join('<br>')}</div></details>`);
    }
    if (sections.length) {
      guideHtml = `
        <div class="w-card" style="margin-top:12px">
          <div class="w-section">📖 GUIDA ${String(diet.fase || 'FASE 4').toUpperCase()}</div>
          ${sections.join('')}
        </div>`;
    }
  }

  box.innerHTML = `
    <div class="w-card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;gap:8px">
        <div style="display:flex;align-items:center;gap:8px">
          <div class="w-section" style="margin:0">${dayLabel}</div>
          <button class="btn btn-ghost btn-xs" style="font-size:10px;padding:3px 8px" onclick="window.toggleDayTypeFromDiet && window.toggleDayTypeFromDiet()">⇄ Passa a ${otherLabel}</button>
        </div>
        <div class="w-unit">${tK} kcal target</div>
      </div>
      ${bar('kcal', pK, rK, '', bCol(pK))}
      ${bar('P', pP, rP, 'g', bCol(pP, true), 12)}
      ${bar('C', pC, rC, 'g', bCol(pC), 6)}
      ${bar('G', pF, rF, 'g', bCol(pF), 6)}
      ${hasSatData ? bar('Sat', pSF, rSF, 'g (max ' + tSF + 'g)', pSF > 1.0 ? COLORS.alert : 'rgba(255,165,0,0.8)', 6) : ''}
      <div class="w-status">
        ${statusDot(protState)}
        <span>proteine: ${con.protein}g / ${tP}g · fascia ${protBandMin}–${protBandMax}g</span>
      </div>
    </div>
    ${guideHtml}`;
}

// Re-render live quando cambia ON/OFF o vengono spuntati/modificati pasti
window.addEventListener('kova:dayTypeChanged', () => buildDietWidgets());
window.addEventListener('kova:nutritionUpdated', () => buildDietWidgets());


(async function() {
  await requireAuth();
  await loadDiets();
  // Aggiorna i widget anche dopo che daily_state.js popola il recap giornaliero nel DOM
  setTimeout(() => buildDietWidgets(), 900);
  setTimeout(() => buildDietWidgets(), 2200);
})();
