/**
 * Un contatto finto attraversa i workflow di uno spec prima che esistano sul CRM.
 *
 * Con "Allow re-entry" acceso GHL non ferma piu' un giro fra workflow dopo il primo passaggio:
 * A sposta in una fase, il workflow di quella fase riporta indietro, A riparte. Il grafo degli
 * `add_to_workflow` (workflow-dependencies.mjs) non lo vede, perche' qui i workflow si chiamano
 * con gli eventi: un tag, una fase, una modifica dell'opportunita'.
 *
 * Semantica osservata nella UI il 13/11/2026: chi e' ancora dentro un workflow non rientra (il
 * nuovo ingresso si perde), rientra solo dopo esserne uscito; con le opportunita' multiple ogni
 * opportunita' e' un'esecuzione separata. Un evento che non cambia niente (un tag gia' presente,
 * la fase in cui gia' sta) non fa scattare niente.
 *
 * Solo avviso: l'esito va nella consegna e non ferma niente. Un giro "certo" e' uno in cui ogni
 * condizione si valuta sul contatto finto; tutto cio' che la simulazione non vede (un campo
 * scritto da un passo che non modella, un'attesa senza durata, una condizione ricontrollata
 * dopo un'attesa) lo rende possibile, non certo.
 */
// Niente import dal compilatore: le due tabelle sotto le tiene allineate al registro
// tests/simulazione-contatto.test.mjs.
const norm = s => String(s ?? '').trim().toLowerCase();

/** I passi che scrivono al contatto: le voci del registro con `messaggioAlContatto`. */
export const MESSAGGI = new Set(['email', 'sms', 'call', 'voicemail', 'review_request', 'messenger', 'instagram-dm',
  'respond_on_comment', 'fb_interactive_messenger', 'ig_interactive_messenger', 'conversation_ai']);
/** Gli alias del registro, verso il nome della voce. */
export const ALIAS = { workflow_goal: 'goal', assign_user: 'assign_opportunity',
  update_opportunity_custom_field: 'update_opportunity_field', 'task-notification': 'task' };

/** Oltre questi ingressi su un percorso solo e senza una configurazione ripetuta: probabile ciclo. */
export const LIMITE_ISCRIZIONI = 200;
// Oltre questi budget l'analisi di un avvio si ferma e la consegna lo dice: un percorso tagliato
// puo' nascondere un giro, anche certo. LIMITE_LAVORO vale per tutto lo spec, perche' la
// simulazione gira dentro la consegna e non deve fermarla: conta i passi e, per ogni
// configurazione confrontata, i workflow aperti che contiene (e' li' che va il tempo).
const LIMITE_PERCORSI = 64;
const LIMITE_LAVORO = 1_000_000;
const LIMITE_PERCORSI_RIENTRO = 8;
const LIMITE_PASSI = 5000;
const LIMITE_GIRI_GOTO = 2;
const RIENTRI_ESTERNI_PROVATI = 3;
// Un'attesa senza durata (appuntamento, data, condizione) si mette a un giorno: l'ordine degli
// eventi che ne deriva non e' provato, e il percorso lo segna come incerto quando conta.
const ATTESA_IGNOTA = 1440;
// La fase "che nessuna condizione nomina" del contatto finto sotto un trigger senza fase.
const ALTRA = '(altra fase)';
const MINUTI = { minutes: 1, hours: 60, days: 1440, weeks: 10080, months: 43200 };
const STATI = new Set(['open', 'won', 'lost', 'abandoned']);

const tipoDi = passo => ALIAS[passo?.type] ?? passo?.type;
const stessa = (a, b) => norm(a) === norm(b);
const lista = v => (Array.isArray(v) ? v : []);
const oppDi = (S, id) => S.opps.find(o => o.id === id) ?? null;

/* ------------------------------------------------------------------ eventi */

const EVENTI = {
  tag_aggiunto: (opp, x) => ({ tipo: 'tag_aggiunto', soggetto: 'c', tag: norm(x.tag), descr: `tag ${x.tag}` }),
  assegnatario_cambiato: () => ({ tipo: 'assegnatario_cambiato', soggetto: 'c', descr: 'assegnatario cambiato' }),
  appuntamento: (opp, x) => ({ tipo: 'appuntamento', soggetto: 'c', status: norm(x.status), descr: `appuntamento ${x.status}` }),
  fase_entrata: opp => ({ tipo: 'fase_entrata', soggetto: opp.id, opp, descr: `fase ${opp.stage}` }),
  opportunita_creata: opp => ({ tipo: 'opportunita_creata', soggetto: opp.id, opp, descr: `nuova opportunita' in ${opp.pipeline}` }),
  stato_cambiato: opp => ({ tipo: 'stato_cambiato', soggetto: opp.id, opp, descr: `stato ${opp.status}` }),
  opportunita_modificata: opp => ({ tipo: 'opportunita_modificata', soggetto: opp.id, opp, descr: 'opportunita\' modificata' }),
};

function nuovaOpp(S, { pipeline, stage, status = 'open' }) {
  const opp = { id: `o${S.prossimaOpp++}`, pipeline, stage, status: norm(status), campi: new Map(), owner: null };
  S.opps.push(opp);
  return opp;
}

/** Sotto un trigger senza opportunita' il compilatore aggiunge un find della pipeline dell'update. */
function oppContesto(S, inst, pipeline) {
  return oppDi(S, inst.opp) ?? S.opps.filter(o => !pipeline || stessa(o.pipeline, pipeline)).at(-1) ?? null;
}

function crea(passo, S, inst, legacy) {
  // Il vecchio create_opportunity aggiorna quella che c'e' gia' nella pipeline, o ne crea una
  // nuova con le opportunita' multiple? Non e' osservato: il percorso resta incerto.
  if (legacy && S.opps.some(o => stessa(o.pipeline, passo.pipeline))) segnaIncerto(S, 'create_opportunity su una pipeline in cui il contatto ha gia\' un\'opportunita\'', inst.ingresso);
  const opp = nuovaOpp(S, { pipeline: passo.pipeline, stage: passo.stage, status: STATI.has(passo.status) ? passo.status : 'open' });
  return [EVENTI.opportunita_creata(opp), EVENTI.fase_entrata(opp)];
}

/**
 * Cosa ogni passo cambia nel contatto e quali eventi emette. Un tipo che non c'e' non cambia
 * niente. I messaggi si contano dal flag `messaggioAlContatto` del registro delle azioni.
 */
export const EFFETTI = {
  add_contact_tag(passo, S) {
    return lista(passo.tags).filter(tag => !S.tags.has(norm(tag)))
      .map(tag => { S.tags.add(norm(tag)); return EVENTI.tag_aggiunto(null, { tag }); });
  },
  remove_contact_tag(passo, S) {
    lista(passo.tags).forEach(tag => S.tags.delete(norm(tag)));
    return [];
  },
  update_opportunity(passo, S, inst) {
    const opp = oppContesto(S, inst, passo.pipeline);
    if (!opp) return [];
    const fase = passo.stage !== undefined && !(stessa(opp.stage, passo.stage) && stessa(opp.pipeline, passo.pipeline ?? opp.pipeline));
    const stato = STATI.has(passo.status) && opp.status !== passo.status;
    if (fase) Object.assign(opp, { pipeline: passo.pipeline ?? opp.pipeline, stage: passo.stage });
    if (stato) opp.status = passo.status;
    return [...(fase ? [EVENTI.fase_entrata(opp)] : []), ...(stato ? [EVENTI.stato_cambiato(opp)] : []),
      ...(fase || stato ? [EVENTI.opportunita_modificata(opp)] : [])];
  },
  update_opportunity_field(passo, S, inst) {
    const opp = oppDi(S, inst.opp);
    const valore = norm(passo.value);
    if (!opp || opp.campi.get(norm(passo.field)) === valore) return [];
    opp.campi.set(norm(passo.field), valore);
    return [EVENTI.opportunita_modificata(opp)];
  },
  create_opportunity: (passo, S, inst) => crea(passo, S, inst, true),
  internal_create_opportunity: (passo, S, inst) => crea(passo, S, inst, false),
  assign_opportunity(passo, S, inst) {
    const opp = oppDi(S, inst.opp);
    if (!opp || opp.owner === norm(passo.user)) return [];
    opp.owner = norm(passo.user);
    return [EVENTI.opportunita_modificata(opp)];
  },
  assign_contact(passo, S) {
    if (S.assegnatario === norm(passo.user)) return [];
    S.assegnatario = norm(passo.user);
    return [EVENTI.assegnatario_cambiato()];
  },
  remove_assigned_user(passo, S) {
    if (S.assegnatario === null) return [];
    S.assegnatario = null;
    return [EVENTI.assegnatario_cambiato()];
  },
  // "all": tutte quelle del contatto nella pipeline; "previous": quella del find_opportunity a monte.
  remove_opportunity(passo, S, inst) {
    const via = o => (passo.scope === 'all' ? stessa(o.pipeline, passo.pipeline) : passo.scope === 'previous' && o.id === inst.opp);
    S.opps = S.opps.filter(o => !via(o));
    return [];
  },
  update_contact_field(passo, S) {
    lista(passo.fields).forEach(f => S.campi.set(norm(f?.field), norm(f?.value)));
    return [];
  },
  update_appointment_status: passo => [EVENTI.appuntamento(null, passo)],
  add_to_workflow: passo => [{ tipo: 'iscrizione', target: passo.workflow, descr: 'add_to_workflow' }],
  remove_from_workflow: passo => [{ tipo: 'rimozione', targets: lista(passo.workflowIds) }],
};

// Passi che possono scrivere qualunque campo: dopo di loro nessun campo ha un valore noto.
const SCRIVONO_TUTTO = new Set(['custom_code', 'chatgpt']);

/**
 * Un passo fuori da EFFETTI che scrive un campo (math_operation, create_update_contact, uno
 * sconosciuto con un campo bersaglio) lo rende ignoto: la condizione che lo legge dopo non e'
 * valutabile, invece di leggere il valore vecchio. `null`: il passo non scrive campi.
 */
function campiScritti(passo, tipo) {
  if (SCRIVONO_TUTTO.has(tipo)) return '*';
  const nomi = new Set([passo.updateField, passo.field, ...lista(passo.fields).map(f => f?.field)]
    .filter(f => typeof f === 'string').map(norm));
  return nomi.size ? nomi : null;
}

function dimenticaCampi(S, nomi) {
  for (const campi of [S.campi, ...S.opps.map(o => o.campi)]) {
    for (const nome of [...campi.keys()]) if (nomi === '*' || nomi.has(nome)) campi.delete(nome);
  }
  for (const chiave of [...S.assunzioni.keys()]) if (/"(contact|opportunity)Field"/.test(chiave)) S.assunzioni.delete(chiave);
  return [];
}

/* ----------------------------------------------------------------- trigger */

/** Le fasi in cui il contatto finto puo' stare sotto un trigger senza fase: quelle che il workflow nomina, piu' un'altra. */
function fasiCandidate(workflow, pipeline, status = 'open') {
  const fasi = [], stati = new Set([norm(status)]);
  (function cerca(v) {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach(cerca);
    if (typeof v.pipeline === 'string' && typeof v.stage === 'string' && !v.type && (!pipeline || stessa(v.pipeline, pipeline))
      && !fasi.some(f => stessa(f.pipeline, v.pipeline) && stessa(f.stage, v.stage))) fasi.push({ pipeline: v.pipeline, stage: v.stage });
    if (STATI.has(v.opportunityStatus)) stati.add(v.opportunityStatus);
    Object.values(v).forEach(cerca);
  })(workflow.steps);
  const base = [...fasi, { pipeline: pipeline ?? ALTRA, stage: ALTRA }];
  return [...stati].flatMap(s => base.map(f => ({ ...f, status: s }))).slice(0, 8);
}

/**
 * Quale evento fa partire ogni trigger, se lo fa scattare (`null`: forse), e da quali contatti
 * finti parte la simulazione. Un kind che non c'e' scatta solo da fuori (form, appuntamento,
 * risposta), e la simulazione lo fa partire una volta.
 */
export const TRIGGER = {
  tag_added: { evento: 'tag_aggiunto', scatta: (t, e) => norm(t.tag) === e.tag,
    semi: t => [{ tag: t.tag, eventi: ['tag_aggiunto'] }] },
  contact_changed: { evento: 'assegnatario_cambiato', scatta: t => t.field === 'assignedTo',
    // Una casella la cambia una persona: parte da fuori, come una risposta.
    semi: t => (t.field === 'assignedTo' ? [{ assegnatario: true, eventi: ['assegnatario_cambiato'] }] : null) },
  pipeline_stage_entered: { evento: 'fase_entrata',
    scatta: (t, e) => stessa(t.pipeline, e.opp.pipeline) && stessa(t.stage, e.opp.stage) && (t.status === 'any' || norm(t.status ?? 'open') === e.opp.status),
    semi: t => [{ opp: { pipeline: t.pipeline, stage: t.stage, status: STATI.has(t.status) ? t.status : 'open' }, eventi: ['fase_entrata', 'opportunita_modificata'] }] },
  opportunity_created: { evento: 'opportunita_creata', scatta: (t, e) => !t.pipeline || stessa(t.pipeline, e.opp.pipeline),
    semi: (t, w) => fasiCandidate(w, t.pipeline).map(opp => ({ opp, eventi: ['opportunita_creata', 'fase_entrata'] })) },
  opportunity_status_changed: { evento: 'stato_cambiato',
    scatta: (t, e) => (!t.pipeline || stessa(t.pipeline, e.opp.pipeline)) && norm(t.status) === e.opp.status,
    semi: (t, w) => fasiCandidate(w, t.pipeline, t.status).filter(o => o.status === norm(t.status))
      .map(opp => ({ opp, eventi: ['stato_cambiato', 'opportunita_modificata'] })) },
  opportunity_changed: { evento: 'opportunita_modificata', scatta: () => true,
    semi: (t, w) => fasiCandidate(w).map(opp => ({ opp, eventi: ['opportunita_modificata'] })) },
  // Il passo che cambia lo stato non porta il calendario: un trigger su un calendario forse scatta.
  appointment: { evento: 'appuntamento', scatta: (t, e) => norm(t.status) === e.status && (t.anyCalendar === true || null) },
};

/** Trigger che un evento fuori dallo spec puo' far scattare di nuovo sullo stesso contatto. */
const RIENTRO_ESTERNO = new Set(['tag_added', 'pipeline_stage_entered', 'form_submitted', 'opportunity_changed',
  'opportunity_status_changed', 'opportunity_created', 'contact_changed', 'customer_reply', 'appointment',
  'customer_appointment', 'mailgun_email_event', 'task_added', 'trigger_link', 'inbound_webhook', 'payment_received', 'invoice']);
// Senza evento condiviso: ognuno parte da solo.
const SENZA_EVENTO = new Set([undefined, 'manual', 'scheduler_trigger', 'inbound_webhook']);

/* --------------------------------------------------------------- condizioni */

const assunzione = (inst, c) => `${inst.opp ?? 'c'}|${JSON.stringify(c)}`;

function valutaCondizione(S, inst, c) {
  if (!c || typeof c !== 'object') return null;
  const v = valutaStato(S, inst, c);
  return v === null ? S.assunzioni.get(assunzione(inst, c)) ?? null : v;
}

function valutaStato(S, inst, c) {
  let v = null;
  const opp = oppDi(S, inst.opp);
  if (typeof c.tag === 'string') v = S.tags.has(norm(c.tag));
  else if (typeof c.notTag === 'string') v = !S.tags.has(norm(c.notTag));
  else if (typeof c.pipeline === 'string' && typeof c.stage === 'string') v = opp ? stessa(opp.pipeline, c.pipeline) && stessa(opp.stage, c.stage) : null;
  else if (typeof c.opportunityStatus === 'string') v = opp ? opp.status === c.opportunityStatus : null;
  else if (typeof c.opportunityField === 'string') v = confronta(opp?.campi.get(norm(c.opportunityField)), c);
  else if (typeof c.contactField === 'string') v = confronta(S.campi.get(norm(c.contactField)), c);
  return v === null || !['!=', 'not_equal'].includes(c.operator) || c.opportunityField || c.contactField ? v : !v;
}

/** Un campo che la simulazione non ha scritto ha un valore ignoto. */
function confronta(valore, c) {
  if (valore === undefined) return null;
  const atteso = norm(c.value);
  if ([undefined, '==', '=', 'selected'].includes(c.operator)) return valore === atteso;
  if (['!=', 'not_selected'].includes(c.operator)) return valore !== atteso;
  if (c.operator === 'contains') return valore.includes(atteso);
  if (c.operator === 'not_contains') return !valore.includes(atteso);
  return null;
}

/** L'esito del ramo, e le condizioni ignote: chi lo prende le assume vere, chi lo salta falsa la sola che c'e'. */
function valutaRamo(S, inst, ramo) {
  if (typeof ramo?.hasTag === 'string') return { esito: S.tags.has(norm(ramo.hasTag)), ignote: [] };
  if (typeof ramo?.notHasTag === 'string') return { esito: !S.tags.has(norm(ramo.notHasTag)), ignote: [] };
  const condizioni = lista(ramo?.conditions);
  const esiti = condizioni.map(c => valutaCondizione(S, inst, c));
  const ignote = condizioni.filter((c, i) => esiti[i] === null).map(c => assunzione(inst, c));
  if (!esiti.length) return { esito: null, ignote };
  if (ramo.match === 'any') return { esito: esiti.includes(true) ? true : esiti.includes(null) ? null : false, ignote: [] };
  return { esito: esiti.includes(false) ? false : esiti.includes(null) ? null : true, ignote };
}

/* ------------------------------------------------------------------- motore */

/**
 * Una scelta che la simulazione non sa fare segna l'ingresso che l'ha presa. Un ciclo resta certo
 * se nessun ingresso della sua catena e' segnato, se nessun ingresso segnato ha cambiato il
 * contatto prima che il ciclo si chiudesse, e se niente e' stato segnato fra i due ingressi uguali.
 */
function segnaIncerto(S, motivo, ingresso) {
  if (ingresso === null || ingresso === undefined) S.statoIncerto ??= motivo;
  else S.ingressi[ingresso].incerto ??= motivo;
  // Quando e' successo: un giro la cui configurazione si ripete contiene tutto cio' che e'
  // accaduto fra i due ingressi uguali, anche fuori dalla catena dei genitori.
  S.dubbi.push({ dopo: S.ingressi.length, motivo });
}

/**
 * Una condizione che si valuta: se il workflow ha gia' aspettato, nel frattempo qualcuno puo'
 * aver spostato il contatto, e il giro che passa di qui si ferma da fuori (il nurture che
 * ricontrolla la fase dopo una settimana).
 */
function guardia(S, inst) {
  S.guardie += 1;
  if (S.t > S.ingressi[inst.ingresso].t) segnaIncerto(S, 'ricontrolla il contatto dopo un\'attesa, e si ferma se nel frattempo qualcuno lo sposta', inst.ingresso);
}

function durata(passo) {
  if (['appointment', 'overdue', 'date', 'until', 'opportunityDate'].some(k => passo[k] !== undefined)) return null;
  return Number.isFinite(passo.value) && MINUTI[passo.unit] ? passo.value * MINUTI[passo.unit] : null;
}

function indicizza(workflows) {
  const catene = new Map();
  function registra(chiave, passi) {
    catene.set(chiave, lista(passi));
    lista(passi).forEach((passo, i) => lista(passo?.branches).forEach((ramo, b) => registra(`${chiave}:${i}/${b}`, ramo?.steps)));
  }
  workflows.forEach((w, i) => registra(String(i), w.steps));
  return catene;
}

const impronta = S => JSON.stringify([[...S.tags], [...S.campi], S.assegnatario, S.opps.map(o => [o.pipeline, o.stage, o.status, [...o.campi], o.owner])]);

function configurazione(S, wf, soggetto) {
  const forme = new Map(S.opps.map(o => [o.id, JSON.stringify([norm(o.pipeline), norm(o.stage), o.status, [...o.campi].sort(), o.owner])]));
  const tupla = id => forme.get(id) ?? (id === 'c' ? 'c' : '-');
  // Le opportunita' contano per forma, non per numero: un giro che ne crea una nuova a ogni
  // passaggio torna nella stessa configurazione invece di crescere fino al limite.
  return JSON.stringify([[...S.tags].sort(), [...S.campi].sort(), S.assegnatario, [...new Set(forme.values())].sort(),
    S.istanze.map(i => JSON.stringify([i.wf, tupla(i.soggetto), tupla(i.opp), i.frames.map(f => `${f.c}@${f.i}`).join('>'), i.pronto - S.t, i.giri,
      Boolean(S.ingressi[i.ingresso].incerto)])).sort(),
    wf, tupla(soggetto)]);
}

function iscrivi(ctx, S, wf, soggetto, opp, causa, genitore, incerto = null) {
  const attiva = S.istanze.find(i => i.wf === wf && i.soggetto === soggetto);
  if (attiva) {
    if (attiva.tempoIgnoto) segnaIncerto(S, 'un workflow e\' fermo su un\'attesa di durata ignota', genitore);
    return;
  }
  ctx.lavoro += S.istanze.length;
  const chiave = configurazione(S, wf, soggetto);
  const n = S.ingressi.push({ wf, soggetto, causa, genitore, messaggi: 0, t: S.t, mutazioni: S.mutazioni, guardie: S.guardie,
    incerto: incerto ?? (genitore === null ? null : S.ingressi[genitore].incerto) }) - 1;
  const da = S.visti.get(chiave);
  if (da !== undefined) {
    const primo = S.ingressi[da];
    // Il sollecito periodico: il giro non cambia niente, aspetta, e controlla lo stato prima di
    // ripartire. Lo ferma chi sposta il contatto, come la regola degli add_to_workflow espliciti.
    if (primo.mutazioni === S.mutazioni && primo.t < S.t && primo.guardie < S.guardie) { S.ingressi.pop(); return; }
    S.ciclo = { da, a: n, motivo: 'ripetuto' };
    return;
  }
  S.visti.set(chiave, n);
  if (S.ingressi.length - S.base > LIMITE_ISCRIZIONI) { S.ciclo = { da: null, a: n, motivo: 'limite' }; return; }
  S.istanze.push({ id: S.prossimaIstanza++, wf, soggetto, opp, frames: [{ c: String(wf), i: 0 }], pronto: S.t, ingresso: n, giri: 0, tempoIgnoto: false });
}

function diffondi(ctx, S, eventi, inst) {
  for (const e of eventi) {
    if (S.ciclo) return;
    if (e.tipo === 'iscrizione') {
      const wf = ctx.risolvi(e.target);
      if (wf !== null) iscrivi(ctx, S, wf, inst.soggetto, inst.opp, e.descr, inst.ingresso);
    } else if (e.tipo === 'rimozione') {
      const via = new Set(e.targets.map(ctx.risolvi).filter(wf => wf !== null && wf !== inst.wf));
      S.istanze = S.istanze.filter(i => !via.has(i.wf));
    } else {
      ctx.workflows.forEach((w, wf) => {
        const trigger = TRIGGER[w.trigger?.kind];
        if (trigger?.evento !== e.tipo || S.ciclo) return;
        const scatta = trigger.scatta(w.trigger, e);
        if (scatta === false) return;
        iscrivi(ctx, S, wf, e.soggetto, e.soggetto === 'c' ? null : e.soggetto, e.descr, inst?.ingresso ?? null,
          scatta === null ? `trigger ${w.trigger.kind} che forse scatta` : null);
      });
    }
  }
}

function prendi(S, inst, alternativa) {
  inst.frames.push({ c: alternativa.chiave, i: 0 });
  if (alternativa.opp !== undefined) inst.opp = alternativa.opp;
  for (const [chiave, valore] of alternativa.assume ?? []) S.assunzioni.set(chiave, valore);
  if (alternativa.incerto) segnaIncerto(S, alternativa.incerto, inst.ingresso);
  if (alternativa.ritardo) aspetta(S, inst, alternativa.ignoto ? null : alternativa.ritardo);
}

/** Un'attesa senza durata nota cambia l'ordine degli eventi: il giro che la attraversa e' incerto. */
function aspetta(S, inst, minuti) {
  inst.pronto = S.t + (minuti ?? ATTESA_IGNOTA);
  inst.tempoIgnoto = minuti === null;
  if (minuti === null) segnaIncerto(S, 'attesa di durata ignota', inst.ingresso);
}

/** Una scelta che la simulazione non sa fare apre un percorso per ogni alternativa. */
function biforca(S, inst, alternative, pila) {
  for (const alternativa of alternative.slice(1)) {
    const copia = structuredClone(S);
    prendi(copia, copia.istanze.find(i => i.id === inst.id), alternativa);
    pila.push(copia);
  }
  prendi(S, inst, alternative[0]);
  return Boolean(alternative[0].ritardo);
}

function alternative(ctx, S, inst, passo, chiave) {
  const tipo = tipoDi(passo);
  const rami = lista(passo.branches);
  const ramo = when => rami.findIndex(r => r?.when === when);
  const verso = (b, extra = {}) => ({ chiave: `${chiave}/${b}`, ...extra });
  if (tipo === 'if_else') {
    const out = [], saltate = [];
    let preso = false;
    for (const [b, r] of rami.entries()) {
      const { esito, ignote } = valutaRamo(S, inst, r);
      if (esito === false) continue;
      out.push(verso(b, { assume: [...saltate, ...ignote.map(k => [k, true])] }));
      if ((preso = esito === true)) break;
      if (ignote.length === 1) saltate.push([ignote[0], false]);
    }
    if (!preso) out.push(verso('nessuno', { assume: saltate }));
    if (out.length === 1) guardia(S, inst);
    return out.length > 1 ? out.map(a => ({ ...a, incerto: 'condizione non valutabile' })) : out;
  }
  if (tipo === 'find_opportunity') {
    const trovata = S.opps.filter(o => (!passo.pipeline || stessa(o.pipeline, passo.pipeline)) && (passo.status !== 'open' || o.status === 'open')).at(-1);
    guardia(S, inst);
    return [trovata ? verso(ramo('found'), { opp: trovata.id }) : verso(ramo('not_found'))];
  }
  if (tipo === 'wait_condition') {
    const ora = valutaCondizione(S, inst, passo);
    const timeout = durata(passo.timeout ?? {});
    const met = verso(ramo('met')), scaduto = verso(ramo('timeout'), { ritardo: timeout ?? ATTESA_IGNOTA, ignoto: timeout === null });
    if (ora === true) return [met];
    // Prima della scadenza la condizione puo' avverarsi da fuori: anche la scadenza e' un'ipotesi.
    return [{ ...scaduto, incerto: ora === null ? 'condizione di attesa non valutabile' : 'condizione di attesa che puo\' avverarsi da fuori prima della scadenza' },
      { ...met, ritardo: ATTESA_IGNOTA, ignoto: true, incerto: 'condizione di attesa soddisfatta da fuori' }];
  }
  // Uno split e' un caso reale per ognuno dei suoi rami; gli altri multi-path dipendono da fuori.
  const incerto = tipo === 'workflow_split' ? undefined : `uscita di ${tipo} non valutabile`;
  return rami.map((r, b) => verso(b, { incerto: rami.length > 1 ? incerto : undefined }));
}

function termina(S, inst) { S.istanze = S.istanze.filter(i => i.id !== inst.id); }

function esegui(ctx, S, inst, pila) {
  while (!S.ciclo) {
    if (++S.passi > LIMITE_PASSI || ++ctx.lavoro > LIMITE_LAVORO) return;
    const frame = inst.frames.at(-1);
    const catena = ctx.catene.get(frame.c) ?? [];
    if (frame.i >= catena.length) return termina(S, inst);
    const indice = frame.i++;
    const passo = catena[indice] ?? {};
    const tipo = tipoDi(passo);
    if (MESSAGGI.has(tipo)) S.ingressi[inst.ingresso].messaggi += 1;
    if (tipo === 'wait' || tipo === 'drip' || tipo === 'event_start_date') {
      const d = tipo === 'wait' ? durata(passo) : null;
      aspetta(S, inst, d);
      if ((d ?? 1) > 0) return;
    } else if (tipo === 'goto') {
      const k = inst.frames.findLastIndex((f, n) => (ctx.catene.get(f.c) ?? []).slice(0, n === inst.frames.length - 1 ? f.i - 1 : f.i).some(p => p?.name === passo.to));
      if (k < 0 || inst.giri >= LIMITE_GIRI_GOTO) {
        // k < 0: il goto porta a un passo che la simulazione non segue (un ramo vicino).
        segnaIncerto(S, k < 0 ? `goto verso "${passo.to}" fuori dal percorso seguito` : 'giro interno con goto troncato', inst.ingresso);
        return termina(S, inst);
      }
      inst.giri += 1;
      inst.frames = inst.frames.slice(0, k + 1);
      const f = inst.frames[k];
      f.i = (ctx.catene.get(f.c) ?? []).slice(0, f.i).findLastIndex(p => p?.name === passo.to);
    } else if (tipo === 'goal') {
      // Un goal fa saltare chi lo raggiunge mentre aspetta: la simulazione non lo segue.
      segnaIncerto(S, 'workflow con goal', inst.ingresso);
      if (!S.tags.has(norm(passo.tag)) && passo.whenUnmet !== 'continue') return termina(S, inst);
    } else if (Array.isArray(passo.branches)) {
      const scelte = alternative(ctx, S, inst, passo, `${frame.c}:${indice}`);
      if (!scelte.length) return termina(S, inst);
      if (biforca(S, inst, scelte, pila)) return;
    } else if (EFFETTI[tipo] || campiScritti(passo, tipo)) {
      const prima = impronta(S);
      const eventi = EFFETTI[tipo] ? EFFETTI[tipo](passo, S, inst) : dimenticaCampi(S, campiScritti(passo, tipo));
      if (impronta(S) !== prima) {
        S.mutazioni += 1;
        if (S.ingressi[inst.ingresso].incerto) S.statoIncerto ??= S.ingressi[inst.ingresso].incerto;
      }
      diffondi(ctx, S, eventi, inst);
    }
  }
}

function nuovoStato() {
  return { t: 0, tags: new Set(), campi: new Map(), assegnatario: null, opps: [], prossimaOpp: 1, oppRadice: null,
    istanze: [], prossimaIstanza: 1, ingressi: [], visti: new Map(), base: 0, statoIncerto: null, ciclo: null, passi: 0,
    assunzioni: new Map(), mutazioni: 0, guardie: 0, passate: new Set(), dubbi: [] };
}

/** Porta il contatto nello stato del seme e fa partire l'evento: alla prima volta, o di nuovo da fuori. */
function semina(ctx, S, seme) {
  if (seme.tag) S.tags.add(norm(seme.tag));
  if (seme.assegnatario) S.assegnatario = S.assegnatario === 'qualcuno' ? 'qualcun altro' : 'qualcuno';
  let opp = null;
  if (seme.opp) {
    opp = oppDi(S, S.oppRadice);
    if (opp) Object.assign(opp, { pipeline: seme.opp.pipeline, stage: seme.opp.stage, status: norm(seme.opp.status) });
    else { opp = nuovaOpp(S, seme.opp); S.oppRadice = opp.id; }
  }
  if (seme.gruppo) seme.gruppo.forEach(wf => iscrivi(ctx, S, wf, 'c', null, seme.causa, null));
  else diffondi(ctx, S, seme.eventi.map(tipo => EVENTI[tipo](opp, seme)), null);
}

/** Percorre ogni percorso da S0. Restituisce false se un budget ha tagliato un percorso. */
function esplora(ctx, S0, suPercorso, limite = LIMITE_PERCORSI) {
  const pila = [S0];
  // Due percorsi che arrivano nella stessa configurazione hanno lo stesso futuro: lo si percorre una volta.
  const esplorate = new Set();
  let tagliato = false;
  for (let percorsi = 0; pila.length; percorsi += 1) {
    if (percorsi >= limite || ctx.lavoro > LIMITE_LAVORO) return false;
    const S = pila.pop();
    let esito = 'completo';
    for (;;) {
      if (S.ciclo) { esito = 'ciclo'; break; }
      if (S.passi > LIMITE_PASSI || ctx.lavoro > LIMITE_LAVORO) { esito = 'troncato'; break; }
      const inst = S.istanze.reduce((a, b) => (!a || b.pronto < a.pronto ? b : a), null);
      if (!inst) break;
      ctx.lavoro += S.istanze.length;
      const chiave = `${configurazione(S, -1, 'c')}|${Boolean(S.statoIncerto)}|${JSON.stringify([...S.assunzioni].sort())}`;
      // La stessa configurazione gia' passata su questo percorso e' un giro: lo trova iscrivi().
      if (esplorate.has(chiave) && !S.passate.has(chiave)) { esito = 'gia_visto'; break; }
      esplorate.add(chiave);
      S.passate.add(chiave);
      S.t = inst.pronto;
      esegui(ctx, S, inst, pila);
    }
    tagliato ||= esito === 'troncato';
    suPercorso(S, esito);
  }
  return !tagliato;
}

function catenaDelCiclo(S) {
  const { da, a } = S.ciclo;
  const fine = S.ingressi[a];
  const catena = [a];
  for (let k = fine.genitore; k !== null; k = S.ingressi[k].genitore) {
    catena.unshift(k);
    if (k === da || S.ingressi[k].wf === fine.wf) break;
  }
  if (S.ingressi[catena[0]].wf === fine.wf && catena.length > 1) return catena;
  // Il ripetuto non discende dal primo: i workflow entrati fra le due configurazioni.
  return da === null ? catena : S.ingressi.map((_, k) => k).filter(k => k >= da && k <= a);
}

function semiDi(ctx) {
  const semi = new Map();
  ctx.workflows.forEach((w, wf) => {
    const kind = w.trigger?.kind;
    const daTrigger = TRIGGER[kind]?.semi?.(w.trigger, w);
    const lista = daTrigger ?? [{ gruppo: SENZA_EVENTO.has(kind) ? [wf]
      : ctx.workflows.map((x, i) => (chiaveTrigger(x) === chiaveTrigger(w) ? i : null)).filter(i => i !== null), causa: kind ?? 'avvio manuale' }];
    for (const seme of lista) {
      const chiave = JSON.stringify([kind, seme]);
      semi.set(chiave, { ...seme, kind, radici: [...(semi.get(chiave)?.radici ?? []), wf] });
    }
  });
  return [...semi.values()];
}

const chiaveTrigger = w => JSON.stringify(Object.entries(w.trigger ?? {}).filter(([k]) => !['name', 'note'].includes(k))
  .map(([k, v]) => [k, typeof v === 'string' ? norm(v) : v]).sort());

function risolutore(workflows) {
  const perNome = new Map(workflows.map((w, i) => [norm(w.name), i]));
  return nome => perNome.get(norm(nome)) ?? perNome.get(norm(String(nome ?? '').replace(/^\[[^\]]+\]\s*/, ''))) ?? null;
}

/**
 * I cicli fra workflow e i messaggi doppi che un contatto finto incontra in uno spec.
 * Un ciclo `certo` non dipende da nessuna condizione che la simulazione non sa valutare.
 */
export function simulaContatto(spec) {
  const workflows = lista(spec?.workflows).filter(w => w && typeof w === 'object');
  const ctx = { workflows, catene: indicizza(workflows), risolvi: risolutore(workflows), lavoro: 0 };
  const nome = wf => workflows[wf].name;
  const cicli = new Map(), interni = new Map(), esterni = new Map(), troncati = [];
  const semi = semiDi(ctx);
  for (const seme of semi) {
    const S0 = nuovoStato();
    semina(ctx, S0, seme);
    let rientri = 0;
    const completo = esplora(ctx, S0, (S, esito) => {
      if (esito === 'ciclo') {
        const catena = catenaDelCiclo(S);
        const membri = [...new Set(catena.slice(0, -1).map(k => S.ingressi[k].wf))];
        if (!membri.length) membri.push(S.ingressi[S.ciclo.a].wf);
        const { da, a } = S.ciclo;
        const dubbio = S.statoIncerto ?? catena.map(k => S.ingressi[k].incerto).find(Boolean)
          ?? (da === null ? null : S.dubbi.find(d => d.dopo > da && d.dopo <= a)?.motivo) ?? null;
        const certo = S.ciclo.motivo === 'ripetuto' && !dubbio;
        const testo = catena.map((k, n) => (n === 0 ? `${nome(S.ingressi[k].wf)} (${S.ingressi[k].causa})`
          : `${S.ingressi[k].causa} -> ${nome(S.ingressi[k].wf)}`)).join(' -> ');
        const chiave = [...membri].sort().join('|');
        if (!cicli.has(chiave) || (certo && !cicli.get(chiave).certo)) {
          cicli.set(chiave, { certo, membri: membri.map(nome), catena: testo,
            motivo: S.ciclo.motivo === 'limite' ? `oltre ${LIMITE_ISCRIZIONI} ingressi` : (dubbio ?? 'configurazione ripetuta') });
        }
        return;
      }
      if (esito !== 'completo') return;
      const perWf = new Map();
      S.ingressi.forEach(e => { if (e.messaggi > 0) perWf.set(e.wf, [...(perWf.get(e.wf) ?? []), e.causa]); });
      for (const [wf, cause] of perWf) if (cause.length > 1 && !interni.has(wf)) interni.set(wf, cause);
      if (!RIENTRO_ESTERNO.has(seme.kind) || rientri++ >= RIENTRI_ESTERNI_PROVATI) return;
      const primi = new Set(S.ingressi.filter(e => e.messaggi > 0).map(e => e.wf));
      const R = structuredClone(S);
      R.base = R.ingressi.length;
      R.visti = new Map();
      semina(ctx, R, seme);
      esplora(ctx, R, (F, fine) => {
        if (fine !== 'completo') return;
        F.ingressi.slice(F.base).forEach(e => {
          if (e.messaggi > 0 && primi.has(e.wf) && workflows[e.wf].trigger?.kind === seme.kind) esterni.set(e.wf, e.causa);
        });
      }, LIMITE_PERCORSI_RIENTRO);
    });
    if (!completo) troncati.push(seme.radici.map(nome).join(', '));
  }
  const inCiclo = new Set([...cicli.values()].flatMap(c => c.membri));
  const doppioni = [
    ...[...interni].filter(([wf]) => !inCiclo.has(nome(wf))).map(([wf, cause]) => ({ workflow: nome(wf), tipo: 'interno',
      dettaglio: `${nome(wf)} entra ${cause.length} volte per lo stesso contatto (${cause.join(', ')}) e ogni volta manda i suoi messaggi` })),
    ...[...esterni].filter(([wf]) => !inCiclo.has(nome(wf)) && !interni.has(wf)).map(([wf, causa]) => ({ workflow: nome(wf), tipo: 'esterno', causa })),
  ];
  return { cicli: [...cicli.values()].sort((a, b) => b.certo - a.certo), doppioni, troncati, avvii: semi.length };
}

/**
 * La sezione "Rientri e doppioni" della consegna, per chi rilegge prima di pubblicare: prima i
 * giri, poi i messaggi doppi, poi chi rimanda i messaggi se l'evento si ripete, poi i limiti.
 */
export function righeRientriDoppioni(spec) {
  const { cicli, doppioni, troncati, avvii } = simulaContatto(spec);
  const esterni = doppioni.filter(d => d.tipo === 'esterno').map(d => d.workflow);
  return [
    ...cicli.map(c => (c.certo
      ? `Giro fra workflow: ${c.catena}. Controllare prima di pubblicare: con il rientro acceso il contatto continuerebbe a girare.`
      : `Possibile giro fra workflow (${c.motivo}): ${c.catena}. Controllare prima di pubblicare se puo' succedere davvero.`)),
    ...doppioni.filter(d => d.tipo === 'interno').map(d => `Messaggi doppi: ${d.dettaglio}.`),
    ...(esterni.length ? [`Con il rientro attivo rimandano i loro messaggi se lo stesso evento si ripete per il contatto: ${esterni.join(', ')}.`] : []),
    ...(troncati.length ? [`Analisi incompleta per ${troncati.length} avvii su ${avvii}: i percorsi tagliati possono nascondere un giro, anche certo.`] : []),
  ];
}
