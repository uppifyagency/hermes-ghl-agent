import {loadSemanticExecution} from '@hermes-ghl-agent/engine';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { classificaScrittura } from '@hermes-ghl-agent/engine';
import { recordedAccessBlock } from '@hermes-ghl-agent/engine';
import { manifestFile, loadManifest } from '@hermes-ghl-agent/engine';
import { sourceResiduals } from '@hermes-ghl-agent/engine';
import { fileURLToPath } from 'node:url';
import { assertExistingPathInside } from '@hermes-ghl-agent/engine';
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
import { hasHumanHandoff } from './human-handoff.mjs';
import { authorBudget, authorFailed } from './author-recovery.mjs';
import { consegnata, runChiusa } from './chiusura.mjs';

export function completionStatus(t) {
  const partial = hasHumanHandoff(t);
  if (!partial && !t.reviewFileId) return 'blocked';
  const scoped=t.authoringPacket?.semanticPolicy==='groups-v2'||t.author?.semanticPolicy==='groups-v2'||!!t.author?.semanticReviewSha256;
  if (partial && (!t.humanHandoff.binding || t.humanHandoff.binding.client !== t.slug || t.humanHandoff.binding.run !== t.run
    || t.humanHandoff.binding.locationId !== t.intake?.locationId
    || t.humanHandoff.binding.sourceSha256 !== t.intake?.markdownSha256
    || !t.humanHandoff.reportSha256
    || (t.fasi?.consegna && t.fasi.consegna.sha256 !== t.humanHandoff.reportSha256))) return 'human_handoff';
  if (!partial && !t.esito?.pulito) return 'blocked';
  if (t.slug && /^[A-Za-z0-9_-]+$/.test(t.slug) && /^[A-Za-z0-9_-]{1,16}$/.test(t.run ?? '')) {
    const file = manifestFile(join(ROOT, 'artifacts', t.slug), t.run);
    const invalid = partial ? 'human_handoff' : 'blocked';
    let present = false;
    try { present = Boolean(lstatSync(file)); }
    catch (error) { if (error.code !== 'ENOENT') return invalid; }
    const manifest = loadManifest(file);
    if ((present || scoped) && !manifest) return invalid;
    if (manifest) {
      let spec = {};
      try {
        const bytes = readFileSync(assertExistingPathInside(ROOT, join(ROOT, manifest.specPath), 'completion spec'));
        if (createHash('sha256').update(bytes).digest('hex') !== manifest.specSha256) return invalid;
        spec = JSON.parse(bytes);
        if (manifest.sourceSha256) {
          const source = readFileSync(assertExistingPathInside(ROOT, join(ROOT, manifest.sourceDoc), 'completion source'));
          if (createHash('sha256').update(source).digest('hex') !== manifest.sourceSha256) return invalid;
        }
      } catch { return invalid; }
      if (partial && (manifest.specSha256 !== t.humanHandoff.binding.specSha256
        || manifest.manifestId !== t.humanHandoff.binding.manifestId)) return invalid;
      if(scoped){try{const decision=loadSemanticExecution({root:ROOT,artifactsDir:join(ROOT,'artifacts',t.slug),spec,specPath:join(ROOT,manifest.specPath),client:t.slug,locationId:t.intake.locationId,turno:t,verificaContratto:false});if(!partial&&decision?.partial)return 'blocked';}catch{return invalid;}}
      if (!partial && sourceResiduals(spec, manifest).length) return 'blocked';
    }
  }
  if (partial && (!t.reviewFileId || !t.fasi?.consegna)) return t.fasi?.drive03 ? 'human_handoff' : 'delivery_pending';
  if (!notificaProvata(t)) {
    if (t.fasi?.slack?.status === 'sent' || t.slackDelivery?.recipient) return 'notification_pending';
    return 'awaiting_recipient';
  }
  if (!t.fasi?.consegna?.sha256) return 'delivery_pending';
  if (partial) {
    const proof = t.fasi?.drive03;
    return proof?.kind === 'human_handoff' && proof.reviewFileId === t.reviewFileId
      && proof.reviewSha256 === t.humanHandoff.reportSha256
      && proof.sourceSha256 && proof.sourceSha256 === t.intake?.markdownSha256 ? 'delivered_partial' : 'delivery_pending';
  }
  return t.fasi?.drive03 ? 'completed' : 'delivery_pending';
}

const inviato = message => message?.status === 'sent' && /^\d+\.\d+$/.test(message.ts ?? '');

/**
 * Notifica provata: canale e DM del tecnico con la loro ricevuta. Dopo l'uscita D5 (tecnico mai
 * risolto, `slackDelivery.soloCanale`) basta il canale dei revisori.
 */
export function notificaProvata(t) {
  const d = t.slackDelivery;
  if (d?.soloCanale && !d.recipient) return inviato(d.messages?.channel);
  return t.fasi?.slack?.status === 'sent' && Boolean(d?.recipient?.id) && inviato(d.messages?.channel) && inviato(d.messages?.dm);
}

// Nei checkpoint storici fasi.spec veniva salvata prima di lanciare il figlio, anche senza marcatore.
export function implementazioneGiaRichiesta(t) {
  return Boolean(t.fasi?.apply || t.worker?.implementationRequested || (t.author?.status === 'approved' && t.fasi?.spec));
}

export function recoveryAction(t) {
  if (runChiusa(t)) return null;
  if (hasHumanHandoff(t) || completionStatus(t) === 'completed') return null;
  if (t.humanHandoff?.status === 'superseded' || ['referto_03_non_verificato', 'referto_diverso_su_drive'].includes(t.esito?.codice)) return 'finish';
  if (implementazioneGiaRichiesta(t)) return 'recover';
  if (t.author?.status === 'approved') return 'implement';
  if(t.semanticCorrection?.status==='running')return 'author';
  if (t.fasi?.spec) return 'report';
  if (!authorBudget(t).exhausted) return 'author';
  return 'report';
}

/** Gli input del cliente: se cambiano, i tentativi ripartono da zero. */
export function recoveryFingerprint({ root, turno, remoteFiles, slackConfig = '' }) {
  const spec = join(root, 'specs', `${turno.slug}.run-${turno.run}.json`);
  const values = [existsSync(spec) ? readFileSync(spec) : 'missing'];
  // Ogni `touch` di questo file forza un tentativo subito, senza aspettare il backoff (es. accesso
  // ripristinato): conta la data, non il contenuto, altrimenti funzionerebbe una volta sola.
  const force = join(root, 'artifacts', turno.slug, 'recovery-force');
  values.push(existsSync(force) ? `force:${statSync(force).mtimeMs}` : 'no-force');
  // Conta il blocco API, non la sola UI o le date del record. Un diniego non viene riconciliato da metadata.
  values.push(recordedAccessBlock(join(root, 'artifacts', turno.slug), { client: turno.slug, locationId: turno.intake?.locationId })
    ? 'access-blocked' : 'no-access-block');
  const sources = remoteFiles.filter(f => f.Name === turno.drive.originale || f.Name === 'NOTE.md')
    .map(f => [f.Name, f.ID, f.Size, f.ModTime]).sort((a, b) => a[0].localeCompare(b[0]));
  const hash = createHash('sha256');
  for (const value of [...values, JSON.stringify(sources), slackConfig]) hash.update(value).update('\0');
  return hash.digest('hex');
}

/** Un record scritto prima di codeVersion prende la versione corrente come base, senza tentativi in piu. */
export function adoptRecoveryBaseline(t, { fingerprint, codeVersion }) {
  if (!t.recovery?.fingerprint || t.recovery.codeVersion) return false;
  t.recovery = { ...t.recovery, fingerprint, codeVersion };
  return true;
}

// Una recovery che fallisce sempre allo stesso modo (ownership, account sospeso, prova
// mancante) ritentata ogni 15 minuti faceva 25 tentativi in una notte. Il backoff raddoppia
// fino a 6 ore: cio che si sblocca da fuori riparte al tentativo dopo, senza martellare.
// Vale anche per l'autore: le sessioni del modello le limita authorBudget, e l'attesa
// author_retry fa uscire dalla coda chi non riparte mai.
export const RECOVER_BACKOFF_MAX_MS = 6 * 60 * 60_000;

export function recoveryRetryAt(t) {
  const r = t.recovery;
  if (!r?.lastAttemptAt) return null;
  return Date.parse(r.lastAttemptAt) + Math.min(15 * 60_000 * 2 ** Math.max(0, (r.attempts ?? 1) - 1), RECOVER_BACKOFF_MAX_MS);
}

export function recoveryDue(t, { fingerprint, codeVersion }, now = Date.now()) {
  if (t.recovery?.fingerprint !== fingerprint || t.recovery.codeVersion !== codeVersion) return true;
  const at = recoveryRetryAt(t);
  return at !== null && now >= at;
}

const TERMINALI = new Set(['completed', 'delivered_partial']);
// Fasi di referto: ogni ritento le riscrive, quindi il loro orario misura un tentativo,
// non un avanzamento del lavoro del cliente.
const FASI_DI_REFERTO = new Set(['recovery', 'consegna', 'slack', 'referto', 'commit']);

// L'errore della recovery vale finche' un esito successivo non lo supera: una ripresa manuale
// che fallisce altrove non deve mostrare ancora il vecchio 403. Il margine copre il referto
// che la stessa recovery scrive subito dopo.
function freshRecoveryError(t) {
  const { lastError, lastErrorAt } = t.recovery ?? {};
  if (!lastError || !lastErrorAt) return null;
  return !t.esito?.at || Date.parse(t.esito.at) - Date.parse(lastErrorAt) < 30 * 60_000 ? lastError : null;
}

/** Cosa mostra il monitor per un cliente: lo stato del cliente, non l'esito del launcher. */
export function clientView(t) {
  const status = completionStatus(t);
  const terminal = TERMINALI.has(status);
  const fasi = Object.entries(t.fasi ?? {}).filter(([nome, v]) => v?.at && (terminal || !FASI_DI_REFERTO.has(nome)))
    .sort((a, b) => a[1].at.localeCompare(b[1].at));
  const [phase, last] = fasi.at(-1) ?? [null, null];
  const chiusa = runChiusa(t);
  const retryAt = terminal || chiusa ? null : recoveryRetryAt(t);
  const correzione = [t.semanticCorrection && `automatica ${t.semanticCorrection.status}`,
    t.humanCorrections?.length && `umane ${t.humanCorrections.length}, ultima ${t.humanCorrections.at(-1).status}`].filter(Boolean).join('; ');
  return {
    slug: t.slug, status, phase, lastProgressAt: last?.at ?? null,
    lastAttemptAt: t.recovery?.lastAttemptAt ?? null, attempts: t.recovery?.attempts ?? 0,
    block: terminal ? null : chiusa ? `run ${t.chiusura.run} chiusa: ${t.chiusura.motivo}` : (freshRecoveryError(t) ?? t.esito?.bloccato ?? t.esito?.errore ?? (t.worker?.status === 'failed' ? t.worker.error : null) ?? null),
    nextRetryAt: retryAt === null ? null : new Date(retryAt).toISOString(),
    ...(chiusa ? { chiusura: { motivo: t.chiusura.motivo, at: t.chiusura.at } } : {}),
    ...(correzione ? { correzione } : {}),
    ...(t.attesa ? { attesa: t.attesa.codice, scadenzaAt: t.attesa.scadenzaAt, uscita: t.attesa.esito?.uscita ?? null } : {}),
  };
}

/** Input nuovo: si riparte da uno. Solo codice nuovo: il conteggio continua, e il backoff con lui. */
export function beginRecovery(t, { fingerprint, codeVersion }, action, now = new Date().toISOString()) {
  const previous = t.recovery?.fingerprint === fingerprint ? t.recovery.attempts : 0;
  t.recovery = { fingerprint, codeVersion, action, attempts: previous + 1, lastAttemptAt: now };
}

/**
 * La run tiene la sua cartella in 02-in-corso, non e' chiusa e non e' consegnata (chiusura.mjs). Un
 * intake con lo stesso slug ne sovrascriverebbe il checkpoint. Un turno bloccato prima di 02, o
 * riportato in 01, no.
 */
export function runInProgress(t) {
  return !runChiusa(t) && Boolean(t?.fasi?.drive02 && !t.fasi.drive01) && !consegnata(t, completionStatus(t));
}

/**
 * Lo stato di attesa di un cliente, codice di ATTESE (src/turno/attese.mjs), o null se sta
 * lavorando o ha finito. `accessoBloccato`: recovery-access.json nega API (o ha una forma sconosciuta), non solo UI.
 */
export function codiceAttesa(t, { accessoBloccato = false } = {}) {
  if (runChiusa(t)) return 'rientro_in_attesa';
  const status = completionStatus(t);
  // Anche su un checkpoint non terminale: fonteDopoConsegna la registra solo una cartella vista in 03-fatto.
  if (t.fonteDopoConsegna) return 'fonte_dopo_consegna';
  if (TERMINALI.has(status)) return null;
  // Prima dello stato della consegna: un handoff o una notifica in sospeso con la fonte cambiata si chiude anche lui.
  if (t.recovery?.sourceChanged) return 'source_changed';
  if (status !== 'blocked') return status;
  const action = recoveryAction(t);
  return action ? ATTESA_DELL_AZIONE[action](t, accessoBloccato) : null;
}

// Un'azione gia' ritentata senza avanzare e' un'attesa con la sua uscita; la prima volta no.
const ritentata = (t, codice) => (t.recovery?.attempts ?? 0) > 0 ? codice : null;

// L'attesa di un cliente bloccato, per ogni azione di recoveryAction. Ogni azione ha la sua riga:
// un cliente che non avanza ha sempre un codice, e quindi un'uscita in ATTESE.
const ATTESA_DELL_AZIONE = {
  implement: (t, accessoBloccato) => accessoBloccato ? 'access_blocked' : ritentata(t, 'recovery_retry'),
  recover: (t, accessoBloccato) => accessoBloccato ? 'access_blocked' : ritentata(t, 'recovery_retry'),
  finish: (t, accessoBloccato) => accessoBloccato ? 'access_blocked' : ritentata(t, 'recovery_retry'),
  author: t => ritentata(t, 'author_retry'),
  report: t => authorFailed(t) ? 'author_failed' : ritentata(t, 'recovery_retry'),
};

/**
 * Un'implementazione richiesta che non ha mai scritto sul CRM: nessuna riga dell'audit per la
 * location del cliente dalla richiesta in poi, e nessun apply registrato oppure un apply uscito
 * con errore prima di creare il manifest della run. Il primo e' il caso del 14/10 (la consegna
 * cade prima di implement), il secondo quello di Accademia del 19/10 (implement esce con 1 nel
 * layout). In entrambi `recover` cerca un manifest che non nascera' mai, e niente e' stato
 * scritto da riconciliare: solo qui ripetere implement e' sicuro. Un audit che non si legge non
 * prova zero scritture, quindi non si rifa.
 */
export function implementazioneSenzaScritture(t, { root }) {
  if ((!t.worker?.implementationRequested && !t.fasi?.spec) || t.author?.status !== 'approved') return false;
  const dir = join(root, 'artifacts', t.slug);
  if (existsSync(join(dir, `applied.run-${t.run}.json`))) return false;
  // Una copia storica priva dell'audit può ancora contenere una ricevuta di setup della stessa run.
  if (existsSync(join(dir, `setup.run-${t.run}.json`)) && !existsSync(join(root, 'artifacts', 'audit.log'))) return false;
  const file = manifestFile(dir, t.run);
  if (t.fasi?.apply && (!t.fasi.apply.exit || existsSync(file))) return false;
  if (existsSync(file)) {
    const manifest = loadManifest(file);
    if (!manifest?.manifestId || manifest.client !== t.slug || manifest.run !== t.run || manifest.locationId !== t.intake.locationId
      || manifest.workflowRecovery || manifest.phases?.apply?.status !== 'not_run') return false;
  }
  return auditSenzaScritture(t, root);
}

// Nei checkpoint antecedenti al marcatore, l'inizio della run comprende anche i tentativi interrotti.
export function auditSenzaScritture(t, root, { soloWorkflow = false } = {}) {
  const da = Date.parse(t.worker?.implementationRequested ? t.worker.implementationStartedAt : t.inizio);
  if (!Number.isFinite(da) || !t.intake?.locationId) return false;
  const audit = join(root, 'artifacts', 'audit.log');
  let righe;
  try { righe = readFileSync(audit, 'utf8').split('\n'); } catch (e) { return e.code === 'ENOENT'; }
  return !righe.some((riga) => {
    if (!riga.includes(t.intake.locationId)) return false;
    try {
      const r = JSON.parse(riga);
      if (r.locationId !== t.intake.locationId || Date.parse(r.at) < da) return false;
      if (!soloWorkflow) return true;
      if (r.event === 'identity_confirmed') return false;
      if (!['write_attempt', 'write_result'].includes(r.event) || !r.method || !r.path) return true;
      return Boolean(classificaScrittura(r.method, r.path));
    } catch { return true; }
  });
}
