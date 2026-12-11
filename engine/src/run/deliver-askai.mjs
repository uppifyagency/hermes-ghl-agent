// Consegna della lane Ask AI: il file che il revisore umano apre, e la todolist
// che gli dice dove andare e cosa fare.
//
// Differenza dal `deliver.mjs` deterministico: li' la review ha gia' confrontato
// piano e server campo per campo, e la consegna riporta un verdetto. Qui non
// c'e' nessun piano da confrontare — il builder e' l'autore — quindi la consegna
// **deriva i difetti dal readback** e li trasforma in voci di checklist per il
// revisore (`todoWorkflow`), MAI in una scrittura sui trigger. Fino al 23/09/2026
// il modulo riparava in draft form.id/calendar.id non risolti, il filtro di fase
// mancante e una coppia di calendari impossibile in AND, indovinando pipeline e
// fase da una mappa scritta per Northwind Realty (`FASI_DA_PROMPT`) e uno split legato al
// prompt n. 5 di quel cliente: su un cliente diverso avrebbe potuto scrivere la
// fase sbagliata nel trigger sbagliato, o mai scriverla. Tolto del tutto: i prompt
// ora dichiarano i nomi esatti delle fasi, e se il builder non mette il filtro lo
// vede una persona in checklist, non una scrittura silenziosa.
//
// L'UNICA scrittura rimasta in questo file e' `deleteEmptyDraftShellVerified` dentro
// `contenitoriVuotiStorici`: cancella un contenitore SOLO se e' un nostro guscio
// (draft, 0 step, 0 trigger, provato dalla cartella `history/` che askai-run scrive
// prima di riusare la cartella di un retry). E' protetta da `acquireRunLock` nel
// blocco `isMain`, come fanno `run.mjs`/`implement.mjs`/`setup.mjs`/`cleanup.mjs`.
//
// L'id di un prompt senza readback diretto (`risolviIdMancante`) viene SOLO da una
// fonte legata a QUEL prompt — readback.json, traffico catturato, o la sua stessa
// `history/` — mai per esclusione fra i workflow "senza padrone" della location:
// quel workflow poteva averlo creato una persona a mano nel mezzo della run.
//
// Le regole nascono da una run misurata (18 prompt Northwind Realty, 21/09/2026), non
// da un'ipotesi su cosa potrebbe andare storto:
//   - 0 conditions su 25 portavano un id: tutte nomi umani in campi `*.id`;
//   - nessun `pipeline_stage_updated` filtrava la fase → 3 workflow con trigger
//     funzionalmente identici su tutta la pipeline (oggi: checklist, non scrittura);
//   - 1 nome su 17 rispettato;
//   - 2 generazioni su 18 hanno lasciato un contenitore a 0 step.
//
// Lo stato di consegna (`statoConsegna`) viene SEMPRE dal readback che questo modulo
// ha gia' fatto per popolare `referto.workflows` — mai da un file di esito separato,
// per la regola 8 di AGENTS.md. Un solo prompt con 0 step, senza id, o rimasto sul
// nome di default del builder (`New Workflow : <ts>`) CON 0 STEP basta a rendere la
// consegna INCOMPLETA: l'intestazione del documento smette di dire «pronto» e di dire
// «non richiede altri retry», ed elenca in cima quali prompt sono vuoti (visto il
// 22/09/2026 su Northwind Realty: 9 gusci su 18, e la consegna diceva comunque «PRONTO»).
// Un workflow con passi VERI ma rimasto sul nome di default (rinomina fallita, non
// generazione fallita) non e' un guscio: conta come "con passi", e il nome da
// correggere finisce in checklist e nel conteggio dei nomi non conformi.
//
// Dal 23/09/2026 anche un workflow con passi ma 0 trigger, su un prompt che chiede un
// trigger (riga `Trigger:`), rende la consegna INCOMPLETA: sta in cima fra i problemi
// come INCOMPLETO (e' sul CRM, va completato), non fra i vuoti da rigenerare. La causa
// di un vuoto viene dall'esito di `askai` quando c'e' (`rate-limit`,
// `rate-limit-non-tentato`, `domanda-non-risolta`...), non dal generico «nessun readback».
//
// Exit code quando lanciato da CLI (`node bin/ghl.mjs deliver-askai ...`):
//   0 = PRONTO PER REVISIONE UMANA, M/M workflow con passi.
//   3 = INCOMPLETO, N/M con N < M — stesso codice che `deliver.mjs`/`run.mjs` usano
//       altrove in questo repo per una run parziale, non un errore duro.
//
// Oltre al documento markdown, il modulo scrive `artifacts/<slug>/slack.run-<RUN>.txt`:
// il testo pronto per un invio text-only su Slack (niente blocchi JSON — il tentativo
// coi blocchi e' gia' fallito una volta con `invalid_blocks`). Chi posta su Slack
// incolla quel file alla lettera, non lo ricompone a mano dal documento.
//
// `--drive-url <url>` (opzionale): se passato, sia il documento sia il testo Slack
// portano una riga col link alla cartella Drive del cliente («Cartella Drive: ...» /
// «Drive: ...»). Senza il flag la riga non c'e' — mai un link indovinato o rimasto
// dall'ultimo cliente lanciato. Il cron prompt (23/09) NON lo passa ancora: e' un buco aperto.
// Non usare `rclone link`: su Drive crea un link pubblico alla cartella del cliente. Senza il flag
// il revisore su Slack ha solo il percorso locale del file, che dal telefono non puo' aprire.
//
// Ogni cifra, nome o conteggio che finisce nel documento o nel testo Slack viene da
// `referto` (il readback di questa run) — mai da un elenco fisso scritto per un
// cliente e poi dimenticato li'. `referto.scelteAI` resta nello schema per chi lo
// legge a valle, ma oggi e' sempre `[]`: non c'e' piu' nessuna riparazione che lo
// popoli. E' la lezione della run Northwind Realty del 22/09/2026: la sezione "Scelte fatte
// dall'AI" portava frasi buone solo per quel cliente (un conteggio di nomi «16», un
// destinatario di persona, una pipeline «Post-Firma») che sarebbero finite pari pari
// nella consegna del cliente successivo.
//
//   node bin/ghl.mjs deliver-askai --client <slug> [--run AI1] [--drive-url <url>]
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, ARTIFACTS, CLIENT, LOCATION, isMain } from '../ghl/client.mjs';
import {
  deleteEmptyDraftShellVerified,
  getTriggers,
  getWorkflow,
  listWorkflows,
  readBack,
  provaDa,
} from '../ghl/wf.mjs';
import { acquireRunLock } from './run-lock.mjs';
import { CAUSA_SALVATAGGIO_UI_ASSENTE, causaFermo, causaVoce, estraiPrompt, quandoRiprendere, totaliReferto } from './askai-esito.mjs';
import { manifestFile, recordPhase, writeArtifactJson, writeArtifactText } from './manifest.mjs';
import { idDaEsito, idDaTraffico } from './proprieta-run.mjs';
import { verificaAskaiCorrente, conservaGenerazione } from './askai-current.mjs';
import { adattaReadbackAskai } from './askai-readback.mjs';
import { rivalutaReferto, vociDaRivalutare } from './askai-rilettura.mjs';
import { destinatariVoceAskai } from './askai-destinatari.mjs';
import { pareId } from '../compile/forma.mjs';
import { daConfigurare } from './riserva-askai.mjs';
import { impostazioniDifformi } from '../ghl/impostazioni-workflow.mjs';

const log = (...a) => console.log('[deliver-askai]', ...a);
const arg = (flag, def = null) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};

const ORIGIN = process.env.GHL_APP_ORIGIN || 'https://app.gohighlevel.com';
const linkWorkflow = (id) => `${ORIGIN}/v2/location/${LOCATION}/automation/workflow/${id}`;
const linkLista = () => `${ORIGIN}/v2/location/${LOCATION}/automation/workflows`;
const linkPipeline = () => `${ORIGIN}/v2/location/${LOCATION}/opportunities/list`;
const linkCalendari = () => `${ORIGIN}/v2/location/${LOCATION}/settings/calendars`;
const linkForm = () => `${ORIGIN}/v2/location/${LOCATION}/form-builder`;


const rigaNonCostruite = (v) => `${String(v.n).padStart(2, '0')}. ${v.nomeRichiesto}: ${v.pendenze} requisiti della fonte che Ask AI non ha costruito`;

const valori = (c) => (Array.isArray(c?.value) ? c.value : [c?.value]).filter((v) => v !== undefined && v !== null);

/** Il nome di default che il builder lascia quando accetta il prompt (200) e non
 * materializza mai nulla: un guscio, non un workflow. Visto su Northwind Realty il 22/09/2026,
 * 9 volte su 18, tutte con questa forma esatta: `New Workflow : 1790110924081`. */
const GUSCIO_VUOTO_RE = /^New Workflow\s*:/i;

/**
 * Le cause di `askai` (`src/run/askai-esito.mjs`, `causaVuoto`) in parole per il
 * revisore. Quando l'esito di askai porta una causa, e' quella a spiegare il vuoto,
 * non il generico «nessun readback».
 */
const FRASE_CAUSA = {
  setup_required: 'requisito setup_required ancora da configurare; consegna parziale',
  'dialogo-aperto': 'dialogo con Ask AI non chiuso: workflow in draft con passi, la ripresa continua lo stesso workflow',
  'risultato-parziale': 'Ask AI ha restituito un risultato parziale; requisiti conservati nel referto',
  'rilettura-difforme': 'rilettura diversa dal candidato Ask AI; risultato non verificato',
  'modificato-dopo-scrittura': 'draft modificato dopo la nostra ultima rilettura: la lane lo lascia intatto, decide la review',
  'domanda-testuale': 'risposta testuale senza candidato workflow; nessuna costruzione verificata',
  'errore-protocollo': 'errore esplicito del protocollo Ask AI',
  rifiuto: 'Ask AI ha rifiutato la costruzione',

  incerta: 'invio incerto: riconciliare gli id nuovi prima di un altro tentativo',
  'incerta-non-tentato': 'non tentato: la lane ha fermato gli invii dopo un effetto incerto',
  'ui-denied': 'accesso UI negato: account sospeso osservato nella location',
  'ui-denied-non-tentato': 'non tentato: accesso UI negato nella location',
  'interrotta-non-tentato': 'non tentato: la lane e stata interrotta prima dell invio',
  'rate-limit': 'Ask AI ha risposto con il limite giornaliero di build-workflow (rate limit): nessuna generazione',
  'rate-limit-non-tentato': 'non tentato: la run si e\' fermata sul rate limit di build-workflow di un prompt precedente',
  'tempo-non-tentato': 'non tentato: il tempo della lane Ask AI e\' finito prima di questa voce',
  'tempo-esaurito': 'tentativo interrotto dal tempo della lane Ask AI',
  'budget-non-tentato': 'non tentato: budget giornaliero Ask AI della location esaurito prima di questa voce',
  'budget-giornaliero': 'budget giornaliero Ask AI della location esaurito durante il tentativo',
  'errore-route': 'errore nel route handler della lane durante il tentativo: nessun replay automatico',
  'browser-closed-non-tentato': 'non tentato: browser della lane morto due volte prima di questa voce',
  'senza-trigger': 'passi generati ma 0 trigger: il prompt chiede un trigger e il workflow non scatterebbe mai',
  'domanda-non-risolta': 'Ask AI ha fatto una domanda e non ha costruito il workflow',
  'auto-save-fallito': 'costruzione arrivata, ma il salvataggio della UI e\' stato rifiutato',
  [CAUSA_SALVATAGGIO_UI_ASSENTE]: 'costruzione arrivata, ma la UI non ha avviato il salvataggio: 0 passi sul server',
  'salvataggio-ui-non-materializzato': 'costruzione arrivata e salvataggio UI avviato, ma la rilettura restituisce 0 passi',
  'nessun-workflow': 'nessun workflow nato dal prompt',
  timeout: 'nessuna risposta completa del builder entro l\'attesa',
  ui: 'la lane non e\' arrivata al box AI (UI, login)',
  errore: 'errore della lane non classificato',
};

function fraseCausa(w) {
  const base = FRASE_CAUSA[w?.causa];
  if (!base) return null;
  // "domanda saltata" solo se una domanda c'e' stata davvero.
  const frase = w.causa === 'setup_required' && w.domandeViste > 0 ? `domanda saltata: ${base}` : base;
  const ripresa = /^rate-limit/.test(w.causa) && w.rateLimit ? `; riprendere ${quandoRiprendere(w.rateLimit)}` : '';
  const ids = w.causa === 'incerta' && w.idNuovi?.length ? `; id osservati: ${w.idNuovi.join(', ')}` : '';
  return `${frase}${ids}${ripresa} (causa \`${w.causa}\`)`;
}

/**
 * Passi veri, 0 trigger, e il prompt ne chiede uno (o askai l'ha gia' detto): il
 * workflow esiste ma non scattera' mai. Non e' un vuoto da rigenerare, e' un
 * incompleto da sistemare: rende comunque la consegna INCOMPLETA.
 */
export function senzaTrigger(w) {
  return Boolean(w) && (w.steps ?? 0) > 0 && (w.triggers || []).length === 0
    && (w.richiedeTrigger === true || w.causa === 'senza-trigger'
      || (w.esito === 'incompleto' && w.richiedeTrigger == null && !w.causa
        && !w.captureFormatVersion && !w.protocol && !w.generationOutcome));
}

/**
 * Perche' questo prompt conta come vuoto o incompleto, in una frase che il revisore
 * puo' leggere senza aprire il JSON. `null` vuol dire che il workflow ha passi veri
 * (e il trigger, se il prompt lo chiede).
 *
 * Il nome guscio (`New Workflow : <ts>`) conta SOLO se non ci sono passi: un
 * workflow con `ok` vero (passi > 0) puo' benissimo essere rimasto sul nome di
 * default perche' la rinomina e' fallita, non perche' la generazione e' fallita.
 * Quello e' un problema di nome, non un contenitore vuoto — conta come "con passi"
 * in `statoConsegna`, e finisce nel conteggio dei nomi non conformi e in checklist
 * (`todoWorkflow`), mai fra i vuoti da rigenerare.
 */
export function motivoVuoto(w) {
  if (!w || !w.id) return fraseCausa(w) || w?.errore || 'nessun readback del workflow: generazione non provata fino alla rilettura';
  if (!w.ok && w.currentProof?.verified === false) {
    const generation = w.generationOutcome;
    const detail = generation?.outcome === 'complete' ? 'generazione completata e provata'
      : `generazione ${generation?.outcome === 'incomplete' ? 'incompleta' : 'non provata'}: ${generation?.causa ?? 'provenienza assente'}${generation?.errore ? ` — ${generation.errore}` : ''}`;
    return `${detail}; osservazione corrente non verificata: ${w.currentProof.reason}`;
  }
  if (senzaTrigger(w)) return `${w.steps} passi ma 0 trigger: il prompt chiede un trigger e il workflow non scatterebbe mai (causa \`senza-trigger\`)`;
  if (!w.ok) {
    if (GUSCIO_VUOTO_RE.test(String(w.nomeDalBuilder || ''))) {
      const causa = w.causa ? ` (causa \`${w.causa}\`)` : '';
      return `guscio vuoto (\`${w.nomeDalBuilder}\`): il builder ha accettato il prompt e non ha materializzato passi${causa}`;
    }
    return fraseCausa(w) || w.errore || `${w.steps ?? 0} step materializzati`;
  }
  return null;
}

export const isVuoto = (w) => motivoVuoto(w) !== null;

/**
 * Stato di consegna derivato dal readback che questo modulo ha gia' fatto: `M` e' quanti
 * workflow il documento sorgente elenca (`referto.promptTotali`, o la lunghezza
 * dell'elenco se manca), `N` quanti hanno passi veri per davvero. `completo` e' vero
 * solo a N/M pari, mai su una maggioranza: un solo guscio rende l'intera consegna
 * INCOMPLETA, perche' e' un solo automazione mancante per il cliente. Lo stesso vale per un
 * workflow con requisiti che Ask AI non ha costruito (`nonCostruite`): c'e', ma senza parte della
 * logica della fonte. Una configurazione da scegliere in review (`daConfigurare`) va in checklist
 * e non toglie la completezza, come in esitiRiserva.
 */
export function statoConsegna(referto) {
  const workflows = referto.workflows || [];
  const M = referto.promptTotali || workflows.length;
  const vuoti = workflows
    .filter(isVuoto)
    .map((w) => ({ n: w.n, nomeRichiesto: w.nomeRichiesto, motivo: motivoVuoto(w), tipo: senzaTrigger(w) ? 'incompleto' : 'vuoto' }))
    .sort((a, b) => a.n - b.n);
  const N = workflows.filter((w) => !isVuoto(w)).length;
  const nonCostruite = workflows
    .map((w) => ({ w, pendenze: isVuoto(w) ? [] : (w.pendenze || []).filter((p) => !daConfigurare(p)) }))
    .filter(({ pendenze }) => pendenze.length)
    .map(({ w, pendenze }) => ({ n: w.n, nomeRichiesto: w.nomeRichiesto, pendenze: pendenze.length }))
    .sort((a, b) => a.n - b.n);
  return { completo: M > 0 && N === M && vuoti.length === 0 && nonCostruite.length === 0, N, M, vuoti, nonCostruite };
}

/**
 * Il testo per Slack lo scrive il codice, non il modello: e' il contratto con chi
 * posta (`docs/cron-prompt.md` §9bis). Testo semplice, mrkdwn compatibile con un invio
 * text-only — niente blocchi JSON, che sono gia' falliti una volta con `invalid_blocks`.
 * ✅ solo a consegna completa; altrimenti ⚠️ INCOMPLETO, mai un'emoji di successo.
 */
export function componiSlack(referto, { outFile, driveUrl } = {}) {
  const { completo, N, M, vuoti, nonCostruite } = statoConsegna(referto);
  const r = [];
  r.push(completo
    ? `✅ Consegna · ${referto.client} (run ${referto.run})`
    : `⚠️ INCOMPLETO · ${referto.client} (run ${referto.run})`);
  r.push(completo
    ? `Stato: PRONTO PER REVISIONE UMANA — ${N}/${M} workflow verificati in draft alla rilettura; nessun publish.`
    : `Stato: INCOMPLETO — ${N}/${M} workflow con passi${nonCostruite.length ? `, ${nonCostruite.length} con requisiti che Ask AI non ha costruito` : ''}; non e' pronto per il passaggio umano.`);
  r.push(`Workflow: ${N}/${M} in draft con passi · ${referto.stepGenerati ?? 0} step`);
  if (referto.locationId) r.push(`Location: ${referto.locationId}`);
  if (outFile) r.push(`Documento: ${outFile}`);
  // Solo se --drive-url e' stata passata: senza, il revisore ha solo il percorso
  // locale, che dal cellulare o da Slack non puo' aprire. Nessun link indovinato.
  if (driveUrl) r.push(`Drive: ${driveUrl}`);
  r.push(`Lista automazioni: ${linkLista()}`);
  if (vuoti.length) {
    r.push('Vuoti:');
    for (const v of vuoti) r.push(`- ${String(v.n).padStart(2, '0')}. ${v.nomeRichiesto} — ${v.motivo}`);
  }
  if (nonCostruite.length) {
    r.push('Logica non costruita:');
    for (const v of nonCostruite) r.push(`- ${rigaNonCostruite(v)}`);
  }
  return r.join('\n');
}

function dirPrompt(out, n) {
  if (!existsSync(out)) return null;
  const prefisso = `${String(n).padStart(2, '0')}-`;
  const entry = readdirSync(out, { withFileTypes: true }).find((x) => x.isDirectory() && x.name.startsWith(prefisso));
  return entry ? join(out, entry.name) : null;
}


/**
 * Ultima fonte accettata per l'id di un prompt senza readback diretto: la cartella
 * `history/` che `askai-run` copia PRIMA di riusare la cartella dello stesso prompt
 * per un retry — la stessa prova di ownership che usa `contenitoriVuotiStorici`. Se i
 * tentativi in `history/` puntano a piu' di un id diverso, il prompt resta irrisolto:
 * meglio "non provato" che un id scelto a caso fra due.
 */
export function idDaHistory(dir) {
  const historyRoot = dir ? join(dir, 'history') : null;
  if (!historyRoot || !existsSync(historyRoot)) return null;
  const ids = new Set();
  for (const entry of readdirSync(historyRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const attempt = join(historyRoot, entry.name);
    const readbackFile = join(attempt, 'readback.json');
    let id = null;
    if (existsSync(readbackFile)) {
      try { id = JSON.parse(readFileSync(readbackFile, 'utf8'))?.id || null; } catch { /* provo il traffico di questo tentativo */ }
    }
    if (!id) id = idDaTraffico(join(attempt, 'traffico.json'));
    if (id) ids.add(id);
  }
  return ids.size === 1 ? [...ids][0] : null;
}

/**
 * L'id di un prompt senza readback diretto — il caso del prompt 4 su Northwind Realty, un
 * contenitore accettato ma mai riletto in questo passaggio. Accetta SOLO un id che
 * compare in una fonte legata a QUESTO prompt: quello gia' noto (e ancora vivo), il
 * traffico catturato, o la sua stessa cartella `history/`.
 *
 * Fino al 22/09/2026 c'era una quarta via: se un solo prompt era senza readback e un
 * solo workflow live non era assegnato a nessun altro prompt, si adottava quello per
 * esclusione. Sembrava sicuro finche' non si e' pensato al caso in cui quel workflow
 * "senza padrone" fosse stato creato a mano da una persona nel mezzo della run: nessuna
 * fonte lo lega a QUESTO prompt, quindi ora non si adotta piu'.
 */
export function risolviIdMancante({ existingId, liveIds, trafficId, historyId } = {}) {
  const vivo = (id) => Boolean(id) && (!liveIds || liveIds.has(id));
  if (vivo(existingId)) return existingId;
  if (vivo(trafficId)) return trafficId;
  if (vivo(historyId)) return historyId;
  return null;
}

async function contenitoriVuotiStorici(prompt, dir) {
  const historyRoot = dir ? join(dir, 'history') : null;
  if (!historyRoot || !existsSync(historyRoot)) return [];
  const rows = [];
  for (const entry of readdirSync(historyRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const attempt = join(historyRoot, entry.name);
    let back = null;
    const readbackFile = join(attempt, 'readback.json');
    if (existsSync(readbackFile)) {
      try { back = JSON.parse(readFileSync(readbackFile, 'utf8')); } catch { /* rileggo dal server */ }
    }
    // Un guscio nato senza che il builder si aprisse non ha readback ne' validate-workflows:
    // la sua ricevuta e' `idNostri` in esito.json.
    const ids = new Set([back?.id || idDaTraffico(join(attempt, 'traffico.json')), ...idDaEsito(join(attempt, 'esito.json'))].filter(Boolean));
    for (const id of ids) try {
      // La directory history e' la prova di ownership: askai-run l'ha copiata
      // prima di riusare la cartella dello stesso prompt. Non si cancellano ID
      // trovati solo nella lista o nel testo della delivery.
      const workflow = await getWorkflow(id);
      const triggers = await getTriggers(id);
      const templates = workflow.workflowData?.templates || workflow.templates || [];
      const checks = {
        draft: workflow.status === 'draft',
        zeroSteps: templates.length === 0,
        zeroTriggers: triggers.length === 0,
        notDeleted: workflow.deleted !== true,
      };
      if (Object.values(checks).every(Boolean)) {
        await deleteEmptyDraftShellVerified(id);
        rows.push({ prompt: prompt.n, nome: prompt.nomeRichiesto, id, name: workflow.name, steps: 0, deleted: true, checks });
      } else {
        rows.push({
          prompt: prompt.n,
          nome: prompt.nomeRichiesto,
          id,
          name: workflow.name,
          steps: templates.length,
          deleted: false,
          checks,
          errore: 'scarto non cancellato: non soddisfa tutte le condizioni draft + 0 step + 0 trigger',
        });
      }
    } catch (error) {
      const message = String(error.message || error);
      if (/-> 404\b/.test(message)) {
        rows.push({ prompt: prompt.n, nome: prompt.nomeRichiesto, id, name: '(già assente)', steps: 0, deleted: true, alreadyAbsent: true });
        continue;
      }
      rows.push({
        prompt: prompt.n,
        nome: prompt.nomeRichiesto,
        id,
        name: '(rilettura fallita)',
        steps: null,
        deleted: false,
        errore: message.slice(0, 300),
      });
    }
  }
  return rows;
}

/**
 * Un workflow riletto qui. `ok` pretende i passi E, se il prompt chiede un trigger,
 * almeno un trigger: fino al 23/09/2026 un workflow con 4 passi e 0 trigger (ERA,
 * prompt 09) contava come riuscito. La causa di askai, se c'era, resta per i vuoti.
 */
export function daReadback(prompt, back, source = 'readback', existing = null) {
  // Readback describes content, not a missing generation/protocol verdict.
  existing = conservaGenerazione(existing ?? { id: back.id, ok: false, causa: 'generazione-non-provata' });
  const triggers = (back.triggers || []).length;
  const manca = back.steps > 0 && prompt.richiedeTrigger && triggers === 0;
  const protocolPending = existing.generationOutcome.outcome !== 'complete';
  const ok = !protocolPending && back.steps > 0 && !manca;
  const result = {
    ...existing,
    attempted: true,
    n: prompt.n,
    nomeRichiesto: prompt.nomeRichiesto,
    promptChars: prompt.testo.length,
    richiedeTrigger: prompt.richiedeTrigger,
    id: back.id,
    nomeDalBuilder: back.name,
    nomeRispettato: back.name === prompt.nomeRichiesto,
    ...(back.settings ? { spunteSpente: impostazioniDifformi(back.settings) } : {}),
    steps: back.steps,
    status: back.status,
    stepTypes: back.stepTypes,
    triggers: back.triggers,
    triggerIds: back.triggerIds,
    link: linkWorkflow(back.id),
    ok,
    esito: ok ? 'ok' : (protocolPending ? existing.generationOutcome.esito : manca ? 'incompleto' : 'vuoto'),
    causa: ok ? null : (protocolPending ? existing.generationOutcome.causa ?? 'incerta' : manca ? 'senza-trigger' : existing?.causa ?? null),
    source,
    errore: ok ? null : protocolPending ? existing.generationOutcome.errore ?? 'risultato Ask AI non verificato o con requisiti pendenti' : manca
      ? `readback: ${back.steps} passi ma 0 trigger, e il prompt chiede un trigger`
      : `readback: contenitore presente ma 0 step e ${triggers} trigger materializzati`,
  };
  return result;
}

/**
 * `askai --da/--a` scrive il referto solo per la finestra eseguita. La consegna invece
 * deve rappresentare la run intera: recupera i readback già presenti e rilegge dal
 * server un contenitore senza readback (il caso del prompt 4), senza ricreare workflow.
 */
export async function completaReferto(referto, {
  root = ROOT, artifactsDir = ARTIFACTS, listaWorkflow = listWorkflows, rileggi = readBack,
  scartiStorici = contenitoriVuotiStorici,
} = {}) {
  const promptsFile = join(root, referto.promptsFile);
  const prompts = existsSync(promptsFile) ? estraiPrompt(readFileSync(promptsFile, 'utf8')) : [];
  const byN = new Map((referto.workflows || []).map((w) => [w.n, conservaGenerazione(w)]));
  const out = join(artifactsDir, 'askai', referto.run);
  let liveIds = null;
  try {
    liveIds = new Set((await listaWorkflow({ allowDuplicateNames: true })).map((row) => row.id).filter(Boolean));
  } catch (error) {
    log(`lista workflow non riletta per il merge: ${String(error.message || error).slice(0, 200)}`);
  }

  for (const prompt of prompts) {
    const existing = byN.get(prompt.n);
    if (existing) existing.richiedeTrigger = prompt.richiedeTrigger;
    if (existing?.ok && senzaTrigger(existing)) {
      // Un esito `ok` scritto prima del 23/09/2026 poteva avere passi e 0 trigger.
      Object.assign(existing, { ok: false, esito: 'incompleto', causa: 'senza-trigger' });
    }
    if (existing?.ok || (existing && senzaTrigger(existing))) continue;
    const dir = dirPrompt(out, prompt.n);
    const readbackFile = dir ? join(dir, 'readback.json') : null;
    if (readbackFile && existsSync(readbackFile)) {
      try {
        byN.set(prompt.n, daReadback(prompt, JSON.parse(readFileSync(readbackFile, 'utf8')), 'readback', existing));
        continue;
      } catch { /* prova locale incompleta: provo il traffico */ }
    }

    const trafficFile = dir ? join(dir, 'traffico.json') : null;
    const id = risolviIdMancante({
      existingId: existing?.id,
      liveIds,
      trafficId: trafficFile ? idDaTraffico(trafficFile) : null,
      historyId: idDaHistory(dir),
    });
    if (!id) {
      byN.set(prompt.n, {
        ...existing,
        attempted: false,
        n: prompt.n,
        nomeRichiesto: prompt.nomeRichiesto,
        promptChars: prompt.testo.length,
        richiedeTrigger: prompt.richiedeTrigger,
        ok: false,
        esito: 'vuoto',
        // La causa di askai (rate-limit, rate-limit-non-tentato, domanda-non-risolta...) vince sul generico.
        causa: existing?.causa ?? null,
        ...(existing?.rateLimit ? { rateLimit: existing.rateLimit } : {}),
        tentativi: existing?.tentativi ?? null,
        errore: existing?.errore || 'nessun readback del workflow: generazione non provata fino alla rilettura',
      });
      continue;
    }
    try {
      byN.set(prompt.n, daReadback(prompt, await rileggi(id), 'server-readback', existing));
    } catch (error) {
      byN.set(prompt.n, {
        ...existing,
        attempted: true,
        n: prompt.n,
        nomeRichiesto: prompt.nomeRichiesto,
        promptChars: prompt.testo.length,
        id,
        nomeDalBuilder: '(rilettura fallita)',
        nomeRispettato: false,
        link: linkWorkflow(id),
        ok: false,
        causa: existing?.causa ?? null,
        errore: `readback fallito: ${String(error.message || error).slice(0, 300)}`,
      });
    }
  }

  const workflows = [...byN.values()].sort((a, b) => a.n - b.n);
  const scarti = [];
  for (const prompt of prompts) {
    scarti.push(...await scartiStorici(prompt, dirPrompt(out, prompt.n)));
  }
  return {
    ...referto,
    promptTotali: prompts.length || referto.promptTotali,
    ...totaliReferto(workflows, { fermato: referto.ultimaEsecuzione?.fermato ?? referto.fermato ?? null }),
    workflows,
    scarti,
    // Nessuna riparazione scrive piu' sui trigger (v. commento in testa al file):
    // un pipeline_stage_updated senza filtro, un id che sembra un nome, due
    // calendari nella stessa condizione AND diventano voci di `todoWorkflow`,
    // mai una scrittura silenziosa. Il campo resta per compatibilita' di schema.
    scelteAI: [],
    completatoDa: 'deliver-askai: merge dei readback e pulizia ownership-safe degli scarti; nessuna scrittura sui trigger',
  };
}

/** Voci che appartengono alla singola revisione umana, non a un nuovo giro Ask AI. */
export function todoWorkflow(w) {
  const todo = [];
  if (senzaTrigger(w)) {
    todo.push({ testo: `Aggiungere il trigger richiesto dal prompt a \`${w.nomeDalBuilder || w.nomeRichiesto}\`: ${w.steps} passi e 0 trigger, oggi non scatterebbe mai.` });
  } else if (!w.ok || !w.steps) {
    todo.push({ testo: `Verificare la voce: ${motivoVuoto(w) || 'workflow senza passi materializzati'}.` });
    if (!w.steps) return todo;
  }
  if (!w.nomeRispettato) todo.push({ testo: `Correggere il nome CRM da \`${w.nomeDalBuilder}\` a \`${w.nomeRichiesto}\`.` });
  if (w.spunteSpente?.length) todo.push({ testo: `Accendere «Allow re-entry» e «Allow multiple opportunities» in Settings di \`${w.nomeDalBuilder || w.nomeRichiesto}\`.` });
  for (const pendenza of w.pendenze || []) {
    const cosa = daConfigurare(pendenza) ? 'Configurare in review in' : 'Costruire a mano in';
    todo.push({ testo: `${cosa} \`${w.nomeDalBuilder || w.nomeRichiesto}\` (${pendenza.disposizione}): ${pendenza.motivo}${pendenza.testo ? ` Fonte: «${pendenza.testo}»` : ''}` });
  }
  for (const trigger of w.triggers || []) {
    for (const condition of trigger.conditions || []) {
      if (/^(form|calendar)\.id$/.test(String(condition.field || ''))
          && valori(condition).some((value) => !pareId(value))) {
        todo.push({ testo: `Controllare/correggere l'ID dell'asset nel trigger \`${trigger.type}\`.` });
      }
    }
    if (trigger.type === 'pipeline_stage_updated'
        && !(trigger.conditions || []).some((condition) => /pipelineStageId/i.test(String(condition.field || '')))) {
      todo.push({ testo: `Controllare il filtro di fase del trigger \`${trigger.type}\`.` });
    }
    // Due calendari nella stessa condizione sono un AND impossibile (un appuntamento
    // non e' mai su due calendari insieme): prima si scrivevano due trigger separati
    // a scatola chiusa per il prompt n. 5 di Northwind Realty. Ora lo vede il revisore.
    const calendarConditions = (trigger.conditions || []).filter((condition) => condition.field === 'calendar.id');
    if (calendarConditions.length > 1) {
      todo.push({ testo: `Controllare il trigger \`${trigger.type}\`: piu' di un calendario nella stessa condizione (AND impossibile — valuta due trigger separati, uno per calendario).` });
    }
  }
  const types = w.stepTypes || [];
  if (types.includes('find_opportunity')) todo.push({ testo: 'Controllare il cablaggio dei rami Found/Not Found e la sequenza dei passi.' });
  if (types.some((type) => type === 'sms' || type === 'email')) {
    todo.push({ testo: `Approvare o correggere i ${types.filter((type) => type === 'sms' || type === 'email').length} testi SMS/email.` });
  }
  return todo;
}

export function componi(referto, { driveUrl } = {}) {
  const ws = referto.workflows || [];
  const { completo, N, M, vuoti, nonCostruite } = statoConsegna(referto);
  const checklist = [...new Map(ws.flatMap((w) => todoWorkflow(w).map((item) => [item.testo, item])).filter(Boolean)).values()];
  const scarti = referto.scarti || [];
  // Correggi i nomi non conformi: SEMPRE il conteggio letto da questo referto, mai un
  // numero fisso. Un workflow senza id non e' mai materializzato: non ha un nome sul
  // CRM da confrontare, quindi non entra nel conteggio.
  const nonConformi = ws.filter((w) => w.id && w.nomeRispettato === false).length;
  const r = [];
  r.push(`# Revisione finale Ask AI — ${referto.client}`);
  r.push('');
  r.push(`Run \`${referto.run}\` · location \`${referto.locationId}\` · ${referto.riusciti} workflow verificati in draft · ${referto.stepGenerati} step`);
  if (completo) {
    r.push(`Stato: PRONTO PER REVISIONE UMANA — ${N}/${M} workflow verificati in draft alla rilettura; nessun publish.`);
    r.push('');
    r.push('Questo documento è pronto per un solo passaggio umano. Non richiede altri prompt, altri retry o domande all’AI. Draft verificati al momento della rilettura, non garanzia di stato futuro. La pipeline non ha eseguito publish; restano la review umana e le pendenze indicate.');
  } else {
    r.push(`Stato: INCOMPLETO: ${N}/${M} workflow con passi${nonCostruite.length ? `, ${nonCostruite.length} con requisiti che Ask AI non ha costruito` : ''}.`);
    r.push('');
    r.push('Questo documento NON è pronto per il passaggio umano: risolvere le carenze di generazione/protocollo o di osservazione indicate sotto. Una rilettura fallita non richiede da sola una nuova generazione. La pipeline non ha eseguito publish.');
    r.push('');
    r.push('### Prompt vuoti o senza trigger; voci con protocollo o osservazione incompleti');
    r.push('');
    for (const v of vuoti) {
      r.push(`- ${String(v.n).padStart(2, '0')}. ${v.nomeRichiesto} — ${v.tipo === 'incompleto' ? 'INCOMPLETO, sul CRM da completare: ' : ''}${v.motivo}`);
    }
    for (const v of nonCostruite) r.push(`- ${rigaNonCostruite(v)}, nella checklist sotto.`);
  }
  r.push('');
  r.push('## Workflow finali');
  r.push('');
  for (const w of ws) {
    if (!w.id) continue;
    const titolo = /^\d{2}\.\s/.test(w.nomeRichiesto) ? w.nomeRichiesto : `${String(w.n).padStart(2, '0')}. ${w.nomeRichiesto}`;
    r.push(`### ${titolo}`);
    r.push('');
    r.push(`Link: ${linkWorkflow(w.id)}`);
    r.push(`Nome sul CRM: \`${w.nomeDalBuilder}\` · ${w.steps} step · ${(w.triggers || []).length} trigger`);
    r.push(`Sequenza: ${(w.stepTypes || []).map((stepType) => `\`${stepType}\``).join(' → ') || 'nessuna'}`);
    for (const trigger of w.triggers || []) {
      const conditions = (trigger.conditions || []).map((condition) => `\`${condition.field}\` ${condition.operator || '=='} ${valori(condition).map((value) => `«${value}»`).join(' / ')}`).join(' · ') || 'nessuna condizione';
      r.push(`Trigger \`${trigger.type}\`: ${conditions}`);
    }
    r.push('');
  }

  r.push('## Scelte fatte dall’AI');
  r.push('');
  r.push('Ogni scelta è correggibile nel passaggio umano, ma non apre un nuovo giro con l’AI.');
  r.push('- Testi: mantenuti come bozza i testi generati dal builder; approva o correggi i messaggi.');
  r.push('- Mittente: nessun mittente reale è stato inventato; approva il mittente prima di qualunque release.');
  r.push(nonConformi > 0
    ? `- Nomi: mantenuti i nomi generati dal builder; correggi i ${nonConformi} nomi non conformi al nome richiesto.`
    : '- Nomi: mantenuti i nomi generati dal builder; tutti conformi al nome richiesto.');
  // `referto.scelteAI` e' sempre `[]` da quando nessuna riparazione scrive piu' sui
  // trigger (v. commento in testa al file): il ciclo resta per compatibilita' di
  // schema, non per un elenco fisso di frasi.
  for (const choice of referto.scelteAI || []) r.push(`- ${choice}`);
  if (scarti.length) {
    const deleted = scarti.filter((item) => item.deleted);
    const kept = scarti.filter((item) => !item.deleted);
    if (deleted.length) r.push(`- Pulizia: riletti e cancellati dalla pipeline ${deleted.length} contenitori draft vuoti appartenenti ai retry di questa run.`);
    for (const item of kept) r.push(`- Pulizia non eseguita per ${item.id}: ${item.errore || 'condizioni di ownership/stato non soddisfatte'}.`);
  }
  r.push('');

  r.push('## Checklist breve del revisore — un solo passaggio');
  r.push('');
  r.push(`- [ ] Controllare la sequenza dei passi di ciascuno dei ${ws.length} workflow e il cablaggio dei rami.`);
  r.push('- [ ] Correggere i nomi CRM e controllare/correggere gli ID di form, calendari, pipeline e fasi.');
  r.push('- [ ] Approvare o correggere i testi SMS/email e il mittente reale.');
  r.push('- [ ] Controllare le scelte sopra; correggere solo quelle non aderenti al cliente.');
  r.push('');
  for (const item of checklist) r.push(`- [ ] ${item.testo}`);
  r.push('');
  r.push('Verifiche non eseguite da questa lane: firing con contatto reale e pubblicazione.');
  r.push('');
  r.push('---');
  r.push('');
  r.push(`Referto grezzo: \`artifacts/${referto.client}/applied.run-${referto.run}.json\``);
  r.push(`Prompt usati: \`${referto.promptsFile}\``);
  r.push(`Lista automazioni: ${linkLista()}`);
  // Solo se passata esplicitamente con --drive-url: senza, la riga non c'e', non un
  // link indovinato o quello dell'ultimo cliente.
  if (driveUrl) r.push(`Cartella Drive: ${driveUrl}`);
  r.push('');
  return r.join('\n');
}

async function rileggiRivalutazione(id) {
  const [doc, triggers, workflows] = await Promise.all([
    getWorkflow(id), getTriggers(id), listWorkflows({ allowDuplicateNames: true }),
  ]);
  const rows = workflows.filter(workflow => workflow.id === id);
  const row = rows.length === 1 ? rows[0] : null;
  return adattaReadbackAskai(id, LOCATION, doc, row, provaDa(id, doc, triggers), triggers);
}

export async function deliverAskai({ run = 'AI1', driveUrl = null, rivalutaRilettura = false, only = null } = {}) {
  const refertoFile = join('artifacts', CLIENT, `applied.run-${run}.json`);
  const abs = join(ROOT, refertoFile);
  if (!existsSync(abs)) throw new Error(`referto Ask AI assente: ${refertoFile}. Lancia prima \`askai\`.`);
  const precedente = JSON.parse(readFileSync(abs, 'utf8'));
  const daRivalutare = rivalutaRilettura ? only : vociDaRivalutare(precedente, { artifactsDir: ARTIFACTS }).join(',');
  const receiptFile = join(ARTIFACTS, `askai-reserve.run-${run.slice(0, -1)}.json`);
  const destinatariDaVoce = prompt => destinatariVoceAskai({ root: ROOT, artifactsDir: ARTIFACTS, client: CLIENT, locationId: LOCATION,
    receipt: existsSync(receiptFile) ? JSON.parse(readFileSync(receiptFile, 'utf8')) : null,
    testo: prompt.testo, servizio: process.env.GHL_USER_ID ?? null });
  const referto = rivalutaRilettura || daRivalutare
    ? await rivalutaReferto(precedente, { root: ROOT, artifactsDir: ARTIFACTS, client: CLIENT,
      locationId: LOCATION, run, only: daRivalutare, readWorkflow: rileggiRivalutazione, destinatariDaVoce })
    : await completaReferto(precedente);
  const current = [];
  for (const row of referto.workflows || []) {
    current.push(await verificaAskaiCorrente(row, { locationId: LOCATION, readCurrent: rileggiRivalutazione,
      readHistorical: w => {
        const dir = dirPrompt(join(ARTIFACTS, 'askai', run), w.n);
        return dir ? JSON.parse(readFileSync(join(dir, 'readback.json'), 'utf8')) : null;
      } }));
  }
  // Le cause scritte prima del 28/10/2026 diventano quelle nuove: lo stop della lane dice se era tempo o quota.
  const fermato = referto.ultimaEsecuzione?.fermato ?? referto.fermato ?? null;
  referto.workflows = current.map(w => w.causa ? { ...w, causa: causaVoce(w.causa, causaFermo(fermato)) } : w);
  Object.assign(referto, totaliReferto(referto.workflows, { fermato }));
  writeArtifactJson(abs, referto);
  const { completo, N, M } = statoConsegna(referto);
  try {
    recordPhase({
      root: ROOT,
      manifestFilePath: manifestFile(ARTIFACTS, run),
      phase: 'apply',
      artifactFile: refertoFile,
      status: referto.riusciti === referto.eseguiti ? 'passed' : (referto.riusciti ? 'partial' : 'failed'),
      extra: { generatore: 'ask-ai', riusciti: referto.riusciti, eseguiti: referto.eseguiti },
    });
  } catch (error) {
    log(`manifest apply non aggiornato dopo il merge: ${String(error.message || error).slice(0, 200)}`);
  }

  const testo = componi(referto, { driveUrl });
  const outFile = join('artifacts', CLIENT, `delivery.run-${run}.md`);
  writeArtifactText(join(ROOT, outFile), testo);

  const slackText = componiSlack(referto, { outFile, driveUrl });
  const slackFile = join('artifacts', CLIENT, `slack.run-${run}.txt`);
  writeArtifactText(join(ROOT, slackFile), slackText);

  try {
    recordPhase({
      root: ROOT,
      manifestFilePath: manifestFile(ARTIFACTS, run),
      phase: 'delivery',
      artifactFile: outFile,
      // Lo stato del manifest riflette lo stesso readback della riga "Stato" del
      // documento: `passed` solo a M/M, mai un `passed` che copre dei gusci.
      status: completo ? 'passed' : 'partial',
      extra: { generatore: 'ask-ai', completo, workflowConPassi: N, workflowAttesi: M },
    });
  } catch (error) {
    log(`manifest non aggiornato: ${String(error.message || error).slice(0, 200)}`);
  }

  log(`consegna: ${outFile}`);
  log(`slack: ${slackFile}`);
  log(completo ? `stato: PRONTO PER REVISIONE UMANA (${N}/${M})` : `stato: INCOMPLETO (${N}/${M})`);
  return { outFile, testo, slackFile, slackText, completo, N, M };
}

if (isMain(import.meta.url)) {
  // `contenitoriVuotiStorici` cancella gusci verificati: e' l'unica scrittura rimasta
  // in questo file, ed e' comunque una scrittura. Stesso lock di
  // run.mjs/implement.mjs/setup.mjs/cleanup.mjs, preso e rilasciato attorno a tutto
  // il comando (non c'e' un `--apply` qui: `deliver-askai` scrive sempre quel poco).
  const release = acquireRunLock({ root: ROOT, client: CLIENT, phase: 'deliver-askai' });
  try {
    const esito = await deliverAskai({
      run: arg('--run', process.env.GHL_RUN || 'AI1'),
      driveUrl: arg('--drive-url', null),
      rivalutaRilettura: process.argv.includes('--rivaluta-rilettura'),
      only: arg('--only', null),
    });
    // Exit code 3 = INCOMPLETO (N < M): stessa convenzione di `deliver.mjs`/`run.mjs`
    // per una run parziale. Il cron prompt lo legge per decidere se il cliente puo'
    // andare in 03-fatto o deve restare in 02-in-corso.
    if (!esito.completo) process.exitCode = 3;
  } finally {
    release();
  }
}
