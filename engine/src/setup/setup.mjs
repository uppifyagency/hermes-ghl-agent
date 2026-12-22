import { slugCalendario, assertSlugLiberi, differenzeSlug, diagnosticaSlugRiusato, pianificaCalendari } from './calendari.mjs';
import { loadWorkflowLayout, layoutNames } from '../run/workflow-layout.mjs';
// Setup della location dal blocco `setup` dello spec: pipeline, fasi, tag, campi,
// calendari e form.
//
// Verificato sul campo: il PIT, che sui workflow e' in sola lettura, sui tag e sui
// campi personalizzati SCRIVE (POST → 201). Quindi questa parte del setup non deve
// stare nella checklist manuale, e non ci sta.
//
// **E nemmeno le pipeline ci stanno piu', dal 09/09/2026.** Per mesi questo file diceva
// «l'API non espone la creazione pipeline», e quella riga ha fermato la prima run su un
// cliente vero: Bluebird-movers chiedeva 9 pipeline e ne aveva 2, il compilatore si e' fermato
// con 6 errori, 0 workflow scritti. Il verdetto era falso — sesto su sei in questo repo
// (`knowledge/trappole/verdetti-sbagliati.md` §6). Provato su test-location con
// `scripts/probe-pipeline.mjs`: `POST` 201, `PUT` che aggiunge una fase 200, `DELETE` 200,
// tutto riletto dalla lista.
//
//   npm run setup -- --spec specs/acme-sailing.run-a.json          mostra cosa manca
//   npm run setup -- --spec specs/acme-sailing.run-a.json --apply  lo crea
//
// **E dal 22/09/2026 nemmeno i calendari e i form.** Era l'ultima riga della checklist
// manuale che diceva il falso: «calendari e form non hanno un percorso API». Ce l'hanno, e
// la mappa lo prova risorsa per risorsa (`knowledge/api/mappa-scrittura.md`). Sul
// calendario c'e' un dettaglio che decide tutto: con `calendarType: 'event'` il server
// **scarta** `teamMembers` senza dirlo, con `round_robin` lo tiene. Per questo il tipo di
// default qui e' `round_robin`: un calendario senza nessuno assegnato non prende
// prenotazioni, e sarebbe un asset creato e inutile.
//
// **E il form nasce con i suoi campi**, dal 22/09/2026 pomeriggio. `POST /forms/` crea il
// contenitore con `formData: {}`, e per un giorno abbiamo creduto che i campi fossero
// impossibili: `PUT /forms/{id}` risponde 404. La rotta vera e' un secondo **`POST` sullo
// stesso id**, ed e' stata catturata guardando cosa manda il builder quando premi Salva
// (`node bin/ghl.mjs ui`, cattura di rete). La forma di `formData` viene da un form
// costruito davvero nella UI e riletto: sta in `knowledge/api/forma-form.json`, e i campi
// che lo spec chiede si scelgono da li' per `tag`.
//
// Quindi niente e' inventato: il modello e' un form vero di questa piattaforma, e lo spec
// dice quali dei suoi campi tenere, con che etichetta e se obbligatori.
//
// Idempotente: confronta con quello che c'e' e crea solo il mancante, riconoscendo
// i quasi-omonimi ("no recensione" vs "no-recensione") per non creare gemelli.
import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolveRepoPath } from '../paths.mjs';
import { ROOT, ARTIFACTS, LOCATION, pit, isMain } from '../ghl/client.mjs';
import { assertSpecMatchesLocation, assertLaneCanFinish, loadAllowlist } from '../ghl/guard.mjs';
import { preflightSpec } from '../compile/compile.mjs';
import { initializeManifest, recordPhase, writeArtifactJson } from '../run/manifest.mjs';
import { acquireRunLock } from '../run/run-lock.mjs';
import { inventory } from '../ghl/discover.mjs';
import { buildRecipientPolicy, preflightRecipients } from '../run/recipient-preflight.mjs';
import { validateRecipientProposal } from '../proposal/proposal.mjs';
import { erroriValori, pianificaValori, creaValori, leggiValori } from './valori.mjs';
import { campiUtm, nomeUtm } from './utm.mjs';
import { redactBrowserBody } from '../redact.mjs';

const log = (...a) => console.log('[setup]', ...a);
const norm = (s) => String(s ?? '').trim().toLowerCase();
const loose = (s) => norm(s).replace(/[\s_-]+/g, '');

/**
 * Normalizzazione "sicura" per nomi di fase: accenti tolti, spazi attorno a "/" e "-"
 * azzerati, spazi multipli collassati, maiuscole/minuscole indifferenti. Una fase che
 * combacia SOLO dopo questa normalizzazione e' la stessa fase scritta in modo leggermente
 * diverso: si riconosce da sola, senza fermare nessuno.
 *
 * Non tocca l'identita' della pipeline: quella resta su `norm`/`loose` col blocco
 * "gemelle" piu' sotto.
 */
export const normFaseSicura = (s) => {
  let x = String(s ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '') // accenti: e' -> e (ragionevole, non perfetto)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  x = x.replace(/\s*\/\s*/g, '/').replace(/\s*-\s*/g, '-'); // spazi attorno a "/" e "-"
  return x;
};

/**
 * Normalizzazione lasca: come `normFaseSicura`, e in piu' toglie un suffisso finale fra
 * parentesi da un lato. NON basta per riconoscere una fase da sola, e non si usa per
 * quello: la revisione del 23/09/2026 ha trovato il motivo. "Colloquio" e "Colloquio
 * (annullato)" combaciano qui, ma il secondo puo' essere apposta una fase diversa (uno
 * stato "annullato"/"posticipato"/eccetera), e trattarli come la stessa fase creerebbe un
 * danno silenzioso peggiore di quello che si voleva risolvere.
 *
 * Serve solo a SEGNALARE il sospetto (`fasiDaConfermare`) e fermare il setup: e' cosi'
 * che si e' scoperto per la prima volta il caso, sulla fase Northwind Realty "3° colloquio /
 * colloquio convalida" contro "... (due calendari)" del 22/09/2026 — li' il suffisso era
 * innocuo, ma il codice non puo' saperlo da solo, quindi non decide piu' al posto di
 * nessuno: si ferma e dice il nome esatto da copiare nello spec.
 */
export const normFaseLasca = (s) => normFaseSicura(s).replace(/\s*\([^()]*\)\s*$/, '').trim();

/**
 * Confronta le pipeline richieste con quelle della location: cosa manca, cosa si estende,
 * quali fasi sono gia' li' sotto un nome diverso solo per maiuscole/spazi/accenti
 * (`fasiRiconosciute`, non si crea nulla), e i due modi in cui la risposta sarebbe una
 * scelta a caso: `fasiAmbigue` (piu' fasi esistenti combaciano allo stesso modo) e
 * `fasiDaConfermare` (combaciano solo togliendo un suffisso fra parentesi, che puo'
 * portare un significato). In entrambi i casi chi chiama si ferma: non si sceglie al
 * posto di nessuno.
 *
 * Estratta da `setup()` per essere provata senza rete.
 */
export function pianificaFasiPipeline(wantedPipelines, existingPipelines) {
  const pipes = { daCreare: [], daEstendere: [], ok: [] };
  const fasiRiconosciute = [];
  const fasiAmbigue = [];
  const fasiDaConfermare = [];
  for (const p of wantedPipelines || []) {
    const hit = (existingPipelines || []).find((x) => norm(x.name) === norm(p.name));
    if (!hit) {
      pipes.daCreare.push(p);
      continue;
    }
    const mancanti = [];
    for (const s of p.stages) {
      if (hit.stages.some((x) => norm(x.name) === norm(s))) continue; // gia' cosi' com'e' richiesta
      const sicure = hit.stages.filter((x) => normFaseSicura(x.name) === normFaseSicura(s));
      if (sicure.length > 1) {
        fasiAmbigue.push({ pipeline: hit.name, richiesta: s, candidati: sicure.map((c) => c.name) });
        continue;
      }
      if (sicure.length === 1) {
        fasiRiconosciute.push({ pipeline: hit.name, richiesta: s, esistente: sicure[0].name });
        continue;
      }
      const lasche = hit.stages.filter((x) => normFaseLasca(x.name) === normFaseLasca(s));
      if (lasche.length) {
        fasiDaConfermare.push({ pipeline: hit.name, richiesta: s, candidati: lasche.map((c) => c.name) });
        continue;
      }
      mancanti.push(s);
    }
    if (mancanti.length) pipes.daEstendere.push({ hit, wanted: p, mancanti });
    else pipes.ok.push(hit.name);
  }
  return { pipes, fasiRiconosciute, fasiAmbigue, fasiDaConfermare };
}

/**
 * Il cancello su cio' che il codice non puo' decidere da solo: non si sceglie al posto
 * di nessuno. Separata da
 * `pianificaFasiPipeline` per essere provata da sola, senza tirare in ballo `setup()` e
 * quindi la rete.
 */
export function assertFasiRisolte({ fasiAmbigue = [], fasiDaConfermare = [] } = {}) {
  const problemi = [
    ...fasiAmbigue.map((f) =>
      `- "${f.richiesta}" nella pipeline "${f.pipeline}" e' ambigua: corrisponde a piu' fasi esistenti (${f.candidati.join(' / ')}). Correggi il nome nello spec.`
    ),
    ...fasiDaConfermare.map((f) =>
      `- "${f.richiesta}" nella pipeline "${f.pipeline}" combacia con una fase esistente solo togliendo un suffisso fra parentesi: ${f.candidati.map((c) => `"${c}"`).join(' / ')}. ` +
      `Potrebbe essere apposta una fase diversa (es. uno stato "annullato"): non si crea e non si assume uguale. ` +
      `Se e' la stessa fase, usa ${f.candidati.length > 1 ? 'uno di questi nomi esatti' : 'questo nome esatto'} nello spec: ${f.candidati.map((c) => `"${c}"`).join(' / ')}.`
    ),
  ];
  if (!problemi.length) return;
  throw new Error(`setup fermo: ${problemi.length} fasi da chiarire prima di continuare (niente scelte a caso):\n${problemi.join('\n')}`);
}

const DATA_TYPES = new Set(['TEXT', 'LARGE_TEXT', 'NUMERICAL', 'DATE', 'CHECKBOX', 'SINGLE_OPTIONS', 'MULTIPLE_OPTIONS', 'PHONE', 'MONETORY']);

// Verificato provandolo: questi tipi rifiutano la creazione senza un array `options`
// non vuoto (CHECKBOX → 400 "Either options or picklistOptionsImage should exists",
// SINGLE_OPTIONS → 422 "options must contain at least 1 elements").
const NEEDS_OPTIONS = new Set(['CHECKBOX', 'SINGLE_OPTIONS', 'MULTIPLE_OPTIONS', 'RADIO']);

/** Le fasce orarie nel formato che il server rilegge: giorni ISO, ore intere e minuti. */
export function orariCalendario(hours) {
  const giorni = hours?.days || [1, 2, 3, 4, 5];
  const [daOra, daMin] = String(hours?.from || '09:00').split(':').map(Number);
  const [aOra, aMin] = String(hours?.to || '18:00').split(':').map(Number);
  return giorni.map((d) => ({
    daysOfTheWeek: [d],
    hours: [{ openHour: daOra, openMinute: daMin || 0, closeHour: aOra, closeMinute: aMin || 0 }],
  }));
}

/**
 * Il corpo del calendario, nella forma provata il 22/09/2026 e riletta campo per campo.
 *
 * Il tipo `event` scarta `teamMembers`. Il link pubblico per slug usa `widgetSlug`,
 * non il solo `slug`, come verificato con valori distinti sulla location di test.
 */
export function corpoCalendario(c, userIds) {
  const durata = Number(c.duration_minutes ?? 30);
  const slug = slugCalendario(c, LOCATION);
  return {
    locationId: LOCATION,
    name: c.name,
    slug,
    widgetSlug: slug,
    ...(c.description ? { description: c.description } : {}),
    calendarType: c.type || 'round_robin',
    widgetType: 'classic',
    eventTitle: c.event_title || `${c.name} · {{contact.name}}`,
    eventColor: c.color || '#0FE0A3',
    slotDuration: durata, slotDurationUnit: 'mins',
    slotInterval: Number(c.interval_minutes ?? durata), slotIntervalUnit: 'mins',
    slotBuffer: Number(c.buffer_minutes ?? 0), slotBufferUnit: 'mins',
    appoinmentPerSlot: 1,
    allowBookingAfter: Number(c.booking_after_hours ?? 1), allowBookingAfterUnit: 'hours',
    allowBookingFor: Number(c.booking_window_days ?? 30), allowBookingForUnit: 'days',
    autoConfirm: c.auto_confirm !== false,
    allowReschedule: true,
    allowCancellation: true,
    openHours: orariCalendario(c.hours),
    isActive: true,
    ...(userIds.length ? { teamMembers: userIds.map((userId, i) => ({ userId, priority: 0.5, isPrimary: i === 0 })) } : {}),
  };
}

/*
 * I campi di un form. Il modello e' una cattura, non uno schema inventato: ogni voce di
 * `fields` qui sotto viene da un form costruito nella UI di questa piattaforma e riletto
 * con `GET /forms/{id}`. Lo spec sceglie per `tag`.
 */
const FORMA_FORM = JSON.parse(readFileSync(join(ROOT, 'knowledge/api/forma-form.json'), 'utf8'));
const TAG_FORM = new Set(FORMA_FORM.formData.form.fields.map((f) => f.tag).filter(Boolean));

/**
 * Il `formData` da mandare al salvataggio, con i soli campi che lo spec ha chiesto.
 *
 * `button` e `header` non sono campi da compilare ma pezzi del form (il bottone di invio e
 * il blocco legale): restano sempre, altrimenti nasce un form senza modo di inviarlo.
 */
export function formDataConCampi(campiChiesti) {
  const modello = JSON.parse(JSON.stringify(FORMA_FORM.formData));
  const perTag = new Map(modello.form.fields.map((f) => [f.tag, f]));
  const strutturali = modello.form.fields.filter((f) => ['button', 'header'].includes(f.tag));
  const scelti = [];
  for (const c of campiChiesti) {
    const base = perTag.get(c.tag);
    if (!base) continue;
    scelti.push({
      ...base,
      ...(c.label ? { label: c.label } : {}),
      ...(c.placeholder ? { placeholder: c.placeholder } : {}),
      required: c.required === true,
    });
  }
  modello.form.fields = [...scelti, ...strutturali];
  return modello;
}

/*
 * Raddoppia da 1,5 s: il ritardo normale dopo il 201 si chiude al secondo tentativo e
 * paga gli stessi 1,5 s di prima, un form che si rilegge subito non aspetta niente. Il
 * 400 dell'08/10 (H1008A1) e' durato oltre i 6 s della vecchia pausa fissa: qui la
 * finestra arriva a 22,5 s prima di dichiararlo fallito.
 */
const PAUSE_FORM = [1500, 3000, 6000, 12000];
const dormi = (ms) => new Promise((res) => setTimeout(res, ms));

export async function leggiForm(pit, { id, location }, accetta, { pause = PAUSE_FORM, attendi = dormi } = {}) {
  let status = null;
  let corpo = null;
  for (let tentativo = 0; tentativo <= pause.length; tentativo++) {
    if (tentativo > 0) await attendi(pause[tentativo - 1]);
    const lettura = await pit('GET', `/forms/${id}?locationId=${location}`);
    status = lettura.status;
    corpo = lettura.ok ? null : redactBrowserBody(typeof lettura.data === 'string' ? lettura.data : JSON.stringify(lettura.data ?? null), 600);
    const doc = lettura.ok ? lettura.data?.form ?? null : null;
    if (doc && accetta(doc)) return { doc, status, corpo: null };
  }
  return { doc: null, status, corpo };
}

/**
 * La rilettura del form appena creato. Il form non si rilegge subito: la prima GET dopo
 * il 201 torna vuota, la seconda no. Senza attesa il setup dichiarava fallito un form che
 * esisteva (visto il 22/09/2026 alla prima prova), e una ri-run ne avrebbe creato un doppione.
 */
export async function rileggiFormCreato(pit, { id, name, location }, opzioni) {
  const { doc, status, corpo } = await leggiForm(pit, { id, location }, (d) => norm(d.name) === norm(name), opzioni);
  if (doc) return { letto: doc, fallito: null };
  const tentativi = (opzioni?.pause ?? PAUSE_FORM).length + 1;
  const lista = await pit('GET', `/forms/?locationId=${location}&limit=100`);
  const vistoInLista = lista.ok && Array.isArray(lista.data?.forms)
    ? lista.data.forms.some((x) => (x._id ?? x.id) === id && norm(x.name) === norm(name))
    : null;
  const diagnosi = { true: 'presente in lista con stesso id e nome', false: 'assente dalla lista', null: `lista non letta (${lista.status})` }[vistoInLista];
  return {
    letto: null,
    fallito: {
      kind: 'form-readback', name, id, status, corpo, vistoInLista,
      error: `201 ma il form non si rilegge dopo ${tentativi} tentativi (ultima GET ${status}); ${diagnosi} (diagnosi: la lista non prova che il form sia usabile)`,
    },
  };
}

function diff(wanted, existing) {
  const missing = [];
  const reused = [];
  for (const w of wanted) {
    const name = typeof w === 'string' ? w : w.name;
    const hit = existing.find((e) => norm(e) === norm(name))
      || existing.find((e) => loose(e) === loose(name));
    if (hit) {
      if (norm(hit) !== norm(name)) reused.push({ wanted: name, existing: hit });
    } else {
      missing.push(w);
    }
  }
  return { missing, reused };
}

async function readCollection(path, key) {
  const response = await pit('GET', path);
  if (!response.ok) throw new Error(`read-back ${key} fallito: ${response.status}`);
  const collection = response.data?.[key] ?? response.data;
  if (!Array.isArray(collection)) throw new Error(`read-back ${key} inatteso: array assente`);
  return collection;
}

async function waitForCollection(path, key, predicate, attempts = 8, pause = 1500) {
  let last = [];
  for (let attempt = 1; attempt <= attempts; attempt++) {
    last = await readCollection(path, key);
    if (predicate(last)) return last;
    if (attempt < attempts) await new Promise((resolvePromise) => setTimeout(resolvePromise, pause));
  }
  return last;
}

export async function setup(spec, { apply = false, inventario = null, standardVendite = false } = {}) {
  try {
    assertSpecMatchesLocation(ROOT, LOCATION, spec?.client);
  } catch (error) {
    if (apply) throw error;
    log(`⚠ ${String(error.message || error).split('\n')[0]} (dry-run)`);
  }
  const preflightErrors = preflightSpec(spec, { root: ROOT, requireSourceHash: apply, requireClientSource: apply });
  if (preflightErrors.length) {
    throw new Error(
      'preflight spec bloccante: nessuna mutazione di setup eseguita.\n' +
      preflightErrors.map((error) => `- ${error}`).join('\n')
    );
  }
  const inv = inventario ?? await inventory();
  const proposalFile = join(ARTIFACTS, `proposal.run-${spec.run || 'A'}.json`);
  const proposal = existsSync(proposalFile) ? JSON.parse(readFileSync(proposalFile, 'utf8')) : null;
  const allowRule = loadAllowlist(ROOT)[LOCATION] || {};
  const recipientPolicy = buildRecipientPolicy({ spec, env: process.env, allowlistRule: allowRule });
  const testSetupDefaultsAllowed = process.env.GHL_TEST_SETUP_DEFAULT_OPTIONS === '1'
    && allowRule.environment === 'virgin-test';
  const proposalErrors = proposal ? validateRecipientProposal(proposal, {
    client: process.env.GHL_CLIENT || 'default',
    locationId: LOCATION,
    companyId: inv.location?.companyId,
    run: spec.run || 'A',
  }) : [];
  const recipientPreflight = preflightRecipients({
    spec,
    inventory: inv,
    proposal: proposalErrors.length && proposalErrors.some((error) => !/selezione non approvata/.test(error)) ? null : proposal,
    policy: recipientPolicy,
  });
  if (recipientPreflight.hasBlockers) {
    log(`⚠ preflight destinatari: ${recipientPreflight.blocked.length} item in hold/block; il setup prepara solo asset, non workflow.`);
  }
  const want = spec.setup || {};
  const setupShapeErrors = [];
  const duplicateNames = (values, label) => {
    const seen = new Set();
    for (const value of values) {
      const name = typeof value === 'string' ? value : value?.name;
      const key = norm(name);
      if (!key) continue;
      if (seen.has(key)) setupShapeErrors.push(`${label} duplicato: "${name}"`);
      seen.add(key);
    }
  };
  duplicateNames(want.tags || [], 'tag');
  duplicateNames(want.custom_fields || [], 'campo custom');
  duplicateNames(want.pipelines || [], 'pipeline');
  for (const pipeline of want.pipelines || []) duplicateNames(pipeline?.stages || [], `fase pipeline "${pipeline?.name || '(senza nome)'}"`);
  duplicateNames(want.lost_reasons || [], 'lost reason');
  duplicateNames(want.calendars || [], 'calendario');
  duplicateNames(want.forms || [], 'form');
  for (const c of want.calendars || []) {
    try { slugCalendario(c, LOCATION); } catch (error) { setupShapeErrors.push(error.message); }
    if (!c?.name) setupShapeErrors.push('calendario senza "name"');
    const durata = c?.duration_minutes;
    if (durata !== undefined && (!Number.isInteger(durata) || durata < 5 || durata > 480)) {
      setupShapeErrors.push(`calendario "${c.name}": duration_minutes deve essere un intero fra 5 e 480, non ${JSON.stringify(durata)}`);
    }
    if (c?.type && !['round_robin', 'event'].includes(c.type)) {
      setupShapeErrors.push(`calendario "${c.name}": type "${c.type}" sconosciuto (round_robin | event)`);
    }
    if (c?.users && !Array.isArray(c.users)) setupShapeErrors.push(`calendario "${c.name}": "users" deve essere una lista di nomi`);
  }
  for (const f of want.forms || []) {
    const nomeForm = typeof f === 'string' ? f : f?.name;
    if (!nomeForm) setupShapeErrors.push('form senza "name"');
    for (const c of (typeof f === 'object' && f?.fields) || []) {
      if (!c?.tag) setupShapeErrors.push(`form "${nomeForm}": un campo senza "tag"`);
      else if (!TAG_FORM.has(c.tag)) {
        setupShapeErrors.push(
          `form "${nomeForm}": campo "${c.tag}" sconosciuto. `
          + `Quelli provati sono: ${[...TAG_FORM].filter((t) => !['button', 'header'].includes(t)).join(', ')}`
        );
      }
    }
  }
  setupShapeErrors.push(...erroriValori(want.custom_values || []));
  if (setupShapeErrors.length) {
    throw new Error(`preflight setup bloccante:\n${setupShapeErrors.map((error) => `- ${error}`).join('\n')}`);
  }

  // --- TAG ---
  const tags = diff(want.tags || [], inv.tags || []);
  log(`tag: ${(want.tags || []).length} richiesti, ${tags.missing.length} da creare`);
  for (const r of tags.reused) log(`  ↺ "${r.wanted}" → riuso "${r.existing}"`);
  for (const t of tags.missing) log(`  + ${t}`);

  // --- CAMPI PERSONALIZZATI ---
  const fields = { missing: [], reused: [] };
  for (const f of want.custom_fields || []) {
    const modello = f.model || 'contact';
    if (standardVendite && nomeUtm(f)) continue;
    const nomi = (inv.customFields || []).filter(e => (e.model || 'contact') === modello).map(e => e.name);
    const confronto = diff([f], nomi);
    fields.missing.push(...confronto.missing);
    fields.reused.push(...confronto.reused);
  }
  const utm = standardVendite ? campiUtm(want.custom_fields || [], inv.customFields || []) : null;
  if (utm) {
    fields.missing.push(...utm.daCreare);
    log(`UTM standard contatto e opportunità: ${utm.aggiungi.length} aggiuntivi, ${utm.presenti.length} già presenti`);
  }
  log(`campi: ${(want.custom_fields || []).length + (utm?.aggiungi.length || 0)} richiesti, ${fields.missing.length} da creare`);
  for (const r of fields.reused) log(`  ↺ "${r.wanted}" → riuso "${r.existing}"`);
  for (const f of fields.missing) log(`  + ${f.name} (${f.dataType}, ${f.model || 'contact'})`);

  // --- CALENDARI ---
  let calendars = { missing: [], reused: [], senzaAssegnatari: [] };
  const calendarDiagnostics = [];
  if ((want.calendars || []).length) {
    const response = await pit('GET', `/calendars/?locationId=${LOCATION}`);
    if (!response.ok || !Array.isArray(response.data?.calendars)) throw new Error('lista calendari non leggibile: collisioni slug non verificabili');
    const live = response.data.calendars;
    calendars = { ...pianificaCalendari(want.calendars, live), senzaAssegnatari: [] };
    assertSlugLiberi(calendars.missing, live, LOCATION);
    for (const reused of calendars.reused) {
      const wanted = want.calendars.find(c => norm(c.name) === norm(reused.wanted));
      const matches = live.filter(c => norm(c.name) === norm(reused.existing));
      if (matches.length !== 1) throw new Error(`calendario riusato "${reused.existing}" non identifica un oggetto live`);
      const response = await pit('GET', `/calendars/${matches[0].id}`);
      if (!response.ok || !response.data?.calendar) throw new Error(`calendario riusato "${reused.existing}" non rileggibile`);
      calendarDiagnostics.push(...diagnosticaSlugRiusato(wanted, response.data.calendar, LOCATION));
      // Un calendario creato quando le persone non erano ancora utenti resta senza
      // assegnatari e non prende prenotazioni. Si riempie solo se e' vuoto: una squadra
      // scelta da una persona non si tocca.
      if (!(response.data.calendar.teamMembers || []).length && (wanted.users || []).length) {
        const nomi = wanted.users.map((nome) => want.user_map?.[nome] ?? nome);
        const risolti = nomi.map((nome) => (inv.users || []).find((x) => norm(x.name) === norm(nome))
          || (inv.users || []).find((x) => loose(x.name) === loose(nome)));
        // Lo slug del PUT passa dal controllo dei calendari nuovi. Il widgetSlug del calendario stesso non e' una collisione.
        if (risolti.every(Boolean) && response.data.calendar.slug == null) assertSlugLiberi([wanted], live.filter((row) => row.id !== matches[0].id), LOCATION);
        if (risolti.every(Boolean)) calendars.senzaAssegnatari.push({ name: response.data.calendar.name, id: matches[0].id, userIds: risolti.map((u) => u.id),
          // Senza assegnatari GHL non salva `slug`: arriva adesso, insieme alla squadra.
          ...(response.data.calendar.slug == null ? { slug: slugCalendario(wanted, LOCATION) } : {}) });
        else calendarDiagnostics.push(`calendario riusato "${reused.existing}" (${matches[0].id}): senza assegnatari, e ${nomi.filter((_, i) => !risolti[i]).map((n) => `"${n}"`).join(', ')} non e' utente della location. Non prende prenotazioni finche' non lo assegni.`);
      }
    }
  }
  if ((want.calendars || []).length) {
    log(`calendari: ${(want.calendars || []).length} richiesti, ${calendars.missing.length} da creare`);
    for (const r of calendars.reused) log(`  ↺ "${r.wanted}" → riuso "${r.existing}"`);
    for (const c of calendars.missing) log(`  + ${c.name} (${c.duration_minutes ?? 30} min, ${c.type || 'round_robin'})`);
    for (const c of calendars.senzaAssegnatari) log(`  ↑ ${c.name}: + ${c.userIds.length} assegnatari`);
  }

  // --- FORM ---
  const wantForms = (want.forms || []).map((f) => (typeof f === 'string' ? { name: f } : f));
  const forms = diff(wantForms, (inv.forms || []).map((f) => f.name));
  for (const wanted of wantForms.filter((f) => !forms.missing.includes(f))) {
    const matches = (inv.forms || []).filter((f) => loose(f.name) === loose(wanted.name));
    if (matches.length !== 1) throw new Error(`form riusato "${wanted.name}" non identifica un solo oggetto nell'inventario`);
    const existing = matches[0];
    const id = existing._id ?? existing.id;
    if (!id) throw new Error(`form riusato "${wanted.name}" senza id nell'inventario`);
    const { doc, status } = await leggiForm(pit, { id, location: LOCATION }, (d) =>
      (d._id ?? d.id) === id && norm(d.name) === norm(existing.name));
    if (!doc) throw new Error(`form riusato "${wanted.name}" non rileggibile con stesso id e nome (GET ${status})`);
    const fields = doc.formData?.form?.fields || [];
    for (const field of wanted.fields || []) {
      const candidates = Array.isArray(fields) ? fields.filter((f) => f.tag === field.tag) : [];
      if (candidates.length !== 1) throw new Error(`form riusato "${wanted.name}": campo "${field.tag}" assente o ambiguo`);
      for (const key of ['label', 'required', 'placeholder']) {
        if (Object.hasOwn(field, key) && candidates[0][key] !== field[key]) {
          throw new Error(`form riusato "${wanted.name}": campo "${field.tag}" diverso per ${key}`);
        }
      }
    }
  }
  if (wantForms.length) {
    log(`form: ${wantForms.length} richiesti, ${forms.missing.length} da creare`);
    for (const r of forms.reused) log(`  ↺ "${r.wanted}" → riuso "${r.existing}"`);
    for (const f of forms.missing) {
      log(`  + ${f.name}${f.fields?.length ? ` (${f.fields.length} campi: ${f.fields.map((c) => c.tag).join(', ')})` : ' (nessun campo dichiarato: nasce vuoto)'}`);
    }
  }

  // --- CUSTOM VALUE (src/setup/valori.mjs) ---
  // l'inventario porta solo id e nome: il valore attuale si legge qui, solo se serve
  const valoriEsistenti = (want.custom_values || []).length ? await leggiValori(pit, LOCATION) : [];
  const customValues = pianificaValori(want.custom_values || [], valoriEsistenti);
  if ((want.custom_values || []).length) {
    log(`custom value: ${(want.custom_values || []).length} richiesti, ${customValues.missing.length} da creare`);
    for (const r of customValues.reused) log(`  ↺ "${r.wanted}" → riuso "${r.existing}"`);
    for (const v of customValues.missing) log(`  + ${v.name}`);
  }

  // --- PIPELINE E FASI ---
  //
  // Il confronto e' sul nome normalizzato, la stessa `norm` del compilatore: cosi' una
  // pipeline che c'e' con maiuscole diverse viene riusata, non duplicata.
  const manual = [...calendarDiagnostics, ...(utm?.note || [])];
  for (const d of customValues.diversi) {
    manual.push(`custom value "${d.name}" esiste gia' con valore ${JSON.stringify(d.attuale)}, lo spec chiede ${JSON.stringify(d.voluto)}: non sovrascritto, decidere a mano quale tenere.`);
  }
  const lostReasons = { missing: [], reused: [], existing: [] };
  const wantedLostReasons = want.lost_reasons || [];
  if (wantedLostReasons.length) {
    try {
      const existingLostReasons = await readCollection(
        `/opportunities/lost-reason?locationId=${LOCATION}`,
        'lostReasons',
      );
      const existingNames = existingLostReasons.map((item) => item?.name).filter(Boolean);
      const found = diff(wantedLostReasons, existingNames);
      lostReasons.missing = found.missing;
      lostReasons.reused = found.reused;
      lostReasons.existing = existingLostReasons;
      log(`lost reason: ${wantedLostReasons.length} richiesti, ${found.missing.length} da creare`);
      for (const item of found.reused) log(`  ↺ "${item.wanted}" → riuso "${item.existing}"`);
      for (const name of found.missing) log(`  + ${name}`);
    } catch (error) {
      if (apply) throw new Error(`setup fermo: lista lost reason non leggibile (${String(error.message || error).slice(0, 160)})`);
      manual.push('lost reason: lista non leggibile, impossibile verificare cosa esiste gia\'.');
    }
  }
  const { pipes, fasiRiconosciute, fasiAmbigue, fasiDaConfermare } = pianificaFasiPipeline(want.pipelines || [], inv.pipelines || []);
  // Ci si ferma sempre, anche in dry-run: un piano costruito scegliendo a caso fra due fasi,
  // o assumendo che un suffisso fra parentesi sia innocuo, non e' un piano su cui fidarsi.
  assertFasiRisolte({ fasiAmbigue, fasiDaConfermare });
  log(`pipeline: ${(want.pipelines || []).length} richieste, ${pipes.daCreare.length} da creare, ${pipes.daEstendere.length} da estendere`);
  for (const p of pipes.daCreare) log(`  + ${p.name} (${p.stages.length} fasi)`);
  for (const e of pipes.daEstendere) log(`  ↑ ${e.hit.name}: + ${e.mancanti.join(', ')}`);
  if (fasiRiconosciute.length) {
    log(`fasi riconosciute (nome diverso solo per maiuscole/spazi/accenti, nessuna fase creata): ${fasiRiconosciute.length}`);
    for (const f of fasiRiconosciute) log(`  ↺ "${f.richiesta}" → riuso "${f.esistente}" (pipeline "${f.pipeline}")`);
  }

  /*
   * Il doppione quasi-omonimo, che e' il modo in cui creare pipeline fa danno.
   *
   * Sul primo cliente vero lo spec chiedeva `Pipeline Richieste di Preventivo` mentre la
   * location aveva `Richieste di Preventivo`: il confronto esatto non combacia, e senza
   * questo cancello `--apply` avrebbe creato due pipeline gemelle nel CRM del cliente, con
   * i workflow attaccati a quella sbagliata e le opportunita' vere nell'altra. Il difetto
   * non e' recuperabile in silenzio: le pipeline si cancellano, ma solo se sono vuote.
   *
   * `loose` toglie spazi, trattini e underscore; qui in piu' si toglie un `Pipeline ` in
   * testa, che e' l'abbellimento che un modello aggiunge leggendo un titolo di sezione, e
   * (dal 23/09/2026) si passa prima da `normFaseLasca` per accenti e un suffisso finale fra
   * parentesi: lo stesso scarto visto sulle fasi di Northwind Realty puo' capitare anche al nome
   * di una pipeline, e senza questo passaggio ci passava sotto silenzioso.
   * Non si sceglie al posto di nessuno: si blocca e si dice quale nome usare.
   */
  const senzaPrefisso = (x) => loose(normFaseLasca(String(x)).replace(/^\s*pipeline\s+/i, ''));
  const gemelle = [];
  for (const p of pipes.daCreare) {
    const simile = (inv.pipelines || []).find((x) => senzaPrefisso(x.name) === senzaPrefisso(p.name));
    if (simile) gemelle.push({ spec: p.name, location: simile.name });
  }
  if (gemelle.length) {
    log(`\n✗ ${gemelle.length} pipeline dello spec sono quasi-omonime di una che esiste gia':`);
    for (const g of gemelle) log(`  spec "${g.spec}"  ≠  location "${g.location}"`);
    log('  Crearle farebbe due pipeline gemelle sul CRM del cliente: i workflow finirebbero');
    log('  su una e le opportunita\' vere sull\'altra. La location e\' la fonte di verita\':');
    log('  correggi i nomi NELLO SPEC, non rinominare le fasi del cliente.');
    if (apply) {
      throw new Error(
        `setup fermo: ${gemelle.length} pipeline quasi-omonime. ` +
        gemelle.map((g) => `"${g.spec}" → usa "${g.location}"`).join('; ')
      );
    }
  }

  if (!apply && lostReasons.missing.length) {
    manual.push(`${lostReasons.missing.length} lost reason da creare con --apply: ${lostReasons.missing.join(' | ')}`);
  }
  for (const o of want.process_owners || []) {
    if (!(inv.users || []).some((u) => norm(u.name) === norm(o.name) || loose(u.name) === loose(o.name))) {
      manual.push(`utente "${o.name}" (${o.role}) non esiste: invitarlo alla location e rimapparlo.`);
    }
  }

  if (manual.length) {
    log(`\n☐ da fare a mano (${manual.length}):`);
    manual.forEach((m) => log('  - ' + m));
  }

  if (!apply) {
    log('\ndry-run: nulla e\' stato creato. Aggiungi --apply.');
    return { pipes, tags, fields, lostReasons, calendars, forms, customValues, manual, recipientPreflight, fasiRiconosciute, created: null };
  }

  // --- SCRITTURA ---
  const created = { pipelines: [], stages: [], tags: [], fields: [], lostReasons: [], calendars: [], forms: [], customValues: [], failed: [] };

  /*
   * Le pipeline vanno per prime: il compilatore risolve i nomi di fase contro l'inventario,
   * quindi una fase creata dopo il piano non serve a niente. E `implement` rilegge
   * l'inventario dopo il setup proprio per questo.
   *
   * ⚠ La lista e' a CONSISTENZA DIFFERITA. Una rilettura subito dopo il 201 torna senza la
   * pipeline appena creata, e due esecuzioni identiche del probe hanno dato esiti opposti a
   * due minuti di distanza. E' quasi certamente cosi' che nacque il verdetto sbagliato:
   * `POST`, rilettura immediata, niente, «non si crea». Serve una rilettura con attesa —
   * `inventory()` la rifa' comunque a valle, ma qui va confermato che l'oggetto esista
   * prima di dire che e' stato creato, perche' su questa API un 201 non e' una prova.
   */
  const attendiPipeline = async (predicato, tentativi = 8, pausa = 1500) => {
    for (let i = 1; i <= tentativi; i++) {
      const r = await pit('GET', `/opportunities/pipelines?locationId=${LOCATION}`);
      const hit = predicato(r.data?.pipelines || []);
      if (hit) return hit;
      if (i < tentativi) await new Promise((res) => setTimeout(res, pausa));
    }
    return null;
  };

  for (const p of pipes.daCreare) {
    const r = await pit('POST', '/opportunities/pipelines', {
      body: {
        name: p.name,
        locationId: LOCATION,
        stages: p.stages.map((name, i) => ({ name, position: i })),
        showInFunnel: true,
        showInPieChart: false,
      },
    });
    if (!r.ok) {
      created.failed.push({ kind: 'pipeline', name: p.name, status: r.status, error: JSON.stringify(r.data).slice(0, 200) });
      log(`✗ pipeline "${p.name}": ${r.status}`);
      continue;
    }
    const vera = await attendiPipeline((l) => l.find((x) => norm(x.name) === norm(p.name)));
    if (!vera) {
      // 201 e poi niente nella lista: e' la trappola dei trigger (`firebaseDoc: null`)
      // vista sulle pipeline. Non si dichiara creato quello che non si rilegge.
      created.failed.push({ kind: 'pipeline', name: p.name, status: r.status, error: '201 ma non riletta dalla lista dopo 12s' });
      log(`✗ pipeline "${p.name}": creata con ${r.status} ma NON riletta. Controllala a mano prima di rilanciare.`);
      continue;
    }
    const nomiVeri = (vera.stages || []).map((x) => x.name);
    const mancano = p.stages.filter((x) => !nomiVeri.some((y) => norm(y) === norm(x)));
    created.pipelines.push({ name: vera.name, id: vera.id, stages: nomiVeri });
    log(`✓ pipeline "${vera.name}" (${vera.id}) — ${nomiVeri.length} fasi`);
    if (mancano.length) {
      created.failed.push({ kind: 'pipeline-stages', name: p.name, error: `fasi non arrivate: ${mancano.join(', ')}` });
      log(`✗ "${vera.name}": ${mancano.length} fasi richieste non sono nella rilettura → ${mancano.join(', ')}`);
    }
  }

  /*
   * Estendere una pipeline che esiste, e qui ci sono le due trappole del payload, pagate
   * in `scripts/probe-pipeline.mjs`:
   *
   *   - rimandare l'oggetto riletto tale e quale → 422 «property id should not exist»,
   *     e poi `dateAdded`, `dateUpdated`, `locationId`. Il PUT vuole solo i modificabili.
   *   - omettere l'`id` delle fasi esistenti → le RICREA, e le opportunita' che ci stanno
   *     dentro si staccano. Su una location cliente sarebbe un danno silenzioso.
   */
  for (const e of pipes.daEstendere) {
    const base = (e.hit.stages || []).map((s, i) => ({ id: s.id, name: s.name, position: i }));
    if (base.some((s) => !s.id)) {
      created.failed.push({ kind: 'pipeline-stages', name: e.hit.name, error: 'una fase esistente non ha id: il PUT la ricreerebbe, mi fermo' });
      log(`✗ "${e.hit.name}": una fase esistente non ha id. Non tocco la pipeline: il PUT staccherebbe le opportunita'.`);
      continue;
    }
    const stages = [...base, ...e.mancanti.map((name, i) => ({ name, position: base.length + i }))];
    const r = await pit('PUT', `/opportunities/pipelines/${e.hit.id}?locationId=${LOCATION}`, {
      body: { name: e.hit.name, stages, showInFunnel: true, showInPieChart: false },
    });
    if (!r.ok) {
      created.failed.push({ kind: 'pipeline-stages', name: e.hit.name, status: r.status, error: JSON.stringify(r.data).slice(0, 200) });
      log(`✗ "${e.hit.name}" + ${e.mancanti.length} fasi: ${r.status}`);
      continue;
    }
    const vera = await attendiPipeline((l) => {
      const x = l.find((y) => y.id === e.hit.id);
      return x && e.mancanti.every((m) => (x.stages || []).some((s) => norm(s.name) === norm(m))) ? x : null;
    });
    if (!vera) {
      created.failed.push({ kind: 'pipeline-stages', name: e.hit.name, status: r.status, error: `200 ma le fasi non sono nella rilettura: ${e.mancanti.join(', ')}` });
      log(`✗ "${e.hit.name}": ${r.status} ma le fasi nuove non si rileggono.`);
      continue;
    }
    const stageIds = stageIdsAggiunti(vera, base, e.mancanti);
    created.stages.push({ pipeline: vera.name, id: vera.id, aggiunte: e.mancanti, stageIds });
    log(`✓ "${vera.name}" + ${e.mancanti.length} fasi → ${(vera.stages || []).map((s) => s.name).join(' → ')}`);
  }

  for (const name of lostReasons.missing) {
    const r = await pit('POST', '/opportunities/lost-reason', {
      body: { locationId: LOCATION, name },
    });
    const id = r.data?._id ?? r.data?.id ?? r.data?.lostReason?._id ?? r.data?.lostReason?.id;
    if (r.ok && id) {
      created.lostReasons.push({ name, id });
      log(`✓ lost reason "${name}" (${id})`);
    } else {
      created.failed.push({ kind: 'lost-reason', name, status: r.status, error: r.ok ? 'ID non restituito' : JSON.stringify(r.data).slice(0, 200) });
      log(`✗ lost reason "${name}": ${r.status}${r.ok ? ' (ID assente)' : ''}`);
    }
  }

  for (const name of tags.missing) {
    const r = await pit('POST', `/locations/${LOCATION}/tags`, { body: { name } });
    if (r.ok) {
      created.tags.push(r.data?.tag?.name ?? name);
      log(`✓ tag "${name}"`);
    } else {
      created.failed.push({ kind: 'tag', name, status: r.status, error: JSON.stringify(r.data).slice(0, 200) });
      log(`✗ tag "${name}": ${r.status}`);
    }
  }

  if (tags.missing.length) {
    try {
      const presenti = await waitForCollection(
        `/locations/${LOCATION}/tags`,
        'tags',
        (list) => tags.missing.every((wanted) => list.some((item) => norm(item?.name ?? item) === norm(wanted))),
      );
      for (const wanted of tags.missing) {
        if (!presenti.some((item) => norm(item?.name ?? item) === norm(wanted))) {
          created.failed.push({ kind: 'tag-readback', name: wanted, error: 'POST accettato ma tag non riletta dalla lista' });
          log(`✗ tag "${wanted}": non riletta dopo il POST`);
        }
      }
    } catch (error) {
      created.failed.push({ kind: 'tag-readback', error: String(error.message || error).slice(0, 200) });
      log(`✗ read-back tag: ${String(error.message || error).slice(0, 160)}`);
    }
  }

  for (const f of fields.missing) {
    if (!DATA_TYPES.has(f.dataType)) {
      created.failed.push({ kind: 'field', name: f.name, error: `dataType "${f.dataType}" non valido` });
      log(`✗ campo "${f.name}": dataType "${f.dataType}" non valido`);
      continue;
    }
    const options = f.options || [];
    const effectiveOptions = options.length || !testSetupDefaultsAllowed || !NEEDS_OPTIONS.has(f.dataType)
      ? options
      : ['true'];
    if (NEEDS_OPTIONS.has(f.dataType) && !effectiveOptions.length) {
      created.failed.push({
        kind: 'field',
        name: f.name,
        error: `dataType ${f.dataType} richiede "options": []. Aggiungile allo spec.`,
      });
      log(`✗ campo "${f.name}": ${f.dataType} richiede un array "options" non vuoto nello spec`);
      continue;
    }
    if (!options.length && effectiveOptions.length) {
      log(`⚠ campo "${f.name}": default test-only options ${JSON.stringify(effectiveOptions)} (assunzione, solo virgin-test)`);
    }

    const r = await pit('POST', `/locations/${LOCATION}/customFields`, {
      body: {
        name: f.name,
        dataType: f.dataType,
        model: f.model || 'contact',
        ...(effectiveOptions.length ? { options: effectiveOptions } : {}),
      },
    });
    if (r.ok) {
      created.fields.push(r.data?.customField?.fieldKey ?? f.name);
      log(`✓ campo "${f.name}" → ${r.data?.customField?.fieldKey ?? ''}`);
    } else {
      created.failed.push({ kind: 'field', name: f.name, status: r.status, error: JSON.stringify(r.data).slice(0, 200) });
      log(`✗ campo "${f.name}": ${r.status}`);
    }
  }

  if (fields.missing.length) {
    try {
      const presenti = await waitForCollection(
        `/locations/${LOCATION}/customFields?model=all`,
        'customFields',
        (list) => fields.missing.every((wanted) => list.some((item) => norm(item?.name) === norm(wanted.name) && item.model === (wanted.model || 'contact'))),
      );
      for (const wanted of fields.missing) {
        const expectedModel = wanted.model || 'contact';
        const hit = presenti.find((item) => norm(item?.name) === norm(wanted.name) && item.model === expectedModel);
        if (!hit) {
          created.failed.push({ kind: 'field-readback', name: wanted.name, error: 'POST accettato ma campo non riletto dalla lista' });
          log(`✗ campo "${wanted.name}": non riletto dopo il POST`);
          continue;
        }
        if (hit.model !== expectedModel || hit.dataType !== wanted.dataType) {
          created.failed.push({
            kind: 'field-readback',
            name: wanted.name,
            error: `forma riletta diversa: model=${hit.model}, dataType=${hit.dataType}`,
          });
          log(`✗ campo "${wanted.name}": forma riletta diversa dal richiesto`);
        }
        const readOptions = hit.options ?? hit.picklistOptions;
        if (NEEDS_OPTIONS.has(wanted.dataType) && (!Array.isArray(readOptions) || !readOptions.length)) {
          created.failed.push({ kind: 'field-readback', name: wanted.name, error: 'options non riletti o vuoti' });
          log(`✗ campo "${wanted.name}": options non riletti o vuoti`);
        }
      }
    } catch (error) {
      created.failed.push({ kind: 'field-readback', error: String(error.message || error).slice(0, 200) });
      log(`✗ read-back campi: ${String(error.message || error).slice(0, 160)}`);
    }
  }

  if (created.lostReasons.length) {
    try {
      const presenti = await waitForCollection(
        `/opportunities/lost-reason?locationId=${LOCATION}`,
        'lostReasons',
        (list) => created.lostReasons.every((wanted) => list.some((item) => norm(item?.name) === norm(wanted.name))),
      );
      for (const wanted of created.lostReasons) {
        const hit = presenti.find((item) => norm(item?.name) === norm(wanted.name));
        const actualId = hit?._id ?? hit?.id;
        if (!hit || actualId !== wanted.id) {
          created.failed.push({ kind: 'lost-reason-readback', name: wanted.name, error: `ID riletto diverso o assente (${actualId || 'assente'})` });
          log(`✗ lost reason "${wanted.name}": ID non confermato nel read-back`);
        }
      }
    } catch (error) {
      created.failed.push({ kind: 'lost-reason-readback', error: String(error.message || error).slice(0, 200) });
      log(`✗ read-back lost reason: ${String(error.message || error).slice(0, 160)}`);
    }
  }

  // --- CALENDARI ---
  //
  // La rilettura conta piu' del 201: un calendario che esiste con lo slot sbagliato manda
  // il cliente a una call di mezz'ora dove ne servivano quarantacinque, e nessuno se ne
  // accorge finche' non e' successo.
  for (const c of calendars.missing) {
    const richiesti = (c.users || []).map((nome) => want.user_map?.[nome] ?? nome);
    const risolti = [];
    for (const nome of richiesti) {
      const u = (inv.users || []).find((x) => norm(x.name) === norm(nome))
        || (inv.users || []).find((x) => loose(x.name) === loose(nome));
      if (u) risolti.push(u.id);
      else manual.push(`calendario "${c.name}": l'utente "${nome}" non esiste sulla location, il calendario e' stato creato SENZA di lui e non prende prenotazioni finche' non lo assegni.`);
    }
    const corpo = corpoCalendario(c, risolti);
    const r = await pit('POST', '/calendars/', { body: corpo });
    const id = r.data?.calendar?.id ?? r.data?.id ?? r.data?._id;
    if (!r.ok || !id) {
      created.failed.push({ kind: 'calendar', name: c.name, status: r.status, error: JSON.stringify(r.data).slice(0, 200) });
      log(`✗ calendario "${c.name}": ${r.status}`);
      continue;
    }
    const letto = (await pit('GET', `/calendars/${id}`)).data?.calendar ?? null;
    const differenze = [];
    if (letto) {
      differenze.push(...differenzeSlug(corpo, letto));
      if (norm(letto.name) !== norm(c.name)) differenze.push(`name="${letto.name}"`);
      if (letto.slotDuration !== corpo.slotDuration) differenze.push(`slotDuration=${letto.slotDuration}`);
      if (letto.isActive !== true) differenze.push('isActive=false');
      if (risolti.length && (letto.teamMembers || []).length !== risolti.length) {
        differenze.push(`teamMembers=${(letto.teamMembers || []).length}/${risolti.length}`);
      }
    }
    if (!letto) {
      created.failed.push({ kind: 'calendar-readback', name: c.name, id, slug: corpo.slug, widgetSlug: corpo.widgetSlug, error: '201 ma il calendario non si rilegge' });
      log(`✗ calendario "${c.name}": creato con ${r.status} ma NON riletto`);
      continue;
    }
    if (differenze.length) {
      created.failed.push({ kind: 'calendar-readback', name: c.name, id, slug: corpo.slug, widgetSlug: corpo.widgetSlug, error: `riletto diverso: ${differenze.join(', ')}` });
      log(`✗ calendario "${c.name}" (${id}): riletto diverso → ${differenze.join(', ')}`);
      continue;
    }
    created.calendars.push({ name: letto.name, id, slug: letto.slug, widgetSlug: letto.widgetSlug, bookingUrl: `https://api.leadconnectorhq.com/widget/bookings/${letto.widgetSlug}`, slotDuration: letto.slotDuration, teamMembers: (letto.teamMembers || []).length });
    log(`✓ calendario "${letto.name}" (${id}) — ${letto.slotDuration} min, ${(letto.teamMembers || []).length} assegnatari`);
  }
  for (const c of calendars.senzaAssegnatari) {
    const teamMembers = c.userIds.map((userId, i) => ({ userId, priority: 0.5, isPrimary: i === 0 }));
    const r = await pit('PUT', `/calendars/${c.id}?locationId=${LOCATION}`, { body: { teamMembers, ...(c.slug ? { slug: c.slug } : {}) } });
    const letto = (await pit('GET', `/calendars/${c.id}`)).data?.calendar ?? null;
    const riletti = (letto?.teamMembers || []).map((m) => m.userId);
    if (!r.ok || !letto || riletti.length !== c.userIds.length || !c.userIds.every((id) => riletti.includes(id)) || (c.slug && letto.slug !== c.slug)) {
      created.failed.push({ kind: 'calendar-team', name: c.name, id: c.id, status: r.status, error: `assegnatari riletti ${riletti.length}/${c.userIds.length}: ${JSON.stringify(r.data).slice(0, 200)}` });
      log(`✗ calendario "${c.name}" (${c.id}): assegnatari NON confermati dalla rilettura (${r.status})`);
      continue;
    }
    created.calendars.push({ name: letto.name, id: c.id, slug: letto.slug, widgetSlug: letto.widgetSlug, bookingUrl: `https://api.leadconnectorhq.com/widget/bookings/${letto.widgetSlug}`, slotDuration: letto.slotDuration, teamMembers: riletti.length, assegnatariAggiunti: true });
    log(`✓ calendario "${letto.name}" (${c.id}) — ${riletti.length} assegnatari aggiunti e riletti`);
  }

  // --- FORM ---
  for (const f of forms.missing) {
    const r = await pit('POST', '/forms/', { body: { locationId: LOCATION, name: f.name } });
    const id = r.data?.form?._id ?? r.data?.form?.id ?? r.data?._id ?? r.data?.id;
    if (!r.ok || !id) {
      created.failed.push({ kind: 'form', name: f.name, status: r.status, error: JSON.stringify(r.data).slice(0, 200) });
      log(`✗ form "${f.name}": ${r.status}`);
      continue;
    }
    const { letto, fallito } = await rileggiFormCreato(pit, { id, name: f.name, location: LOCATION });
    if (fallito) {
      created.failed.push(fallito);
      log(`✗ form "${f.name}" (${id}): creato con ${r.status} ma NON riletto (GET ${fallito.status})`);
      continue;
    }
    // I campi, con la rotta vera: un secondo POST sullo stesso id. `PUT` da' 404.
    if (!f.fields?.length) {
      created.forms.push({ name: letto.name, id, fields: 0 });
      log(`✓ form "${letto.name}" (${id}) — contenitore vuoto, nessun campo dichiarato nello spec`);
      manual.push(`form "${f.name}" (${id}): creato senza campi perche' lo spec non ne dichiara. Aggiungili nello spec ("fields") e rilancia, oppure a mano nel builder.`);
      continue;
    }
    const salvataggio = await pit('POST', `/forms/${id}?locationId=${LOCATION}`, {
      body: { name: f.name, formData: formDataConCampi(f.fields) },
    });
    const conCampi = await leggiForm(pit, { id, location: LOCATION },
      (doc) => Array.isArray(doc?.formData?.form?.fields) && doc.formData.form.fields.length > 0);
    const campiLetti = conCampi.doc?.formData.form.fields ?? null;
    const attesi = f.fields.length + 2; // i campi chiesti piu' bottone e blocco legale
    if (!salvataggio.ok || !campiLetti || campiLetti.length !== attesi) {
      created.failed.push({
        kind: 'form-campi', name: f.name, id, status: salvataggio.status,
        error: `campi riletti ${campiLetti?.length ?? 0}/${attesi}`,
        ...(conCampi.corpo ? { corpoLettura: conCampi.corpo } : {}),
      });
      log(`✗ form "${f.name}" (${id}): salvataggio ${salvataggio.status}, campi riletti ${campiLetti?.length ?? 0}/${attesi}`);
      manual.push(`form "${f.name}" (${id}): il contenitore c'e' ma i campi non sono stati riletti. Controllalo nel builder prima di collegarci un trigger.`);
      continue;
    }
    created.forms.push({ name: letto.name, id, fields: campiLetti.length });
    log(`✓ form "${letto.name}" (${id}) — ${campiLetti.length} campi: ${campiLetti.map((c) => c.label).slice(0, 6).join(', ')}`);
  }

  if (customValues.missing.length) {
    const esito = await creaValori(customValues.missing, { pit, location: LOCATION, log });
    created.customValues.push(...esito.created);
    created.failed.push(...esito.failed);
  }

  if (manual.length) {
    log(`\n☐ da fare a mano, aggiornato dopo la scrittura (${manual.length}):`);
    manual.forEach((m) => log('  - ' + m));
  }

  log(`\nfatto: ${created.pipelines.length} pipeline, ${created.stages.length} pipeline estese, ` +
      `${created.tags.length} tag, ${created.fields.length} campi, ${created.lostReasons.length} lost reason, ` +
      `${created.calendars.length} calendari, ${created.forms.length} form, ${created.customValues.length} custom value creati` +
      (created.failed.length ? `, ${created.failed.length} falliti` : ''));
  return { pipes, tags, fields, lostReasons, calendars, forms, customValues, manual, recipientPreflight, fasiRiconosciute, created };
}

/**
 * Il registro di cosa un setup ha creato, unito a quello di un'esecuzione PRECEDENTE
 * della stessa run (stesso client, stessa location e — quando il file lo porta —
 * stesso manifestId).
 *
 * Difetto trovato pulendo il banco di prova (23/09/2026): `diff()` confronta i nomi
 * voluti con l'INVENTARIO DAL VIVO, non con quello che il file di setup gia' diceva.
 * Una seconda esecuzione della stessa run trova quindi pipeline/campi/calendari/form
 * gia' presenti (li ha creati la prima), li classifica come "riconosciuti" — non
 * creati di nuovo — e `res.created` per quella voce torna vuoto. Scrivere quel vuoto
 * al posto del file precedente cancella l'unica prova che quegli asset sono nostri:
 * il 23/09/2026, sulla run PER di test-location, cosi' sono spariti 3 pipeline, 4 campi,
 * 8 calendari e 2 form dal registro — restati sul server, ma irraggiungibili da
 * `reset-owned`.
 *
 * La fusione e' fail-closed dall'altro lato: entra solo cio' che ALMENO UNA delle
 * due esecuzioni ha dichiarato di aver creato. Non si guarda l'inventario qui, e non
 * si rende "nostro" un asset che nessuna delle due invocazioni ha mai creato.
 */
export function stageIdsAggiunti(pipeline, previous, names) {
  return Object.fromEntries(names.map(name => {
    const matches = (pipeline.stages || []).filter(stage => norm(stage.name) === norm(name) && stage.id && !previous.some(old => old.id === stage.id));
    if (matches.length !== 1) throw new Error('ownership ID fase aggiunta non univoca');
    return [name, matches[0].id];
  }));
}

export function unisciAssetSetup(precedente, nuovo) {
  const senzaRipetizioni = (elenco) => {
    const out = [];
    const visti = new Set();
    for (const el of elenco || []) {
      const chiave = typeof el === 'string' ? el : el?.id;
      if (chiave === undefined || chiave === null || visti.has(chiave)) continue;
      visti.add(chiave);
      out.push(el);
    }
    return out;
  };
  // Le fasi aggiunte a una pipeline esistente (setup.stages) si identificano per
  // pipeline (`id`), ma il valore utile e' l'unione dei nomi aggiunti: la prima
  // esecuzione puo' aver aggiunto "Nuovo lead", la seconda (che non trova piu' niente
  // da aggiungere, perche' c'e' gia') non deve far sparire quella riga.
  const stagesUniti = () => {
    const byId = new Map();
    for (const s of [...(precedente?.stages || []), ...(nuovo?.stages || [])]) {
      if (!s?.id) continue;
      const row = byId.get(s.id) || { pipeline: s.pipeline, id: s.id, aggiunte: [] };
      row.pipeline = s.pipeline || row.pipeline;
      if (s.stageIds) {
        row.stageIds ??= {};
        for (const [name, id] of Object.entries(s.stageIds)) {
          if (row.stageIds[name] && row.stageIds[name] !== id) throw new Error('ricevute fase con ID discordanti');
          row.stageIds[name] = id;
        }
      }
      for (const nome of s.aggiunte || []) if (!row.aggiunte.includes(nome)) row.aggiunte.push(nome);
      byId.set(s.id, row);
    }
    return [...byId.values()];
  };
  return {
    pipelines: senzaRipetizioni([...(precedente?.pipelines || []), ...(nuovo?.pipelines || [])]),
    stages: stagesUniti(),
    tags: senzaRipetizioni([...(precedente?.tags || []), ...(nuovo?.tags || [])]),
    fields: senzaRipetizioni([...(precedente?.fields || []), ...(nuovo?.fields || [])]),
    lostReasons: senzaRipetizioni([...(precedente?.lostReasons || []), ...(nuovo?.lostReasons || [])]),
    calendars: senzaRipetizioni([...(precedente?.calendars || []), ...(nuovo?.calendars || [])]),
    forms: senzaRipetizioni([...(precedente?.forms || []), ...(nuovo?.forms || [])]),
    customValues: senzaRipetizioni([...(precedente?.customValues || []), ...(nuovo?.customValues || [])]),
    // I falliti sono dell'esecuzione corrente soltanto: un fallimento della run
    // precedente potrebbe non essere piu' vero adesso (il retry di questa esecuzione
    // puo' averlo risolto), e non e' un asset da rivendicare.
    failed: nuovo?.failed || [],
  };
}

/**
 * Il file di setup di un'esecuzione precedente, solo se e' DAVVERO della stessa run:
 * stesso client, stessa location, e — quando il campo c'e' — stesso manifestId. Un
 * file di un'altra run che ha riusato la stessa lettera (client o location diversi,
 * o un manifestId diverso perche' lo spec e' cambiato) non entra nella fusione: si
 * scrive solo quello che questa esecuzione ha visto.
 */
export function setupPrecedenteDellaStessaRun(file, { client, locationId, run, manifestId }) {
  if (!existsSync(file)) return null;
  let letto;
  try { letto = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  if (letto.client !== client || letto.locationId !== locationId || letto.run !== run) return null;
  if (letto.manifestId && letto.manifestId !== manifestId) return null;
  return letto;
}

/*
 * Il corpo di `setup --apply`/dry-run da riga di comando, e anche il modo in cui
 * `implement.mjs` lo esegue: non piu' come sottoprocesso, ma chiamando questa funzione
 * in-process. E' quel confine (import diretto vs `node setup.mjs`) a decidere quale
 * lane vale, non un argomento di `process.argv`: vedi il commento sopra
 * `assertLaneCanFinish` in `guard.mjs`. Il default `lane: 'askai'` e' quello che il
 * blocco `isMain` qui sotto usa sempre, cosi' che lanciare `setup.mjs` a mano resti
 * sempre sulla lane Ask AI, qualunque flag gli si scriva davanti.
 */
export async function runSetupCli(spec, specPath, { apply = false, prefix, lane = 'askai', inventario = null, standardVendite = false } = {}) {
  const prefissoEffettivo = prefix ?? `[${spec.run || 'A'}] `;
  if (!/^\[[A-Za-z0-9_-]{1,32}\] $/.test(prefissoEffettivo)) {
    console.error('\n✗ prefisso run non valido: usa una label non vuota come "[A] ".\n');
    process.exit(1);
  }
  try {
    assertSpecMatchesLocation(ROOT, LOCATION, spec.client);
  } catch (e) {
    if (apply) {
      console.error(`\n✗ ${e.message}\n`);
      process.exit(1);
    }
    log('⚠ ' + String(e.message).split('\n')[0]);
    log('  il dry-run prosegue, ma --apply si fermera\' qui.');
  }

  /*
   * Prima del manifest e prima del run lock, di proposito. Messo piu' in basso, l'uscita
   * saltava il `finally` che rilascia il lock e lo lasciava orfano per quattro ore: il
   * cron trovava LOCK_BUSY e usciva in silenzio a ogni tick. Successo il 21/09/2026,
   * proprio provando questo cancello. Qui non c'e' ancora niente da rilasciare.
   */
  if (apply) {
    try {
      assertLaneCanFinish(ROOT, LOCATION, { lane });
    } catch (e) {
      console.error(`\n✗ ${e.message}\n`);
      process.exit(1);
    }
  }

  const preflightErrors = preflightSpec(spec, { root: ROOT, requireSourceHash: apply, requireClientSource: apply });
  if (preflightErrors.length) {
    console.error('\n✗ preflight spec bloccante: nessuna mutazione di setup eseguita.');
    for (const error of preflightErrors) console.error('  - ' + error);
    process.exit(1);
  }

  inventario ??= await inventory();
  const workflowLayout = loadWorkflowLayout(spec, { artifactsDir:ARTIFACTS, inventory:inventario || {}, prefix:prefissoEffettivo });
  const manifest = apply ? initializeManifest({
    root: ROOT,
    artifactsDir: ARTIFACTS,
    client: process.env.GHL_CLIENT || 'default',
    location: LOCATION,
    run: spec.run || 'A',
    specPath,
    spec,
    workflowLayout,
    workflowNames: layoutNames(workflowLayout),
  }) : { manifest: {manifestId: null, specSha256: null}, file: null };
  process.env.RUN = spec.run || 'A';
  if (apply) process.env.GHL_SPEC_SHA256 = manifest.manifest.specSha256;

  let res;
  const release = apply ? acquireRunLock({ root: ROOT, client: process.env.GHL_CLIENT || 'default', phase: 'setup' }) : null;
  /*
   * Il `finally` non basta: un `process.exit` lo salta, e il lock resta orfano quattro
   * ore mentre il cron esce in silenzio a ogni tick. Oggi non c'e' nessun exit dopo
   * questa riga, ma difendersi con l'ordine delle righe vuol dire che il prossimo che
   * ne aggiunge uno riapre il difetto senza che niente lo fermi. Stesso hook di
   * implement.mjs, che ce l'ha gia'.
   */
  const releaseOnExit = () => { try { release?.(); } catch { /* best effort durante l'uscita */ } };
  if (release) process.on('exit', releaseOnExit);
  try {
    res = await setup(spec, { apply, inventario, standardVendite });

  /*
   * Cosa abbiamo creato sul CRM del cliente, scritto su disco.
   *
   * `setup` lo calcolava gia' e lo restituiva, ma nessuno lo salvava: finiva nello
   * stdout di quella run e basta. Quindi il documento di consegna non poteva dire al
   * reviewer «queste 7 pipeline le abbiamo fatte noi, queste 2 c'erano gia'» — e su un
   * account di un cliente e' la prima domanda che si fa chi guarda.
   *
   * Non si contrassegnano i nomi: una pipeline chiamata "[A] Cross Sell" sul CRM di un
   * cliente e' la stessa invadenza di rinominargli le fasi, e rompe gli stessi report.
   * La distinzione sta qui e nel documento, dove serve a una persona.
   */
  if (apply && res.created) {
    mkdirSync(ARTIFACTS, { recursive: true });
    const file = join(ARTIFACTS, `setup.run-${spec.run || 'A'}.json`);
    /*
     * Se questa run ha gia' un setup.run-<RUN>.json (rilancio dello stesso tentativo,
     * es. dopo che si e' fermato piu' avanti nella catena `implement`), gli asset che
     * quello aveva registrato come creati restano suoi anche se ADESSO `diff()` li
     * trova gia' presenti e li classifica come riconosciuti, non creati.
     */
    const precedente = setupPrecedenteDellaStessaRun(file, {
      client: process.env.GHL_CLIENT || 'default',
      locationId: LOCATION,
      run: spec.run || 'A',
      manifestId: manifest.manifest.manifestId,
    });
    const created = unisciAssetSetup(precedente, res.created);
    writeArtifactJson(file, {
      at: new Date().toISOString(),
      locationId: LOCATION,
      client: process.env.GHL_CLIENT || 'default',
      specClient: spec.client,
      run: spec.run || 'A',
      manifestId: manifest.manifest.manifestId,
      ...created,
      fasiRiconosciute: res.fasiRiconosciute || [],
      manual: res.manual,
      recipientPreflight: {
        summary: res.recipientPreflight.summary,
        blocked: res.recipientPreflight.blocked.map((entry) => ({ path: entry.path, outcome: entry.outcome, code: entry.code, issue: entry.issue })),
      },
    });
    recordPhase({
      root: ROOT,
      manifestFilePath: manifest.file,
      phase: 'setup',
      artifactFile: file,
      status: res.created.failed.length ? 'failed' : 'passed',
      extra: { failed: res.created.failed.length },
    });
    log(`registro: ${file}`);
  } else if (apply) {
    recordPhase({
      root: ROOT,
      manifestFilePath: manifest.file,
      phase: 'setup',
      artifactFile: null,
      status: 'not_run',
    });
  }

  /*
   * `process.exit(1)` e non solo `process.exitCode = 1`: chiamato in-process da
   * `implement.mjs`, il ritorno normale continuerebbe la catena (piano, scrittura,
   * consegna) anche con asset di setup falliti. Il `finally` qui sotto rilascia
   * comunque il lock: l'evento 'exit' e' registrato prima del `try`, non dopo.
   */
  if (res.created?.failed.length) process.exit(1);
  } finally {
    if (release) process.off('exit', releaseOnExit);
    release?.();
  }
  return res;
}

if (isMain(import.meta.url)) {
  /*
   * `--spec` obbligatorio, come in `run.mjs` e in `implement.mjs`. Qui il default era
   * rimasto `specs/acme-sailing.run-a.json` mentre AGENTS.md lo dichiarava tolto
   * ovunque, ed e' il posto dove faceva piu' danno: `setup --apply` scrive tag e campi
   * PRIMA che qualunque cancello abbia confrontato lo spec con la location, e nel repo
   * non esiste un `DELETE` su un tag. Un comando che non sa su cosa lavorare si ferma.
   */
  const i = process.argv.indexOf('--spec');
  if (i < 0 || !process.argv[i + 1]) {
    console.error(
      '\nmanca --spec: non c\'e\' un default, di proposito.\n' +
      '  node bin/ghl.mjs setup --client <slug> --spec specs/<file>.json [--apply]\n'
    );
    process.exit(2);
  }
  const specPath = resolveRepoPath(ROOT, process.argv[i + 1], '--spec');
  const spec = JSON.parse(readFileSync(specPath, 'utf8'));
  log('spec:', specPath);

  const apply = process.argv.includes('--apply');
  const prefixIndex = process.argv.indexOf('--prefix');
  const prefix = prefixIndex >= 0 ? process.argv[prefixIndex + 1] ?? '' : `[${spec.run || 'A'}] `;

  // `setup.mjs` da riga di comando e' sempre la lane Ask AI: vedi il commento su
  // `runSetupCli` e su `assertLaneCanFinish` in guard.mjs sul perche' non c'e' un
  // modo di passare `lane: 'api'` da qui.
  await runSetupCli(spec, specPath, { apply, prefix, lane: 'askai' });
}
