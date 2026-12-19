// Configurazione di fase neutra (multi-utente) + helper di risoluzione per utente.
// I dati personali di fase (es. Fase 4 Transizione di Enrico) vivono SOLO su Firestore
// dentro users/{email}/settings/app.phase_config e users/{email}/programs/{id}.phase_config.
// Gli altri utenti NON ricevono mai parametri di un altro atleta.

export const PHASE_CONFIG = {
  name: 'Standard',
  version: null,
  mode: 'standard',
  no_weighin: false,
  no_progression: false,
  palestra_fuori: false,
  start_date: null,
  end_date: null,
  weeks: null,
  weeks_exact: null,

  rotation: [],
  max_session_minutes: 60,
  min_gap_same_type_hours: 48,

  blocks: [],
  baseline_week_start: null,
  baseline_week_end: null,
  reference_exercises: [],
  reference_values_17_12: null,

  weight: {},
  waist: {},
  tdee_kcal: null,
  kcal: {
    training: 0,
    rest: 0,
    weekly_avg: 0,
    tolerance: 100,
  },
  macro: {
    training: { protein: 0, carbs: 0, fats: 0, saturatedFat: 20 },
    rest: { protein: 0, carbs: 0, fats: 0, saturatedFat: 20 },
    avg: { protein: 0, carbs: 0, fats: 0, saturatedFat: 20 },
  },
  protein_band: null,
  saturatedFatMax: 20, // WHO recommendation: <10% total energy

  steps_daily: 10000,
  sleep: { warning: 5.5, critical: 5.0 },
  symptoms: { session_stop: 3, rest_critical: 5 },

  gate: {},
  early_exit: {
    force_critical_pct: -10,
    force_min_exercises: 2,
    sleep_critical_nights: 5,
    sleep_critical_hours: 5.0,
    adherence_critical_weeks: 2,
    adherence_critical_pct: 70,
  },
  rules: [],
  s5: {},
  drinks: { max_per_night: 4 },
  meals_out: {},
  increments: {
    macchine_piastre: 'una piastra',
    manubri: 2,
    cavi: 2.5,
    hack_pressa: 5,
    trazioni: { reps_first_until: 10, then_kg: 2.5 },
  },
};

// Preset specifico usato SOLO da seed-fase4.html per scrivere su Firestore di enricopanico@gmail.com
export const ENRICO_FASE4_PHASE_CONFIG = {
  name: 'Fase 4 - Transizione (feste)',
  version: '2026-12-17-r2',
  mode: 'transition',
  no_weighin: true,
  no_progression: true,
  palestra_fuori: true,
  start_date: '2026-12-17',
  end_date: '2027-01-03',
  weeks: 3,
  weeks_exact: 2.5,

  rotation: ['FB-A', 'FB-B'],
  max_session_minutes: 55,
  min_gap_same_type_hours: 48,

  blocks: [
    {
      weeks: [1, 2, 3],
      label: 'Transizione feste',
      rpe_fond: 8,
      rpe_iso: 9,
      intensification: false,
      note: 'Palestra fuori casa: nessuna progressione automatica. Prima seduta post-donazione (22-23/12) a RPE 7, recuperi +30s, nessun cardio.'
    }
  ],

  baseline_week_start: '2026-12-10',
  baseline_week_end: '2026-12-17',

  reference_exercises: [
    'Trazioni alla sbarra',
    'Hack squat',
    'Pressa 45 gradi',
    'Pulley basso barra lunga presa larga',
    'Lat machine barra presa neutra angolata',
    'Alzate laterali ai cavi',
    'Panca piana manubri',
    'Spider curl',
  ],

  reference_values_17_12: {
    'Trazioni alla sbarra': '+10 kg × 8',
    'Hack squat': '70 kg × 12',
    'Pressa 45 gradi': '190 kg × 12',
    'Pulley basso barra lunga presa larga': '54 kg × 12',
    'Lat machine barra presa neutra angolata': '66 kg × 12',
    'Alzate laterali ai cavi': '6 kg × 15',
    'Panca piana manubri': '32,5 kg × 10',
    'Spider curl': '14 kg × 14',
  },

  weight: {
    baseline_date: '2026-12-17',
    start_avg: 74.07,
    target_min: 74.6,
    target_max: 75.0,
    drop_min_per_week: 0,
    drop_max_per_week: 0,
    corridor_band: 0.5,
    no_weighin_from: '2026-12-18',
    no_weighin_to: '2027-01-03',
    resume_weighin_date: '2027-01-04',
    ignore_scale_until: '2027-01-10',
  },

  waist: {
    start: 82.5,
    target: 83.5,
  },

  tdee_kcal: 2460,
  kcal: {
    training: 2404,
    rest: 2186,
    weekly_avg: 2265,
    tolerance: 100,
  },
  macro: {
    training: { protein: 205, carbs: 273, fats: 56, saturatedFat: 20 },
    rest: { protein: 200, carbs: 195, fats: 70, saturatedFat: 20 },
    avg: { protein: 202, carbs: 223, fats: 65, saturatedFat: 20 },
  },
  protein_band: { min: 150, max: 213 },
  saturatedFatMax: 20,

  steps_daily: 10000,
  sleep: { warning: 5.5, critical: 5.0 },
  symptoms: { session_stop: 3, rest_critical: 5 },

  gate: {
    date: '2027-01-10',
    waist_target: 83.5,
    force_max_drop_pct: -5,
  },

  rules: [
    {
      id: 'proteine_minime',
      label: 'Proteine minime',
      condition: 'proteine < 150 g/giorno (anche nei giorni con pasto libero)',
      window_days: 1,
      consequence: 'aggiungere pre-load whey 30g o yogurt greco 200g',
      params: { min_protein_g: 150 },
    },
    {
      id: 'passi_minimi',
      label: 'Passi giornalieri',
      condition: 'passi < 10.000 (6.000 nei giorni di viaggio)',
      window_days: 1,
      consequence: 'camminata 30-45 min dopo pasto libero o al mattino',
      params: { steps_min: 10000, travel_steps_min: 6000 },
    },
    {
      id: 'nessuna_compensazione',
      label: 'Nessuna compensazione',
      condition: 'giorno dopo pasto libero',
      window_days: 1,
      consequence: 'giorno normale: mai digiuno, mai pasti saltati, mai doppio cardio',
      params: {},
    },
    {
      id: 'sintomi',
      label: 'Sintomi in seduta',
      condition: 'cervicale, coccige o coscia sinistra > 3/10',
      window_days: 1,
      consequence: 'stop esercizio, passare a variante sicura e annotare',
      params: { threshold: 3 },
    },
    {
      id: 'donazione',
      label: 'Donazione sangue 21/12',
      condition: '21/12/2026',
      window_days: 2,
      consequence: 'niente palestra/cardio/alcol il 21/12; prima seduta il 22 o 23/12 a RPE 7, recuperi +30s',
      params: { donation_date: '2026-12-21' },
    },
  ],
  drinks: { max_per_night: 4, expected_nights_per_month: 6 },
  meals_out: { expected_per_week: 3 },
};

// Mapping esercizio → gruppo muscolare (anatomia universale, valida per tutti gli utenti)
export const MUSCLE_GROUPS = {
  // Quadricipiti
  'Hack squat': 'quadricipiti',
  'Leg extension': 'quadricipiti',
  'Bulgarian split squat manubri': 'quadricipiti',
  'Bulgarian split squat con manubri': 'quadricipiti',
  'Pressa 45 gradi': 'quadricipiti',
  'Leg press 45 gradi': 'quadricipiti',
  'Affondi indietro a corpo libero': 'quadricipiti',
  // Femorali
  'Leg curl seduto': 'femorali',
  'Leg curl sdraiato': 'femorali',
  'Stacco rumeno manubri': 'femorali',
  'Stacco rumeno con manubri': 'femorali',
  // Dorso verticale
  'Trazioni alla sbarra': 'dorso_verticale',
  'Lat machine presa neutra media': 'dorso_verticale',
  'Lat machine barra presa neutra angolata': 'dorso_verticale',
  'Lat machine a un braccio in ginocchio': 'dorso_verticale',
  // Dorso orizzontale
  'Row machine appoggio pettorale': 'dorso_orizzontale',
  'Pulley basso barra lunga presa larga': 'dorso_orizzontale',
  'T-bar con appoggio pettorale, presa larga': 'dorso_orizzontale',
  'Rematore singolo manubrio': 'dorso_orizzontale',
  'Rematore singolo con manubrio': 'dorso_orizzontale',
  'Rematore con elastico': 'dorso_orizzontale',
  // Petto
  'Panca piana manubri': 'petto',
  'Panca piana con manubri': 'petto',
  'Chest press machine': 'petto',
  'Piegamenti': 'petto',
  // Deltoide laterale
  'Alzate laterali ai cavi': 'deltoide_laterale',
  'Alzata laterale al cavo a un braccio, busto lontano dal cavo': 'deltoide_laterale',
  'Alzate laterali manubri seduto schienale 80 gradi': 'deltoide_laterale',
  'Alzate laterali con manubri da seduto, schienale 80 gradi': 'deltoide_laterale',
  'Incline side-lying lateral raise': 'deltoide_laterale',
  'Y-raise ai cavi incrociati': 'deltoide_laterale',
  'Alzate laterali con elastico': 'deltoide_laterale',
  // Deltoide posteriore / centro schiena
  'Face pull ai cavi': 'delt_posteriore',
  'Face pull o pull-apart con elastico': 'delt_posteriore',
  'Face pull con elastico': 'delt_posteriore',
  'Reverse pec deck': 'delt_posteriore',
  // Braccia
  'Spider curl': 'bicipiti',
  'Bayesian curl al cavo (facoltativo)': 'bicipiti',
  'Superset tricipiti: estensione sopra la testa al cavo + pushdown con corda': 'tricipiti',
  // Polpacci
  'Calf in piedi': 'polpacci',
  'Calf alla pressa': 'polpacci',
};

export const SUPERSET_GROUPS = {
  'Superset: Curl EZ + French press ai cavi': { a: 'bicipiti', b: 'tricipiti' },
  'Superset: Spider curl + Pushdown corda': { a: 'bicipiti', b: 'tricipiti' },
  'Superset tricipiti: estensione sopra la testa al cavo + pushdown con corda': { a: 'tricipiti', b: 'tricipiti' },
};

export const DORSO_EXCLUDED = ['delt_posteriore'];

export const VOLUME_TARGETS = [
  { group: 'deltoide_laterale', label: 'Delt laterale', target: 14, priority: 1 },
  { group: 'dorso_verticale', label: 'Dorso verticale', target: 8, priority: 2 },
  { group: 'dorso_orizzontale', label: 'Dorso orizzontale', target: 8, priority: 2 },
  { group: 'delt_posteriore', label: 'Delt post / centro schiena', target: 6, priority: 3 },
  { group: 'quadricipiti', label: 'Quadricipiti', target: 10, priority: 4 },
  { group: 'femorali', label: 'Femorali', target: 8, priority: 5 },
  { group: 'petto', label: 'Petto', target: 8, priority: 7 },
  { group: 'tricipiti', label: 'Tricipiti', target: 6, priority: 8 },
  { group: 'bicipiti', label: 'Bicipiti', target: 6, priority: 8 },
];

// Restituisce SOLO la configurazione di fase personalizzata dell'utente (da Firestore), oppure null se non ne ha una.
export function getUserPhaseConfig({ program = null, settings = null } = {}) {
  const override = program?.phase_config || settings?.phase_config || null;
  if (!override || typeof override !== 'object') return null;
  return getPhaseConfig({ customConfig: override });
}

// Fonde PHASE_CONFIG neutro con eventuali override specifici dell'utente (program.phase_config / settings.phase_config).
export function getPhaseConfig({ program = null, settings = null, customConfig = null } = {}) {
  const override = customConfig || program?.phase_config || settings?.phase_config || null;
  if (!override || typeof override !== 'object') return PHASE_CONFIG;

  return {
    ...PHASE_CONFIG,
    ...override,
    weight: { ...PHASE_CONFIG.weight, ...(override.weight || {}) },
    waist: { ...PHASE_CONFIG.waist, ...(override.waist || {}) },
    kcal: { ...PHASE_CONFIG.kcal, ...(override.kcal || {}) },
    macro: {
      training: { ...PHASE_CONFIG.macro.training, ...(override.macro?.training || {}) },
      rest: { ...PHASE_CONFIG.macro.rest, ...(override.macro?.rest || {}) },
      avg: { ...PHASE_CONFIG.macro.avg, ...(override.macro?.avg || {}) }
    },
    protein_band: override.protein_band ? { ...(override.protein_band) } : PHASE_CONFIG.protein_band,
    sleep: { ...PHASE_CONFIG.sleep, ...(override.sleep || {}) },
    symptoms: { ...PHASE_CONFIG.symptoms, ...(override.symptoms || {}) },
    gate: { ...PHASE_CONFIG.gate, ...(override.gate || {}) },
    early_exit: { ...PHASE_CONFIG.early_exit, ...(override.early_exit || {}) },
    s5: { ...PHASE_CONFIG.s5, ...(override.s5 || {}) },
    drinks: { ...PHASE_CONFIG.drinks, ...(override.drinks || {}) },
    meals_out: { ...PHASE_CONFIG.meals_out, ...(override.meals_out || {}) },
    increments: { ...PHASE_CONFIG.increments, ...(override.increments || {}) },
    blocks: Array.isArray(override.blocks) && override.blocks.length ? override.blocks : PHASE_CONFIG.blocks,
    rules: Array.isArray(override.rules) && override.rules.length ? override.rules : PHASE_CONFIG.rules,
    reference_exercises: Array.isArray(override.reference_exercises) && override.reference_exercises.length
      ? override.reference_exercises
      : PHASE_CONFIG.reference_exercises
  };
}

// Helper: settimana corrente della fase
export function getCurrentPhaseWeek(today, cfg = PHASE_CONFIG) {
  const activeCfg = cfg || PHASE_CONFIG;
  if (!activeCfg.start_date) return 0;
  const start = new Date(activeCfg.start_date + 'T00:00:00');
  const now = new Date(today + 'T00:00:00');
  const diff = Math.floor((now - start) / 86400000);
  if (diff < 0) return 0;
  return Math.min(Math.floor(diff / 7) + 1, activeCfg.weeks || 12);
}

// Helper: blocco corrente per numero settimana
export function getCurrentBlock(weekNum, cfg = PHASE_CONFIG) {
  const activeCfg = cfg || PHASE_CONFIG;
  if (!weekNum) return null;
  return (activeCfg.blocks || []).find(b => Array.isArray(b.weeks) && b.weeks.includes(weekNum)) || null;
}

// Helper: verifica cancelli di successo e condizioni di uscita anticipata della fase
export function checkSuccessCriteria(metrics = {}, cfg = PHASE_CONFIG) {
  const activeCfg = cfg || PHASE_CONFIG;
  const gate = activeCfg.gate || {};
  const earlyExit = activeCfg.early_exit || {};

  const waistOk = metrics.waistCm != null && gate.waist_target != null
    ? metrics.waistCm <= gate.waist_target
    : null;
  const weightOk = metrics.weightKg != null && activeCfg.weight?.target_min != null && activeCfg.weight?.target_max != null
    ? (metrics.weightKg >= activeCfg.weight.target_min && metrics.weightKg <= activeCfg.weight.target_max)
    : null;
  const forceOk = metrics.maxForceDropPct != null && gate.force_max_drop_pct != null
    ? metrics.maxForceDropPct >= gate.force_max_drop_pct
    : true;

  const earlyExitReasons = [];
  if (
    metrics.regressingExercisesCount != null &&
    metrics.maxForceDropPct != null &&
    metrics.regressingExercisesCount >= (earlyExit.force_min_exercises || 2) &&
    metrics.maxForceDropPct <= (earlyExit.force_critical_pct || -10)
  ) {
    earlyExitReasons.push('Calo critico di forza sui fondamentali');
  }
  if (
    metrics.criticalSleepNights != null &&
    metrics.criticalSleepNights >= (earlyExit.sleep_critical_nights || 5)
  ) {
    earlyExitReasons.push('Sonno critico prolungato');
  }

  return {
    phaseName: activeCfg.name,
    waistOk,
    weightOk,
    forceOk,
    gatePassed: Boolean((waistOk || weightOk) && forceOk),
    earlyExitTriggered: earlyExitReasons.length > 0,
    earlyExitReasons
  };
}

// Helper: e1RM Epley — usato internamente per confronto, mai mostrato a schermo
export function calcE1RM(weight, reps) {
  if (!weight || !reps || reps <= 0) return 0;
  if (reps === 1) return weight;
  return weight * (1 + reps / 30);
}

// Helper: gruppo muscolare per esercizio (incluso superset)
export function getMuscleGroup(exerciseName) {
  if (MUSCLE_GROUPS[exerciseName]) return MUSCLE_GROUPS[exerciseName];
  for (const [key, groups] of Object.entries(SUPERSET_GROUPS)) {
    if (exerciseName.includes(key) || key.includes(exerciseName)) {
      return [groups.a, groups.b];
    }
  }
  return null;
}
