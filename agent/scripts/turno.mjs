#!/usr/bin/env node
import {loadSemanticExecution,SEMANTIC_REVIEW_VERSION} from '@hermes-ghl-agent/engine';
import { planWorkflowLayout, layoutNames } from '@hermes-ghl-agent/engine';
// Il turno del cron, dalla cartella Drive alla consegna, senza un manuale da recitare.
//
//   node agent/scripts/turno.mjs prepara      lock, raccolta, intake, identita', Drive 01->02, inventario
//   node agent/scripts/turno.mjs implementa --client <slug>   dopo lo spec: dry-run, poi il resto in background
//   node agent/scripts/turno.mjs scarta --client <slug> --motivo "<perche'>"   il documento non e' da processare
//   node agent/scripts/turno.mjs riprendi --client <slug>      riparte dalla fase fallita
//   node agent/scripts/turno.mjs riprendi --client <slug> --retry-setup-failure
//                                         ripete solo un setup fallito per tag-readback, se plan/apply non sono partiti
//   node agent/scripts/turno.mjs riprova --cartella "<nome Drive>"   dimentica una segnalazione
//   node agent/scripts/turno.mjs stato        lock e stato del turno in corso
//
// Il modello fa una cosa sola: documento -> spec. Tutto il resto (lock, Drive, identita',
// onboarding, dry-run, apply, consegna, commit, Slack, referto) sta qui, e ogni fase e'
// registrata in artifacts/<slug>/turno.json: una ripresa salta quelle gia' fatte.
//
// La prima riga di stdout e' il verdetto per il modello:
//   SILENZIO      niente da fare, o un altro turno sta lavorando: rispondi [SILENT]
//   BLOCCATO      fermato per una causa sostanziale; referto e BLOCCATO.md gia' inviati
//   SCRIVI_SPEC   scrivi lo spec indicato, poi `implementa`
//   SPEC_ERRATO   il dry-run lo respinge: correggi lo spec e rilancia `implementa`
//   RIPRESA_RIFIUTATA un cancello previsto respinge `riprendi`: nessun guasto o avviso
//   AVVIATO       apply, review e consegna proseguono in background, il turno e' finito
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, openSync, closeSync, appendFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs, parseEnv } from 'node:util';
import { resolveIntakeIdentity, intakeNameLocationIds } from '../src/intake/client-intake.mjs';
import { assertSameDocument } from '../src/intake/document-identity.mjs';
import { prepareIntakeFiles } from '../src/intake/prepare-intake.mjs';
import { assertIntakePath } from '../src/intake/source-path.mjs';
import { stageIntakeSources } from '../src/intake/stage-sources.mjs';
import { readIntakeSource, IntakeSourceReadError } from '../src/intake/source-transport.mjs';
import { fonteSuDrive, restituisciCartellaChiusa, transitionIntakeDrive } from '../src/intake/drive-transition.mjs';
import { ChiusuraRifiutata, assertRunLegata, chiudiRun, consegnata, fonteDopoConsegna, runChiusa } from '../src/turno/chiusura.mjs';
import { cartelle, impronteSegnalate, prossima } from '../src/turno/cartelle.mjs';
import { rigaStato, statoPulito, testoBloccato, notaDestinatarioReview } from '../src/turno/testi.mjs';
import { clientSlack } from '../src/turno/slack.mjs';
import { resolveReviewRecipient, notifyReview } from '../src/turno/notify-review.mjs';
import { consegnaModulo, cercaModulo } from '../src/turno/consegna-modulo.mjs';
import { corpoSlack } from '../src/turno/messaggio-slack.mjs';
import { appendTiming } from '../src/turno/timings.mjs';
import { writeJsonAtomic } from '@hermes-ghl-agent/engine';
import { avvisa as avvisaTurno, avvisaGuasto, causa } from '../src/turno/avvisi.mjs';
import { BARRIERA, cronLock, gitInFila, leggiLock, lockCliente, lockPresenti, lockVivo, manutenzione } from '../src/turno/locks.mjs';
import { leggiRegistro, scriviVoce, togliVoci } from '../src/turno/registri.mjs';
import { azioneChiusura, completionErrors, verificaChiuso } from '../src/turno/chiuso.mjs';
import { hasHumanHandoff, prepareHumanHandoff, approvazioneParziale, supersedeHumanHandoff, restoreHumanHandoff, completaNomiFinali } from '../src/turno/human-handoff.mjs';
import { completionStatus, runInProgress, codiceAttesa, notificaProvata, recoveryFingerprint, adoptRecoveryBaseline, recoveryDue, beginRecovery, clientView, implementazioneGiaRichiesta, implementazioneSenzaScritture, auditSenzaScritture } from '../src/turno/lifecycle.mjs';
import { turnoCodeVersion } from '../src/turno/code-version.mjs';
import { ATTESE, BLOCCHI, osservaAttesa, uscitaDovuta, registraUscita, fuoriCoda, ritentoIntake } from '../src/turno/attese.mjs';
import { recordedAccessBlock } from '@hermes-ghl-agent/engine';
import { conteggioWorkflowConsegna, leggiRiserva } from '@hermes-ghl-agent/engine';
import { allaScansione, consegnaDaRigenerare, dopoImplement, dopoRecovery, pianoParziale } from '../src/turno/ripresa-askai.mjs';
import { applyCurrent, loadManifest, validateManifest, recordPhase, writeArtifactText } from '@hermes-ghl-agent/engine';
import { AGENT_DIR, config } from '../src/config.mjs';
import { sourceAdapter } from '../src/adapters/source.mjs';
import { workflowLink } from '../src/links.mjs';
import { assertClientSlug } from '@hermes-ghl-agent/engine';
import { IntakeConflict } from '../src/intake/conflict.mjs';
import { descriviVoce, leggiInutilizzabile } from '@hermes-ghl-agent/engine';
import { beginIntakeRun, previousWorkflowNote, isHistoricalFolder } from '../src/turno/run-start.mjs';
import { RipresaRifiutata, validateSemanticReview } from '../src/turno/runtime.mjs';
import { assertAuthorReopenable, authorFailed, reopenAuthorBudget } from '../src/turno/author-recovery.mjs';

// The workspace is the engine's data root (clients/, specs/, artifacts/, client-docs/).
const CONFIG = config();
const ROOT = CONFIG.workspace;
const AGENT = AGENT_DIR;
const SOURCE = sourceAdapter(CONFIG);
// The engine's `author-packet` writes the author budget into the packet: it must be the one the agent runs.
process.env.ENGINE_AUTHOR_SECONDS ??= String(CONFIG.author.author_seconds);
// La fixture offline intercetta il comando letterale `node`; in produzione il
// figlio deve ereditare esattamente il runtime del processo padre.
const CHILD_NODE = process.env.GHL_TEST_COMMAND_MOCK ? 'node' : process.execPath;
let RUN = 'AI1';
const MAX_DRY_RUN = 2;
let OWNER = process.env.HERMES_SESSION_ID || process.env.GHL_CRON_OWNER || '';
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const ora = () => new Date().toISOString();
const rel = (p) => p.replace(`${ROOT}/`, '');

class Blocco extends Error {
  constructor(titolo, causa, cosaFare, dettagli = []) {
    super(`${titolo}: ${causa}`);
    Object.assign(this, { titolo, causa, cosaFare, dettagli });
  }
}

// --- strumenti ---------------------------------------------------------------------------

// La barriera tiene la selezione, il lock del cliente tiene il lavoro (src/turno/locks.mjs).
// Sotto un worker i lock del cliente li rilascia il worker, dopo la sua ultima scrittura su
// turno.json: se li rilasciasse un figlio, l'altro worker potrebbe scegliere il cliente prima.
const SOTTO_WORKER = Boolean(process.env.GHL_CRON_WORKER_PID);
const presi = new Set();
const lockSu = (file, ...args) => cronLock(ROOT, file, OWNER, args);
function prendi(file, slug, nome) {
  const r = lockSu(file, 'take', slug, nome);
  if (![0, 10, 11, 20].includes(r.code)) throw new Error(`lock: ${r.out}`);
  if (r.code !== 20) presi.add(file);
  // Un comando a mano non lavora un cliente durante una manutenzione. Presa prima, controllo
  // poi: la manutenzione prende la barriera e aspetta i clienti, quindi uno dei due vede l'altro.
  // Sotto un worker il controllo l'ha gia' fatto il worker dopo lo slot.
  if (r.code !== 20 && file !== BARRIERA && !SOTTO_WORKER && manutenzione(leggiLock(ROOT, BARRIERA)) && lockVivo(ROOT, BARRIERA)) {
    if (r.code !== 10) lascia(file);
    throw new Error(`manutenzione in corso (${leggiLock(ROOT, BARRIERA).owner}): nessun lavoro sul cliente ${slug} finche' non finisce`);
  }
  return { ...r, preso: r.code !== 20 };
}
function lascia(file) {
  lockSu(file, 'release');
  presi.delete(file);
}
const lasciaBarriera = () => { if (presi.has(BARRIERA)) lascia(BARRIERA); };
function rilasciaTutto() {
  lasciaBarriera();
  if (!SOTTO_WORKER) for (const file of [...presi]) lascia(file);
}
const descriviLock = () => lockPresenti(ROOT).map((l) => `${l.file} owner=${l.owner ?? '-'} slug=${l.slug ?? '-'} fase=${l.fase ?? '-'}`).join('\n') || 'nessun lock';
const fase = (slug, nome) => {
  const r = lockSu(slug === '-' ? BARRIERA : lockCliente(slug), 'phase', slug, nome);
  if (r.code !== 0) throw new Error(`lock: ${r.out}`);
  const dir = join(ROOT, 'artifacts', 'turni');
  mkdirSync(dir, { recursive: true });
  appendTiming(join(dir, 'timings.jsonl'), { at: ora(), owner: OWNER, slug, phase: nome });
};

const LETTURE_RCLONE = new Set(['lsjson', 'lsf', 'cat', 'hashsum']);
const drive = { n: 0, tentativi: 0, ms: 0 };
const rcloneConRiprova = (args, { encoding = 'utf8', maxBuffer = 64 * 1024 * 1024, timeout = 120_000 } = {}) => {
  for (let tentativo = 1; ; tentativo++) {
    drive.tentativi += 1;
    try {
      return SOURCE.run(args, { cwd: ROOT, encoding, maxBuffer, timeout, killSignal: 'SIGKILL' });
    } catch (e) {
      // La quota al minuto del client_id condiviso di rclone torna libera in pochi secondi:
      // una lettura si ripete, una scrittura no, perche' potrebbe essere gia' avvenuta.
      const quota = /rateLimitExceeded|Quota exceeded/.test(`${e.stderr ?? ''}${e.message}`);
      if (tentativo === 3 || !quota || !LETTURE_RCLONE.has(args[0])) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, (Number(process.env.GHL_RCLONE_RETRY_MS) || 15000) * tentativo);
    }
  }
};
const rclone = (args, opzioni) => {
  const started = Date.now();
  try {
    return rcloneConRiprova(args, opzioni);
  } finally {
    drive.n += 1;
    drive.ms += Date.now() - started;
  }
};
const remoteCat = (path) => rclone(['cat', path], { encoding: 'buffer' });
const remoteHash = (path) => sha256(remoteCat(path));
const remoteDocumentIdentity = (path, fileName, intake) => assertSameDocument({ bytes: remoteCat(path), fileName, intake });
/** La fonte di `t` nello stage, letta ora e classificata contro la ricevuta (classificaFonte): null senza prova. */
const leggiFonte = (stage, t) => fonteSuDrive(t, { stage, run: args => rclone(args, { encoding: 'buffer' }) });
/** Le letture di un tick: una per cliente e stage, condivisa dai rami della stessa scansione. */
function fontiDelTick() {
  const lette = new Map();
  return (stage, t) => {
    const chiave = `${t.slug}\0${stage}`;
    if (!lette.has(chiave)) lette.set(chiave, leggiFonte(stage, t));
    return lette.get(chiave);
  };
}
const consegnataOra = (t, stage = null) => consegnata(t, completionStatus(t), stage);
const impronteNuove = fonte => (fonte?.esito === 'diversa' ? { sourceSha256: fonte.sourceSha256, markdownSha256: fonte.markdownSha256 } : null);
const lsDirs = (stage) => JSON.parse(rclone(['lsjson', '--dirs-only', `fonte:${stage}/`]));
const linkCartella = (id) => SOURCE.folderLink(id) ?? (SOURCE.kind === 'local' ? SOURCE.describe('03-fatto') : '(id cartella non letto)');

/** node bin/ghl.mjs <cmd> --client <slug>: l'ambiente del cliente lo carica bin/ghl.mjs, mai qui. */
function ghl(cmd, slug, extra = [], log = null) {
  const started = Date.now();
  const out = log ? openSync(log, 'w') : 'pipe';
  const r = spawnSync(CHILD_NODE, ['bin/ghl.mjs', cmd, '--client', slug, ...extra], {
    cwd: ROOT, encoding: 'utf8', stdio: ['ignore', out, out], maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GHL_RUN_LOCK_OWNER: OWNER },
  });
  const testo = log ? readFileSync(log, 'utf8') : `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (log) closeSync(out);
  const dir = join(ROOT, 'artifacts', slug);
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'timings.jsonl'), JSON.stringify({ at: ora(), owner: OWNER, command: cmd, elapsedMs: Date.now() - started, code: r.status }) + '\n');
  return { code: r.status, testo };
}
const TEMPI_GIRO = join(ROOT, 'artifacts', 'turni', 'timings.jsonl');
const tempiCliente = (slug) => join(ROOT, 'artifacts', slug, 'timings.jsonl');
function cronometro(file, phase) {
  const started = Date.now(), prima = { ...drive };
  return (code = 0) => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      const record = { at: ora(), owner: OWNER, phase, elapsedMs: Date.now() - started, code,
        rclone: drive.n - prima.n, rcloneTentativi: drive.tentativi - prima.tentativi, rcloneMs: drive.ms - prima.ms };
      if (file === TEMPI_GIRO) appendTiming(file, record);
      else appendFileSync(file, JSON.stringify(record) + '\n');
    } catch (e) {
      process.stderr.write(`durata ${phase} non scritta in ${file}: ${e.message}\n`);
    }
  };
}
/** `codice` legge l'esito dal valore restituito; se `run` lancia, l'esito e' 1. */
function cronometra(file, phase, run, codice = () => 0) {
  const ferma = cronometro(file, phase);
  let code = 1;
  try {
    const r = run();
    code = codice(r);
    return r;
  } finally {
    ferma(code);
  }
}
const coda = (testo, n = 25) => testo.trimEnd().split('\n').slice(-n).join('\n');
/** La riga `Error: ...` di un figlio node morto: lo stack la spinge fuori dalla coda. */
const rigaErrore = (testo) => /^\w*Error: .+$/m.exec(testo)?.[0] ?? null;

const turnoFile = (slug) => join(ROOT, 'artifacts', assertClientSlug(slug), 'turno.json');
const leggiTurno = (slug) => (existsSync(turnoFile(slug)) ? JSON.parse(readFileSync(turnoFile(slug), 'utf8')) : null);
function salva(t) {
  mkdirSync(join(ROOT, 'artifacts', t.slug), { recursive: true });
  writeJsonAtomic(turnoFile(t.slug), t);
}
const fatto = (t, nome, dati = {}) => { t.fasi[nome] = { at: ora(), ...dati }; salva(t); };

const SEGNALATE = join(ROOT, 'artifacts', 'turni', 'segnalate.json');
const SEGNALATE_DIR = join(ROOT, 'artifacts', 'turni', 'segnalate');
const leggiSegnalate = () => leggiRegistro(SEGNALATE_DIR, SEGNALATE);
// Le cartelle che una persona ha rimesso in coda con riprova, con la data: una per nome.
const RIPROVE_DIR = join(ROOT, 'artifacts', 'turni', 'riprove');
const riprovataDopo = (nome, at) => Object.values(leggiRegistro(RIPROVE_DIR, `${RIPROVE_DIR}.json`))
  .some(v => v.cartella === nome && Date.parse(v.at) >= Date.parse(at));
/** La cartella di una run scartata resta ferma finche' una persona non la rimette in coda con riprova. */
const scartataFerma = t => t?.chiusura?.motivo === 'scartata' && !riprovataDopo(t.chiusura.cartella.nome01, t.chiusura.at);
// Un blocco dopo l'identificazione si riapre quando cambiano l'env o la voce di allowlist del
// suo cliente, non quelli di un altro cliente: ogni intake ne scrive uno.
function configCliente({ slug, locationId, condivisa }) {
  const env = join(ROOT, 'clients', `${slug}.env`);
  const voce = JSON.parse(readFileSync(join(ROOT, 'locations.allow.json'), 'utf8'))[locationId] ?? null;
  const base = [existsSync(env) ? sha256(readFileSync(env)) : null, voce];
  // Solo per il blocco 'location condivisa': riapre quando cambia l'elenco degli env, in un verso o nell'altro.
  return sha256(JSON.stringify(condivisa ? [...base, slugPerLocation(locationId)] : base));
}

function envCliente(slug) {
  const f = join(ROOT, 'clients', `${slug}.env`);
  return existsSync(f) ? parseEnv(readFileSync(f, 'utf8')) : null;
}
/** Gli slug i cui `clients/<slug>.env` dichiarano questa location: piu' di uno e' ambiguo. */
function slugPerLocation(locationId) {
  return readdirSync(join(ROOT, 'clients')).filter((x) => x.endsWith('.env')).sort()
    .filter((f) => parseEnv(readFileSync(join(ROOT, 'clients', f), 'utf8')).GHL_LOCATION_ID === locationId)
    .map((f) => f.slice(0, -4));
}

const avvisa = (file, chiave) => avvisaTurno(ROOT, file, chiave);

// Un guasto su una sola cartella non ferma la coda degli altri: riga blocked e un avviso per cartella.
// Lock e disco riguardano tutti, e fermano ancora il giro.
function guastoDiCartella(e, cartella, stage) {
  if (e instanceof ChiusuraRifiutata) return e.message;
  if (/^lock:/.test(e.message) || ['ENOSPC', 'EROFS', 'EACCES', 'EIO'].includes(e.code)) throw e;
  const referto = join(ROOT, 'artifacts', 'turni', `guasto-scansione-${sha256(cartella).slice(0, 12)}.md`);
  mkdirSync(dirname(referto), { recursive: true });
  writeFileSync(referto, `# Guasto nella scansione di ${stage}/${cartella}\n\n${e.message}\n\nLa cartella resta ferma, le altre proseguono.\n`);
  avvisa(referto, `guasto-scansione:${stage}:${cartella}:${causa(e.message)}`);
  return `guasto nella scansione: ${e.message}`;
}

// --- blocchi -------------------------------------------------------------------------------

// Il nome non basta: la presa deve avere un solo destinatario e nessuna cartella omonima rimasta in 02.
function stageRitorno(t) {
  const stages = ['01-da-implementare', '02-in-corso'];
  const cartelle = stages.flatMap(stage => {
    const nome = stage === '01-da-implementare' ? t.redo?.requestedFolder ?? t.drive.cartella : t.drive.cartella;
    return lsDirs(stage).filter(f => f.Name === nome || f.ID === t.drive.id)
      .map(f => ({ stage, corrisponde: t.drive.id && f.ID === t.drive.id && f.Name === nome }));
  });
  return cartelle.length === 1 && cartelle[0].corrisponde ? cartelle[0].stage : null;
}

function blocca(b, { cartella, impronta, driveStage = null, turno = null, cliente = turno && { slug: turno.slug, locationId: turno.intake.locationId } }, { inScansione = false } = {}) {
  if (turno?.redo && (!driveStage || driveStage === '01-da-implementare')) cartella = turno.redo.requestedFolder;
  const prima = leggiSegnalate()[impronta];
  const ritento = turno?.ritorno01?.ritento ?? (ATTESE[BLOCCHI[b.titolo]]?.uscita === 'riprova' ? ritentoIntake(prima, Date.now()) : {});
  const testo = testoBloccato({ ...b, cliente, ritenta: ritento.riprovaDopo });
  const dir = turno ? join(ROOT, 'artifacts', turno.slug) : join(ROOT, 'artifacts', 'turni', impronta.slice(0, 12));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'BLOCCATO.md');
  writeFileSync(file, testo);
  const note = [];
  let stage = driveStage ?? '01-da-implementare';
  let incerto = false;
  try {
    if (!driveStage && turno?.fasi.drive02 && (!turno.fasi.drive01 || turno.ritorno01)) {
      const intake = JSON.parse(readFileSync(join(ROOT, 'artifacts', turno.slug, 'intake.json'), 'utf8'));
      if (!turno.drive.id || (intake.folderId && intake.folderId !== turno.drive.id)
        || intake.slug !== turno.slug || intake.locationId !== turno.intake.locationId
        || intake.remoteFolder !== turno.drive.cartella || (intake.intakeFolder ?? intake.remoteFolder) !== cartella
        || intake.markdownSha256 !== turno.intake.markdownSha256 || intake.originalFile !== turno.drive.originale) {
        throw new Error('Ricevuta o ID della cartella da riportare in 01 non corrispondenti al turno.');
      }
      if (!turno.ritorno01) {
        turno.ritorno01 = { cartella, impronta, ritento, blocco: { titolo: b.titolo, causa: b.causa, cosaFare: b.cosaFare, dettagli: b.dettagli } };
        salva(turno);
      }
      transitionIntakeDrive({ intake: { ...intake, folderId: turno.drive.id }, from: '02-in-corso', to: '01-da-implementare' });
      fatto(turno, 'drive01');
    }
    rclone(['copyto', file, `fonte:${stage}/${cartella}/BLOCCATO.md`]);
  } catch (e) {
    note.push(`BLOCCATO.md o ritorno in 01- non riusciti: ${e.message}`);
    if (turno?.ritorno01) {
      incerto = true;
      try {
        const dove = stageRitorno(turno);
        if (dove) {
          stage = dove;
          cartella = dove === '01-da-implementare' ? turno.ritorno01.cartella : turno.drive.cartella;
          const fonte = leggiFonte(dove, { ...turno, drive: { ...turno.drive, cartella } });
          // Una nuova fonte ha diritto al proprio giro. Non scrivere su di lei il blocco vecchio.
          if (fonte?.esito === 'diversa') {
            if (dove === '01-da-implementare') fatto(turno, 'drive01');
            incerto = false;
          }
        } else stage = 'posizione da verificare';
      } catch (lettura) {
        stage = 'posizione da verificare';
        note.push(`Rilettura del ritorno non riuscita: ${lettura.message}`);
      }
    } else if (!driveStage && turno?.fasi.drive02 && !turno.fasi.drive01) {
      stage = '02-in-corso';
      cartella = turno.drive.cartella;
    }
  }
  const tg = segnala(b, { testo, dir, cartella, stage, impronta, cliente, ritento, note, giaInviato: turno?.ritorno01?.alert });
  if (turno) {
    if (incerto) {
      turno.ritorno01.errore = note.join(' ');
      if (tg === 'inviato' || tg.startsWith("gia' segnalato")) turno.ritorno01.alert = tg;
    } else delete turno.ritorno01;
    turno.esito = { bloccato: b.titolo, at: ora(), alert: tg };
    salva(turno);
  }
  if (inScansione && incerto) return false;
  rilasciaTutto();
  console.log(`BLOCCATO ${b.titolo}\n${b.causa}\nreferto avviso: ${tg}\ncartella: ${stage}/${cartella}`);
  return true;
}

/** La cartella segnalata in segnalate.json, il referto e l'avviso: cio' che blocca e scarta hanno in comune. */
function segnala(b, { testo, dir, cartella, stage, impronta, cliente, ritento = {}, note = [], giaInviato }) {
  const config = cliente ? configCliente(cliente) : null;
  scriviVoce(SEGNALATE_DIR, impronta, { cartella, titolo: b.titolo, discoveryVersion: 2, at: ora(), ...ritento, ...(cliente ? { cliente, config } : {}) });
  const referto = join(dir, `referto.${OWNER || 'manuale'}.md`);
  writeFileSync(referto, `${testo}\nCartella: ${stage}/${cartella}\n${note.map((n) => `\n- ${n}`).join('')}\n`);
  if (giaInviato) return giaInviato;
  return ritento.riprovaDopo ? 'rimandato al fallimento definitivo'
    : avvisa(referto, `bloccato:${config ? `${impronta}:${config}` : impronta}:${b.titolo}:${causa(b.causa)}${ritento.attesa ? `:definitivo:${ritento.primaAt}` : ''}`);
}

// La richiesta d'implementazione non e' una scrittura: lo e' un apply registrato, o righe d'audit della location dopo la richiesta.
const scritturePossibili = t => (t.fasi?.apply || (implementazioneGiaRichiesta(t) && !implementazioneSenzaScritture(t, { root: ROOT }))
  ? 'scritture_possibili' : 'nessuna_scrittura');
const restituisci = t => restituisciCartellaChiusa({ chiusura: t.chiusura, run: args => rclone(args) });
// Dove sta la cartella di una run chiusa, dopo la restituzione, per BLOCCATO.md e per il referto.
const DOVE_CHIUSA = {
  in_01: c => ['01-da-implementare', c.nome01], spostata: c => ['01-da-implementare', c.nome01],
  accantonata: c => ['02-in-corso', c.nomeArchivio], archiviata: c => ['02-in-corso', c.nomeArchivio], assente: () => [null, null],
};

/**
 * Un checkpoint chiuso e' congelato fino alla presa in carico nuova (lo snapshot dell'intake ne
 * confronta i byte): qui non si salva. Finisce la restituzione della cartella, poi avvisa finche'
 * l'intake non apre la run nuova; la chiave dell'avviso resta la stessa, e avvisa la ripete ogni 24 ore.
 * Una run scartata non avvisa: l'ha chiusa una persona, che ha gia' il suo referto. Se lo scarta
 * e' morto prima di segnalarla, la segnalazione la scrive la restituzione, una volta per chiusura.
 */
function rientroChiusa(t) {
  let dove = null, errore = null;
  try { ({ dove } = restituisci(t)); } catch (e) { errore = e.message; }
  const { run, motivo, at, cartella } = t.chiusura;
  const [stage, nome] = dove ? DOVE_CHIUSA[dove](cartella) : ['02-in-corso', cartella.nome02];
  // Uno scarta morto fra la chiusura e la segnalazione: la cartella restituita non riparte da sola.
  if (scartataFerma(t) && dove && dove !== 'assente' && !Object.values(leggiSegnalate())
    .some(v => v.cartella === cartella.nome01 && v.cliente?.slug === t.slug && Date.parse(v.at) >= Date.parse(at))) {
    segnalaScartata(t, { nota: t.chiusura.nota, dove, stage, cartella: nome });
  }
  const blocco = Object.values(leggiSegnalate()).find(v => v.cartella === cartella.nome01 && (!v.cliente || v.cliente.slug === t.slug))?.titolo ?? null;
  const reason = `run ${run} chiusa (${motivo}) il ${at}: ${errore ? `restituzione in 01 non riuscita, la ripete il prossimo tick: ${errore}`
    : dove === 'assente' ? 'cartella non trovata ne\' in 01 ne\' in 02 per ID'
    : stage === '02-in-corso' ? `cartella vecchia accantonata in 02-in-corso come "${nome}"` : `cartella in ${stage}, la riprende l'intake come run nuova`}${blocco ? `; in 01 bloccata: ${blocco}` : ''}`;
  const avviso = motivo === 'scartata' ? null : uscitaDovuta(t);
  if (avviso) {
    const referto = join(ROOT, 'artifacts', t.slug, `referto.rientro-${run}.md`);
    writeFileSync(referto, `# ${t.slug}: run ${run} chiusa e non ancora ripresa\n\n${reason}\n\n${avviso.consegna}\n`);
    avvisa(referto, `attesa:${t.slug}:${run}:${t.attesa.codice}:${t.attesa.dal}`);
  }
  return { ...clientView(t), folder: nome ?? cartella.nome01, stage, reason };
}

/** Il avviso di una run chiusa dal tick: uno per run, e dice se sul CRM restano draft. */
function avvisaChiusura(t) {
  const { run, motivo, stato, crm, cartella } = t.chiusura;
  const perche = motivo === 'fonte_cambiata' ? `il documento su Drive e' cambiato a run ${run} aperta`
    : `in 01-da-implementare e' arrivata una richiesta con un documento diverso da quello della run ${run} aperta`;
  const scritture = crm === 'scritture_possibili' ? `scritture CRM presenti: i draft [${run}] restano intatti, la run nuova li elenca in consegna`
    : 'nessuna scrittura CRM';
  const dove = motivo === 'fonte_cambiata' ? 'la cartella torna in 01-da-implementare'
    : `la cartella vecchia resta in 02-in-corso come "${cartella.nomeArchivio}"`;
  const file = join(ROOT, 'artifacts', t.slug, `referto.chiusa-${run}.md`);
  writeFileSync(file, `# ${t.cliente || t.slug}: run ${run} chiusa\n\n${t.slug}: ${perche} (stato ${stato}, ${scritture}). `
    + `Run chiusa e archiviata, ${dove}: il documento nuovo riparte dall'intake come run nuova, con i suoi cancelli.\n`);
  return avvisa(file, `chiusa:${t.slug}:${run}`);
}

/** Riga K: stessi byte, markdown diverso. E' cambiato il convertitore, non la fonte: un avviso per versione del codice. */
function avvisaConversione(t, stage) {
  const versione = turnoCodeVersion(ROOT);
  if (t.conversioneAvvisata === versione) return;
  const file = join(ROOT, 'artifacts', t.slug, `referto.conversione-${t.run}.md`);
  writeFileSync(file, `# ${t.cliente || t.slug}: conversione del documento cambiata\n\nRun ${t.run}, cartella ${stage}/${t.drive.cartella}: `
    + `l'originale su Drive ha gli stessi byte della presa in carico, ma il convertitore di oggi ne produce un markdown diverso. `
    + `Non e' una fonte nuova: la run continua sul documento preso in carico. Versione del codice ${versione}.\n`);
  avvisa(file, `conversione:${t.slug}:${t.run}:${versione}`);
  t.conversioneAvvisata = versione;
  salva(t);
}

/** Osserva l'attesa del cliente, salva cio' che e' cambiato, ed esegue l'uscita se e' dovuta. */
function aggiornaAttesa(t, stage, { accessoBloccato = false, cambiato = false, fonti = leggiFonte } = {}) {
  if (osservaAttesa(t, codiceAttesa(t, { accessoBloccato })) || cambiato) salva(t);
  const avviso = uscitaDovuta(t);
  if (avviso) esciDallAttesa(t, avviso, stage, null, fonti);
}

/**
 * La fonte su Drive non e' piu' quella presa in carico. Una run consegnata (chiusura.mjs) resta
 * consegnata e avvisa una volta per versione (righe F, G). Una run aperta si chiude subito, dall'uscita di
 * source_changed (righe A-F'): `sourceChanged` salvato prima, cosi' un worker che muore qui
 * lascia al tick dopo la stessa uscita. Ritorna la riga di queue.json.
 */
function fonteCambiata(t, fonte, stage, fonti = leggiFonte) {
  if (consegnataOra(t, stage)) {
    const segnale = Boolean(t.recovery?.sourceChanged);
    if (segnale) { delete t.recovery.sourceChanged; delete t.recovery.fonteNuova; }
    aggiornaAttesa(t, stage, { cambiato: fonteDopoConsegna(t, fonte, { at: ora() }) || segnale, fonti });
    return hasHumanHandoff(t)
      ? { slug: t.slug, stage, status: 'new_revision_pending', reviewFileId: t.reviewFileId ?? null, reason: 'nuova fonte: serve nuova revisione, nessun retry dell’intent precedente' }
      : { ...clientView(t), stage, reason: 'documento cambiato dopo la consegna: la consegna resta, per rifarla rimetti la cartella in 01' };
  }
  t.recovery ??= {};
  t.recovery.sourceChanged = true;
  t.recovery.fonteNuova = impronteNuove(fonte);
  aggiornaAttesa(t, stage, { cambiato: true, fonti });
  return rientroChiusa(t);
}

/**
 * Una lettura della fonte nel tick. Una conversione cambiata avvisa e il lavoro continua; una fonte diversa
 * passa da fonteCambiata, la cui `riga` di queue.json ferma il cliente qui. `fonte` null: aspetta il tick dopo.
 */
function esaminaFonte(t, stage, fonti) {
  const fonte = fonti(stage, t);
  if (fonte?.esito === 'diversa') return { fonte, riga: fonteCambiata(t, fonte, stage, fonti) };
  if (fonte?.esito === 'conversione') avvisaConversione(t, stage);
  // Il documento consegnato tornato su Drive chiude l'attesa fonte_dopo_consegna di una run vista in 03.
  if (fonte && fonteDopoConsegna(t, fonte, {})) salva(t);
  return { fonte, riga: null };
}
const ILLEGGIBILE = 'originale illeggibile su Drive: riprovo al prossimo tick';

// --- prepara -------------------------------------------------------------------------------

async function prepara(client = null) {
  if (!OWNER) throw new Error('HERMES_SESSION_ID (o GHL_CRON_OWNER) assente: nessun proprietario per il lock.');
  if (client) {
    assertClientSlug(client);
    const prior = leggiTurno(client);
    if (prior?.slug !== client || !implementazioneGiaRichiesta(prior)) throw new Error('recovery mirata richiede un turno esistente con implementazione già richiesta');
  }
  const presa = prendi(BARRIERA, '-', 'raccolta');
  if (!presa.preso) return console.log(`SILENZIO ${presa.out}`);
  // Lo stesso proprietario che rientra riprende il cliente che tiene, se non e' ancora all'apply.
  const mio = client ? null : lockPresenti(ROOT).find((l) => l.owner === OWNER && l.file !== BARRIERA && l.slug && l.slug !== '-');
  const ripreso = mio && leggiTurno(mio.slug);
  if (ripreso && !ripreso.ritorno01 && !runChiusa(ripreso) && !ripreso.esito && !ripreso.fasi.apply && !ripreso.worker?.implementationRequested) {
    presi.add(mio.file);
    return continua(ripreso);
  }

  const lista = client ? [] : cartelle(JSON.parse(cronometra(TEMPI_GIRO, 'scan:lista:01-da-implementare', () => rclone(['lsjson', '-R', '--files-only', 'fonte:01-da-implementare/']))));
  const ritorniInAttesa = new Set(), guasti = new Set();
  if (await raccogliRiprese(client, lista, ritorniInAttesa, guasti)) return;
  if (client) { rilasciaTutto(); return console.log(`SILENZIO recovery ${client} non eleggibile nelle cartelle 02/03`); }
  const segnalate = impronteSegnalate(leggiSegnalate(), configCliente, Date.now(), lista);
  const gia = new Set(lista.filter((c) => segnalate.has(c.impronta)).map((c) => c.impronta));
  // Un cliente al lavoro in un altro turno non ferma le cartelle dietro di lui: con due slot il
  // secondo prende la prossima nello stesso tick (F7 del giudice di R6).
  const saltate = new Set([...gia, ...lista.filter(c => ritorniInAttesa.has(c.nome)).map(c => c.impronta)]);
  const occupate = [];
  let c, ctx, originale, sourceFile, noteFile, md, avvisi, id, slug, identificata;
  for (;;) {
    c = prossima(lista, saltate);
    if (!c) {
      rilasciaTutto();
      // Le cartelle di un cliente al lavoro in un altro turno restano in 01 per il prossimo tick.
      if (occupate.length) return console.log(`SILENZIO ${occupate[0].slug} e' in lavorazione in un altro turno: la cartella "${occupate[0].nome}" aspetta il prossimo tick${occupate.length > 1 ? ` (e altre ${occupate.length - 1})` : ''}`);
      const attese = lista.filter((x) => x.stato === 'in-caricamento').length;
      return console.log(`SILENZIO nessuna cartella pronta (${lista.length} in 01-, ${attese} in caricamento, ${gia.size} gia' segnalate)`);
    }
    ctx = { cartella: c.nome, impronta: c.impronta };
    if (c.stato === 'senza-documento') {
      return blocca(new Blocco('nessun documento', `La cartella "${c.nome}" non contiene candidati sorgente oltre alle note e ai file di controllo.`,
        'Carica nella cartella il documento strategico, uno solo. NOTE.md resta una nota, non una sorgente.', c.file.map((f) => `file presente: ${f}`)), ctx);
    }
    // Metadata only supplies candidates. Capture and inspect every candidate before
    // deciding cardinality; a corrupt second document cannot disappear from the count.
    fase('-', 'presa-in-carico');
    const stage = join(ROOT, 'client-docs', '.intake', OWNER.replace(/[^A-Za-z0-9_-]/g, '_'));
    assertIntakePath(ROOT, stage, { allowMissing: true });
    rmSync(stage, { recursive: true, force: true });
    mkdirSync(stage, { recursive: true });
    try {
      const selected = stageIntakeSources({ stage, folderName: c.nome, entries: c.entries,
        read: (name, { maxBytes }) => readIntakeSource({ maxBytes,
          read: () => rclone(['cat', `fonte:01-da-implementare/${c.nome}/${name}`],
            { encoding: 'buffer', maxBuffer: maxBytes + 1, timeout: 30_000 }),
          record: diagnostic => appendTiming(TEMPI_GIRO, { at: ora(), owner: OWNER, slug: '-', phase: 'scan:lettura-sorgente', ...diagnostic }),
        }) });
      originale = selected.originalFile;
      sourceFile = selected.sourceFile;
      noteFile = selected.noteFile;
      // A source can itself be called documento-operativo.md. Never overwrite it.
      md = join(mkdtempSync(join(stage, 'converted-')), 'documento-operativo.md');
      writeFileSync(md, selected.conversion.markdown, { flag: 'wx', mode: 0o600 });
      avvisi = [...selected.conversion.warnings.map(w => w.message ?? String(w)), ...selected.diagnostics];
    } catch (e) {
      if (e instanceof IntakeSourceReadError) {
        const details = [JSON.stringify(e.diagnostics)];
        if (e.kind === 'transient') return blocca(new Blocco('lettura sorgente temporaneamente indisponibile', e.message,
          'Errore di trasporto, non di formato. Il turno ritenta da solo; non rinominare o ricaricare il documento.', details), ctx);
        if (e.kind === 'limit') return blocca(new Blocco('limite lettura sorgente', e.message,
          'La lettura supera il limite byte: controllare dimensione e diagnostica, senza ignorare il limite.', details), ctx);
        return blocca(new Blocco('lettura sorgente fallita', e.message,
          'Verificare accesso e trasporto Drive. Nessuna prova di documento corrotto; gli errori sconosciuti o di accesso restano bloccanti.', details), ctx);
      }
      if (e.code === 'MULTIPLE_DOCUMENTS') return blocca(new Blocco('piu documenti', e.message,
        'Lascia una sola fonte strategica nella cartella; non scelgo fra documenti ambigui.'), ctx);
      return blocca(new Blocco('documento illeggibile', e.message,
        'Lascia una sola fonte leggibile: DOCX, PDF con testo, DOC, testo/Markdown, RTF, ODT o HTML. Per scansioni serve OCR.'), ctx);
    }

    // Identita': i location ID di cartella, file e documento devono concordare.
    try {
      id = resolveIntakeIdentity({ folderName: c.nome, fileName: originale, documentText: readFileSync(md, 'utf8') });
    } catch (e) {
      return blocca(new Blocco('location ID', e.message,
        'Metti il location ID esatto (20 caratteri) nel nome della cartella o del file, uguale in tutte le fonti che lo riportano.'), ctx);
    }
    const slugsEnv = slugPerLocation(id.locationId);
    if (slugsEnv.length > 1) {
      return blocca(new Blocco('location condivisa', `La location ${id.locationId} compare in ${slugsEnv.map((x) => `clients/${x}.env`).join(' e ')}: non scelgo io a quale cliente appartiene la cartella.`,
        'Lascia un solo clients/<slug>.env con questa location.'), { ...ctx, cliente: { slug: slugsEnv[0], locationId: id.locationId, condivisa: slugsEnv } });
    }
    const slugEnv = slugsEnv[0] ?? null;
    slug = slugEnv ?? id.slug;
    identificata = { ...ctx, cliente: { slug, locationId: id.locationId } };
    if (!slugEnv && envCliente(slug)) {
      return blocca(new Blocco('slug occupato', `Lo slug "${slug}" appartiene gia' a un'altra location (clients/${slug}.env).`,
        'Rinomina la cartella Drive con un nome cliente diverso.'), identificata);
    }
    // La scansione non ha validato il checkpoint di questo cliente: la richiesta resta in 01 e il giro dopo la riprova.
    if (guasti.has(slug)) { saltate.add(c.impronta); continue; }
    const presa = prendi(lockCliente(slug), slug, 'presa-in-carico');
    if (!presa.preso) {
      saltate.add(c.impronta);
      occupate.push({ slug, nome: c.nome });
      continue;
    }
    // Uno scarta finito fra la lettura di segnalate e questa presa: il documento scartato resta in 01.
    const riletto = leggiTurno(slug);
    const scartata = scartataFerma(riletto) ? riletto.chiusura.fonteVecchia : null;
    if (!scartata || (scartata.sourceSha256 !== sha256(readFileSync(sourceFile)) && scartata.markdownSha256 !== sha256(readFileSync(md)))) break;
    if (presa.code !== 10) lascia(lockCliente(slug));
    saltate.add(c.impronta);
  }
  const aperto = leggiTurno(slug);
  const receipt = {
    schemaVersion: 1, status: 'identified_untrusted', sourceStage: '01-da-implementare', ...id, slug,
    sourceSha256: sha256(readFileSync(sourceFile)), markdownSha256: sha256(readFileSync(md)), at: ora(),
  };
  // Una cartella in 03 e' consegnata anche se il checkpoint non lo sa ancora (worker morto prima di
  // fatto drive03): la cartella in 01 e' una richiesta nuova su un consegnato, non chiude niente.
  if (runInProgress(aperto) && lsDirs('03-fatto').some(dir => (aperto.drive.id ? dir.ID === aperto.drive.id : dir.Name === aperto.drive.cartella))) {
    aperto.observedDriveStage = '03-fatto';
    salva(aperto);
  }
  // Checkpoint anteriori all'intento di ritorno: recupera soltanto la stessa cartella
  // bloccata prima di spec/apply, rientrata fisicamente in 01 con la fonte originale.
  if (runInProgress(aperto) && !aperto.fasi.spec && !aperto.fasi.apply && !aperto.worker?.implementationRequested
    && aperto.intake.locationId === id.locationId && aperto.intake.markdownSha256 === receipt.markdownSha256
    && c.nome === (aperto.redo?.requestedFolder ?? aperto.drive.cartella)
    && existsSync(join(ROOT, 'artifacts', slug, 'BLOCCATO.md')) && stageRitorno(aperto) === '01-da-implementare') {
    fatto(aperto, 'drive01', { status: 'ritorno_riletto' });
  }
  if (runInProgress(aperto)) {
    // Riga H': lo stesso documento della run aperta e' un doppione, non una richiesta nuova.
    if (receipt.sourceSha256 === aperto.intake.sourceSha256 || receipt.markdownSha256 === aperto.intake.markdownSha256) {
      return blocca(new Blocco('run aperta in 02-in-corso', `Il cliente "${slug}" ha la run ${aperto.run} ancora aperta in 02-in-corso (cartella "${aperto.drive.cartella}", stato ${completionStatus(aperto)}) sullo stesso documento di questa cartella: e' un doppione, e la presa in carico ne sovrascriverebbe il checkpoint.`,
        `Se e' un doppione, togli questa cartella da 01-da-implementare. Per rifare la run ${aperto.run} da capo: node agent/scripts/turno.mjs scarta --client ${slug} --motivo "<perche'>" la chiude, poi node agent/scripts/turno.mjs riprova --cartella "${c.nome}". Per un documento corretto basta caricarlo: un documento diverso chiude la run aperta da solo. Rinominare la cartella non basta: lo slug viene dalla location.`), identificata);
    }
    // Riga H: una richiesta nuova chiude la run aperta, che resta in 02 col nome d'archivio.
    chiudiRun(aperto, { motivo: 'richiesta_nuova_in_01', at: ora(), da: OWNER, stato: completionStatus(aperto), crm: scritturePossibili(aperto),
      fonteNuova: { sourceSha256: receipt.sourceSha256, markdownSha256: receipt.markdownSha256 } });
    salva(aperto);
    avvisaChiusura(aperto);
    rientroChiusa(aperto);
  }
  // Prima di ogni copia: la presa in carico riscriverebbe il checkpoint del cliente in 02
  // e poi fallirebbe lo spostamento, senza BLOCCATO.md.
  if (lsDirs('02-in-corso').some((dir) => dir.Name === c.nome)) {
    return blocca(new Blocco('cartella omonima in 02-in-corso', `In 02-in-corso esiste gia' una cartella "${c.nome}": la presa in carico finirebbe sopra quella in lavorazione.`,
      'Se e\' lo stesso cliente, chiudi prima la run in 02-in-corso con node agent/scripts/turno.mjs scarta --client <slug> --motivo "<perche\'>" oppure aspetta che arrivi in 03-fatto: rinominare questa cartella non basta, lo slug viene dalla location. Se e\' un altro cliente, rinomina questa cartella.'), ctx);
  }
  const sourceFolders = lsDirs('01-da-implementare').filter(folder => folder.Name === c.nome);
  if (sourceFolders.length !== 1 || !sourceFolders[0].ID) return blocca(new Blocco('intake', 'ID della cartella in 01 assente o ambiguo.', 'Controlla la cartella sorgente, senza unire doppioni.'), identificata);
  let start;
  try {
    start = beginIntakeRun({ root: ROOT, client: slug, previous: aperto, receipt,
      folderId: sourceFolders[0].ID, fingerprint: c.impronta });
  } catch (e) {
    if (e instanceof IntakeConflict) return blocca(new Blocco('intake', e.message, 'Controlla la richiesta e lo storico del cliente prima di riprovare.'), identificata);
    throw e;
  }
  RUN = start.run;
  if (start.previousRun) Object.assign(receipt, { intakeFolder: c.nome, remoteFolder: start.remoteFolder, folderId: start.folderId });
  let prepared;
  try {
    prepared = prepareIntakeFiles({ root: ROOT, receipt, sourceFile, documentFile: md, noteFile });
  } catch (e) {
    return blocca(new Blocco('intake', e.message, `Controlla client-docs/${slug}/ e artifacts/${slug}/intake.json.`), identificata);
  }
  const t = {
    schemaVersion: 1, slug, owner: OWNER, inizio: ora(), run: RUN,
    drive: { cartella: receipt.remoteFolder, originale, impronta: c.impronta },
    intake: { locationId: id.locationId, evidence: id.evidence, sourceSha256: receipt.sourceSha256, markdownSha256: receipt.markdownSha256, sourceFormat: receipt.sourceFormat, sourceExtension: receipt.sourceExtension, conversionPolicy: receipt.conversionPolicy, revisione: prepared.revised, senzaRicevuta: prepared.unattributed },
    avvisiConversione: [...avvisi, ...prepared.unattributed.map(file => `Documento locale senza ricevuta conservato in ${file}`)],
    fasi: {},
    ...(start.previousRun ? { redo: start } : {}),
  };
  fatto(t, 'intake');
  return continua(t);
}

async function raccogliRiprese(client, inbox, ritorniInAttesa, guasti) {
  const states = readdirSync(join(ROOT, 'artifacts'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.name))
    .map(entry => leggiTurno(entry.name)).filter(Boolean);
  const candidates = [], inventory = [], scansionati = new Set(), fonti = fontiDelTick();
  // Il blocco può essersi interrotto prima del move, dopo il move o prima del referto.
  // La transizione rilegge sia l'ID della cartella sia la fonte e accetta una mossa già riuscita.
  for (const precedente of states.filter(t => t.ritorno01 && !runChiusa(t) && (!client || t.slug === client))) {
    const lock = lockCliente(precedente.slug);
    const presa = prendi(lock, precedente.slug, 'ritorno-in-01');
    if (!presa.preso) {
      ritorniInAttesa.add(precedente.ritorno01.cartella);
      continue;
    }
    const t = leggiTurno(precedente.slug);
    if (t?.ritorno01 && !runChiusa(t)) {
      const { blocco, cartella, impronta } = t.ritorno01;
      t.owner = OWNER;
      if (blocca(blocco, { cartella, impronta, turno: t }, { inScansione: true })) return true;
      ritorniInAttesa.add(cartella);
      inventory.push({ slug: t.slug, folder: cartella, status: 'blocked', reason: t.ritorno01.errore });
    }
    if (presa.code !== 10) lascia(lock);
  }
  const signaled = impronteSegnalate(leggiSegnalate(), configCliente, Date.now(), inbox);
  const requested = inbox.filter(c => c.stato === 'pronta' && !signaled.has(c.impronta));
  const requestedLocations = requested.map(c => [...new Set(c.documenti.flatMap(fileName => intakeNameLocationIds({ folderName: c.nome, fileName })))]);
  const lasciaScansionati = (tranne = null) => { for (const slug of scansionati) if (slug !== tranne) lascia(lockCliente(slug)); };
  // Una run chiusa non e' mai candidata: la sua cartella va solo riportata in 01, prima di ogni altra cosa.
  const chiuse = states.filter(runChiusa).filter(t => !client || t.slug === client);
  for (const chiusa of chiuse) {
    if (!prendi(lockCliente(chiusa.slug), chiusa.slug, 'raccolta').preso) {
      inventory.push({ ...clientView(chiusa), folder: chiusa.chiusura.cartella.nome01, reason: 'in lavorazione in un altro turno: la scansione non lo tocca' });
      continue;
    }
    scansionati.add(chiusa.slug);
    const t = leggiTurno(chiusa.slug);
    if (runChiusa(t)) inventory.push(rientroChiusa(t));
  }
  const diChiusa = folder => chiuse.some(({ chiusura: { cartella } }) => (cartella.id ? cartella.id === folder.ID : cartella.nome02 === folder.Name));
  for (const stage of ['02-in-corso', '03-fatto']) {
    const listing = JSON.parse(cronometra(TEMPI_GIRO, `scan:lista:${stage}`, () => rclone(['lsjson', '-R', '--max-depth', '2', '--hash', '--hash-type', 'md5', `fonte:${stage}/`])));
    const folders = listing.filter(entry => entry.IsDir && !entry.Path.includes('/'));
    // Due cartelle omonime hanno lo stesso prefisso di Path: i loro file non si separano.
    const omonime = new Set(folders.map(folder => folder.Name).filter((name, i, names) => names.indexOf(name) !== i));
    cronometra(TEMPI_GIRO, `scan:cartelle:${stage}`, () => { for (const folder of folders) try {
      if (diChiusa(folder)) continue;
      if (states.some(t => t.ritorno01 && ritorniInAttesa.has(t.ritorno01.cartella) && t.drive.id === folder.ID)) continue;
      const matches = states.filter(t => t.drive?.cartella === folder.Name && (!t.drive.id || t.drive.id === folder.ID));
      if (client && !matches.some(t => t.slug === client)) continue;
      if (omonime.has(folder.Name)) {
        inventory.push({ folder: folder.Name, stage, status: 'blocked', attesa: 'cartelle_omonime', reason: `cartelle omonime in ${stage}: rinomina o sposta i doppioni` });
        continue;
      }
      // Only folders untouched since before the automatic queue started (`queue.started_at` in
      // config) and with no homonym among the checkpoints: a queue folder whose checkpoint was
      // lost or whose ID changed stays blocked. Without the key, every such folder stays blocked.
      if (matches.length === 0 && stage === '03-fatto' && CONFIG.queue.started_at && Date.parse(folder.ModTime) < Date.parse(CONFIG.queue.started_at)
        && !states.some(s => s.drive?.cartella === folder.Name)) {
        // Consegnata a mano prima del turno automatico: non ha checkpoint, non c'e' niente da
        // riprendere e non e' un blocco.
        inventory.push({ folder: folder.Name, stage, status: 'outside_queue', reason: 'consegna precedente al turno automatico: nessun checkpoint, nessuna ripresa' });
        continue;
      }
      if (matches.length !== 1) {
        if (!matches.length && isHistoricalFolder({ root: ROOT, states, folder })) {
          inventory.push({ folder: folder.Name, stage, status: 'outside_queue', reason: 'cartella di una run archiviata: resta per la review, nessuna recovery' });
          continue;
        }
        inventory.push({ folder: folder.Name, stage, status: 'blocked', attesa: matches.length ? 'checkpoint_ambiguo' : 'checkpoint_assente',
          reason: matches.length ? 'checkpoint di presa in carico ambiguo' : 'checkpoint di presa in carico assente' });
        continue;
      }
      // La scansione riscrive turno.json (adozione, baseline, chiusura): solo sotto il lock del cliente,
      // e sulla copia riletta dopo la presa. Quella di `states` puo' precedere l'ultima scrittura
      // del turno che lo ha appena rilasciato.
      if (!prendi(lockCliente(matches[0].slug), matches[0].slug, 'raccolta').preso) {
        inventory.push({ ...clientView(matches[0]), folder: folder.Name, stage, reason: 'in lavorazione in un altro turno: la scansione non lo tocca' });
        continue;
      }
      scansionati.add(matches[0].slug);
      const t = leggiTurno(matches[0].slug);
      if (t?.drive?.cartella !== folder.Name || (t.drive.id && t.drive.id !== folder.ID)) {
        inventory.push({ slug: matches[0].slug, folder: folder.Name, stage, reason: 'checkpoint cambiato durante la scansione: lo rilegge il prossimo tick' });
        continue;
      }
      // Chiusa dopo la lettura di `states` (uno scarta fra la lettura e il lock): nessun ramo la lavora.
      if (runChiusa(t)) {
        inventory.push({ ...rientroChiusa(t), folder: folder.Name });
        continue;
      }
      if (!/^[A-Za-z0-9_-]{1,16}$/.test(t.run ?? '')) throw new Error(`run non valida nel checkpoint ${t.slug}`);
      if (t.redo && BLOCCHI[t.esito?.bloccato] === 'intake_input' && signaled.has(t.drive.impronta)) {
        inventory.push({ ...clientView(t), folder: folder.Name, stage, reason: 'BLOCCATO intake gia segnalato: attende nuova configurazione oppure riprova esplicita' });
        continue;
      }
      if (consegnataOra(t, stage) && requestedLocations.some(ids => !ids.length || ids.includes(t.intake.locationId))) {
        inventory.push({ ...clientView(t), folder: folder.Name, stage, reason: 'nuova richiesta in 01: identita e fonte saranno verificate dall’intake prima di una nuova run' });
        continue;
      }
      let ripresaParziale = false;
      if (hasHumanHandoff(t)) {
        // Riga F': un handoff non ancora consegnato in 03 e' una run aperta, e si chiude. Riga F:
        // consegnato in parziale, la consegna resta; un avviso per versione del documento.
        // L'originale gia' letto uguale con questa chiave di listing non si riscarica a ogni giro.
        const originali = listing.filter(file => file.Path === `${folder.Path}/${t.drive.originale}` && !file.IsDir);
        const chiave = originali.length === 1
          ? [originali[0].ID, originali[0].Size, originali[0].ModTime, originali[0].Hashes?.md5 ?? null, t.intake.markdownSha256] : null;
        const giaUguale = chiave !== null && isDeepStrictEqual(chiave, t.fonteUguale);
        const { fonte, riga } = esaminaFonte(t, stage, giaUguale ? () => ({ esito: 'uguale' }) : fonti);
        if (!giaUguale && chiave && fonte?.esito === 'uguale') { t.fonteUguale = chiave; salva(t); }
        if (!fonte || riga) {
          inventory.push(riga ? { ...riga, folder: folder.Name } : { ...clientView(t), folder: folder.Name, stage, reviewFileId: t.reviewFileId ?? null, reason: ILLEGGIBILE });
          continue;
        }
        const tornata = fonteDopoConsegna(t, fonte, { at: ora() });
        const promotion = superaHandoff(t, t.intake.markdownSha256);
        const status = completionStatus(t);
        // Una consegna parziale accettata ma interrotta fra Drive, Slack e 03 si completa da sola.
        ripresaParziale = !promotion.superseded && ['notification_pending', 'awaiting_recipient', 'delivery_pending'].includes(status);
        const riapertura = !promotion.superseded && status === 'delivered_partial' ? allaScansione(t, { root: ROOT, salva, at: ora() }) : {};
        if (!riapertura.riaperto && !promotion.superseded && !ripresaParziale) {
          inventory.push({ slug: t.slug, folder: folder.Name, stage, status, reviewFileId: t.reviewFileId ?? null,
            reason: `consegna parziale accettata, recovery automatica disabilitata; promozione a completa non provata: ${promotion.reason}${riapertura.errore ? `; ${riapertura.errore}` : ''}` });
          // Consegnato in parziale l'attesa e' finita; con prove non piu' legate e' human_handoff, che avvisa.
          aggiornaAttesa(t, stage, { cambiato: tornata, fonti });
          continue;
        }
      }
      adottaConsegnaCostruita(t);
      // L'orologio di ATTESE parte qui, alla prima osservazione: un record di prima del deploy
      // comincia a contare adesso, non dalla data vecchia.
      const accessoBloccato = recordedAccessBlock(join(ROOT, 'artifacts', t.slug), { client: t.slug, locationId: t.intake?.locationId });
      if (osservaAttesa(t, codiceAttesa(t, { accessoBloccato }))) salva(t);
      let remoteFiles = listing.filter(file => file.Path === `${folder.Path}/${file.Name}`);
      // Il listing ricorsivo dello stage a volte restituisce la cartella senza l'originale:
      // si rilegge la sola cartella, e un'assenza che resta non e' un input del cliente.
      const unOriginale = files => files.filter(file => file.Name === t.drive.originale && !file.IsDir).length === 1;
      if (!unOriginale(remoteFiles)) {
        try {
          remoteFiles = JSON.parse(rclone(['lsjson', '--hash', '--hash-type', 'md5', `fonte:${stage}/${folder.Name}/`]))
            .map(file => ({ ...file, Path: `${folder.Path}/${file.Path}` }));
        } catch { remoteFiles = []; }
        if (!unOriginale(remoteFiles)) {
          // Un originale sostituito da un solo documento con un altro nome e' una fonte da leggere (fonteSuDrive).
          const { riga } = esaminaFonte(t, stage, fonti);
          if (riga) { inventory.push({ ...riga, folder: folder.Name }); continue; }
          // Una run consegnata non aspetta un documento: l'assenza resta in inventario.
          if (!consegnataOra(t, stage)) {
            const referto = join(ROOT, 'artifacts', t.slug, `referto.originale-assente-${t.run}.md`);
            writeFileSync(referto, `# ${t.cliente || t.slug}: originale assente su Drive\n\nRun ${t.run}, cartella ${stage}/${folder.Name}: `
              + `il documento "${t.drive.originale}" non c'e', e nella cartella non c'e' un solo altro documento al suo posto. `
              + `Per correggere il documento basta caricare la versione nuova nella stessa cartella, al posto della vecchia: con piu' documenti il turno non sceglie.\n`);
            avvisa(referto, `originale-assente:${t.slug}:${t.run}`);
          }
          inventory.push({ ...clientView(t), folder: folder.Name, stage, reviewFileId: t.reviewFileId ?? null, reason: 'originale assente nel listing di Drive: riprovo al prossimo tick' });
          continue;
        }
      }
      // Fuori coda finche' non arriva un input nuovo (recovery-force, spec, fonte, NOTE.md, blocco
      // d'accesso): allora l'attesa riparte da capo.
      const rientroConInput = fuoriCoda(t) && ATTESE[t.attesa.codice].rientroConInput !== false
        && t.attesa.esito.impronta !== improntaRientro(t, remoteFiles);
      if (rientroConInput) {
        const attesaPrecedente = t.attesa.codice;
        // Prima di riaprire l'autore: un documento nuovo chiude la run, e nessuna finestra si brucia.
        // Senza una lettura della fonte il rientro aspetta il tick dopo.
        const { fonte, riga } = esaminaFonte(t, stage, fonti);
        if (!fonte || riga) {
          inventory.push(riga ? { ...riga, folder: folder.Name } : { ...clientView(t), folder: folder.Name, stage, reason: ILLEGGIBILE });
          continue;
        }
        delete t.attesa;
        if (attesaPrecedente === 'author_failed') reopenAuthorBudget(t, { at: ora(), reason: 'input nuovo dopo author_failed' });
        osservaAttesa(t, codiceAttesa(t, { accessoBloccato }));
        salva(t);
      }
      let { action } = ripresaParziale ? { action: 'partial' } : azioneChiusura(t, { root: ROOT });
      if (!action && stage !== '03-fatto') action = 'finish';
      const manifest = loadManifest(join(ROOT, 'artifacts', t.slug, `run-manifest.run-${t.run}.json`));
      if (action === 'recover' && t.fasi?.apply?.exit === 1 && !t.implementationRecoveryHistory?.length
        && manifest?.phases.setup?.status === 'failed' && manifest.phases.plan?.status === 'not_run') {
        const setupFile = join(ROOT, 'artifacts', t.slug, `setup.run-${t.run}.json`);
        const setup = existsSync(setupFile) ? JSON.parse(readFileSync(setupFile, 'utf8')) : null;
        if (setup?.failed?.length && setup.failed.every(f => SETUP_RIPROVABILE.has(f.kind))) action = 'setup_retry';
      }
      // Implementazione richiesta e mai arrivata al CRM: recover non avrebbe un manifest da cui partire.
      if (action === 'recover' && implementazioneSenzaScritture(t, { root: ROOT })) action = 'implement';
      const uscita = uscitaDovuta(t);
      const subito = uscita ? esciDallAttesa(t, uscita, stage, improntaRientro(t, remoteFiles), fonti) : null;
      if (runChiusa(t)) {
        inventory.push({ ...rientroChiusa(t), folder: folder.Name });
        continue;
      }
      if (subito) action = subito;
      const entry = { ...clientView(t), folder: folder.Name, stage, reviewFileId: t.reviewFileId ?? null };
      inventory.push(entry);
      if (!subito && fuoriCoda(t)) {
        entry.reason = `fuori coda dal ${t.attesa.esito.at}: ${t.attesa.codice}, ${t.attesa.esito.riga}`;
        continue;
      }
      if (!action) {
        action = verificaChiuso(t, stage, folder, remoteFiles, { root: ROOT, cat: remoteCat, salva });
        // Riga G: verificaChiuso ha registrato un documento cambiato dopo la consegna, che avvisa una volta per versione.
        aggiornaAttesa(t, stage, { accessoBloccato, fonti });
        Object.assign(entry, clientView(t));
      }
      if (!action) continue;
      const version = improntaRipresa(t, remoteFiles);
      if (adoptRecoveryBaseline(t, version)) salva(t);
      // Un'uscita che riparte (ripresa autore, consegna parziale, solo canale) e' gia' la decisione
      // di provare adesso: il backoff di prima non la trattiene.
      if (!subito && !recoveryDue(t, version)) {
        entry.reason = `${entry.nextRetryAt ? `prossimo tentativo dopo ${entry.nextRetryAt}` : 'tentativi consumati'}; per anticipare: touch artifacts/${t.slug}/recovery-force`;
        continue;
      }
      candidates.push({ t, stage, remoteFiles, version, action, entry });
    } catch (e) {
      for (const t of states) if (t.drive?.cartella === folder.Name) guasti.add(t.slug);
      inventory.push({ folder: folder.Name, stage, status: 'blocked', reason: guastoDiCartella(e, folder.Name, stage) });
    } });
  }
  const queueFile = join(ROOT, 'artifacts', 'turni', 'queue.json');
  const queue = cronometra(TEMPI_GIRO, 'scan:indice', () => {
    mkdirSync(dirname(queueFile), { recursive: true });
    const previousKind = existsSync(queueFile) ? JSON.parse(readFileSync(queueFile, 'utf8')).lastKind : null;
    const indice = { at: ora(), clients: inventory, lastKind: previousKind };
    writeJsonAtomic(queueFile, indice);
    return indice;
  });
  const previousKind = queue.lastKind;
  candidates.sort((a, b) => String(a.t.recovery?.lastAttemptAt ?? a.t.inizio).localeCompare(String(b.t.recovery?.lastAttemptAt ?? b.t.inizio)));
  if (!candidates.length) { lasciaScansionati(); return false; }
  if (!client && previousKind === 'recovery') {
    if (prossima(inbox, impronteSegnalate(leggiSegnalate(), configCliente, Date.now(), inbox))) {
      queue.lastKind = 'intake'; writeJsonAtomic(queueFile, queue);
      lasciaScansionati();
      return false;
    }
  }
  // Prima di beginRecovery: una fonte nuova non consuma un tentativo, chiude la run aperta, e una
  // vista in 03 la registra come fonte_dopo_consegna. Un candidato fermato dalla sua fonte lascia il
  // posto al successivo: primo per lastAttemptAt a ogni tick, fermerebbe la recovery di tutti. Una
  // run terminale ha la fonte gia' letta da verificaChiuso o dal ramo dell'handoff: la riparazione
  // della consegna (B8) parte anche con un documento nuovo.
  const fonteCandidato = (...a) => cronometra(TEMPI_GIRO, 'scan:fonte-candidato', () => fonti(...a), (esito) => (esito ? 0 : 1));
  const candidate = candidates.find(({ t, stage, entry }) => {
    if (['completed', 'delivered_partial'].includes(completionStatus(t))) return true;
    try {
      const { fonte, riga } = esaminaFonte(t, stage, fonteCandidato);
      if (fonte && !riga) return true;
      Object.assign(entry, riga ?? { reason: ILLEGGIBILE });
    } catch (e) {
      Object.assign(entry, { status: 'blocked', reason: guastoDiCartella(e, entry.folder, stage) });
    }
    return false;
  });
  if (!candidate) {
    writeJsonAtomic(queueFile, queue);
    lasciaScansionati();
    return false;
  }
  const { t, stage, remoteFiles, version, action } = candidate;
  lasciaScansionati(t.slug);
  queue.lastKind = 'recovery'; writeJsonAtomic(queueFile, queue);
  RUN = t.run;
  t.owner = OWNER;
  t.observedDriveStage = stage;
  beginRecovery(t, version, action);
  salva(t);
  fase(t.slug, 'ripresa');
  const notes = remoteFiles.filter(file => file.Name === 'NOTE.md' && !file.IsDir);
  if (notes.length > 1) throw new Error(`NOTE.md ambiguo per ${t.slug}`);
  const notePath = join(ROOT, 'client-docs', t.slug, 'NOTE.md');
  if (notes.length === 1) writeFileSync(notePath, rclone(['cat', `fonte:${stage}/${t.drive.cartella}/NOTE.md`]));
  else if (existsSync(notePath)) rmSync(notePath);
  if (action === 'author') return continua(t).then(() => true);
  // L'apply fallito non ha scritto niente: implementa riparte solo senza un apply registrato.
  if (action === 'implement' && t.fasi.apply) {
    t.applyFallitoHistory ??= [];
    t.applyFallitoHistory.push({ at: ora(), previousExit: t.fasi.apply.exit, motivo: 'apply senza manifest e senza scritture nell audit' });
    delete t.fasi.apply;
    salva(t);
  }
  lasciaBarriera();
  console.log(`RIPRENDI_CONSEGNA ${JSON.stringify({ slug: t.slug, owner: OWNER, action })}`);
  return true;
}

/**
 * L'uscita di un'attesa scaduta (ATTESE). Registra l'esito in turno.json e, se l'uscita fa
 * ripartire il cliente adesso, restituisce l'azione del tick. Nessuna uscita pubblica o scrive
 * su GHL: al piu' consegna in parziale i draft gia' scritti. `nuova_presa` e' l'unico punto del
 * tick che chiude una run per una fonte cambiata; chi chiama la riconosce da runChiusa(t).
 */
function esciDallAttesa(t, { codice, uscita, consegna: riga }, stage, impronta = null, fonti = leggiFonte) {
  const referto = () => {
    const file = join(ROOT, 'artifacts', t.slug, `referto.attesa-${codice}.md`);
    writeFileSync(file, `# ${t.cliente || t.slug}: attesa ${codice} scaduta\n\n${riga}\n\nCliente ${t.slug}, run ${t.run}, cartella ${stage}/${t.drive.cartella}. `
      + `In attesa dal ${t.attesa.dal}, scadenza ${t.attesa.scadenzaAt}.\n\nUltimo errore: ${t.recovery?.lastError ?? t.esito?.errore ?? t.author?.error ?? '-'}\n`);
    return avvisa(file, `attesa:${t.slug}:${t.run}:${codice}:${t.attesa.dal}`);
  };
  // Prima di mettere il cliente fuori coda (anche una consegna parziale senza piano lo fa): la sua
  // impronta d'uscita conterrebbe gia' un documento nuovo, e nessun rientro lo rileggerebbe. Una fonte
  // diversa chiude la run; illeggibile, aspetta il tick dopo.
  if (['fuori_coda', 'consegna_parziale'].includes(uscita) && stage !== '03-fatto') {
    const { fonte, riga } = esaminaFonte(t, stage, fonti);
    if (!fonte || riga) return null;
  }
  let azione = null, esito;
  if (uscita === 'avviso') esito = `avviso all'operatore: ${referto()}`;
  else if (uscita === 'fuori_coda' && codice === 'author_failed') {
    const bloccato = join(ROOT, 'artifacts', t.slug, 'BLOCCATO.md');
    writeFileSync(bloccato, testoBloccato({ titolo: 'autore fallito', causa: `${riga} Ultimo errore: ${t.author?.error ?? '-'}`,
      cosaFare: `Un fallimento dell'autore o uno spec incompleto non dimostra che il documento sorgente sia invalido. Una fonte valida non richiede modifiche: va completato o corretto lo spec, non il documento. Per un parziale source-bound con prove conservate, prepara un candidate completo in un file distinto: artifacts/${t.slug}/spec-correction.run-${t.run}.json. Non sovrascrivere lo spec canonico o gli archivi. Sottoponilo con node agent/scripts/turno-worker.mjs --owner <owner> --resume-client ${t.slug} --review-correction --by "<operatore>" --reason "<motivazione>". Il percorso verifica binding e prove archiviate, controlli offline e review semantica indipendente: il candidate non equivale ad approvazione e non autorizza apply. Se mancano i prerequisiti, la correzione resta rifiutata. Aggiungi o aggiorna NOTE.md solo per informazioni realmente nuove: riapre quattro tentativi dell'autore sulla stessa run ${t.run}. Se invece il documento originale va davvero corretto, basta caricare la versione corretta in questa cartella al posto della vecchia, anche con un nome diverso purche' resti l'unico documento: il turno chiude la run ${t.run} e la fa ripartire dall'intake come run nuova, con un ritardo di qualche minuto.`,
      istruzioneRientro: `Senza nuovi input o una recovery autorizzata il cliente resta fuori coda: nessun nuovo tentativo automatico. Per una ripresa autorizzata dell'autore resta disponibile node agent/scripts/turno.mjs riprendi --client ${t.slug}, soggetto ai cancelli e al budget esistenti; non sostituisce la review del candidate. Il turno riparte da solo al prossimo tick in questi casi. Una NOTE.md nuova o aggiornata nella stessa cartella Drive riapre quattro tentativi dell'autore sulla stessa run ${t.run}: usala soltanto per input realmente nuovi. Sulla macchina li riaprono anche una modifica a specs/${t.slug}.run-${t.run}.json, un touch di artifacts/${t.slug}/recovery-force e un blocco d'accesso API registrato o tolto: non usarli per altro, e non per correggere lo spec, che il tentativo successivo dell'autore riscrive. Un documento originale corretto, caricato in questa cartella al posto della vecchia versione (anche con un nome diverso, purche' resti l'unico documento), chiude la run ${t.run}: la cartella torna in 01-da-implementare e l'intake la riprende come run nuova, con i suoi cancelli e quattro tentativi nuovi, dopo qualche minuto.` }));
    let drive = 'BLOCCATO.md su Drive';
    try { rclone(['copyto', bloccato, `fonte:${stage}/${t.drive.cartella}/BLOCCATO.md`]); } catch (e) { drive = `BLOCCATO.md non caricato: ${e.message.split('\n')[0]}`; }
    esito = `${drive}; avviso: ${referto()}`;
  } else if (uscita === 'fuori_coda') esito = `avviso: ${referto()}`;
  else if (uscita === 'consegna_parziale') {
    azione = pianoParziale(ROOT, t) ? 'partial' : null;
    esito = azione ? 'consegna parziale dal piano di recovery' : `nessun piano da consegnare: fuori coda, avviso: ${referto()}`;
  } else if (uscita === 'solo_canale') {
    t.slackDelivery = { ...t.slackDelivery, soloCanale: { at: ora(), motivo: riga } };
    azione = 'finish';
    esito = 'notifica nel solo canale dei revisori';
  } else if (uscita === 'nuova_presa') {
    // Si chiude solo su una fonte diversa riletta ora, e mai una run consegnata.
    const fonte = fonti(stage, t);
    if (!fonte) return null;
    if (consegnataOra(t, stage)) { fonteCambiata(t, fonte, stage, fonti); return null; }
    if (fonte.esito !== 'diversa') {
      // Il documento e' tornato quello preso in carico: non c'e' niente da chiudere.
      delete t.recovery.sourceChanged;
      delete t.recovery.fonteNuova;
      osservaAttesa(t, codiceAttesa(t));
      salva(t);
      return null;
    }
    chiudiRun(t, { motivo: 'fonte_cambiata', at: ora(), da: OWNER, stage, stato: completionStatus(t), crm: scritturePossibili(t), fonteNuova: impronteNuove(fonte) });
    // Il punto di commit. Da qui il checkpoint resta congelato fino alla run nuova, niente
    // registraUscita: la cartella la riporta in 01 chi chiama, o la scansione del tick dopo.
    salva(t);
    avvisaChiusura(t);
    return null;
  } else throw new Error(`uscita ${uscita} di ${codice} senza esecutore nel tick`);
  registraUscita(t, { uscita, riga: esito, impronta });
  salva(t);
  return azione;
}

/**
 * Handoff accettato e consegna completa provata dopo: lo supera in memoria e lascia al percorso
 * normale Drive, Slack e 03. Lo salva beginRecovery solo se il cliente e' scelto in questo tick.
 */
function superaHandoff(t, driveMarkdownSha256) {
  const previous = RUN;
  RUN = t.run;
  try {
    const dir = join(ROOT, 'artifacts', t.slug);
    const manifestFile = join(dir, `run-manifest.run-${t.run}.json`);
    const deliveryFile = join(dir, `delivery.run-${t.run}.md`);
    const specFile = join(ROOT, 'specs', `${t.slug}.run-${t.run}.json`);
    if (![manifestFile, deliveryFile, specFile].every(existsSync)) return { superseded: false, reason: 'nessuna consegna completa successiva' };
    let completionVerified = false;
    try { completionVerified = verifiedCompletion(t); } catch {}
    const manifestBytes = readFileSync(manifestFile);
    const specBytes = readFileSync(specFile);
    const spec = JSON.parse(specBytes);
    let esiti;
    // Una ricevuta rotta di un cliente non deve far cadere la scansione di tutti: resta il motivo in coda.
    try { ({ esiti } = leggiRiserva({ artifactsDir: dir, client: t.slug, locationId: t.intake.locationId, run: t.run, specSha256: sha256(specBytes), spec })); } catch (error) {
      return { superseded: false, reason: `ricevuta della riserva illeggibile: ${String(error.message).slice(0, 200)}` };
    }
    const attesi = conteggioWorkflowConsegna(spec, esiti);
    const result = supersedeHumanHandoff(t, { manifest: JSON.parse(manifestBytes), manifestSha256: sha256(manifestBytes),
      delivery: readFileSync(deliveryFile, 'utf8'), expected: attesi,
      completionVerified, envLocationId: envCliente(t.slug)?.GHL_LOCATION_ID, driveMarkdownSha256, at: ora() });
    return result;
  } finally { RUN = previous; }
}

function improntaRipresa(t, remoteFiles) {
  return {
    // A changed review destination is a new input, like the Slack config was: secrets are only env names.
    fingerprint: recoveryFingerprint({ root: ROOT, turno: t, remoteFiles, slackConfig: JSON.stringify(CONFIG.notify.review) }),
    codeVersion: turnoCodeVersion(ROOT),
  };
}

/** Gli input del cliente che rimettono in coda chi ne e' uscito. La config Slack di Hermes non lo e'. */
function improntaRientro(t, remoteFiles) {
  return recoveryFingerprint({ root: ROOT, turno: t, remoteFiles, slackConfig: '' });
}

function adottaConsegnaCostruita(t) {
  if (t.fasi.apply || t.worker?.implementationRequested) return;
  const dir = join(ROOT, 'artifacts', t.slug);
  const previousRuns = new Set((t.redo?.previousRuns ?? []).flatMap(run => [run, run + 'R']));
  const candidates = readdirSync(dir).map(file => /^run-manifest\.run-([A-Za-z0-9_-]{1,16})\.json$/.exec(file))
    .filter(Boolean).filter(match => match[1] !== t.run && !previousRuns.has(match[1])
      && !(t.redo?.snapshotRoot && existsSync(join(ROOT, t.redo.snapshotRoot, 'artifacts', t.slug, match[0]))))
    .map(match => ({ run: match[1], manifest: loadManifest(join(dir, match[0])) }))
    .filter(candidate => candidate.manifest?.phases.apply?.status === 'passed')
    .sort((a, b) => String(b.manifest.updatedAt ?? b.manifest.createdAt).localeCompare(String(a.manifest.updatedAt ?? a.manifest.createdAt)));
  const previous = RUN;
  try {
    for (const candidate of candidates) {
      const file = join(ROOT, 'specs', `${t.slug}.run-${candidate.run}.json`);
      if (!existsSync(file)) continue;
      const spec = JSON.parse(readFileSync(file, 'utf8'));
      if (spec.source_sha256 !== t.intake.markdownSha256 || spec.source_doc !== `client-docs/${t.slug}/documento-operativo.md`) continue;
      RUN = candidate.run;
      if (!verifiedApply({ ...t, run: candidate.run })) continue;
      t.runHistory ??= [];
      t.runHistory.push({ run: t.run, fasi: t.fasi, esito: t.esito, worker: t.worker, at: ora() });
      t.run = candidate.run;
      t.fasi = { intake: t.fasi.intake, identita: t.fasi.identita, drive02: t.fasi.drive02,
        spec: { workflow: spec.workflows.length }, apply: { exit: 1, recovered: true } };
      t.worker = { status: 'finishing', implementationRequested: true };
      delete t.esito;
      delete t.slackDelivery;
      salva(t);
      break;
    }
  } finally { RUN = previous; }
}

/** Da intake in avanti: ogni passo e' idempotente, quindi una ripresa li rifa' senza danno. */
async function continua(t) {
  const ctx = { cartella: t.drive.cartella, impronta: t.drive.impronta, turno: t };
  try {
    if (!t.fasi.spec) {
      fase(t.slug, 'identita');
      const check = spawnSync(CHILD_NODE, [join(AGENT, 'scripts/resolve-client.mjs'), '--location-id', t.intake.locationId, '--slug', t.slug, '--authorize-intake'], { cwd: ROOT, encoding: 'utf8' });
      const access = /^INTAKE_ACCESS (.+)$/m.exec(check.stdout ?? '');
      if (check.status !== 0 || !access) {
        throw new Blocco('accesso location non confermato', coda(`${check.stdout}${check.stderr}`, 8),
          `Verifica la sessione del bot, l'accesso alla location e che clients/${t.slug}.env (company, actor, ruolo) corrisponda all'account live.`,
          [`location: ${t.intake.locationId}`, `slug: ${t.slug}`]);
      }
      t.cliente = JSON.parse(access[1]).name;
      t.utenteServizio = envCliente(t.slug).GHL_USER_ID ?? null;
      fatto(t, 'identita', { esito: check.stdout.trim().split('\n').pop() });
      if (!t.fasi.drive02 || t.fasi.drive01) {
        fase(t.slug, 'presa-in-carico');
        const intake = JSON.parse(readFileSync(join(ROOT, 'artifacts', t.slug, 'intake.json'), 'utf8'));
        const mossa = transitionIntakeDrive({ intake, from: '01-da-implementare', to: '02-in-corso' });
        t.drive.id = mossa.destinationId;
        delete t.fasi.drive01;
        fatto(t, 'drive02', { status: mossa.status });
      }

      // Il prossimo listing di 01 deve osservare la mossa di questa presa.
      lasciaBarriera();
      fase(t.slug, 'sessione');
      const disc = ghl('discover', t.slug, [], join(ROOT, 'artifacts', t.slug, 'discover.log'));
      const inventario = join(ROOT, 'artifacts', t.slug, 'discovery', 'inventory.json');
      const inutilizzabile = leggiInutilizzabile(disc);
      if (inutilizzabile) {
        throw new Blocco('inventario inutilizzabile', inutilizzabile.motivo,
          `Sono dati della location ${t.intake.locationId}, ritentare non li cambia: correggi ${inutilizzabile.collezione} su GHL (le voci sono qui sotto), oppure il controllo in src/ghl/discover.mjs se GHL le ammette.`,
          inutilizzabile.voci.map(descriviVoce));
      }
      if (disc.code !== 0 || !existsSync(inventario)) throw new Blocco('inventario', 'discover non ha prodotto un inventario valido in questo turno.', 'Guarda la causa qui sotto: sessione o rete.', [rigaErrore(disc.testo), coda(disc.testo, 8)].filter(Boolean));
      const inventory = JSON.parse(readFileSync(inventario, 'utf8'));
      fatto(t, 'inventario', { discoverExit: disc.code, ...(t.redo ? { previousWorkflows: {
        locationId: inventory.location?.id, rows: inventory.workflowsPublic ?? null, sha256: sha256(readFileSync(inventario)),
      } } : {}) });
    }

    lasciaBarriera();
    fase(t.slug, 'spec');
    const packet = ghl('author-packet', t.slug);
    const match = /^AUTHOR_PACKET (.+)$/m.exec(packet.testo);
    if (packet.code !== 0 || !match) throw new Blocco('contratto authoring', coda(packet.testo, 8), 'Correggi il contratto versionato senza inventare forme API.');
    t.authoringPacket = JSON.parse(match[1]);
    salva(t);
    return console.log(`SCRIVI_SPEC ${JSON.stringify({ slug: t.slug, packet: t.authoringPacket, owner: OWNER })}`);
  } catch (e) {
    if (e instanceof IntakeConflict) return blocca(new Blocco('intake', e.message, 'Controlla la cartella richiesta e la destinazione prima di riprovare.'), { ...ctx, driveStage: e.driveStage });
    if (e instanceof Blocco) return blocca(e, ctx);
    throw e;
  }
}

// --- implementa ----------------------------------------------------------------------------

/** Il turno di `--client`, col suo lock: gia' mio sotto un worker, preso qui da una persona. */
function turnoCorrente() {
  const slug = assertClientSlug(values.client ?? '');
  const presa = prendi(lockCliente(slug), slug, 'implementazione');
  if (!presa.preso) throw new Error(`il cliente ${slug} e' in lavorazione in un altro turno: ${presa.out}`);
  const t = leggiTurno(slug);
  // Come prima col lock globale: implementa lavora solo il turno di chi lo lancia.
  if (t?.owner !== OWNER) {
    if (presa.code !== 10) lascia(lockCliente(slug));
    throw new Error(t ? `il turno di ${slug} appartiene a ${t.owner}, non a ${OWNER}` : `artifacts/${slug}/turno.json assente`);
  }
  if (!/^[A-Za-z0-9_-]{1,16}$/.test(t.run ?? '')) throw new Error('Run del checkpoint non valida.');
  RUN = t.run;
  return t;
}

async function implementa(t = turnoCorrente()) {
  const fonte = leggiFonte(t.observedDriveStage ?? '02-in-corso', t);
  // Sotto il lock di turnoCorrente: il tick dopo chiude la run dall'uscita di source_changed.
  if (fonte?.esito === 'diversa' && !runChiusa(t)) {
    Object.assign(t.recovery ??= {}, { sourceChanged: true, fonteNuova: impronteNuove(fonte) });
    salva(t);
  }
  assertRunLegata(t, fonte);
  const ctx = { cartella: t.drive.cartella, impronta: t.drive.impronta, turno: t };
  const specPath = join(ROOT, 'specs', `${t.slug}.run-${RUN}.json`);
  fase(t.slug, 'implementazione');
  const dry = ghl('author-check', t.slug, [], join(ROOT, 'artifacts', t.slug, 'author-check.log'));
  // Exit 2: il controllo dei nomi contro l'inventario non e' eseguibile. Non e' uno spec errato e
  // non consuma un tentativo: la recovery lo ritenta, e il guasto arriva su avviso.
  if (dry.code === 2) throw new Error(`controllo d'inventario non eseguibile: ${coda(dry.testo, 3)}`);
  if (dry.code !== 0) {
    const tentativi = (t.fasi.dryrun?.falliti ?? 0) + 1;
    t.fasi.dryrun = { falliti: tentativi, at: ora() };
    salva(t);
    if (tentativi >= MAX_DRY_RUN) {
      return blocca(new Blocco('spec non compila', `Il preflight offline ha respinto lo spec ${tentativi} volte.`,
        `Correggi ${rel(specPath)} e lancia node agent/scripts/turno.mjs riprendi --client ${t.slug}.`, [coda(dry.testo, 12)]), ctx);
    }
    return console.log(`SPEC_ERRATO tentativo ${tentativi} di ${MAX_DRY_RUN}\n${coda(dry.testo)}`);
  }
  requireSemanticReview(t);
  const spec = JSON.parse(readFileSync(specPath, 'utf8'));
  if (!t.fasi.spec && !t.worker?.implementationRequested) {
    t.worker = { ...t.worker, implementationRequested: true, implementationStartedAt: ora() };
  }
  fatto(t, 'spec', { workflow: (spec.workflows ?? []).length });
  return avviaProsegui(t);
}

function avviaProsegui(t) {
  if (values.foreground) return prosegui(t.slug);
  const log = join(ROOT, 'artifacts', t.slug, 'turno.log');
  const fd = openSync(log, 'a');
  const figlio = spawn(CHILD_NODE, [join(AGENT, 'scripts/turno.mjs'), 'prosegui', '--client', t.slug], {
    cwd: ROOT, detached: true, stdio: ['ignore', fd, fd], env: { ...process.env, GHL_CRON_OWNER: OWNER },
  });
  figlio.unref();
  closeSync(fd);
  console.log(`AVVIATO ${t.slug}: apply, review, consegna, Slack e referto in background (pid ${figlio.pid}, log ${rel(log)}). Il turno e' finito: rispondi [SILENT].`);
}

// --- prosegui (in background) --------------------------------------------------------------

class Referto03NonVerificato extends Error {}
class RefertoDiversoSuDrive extends Error {}

// La ricevuta Markdown attesta contenuto e identità. Un PDF compilabile ha invece byte modificabili.
function verificaRefertoCompleto03(t) {
  const cartella = `fonte:03-fatto/${t.drive.cartella}/`;
  const nome = `delivery.run-${t.run}.md`;
  try {
    const files = JSON.parse(rclone(['lsjson', cartella]));
    const righe = files.filter(f => f.Name === nome);
    if (righe.length === 1 && !righe[0].IsDir && righe[0].ID === t.reviewFileId
      && remoteHash(cartella + nome) === t.fasi.consegna.sha256) return files;
  } catch (e) {
    throw new Referto03NonVerificato(`rilettura del file di review Drive in 03-fatto fallita: ${e.message}`, { cause: e });
  }
  throw new Referto03NonVerificato('file di review Drive non corrisponde alla ricevuta del Markdown completo in 03-fatto');
}

/** { avvisato: true } se l'interruzione e' gia' passata da avvisa: chi chiama non la segnala di nuovo. */
async function prosegui(slug, { reconcileOnly = false, reportOnly = false, parziale = null } = {}) {
  const t = leggiTurno(slug);
  if (!t) throw new Error(`artifacts/${slug}/turno.json assente`);
  RUN = t.run;
  if (hasHumanHandoff(t) && !parziale) throw new Error('handoff umano accettato: usa consegna-parziale per riconciliare le sole ricevute');
  if (t.owner !== OWNER) throw new Error('consegna non appartenente al proprietario del lock');
  fase(slug, 'consegna');
  const boundWorker = lockSu(lockCliente(slug), 'worker', String(process.env.GHL_CRON_WORKER_PID || process.pid));
  if (boundWorker.code !== 0) throw new Error(`worker non registrato: ${boundWorker.out}`);
  const battito = setInterval(() => lockSu(lockCliente(slug), 'heartbeat'), 10 * 60 * 1000);
  battito.unref();
  const note = t.note ?? (t.note = []);
  const dir = join(ROOT, 'artifacts', slug);
  const specRel = `specs/${slug}.run-${RUN}.json`;
  const specPath = join(ROOT, specRel);
  const attesi = existsSync(specPath) ? (() => {
    const specBytes = readFileSync(specPath);
    const spec = JSON.parse(specBytes);
    const { esiti } = leggiRiserva({ artifactsDir: dir, client: slug, locationId: t.intake.locationId, run: RUN, specSha256: sha256(specBytes), spec });
    return conteggioWorkflowConsegna(spec, esiti);
  })() : 0;
  const deliveryFile = join(dir, `delivery.run-${RUN}.md`);
  const manifestPath = join(dir, `run-manifest.run-${RUN}.json`);
  let slack;
  let avvisato = false;
  // Le riscritture del referto locale qui sotto cancellano la ricevuta: serve a riconoscere una correzione su Drive.
  const ultimoCaricamento = !t.reviewFileId ? null : t.fasi.consegna?.sha256 ? t.fasi.consegna : (parziale && t.humanHandoff?.caricato) || null;
  try {
    const partial = Boolean(parziale);
    // Copre anche un crash dopo il move e le consegne chiuse da versioni precedenti.
    if (!partial && t.observedDriveStage === '03-fatto' && t.fasi.consegna?.file === rel(deliveryFile) && t.reviewFileId) {
      verificaRefertoCompleto03(t);
    }
    if (partial && (!reconcileOnly || !reportOnly)) throw new Error('handoff parziale deve essere solo consegna, senza scritture CRM');
    const alreadyWritten = !partial && !reportOnly && verifiedApply(t);
    if (!t.fasi.apply && alreadyWritten) fatto(t, 'apply', { exit: 1, recovered: true });
    if (t.fasi.apply && !alreadyWritten && !reconcileOnly) throw new Error('apply registrato senza prove valide del manifest: ripresa mutante rifiutata');
    if (!t.fasi.apply && !reconcileOnly) {
      requireSemanticReview(t);
      const offline = ghl('author-check', slug, [], join(dir, 'author-check.log'));
      if (offline.code !== 0) throw new Error('preflight offline fallito: nessun apply');
      requireSemanticReview(t);
      // L'autore lavora per minuti dopo la lettura del tick: l'apply parte solo sulla fonte presa in carico.
      // Una fonte nuova la chiude il prossimo tick (nuova_presa); il worker riscrive ancora il checkpoint dopo di noi.
      const fonte = leggiFonte(t.observedDriveStage ?? '02-in-corso', t);
      if (fonte?.esito !== 'uguale' && fonte?.esito !== 'conversione') {
        if (fonte) Object.assign(t.recovery ??= {}, { sourceChanged: true, fonteNuova: impronteNuove(fonte) });
        // Drive che non risponde non e' un tentativo: il prossimo tick lo rifa' senza allungare il backoff.
        else if (t.recovery?.attempts > 0) t.recovery.attempts -= 1;
        t.esito = { errore: fonte ? "fonte Drive cambiata prima dell'apply: nessuna scrittura CRM, il prossimo tick chiude la run"
          : "originale illeggibile su Drive prima dell'apply: nessuna scrittura CRM, riprovo al prossimo tick", at: ora() };
        salva(t);
        console.log(`[turno] ${ora()} ${slug}: ${t.esito.errore}`);
        return { avvisato };
      }
      // Anche il dispatch di una review corretta e la ripresa da CLI passano da qui.
      if (!t.worker?.implementationRequested) {
        const implementationStartedAt = t.inizio ?? t.fasi.spec?.at;
        t.worker = { ...t.worker, implementationRequested: true, implementationStartedAt };
        salva(t);
        if (!implementazioneSenzaScritture(t, { root: ROOT })) {
          throw new Error('scritture precedenti possibili: il turno riprende dal piano di recovery');
        }
      }
      fase(slug, 'implementazione');
      console.log(`[turno] ${ora()} implement --apply ${slug}`);
      const r = ghl('implement', slug, ['--spec', specRel, '--apply'], join(dir, 'implement.log'));
      fatto(t, 'apply', { exit: r.code });
      if (dopoImplement(t, { root: ROOT, salva, at: ora() })) return { avvisato };
    } else if (alreadyWritten && t.fasi.apply.exit !== 0 && !reconcileOnly && !reportOnly) {
      for (const [command, args] of [['review', ['--spec', specRel]], ['deliver', ['--spec', specRel]]]) {
        const check = ghl(command, slug, args, join(dir, `resume-${command}.log`));
        fatto(t, `resume_${command}`, { exit: check.code });
      }
      delete t.fasi.consegna;
    }

    fase(slug, 'consegna');
    let delivery = existsSync(deliveryFile) ? readFileSync(deliveryFile, 'utf8') : null;
    let completionProof = false;
    try { completionProof = verifiedCompletion(t); } catch {}
    const incompleteGreen = delivery && statoPulito(rigaStato(delivery), attesi) && !completionProof;
    const fallback = partial || !delivery || reportOnly || (reconcileOnly && !alreadyWritten) || incompleteGreen;
    const reviewFile = fallback ? join(dir, `review.run-${RUN}.md`) : deliveryFile;
    if (t.humanHandoff?.status === 'superseded' && (fallback || !completionProof || !statoPulito(rigaStato(delivery ?? ''), attesi))) {
      // La prova si e' rotta dopo il superamento: niente review BLOCCATO sopra quella parziale in 03.
      restoreHumanHandoff(t, 'prova della consegna completa non piu valida al momento della consegna', ora());
      t.worker = { ...t.worker, status: completionStatus(t) };
      salva(t);
      return { avvisato };
    }
    if (partial) {
      const prepared = prepareHumanHandoff({ root: ROOT, turno: t, ...parziale, previousDelivery: delivery });
      if (hasHumanHandoff(t)) {
        if (t.humanHandoff.approvalSha256 !== prepared.checkpoint.approvalSha256
          || t.humanHandoff.manifestSha256 !== prepared.checkpoint.manifestSha256) throw new Error('handoff già accettato su evidenze diverse');
        delivery = readFileSync(reviewFile, 'utf8');
        if (sha256(delivery) !== t.humanHandoff.reportSha256) throw new Error('referto handoff modificato: nessuna sovrascrittura');
        if (completaNomiFinali(t.humanHandoff, prepared.checkpoint)) salva(t);
      } else {
        delivery = prepared.report;
        writeArtifactText(reviewFile, delivery);
        t.humanHandoff = { ...prepared.checkpoint, reportSha256: sha256(delivery) };
        salva(t);
      }
    } else if (fallback) {
      const previousDelivery = delivery;
      let applyReason = null;
      let approvedCurrent = false;
      try { approvedCurrent = t.author?.status === 'approved' && t.author.specSha256 === sha256(readFileSync(specPath)); } catch {}
      if (Number.isInteger(t.fasi.apply?.exit) && t.fasi.apply.exit !== 0) {
        applyReason = 'apply fallito: causa dettagliata non verificata sul binding corrente; consultare checkpoint e log';
        try {
          const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
          const bytes = readFileSync(join(dir, `applied.run-${RUN}.json`));
          const phase = manifest?.phases?.apply;
          if (manifest?.schemaVersion === 2 && manifest.type === 'ghl-run-manifest'
            && manifest.client === slug && manifest.run === RUN && manifest.locationId === t.intake.locationId
            && manifest.specSha256 === sha256(readFileSync(specPath))
            && Boolean(t.intake.markdownSha256) && manifest.sourceSha256 === t.intake.markdownSha256
            && phase?.status === 'failed' && phase.evidence?.sha256 === sha256(bytes)) {
            const rows = JSON.parse(bytes);
            const failures = Array.isArray(rows) ? rows.filter(row => row?.ok === false) : [];
            if (failures.length) applyReason = 'apply fallito: ' + failures.map(row => `${row.name || 'nome assente'}: ${row.error || 'verifica non positiva'}`).join('; ');
          }
        } catch { /* Ricevute assenti, corrotte o non bound non provano il dettaglio corrente. */ }
      }
      const recoveryAt = Date.parse(t.fasi.recovery?.at);
      const applyAt = Date.parse(t.fasi.apply?.at);
      const recoveryReason = Number.isInteger(t.fasi.recovery?.exit) && t.fasi.recovery.exit !== 0
        && Number.isFinite(recoveryAt) && (!Number.isFinite(applyAt) || recoveryAt >= applyAt)
          ? `recovery fallita (exit ${t.fasi.recovery.exit}): consultare recovery.log` : null;
      const reason = incompleteGreen ? 'delivery apparentemente verde senza prove complete e attuali del manifest: nessuna promozione Drive'
        : recoveryReason || applyReason || (approvedCurrent && t.esito?.errore === t.author?.error ? null : t.esito?.errore)
          || (!approvedCurrent ? t.author?.error : null) || 'run non completata: consultare i checkpoint e il log implementazione';
      delivery = `# Review umana — ${t.cliente || slug} · RUN ${RUN}\n\n## Stato: BLOCCATO, completamento non verificato\n\n${reason}\n\n`;
      if (existsSync(join(dir, 'setup.run-' + RUN + '.json'))) {
        const setup = JSON.parse(readFileSync(join(dir, 'setup.run-' + RUN + '.json'), 'utf8'));
        if (setup.failed?.length) delivery += '## Blocchi setup\n\n' + setup.failed.map(f => `- ${f.name}: ${f.error || f.kind}`).join('\n') + '\n\n';
      }
      const appliedFile = join(dir, `applied.run-${RUN}.json`);
      if (existsSync(appliedFile)) {
        let applied;
        try { applied = JSON.parse(readFileSync(appliedFile, 'utf8')); }
        catch { delivery += '## Registrazioni apply, da verificare\n\nRicevuta non leggibile: dettaglio non verificato.\n\n'; }
        if (Array.isArray(applied)) delivery += '## Registrazioni apply, da verificare\n\n' + applied.filter(item => item && typeof item === 'object').map(item => {
          const link = item.id ? ` [Apri workflow](${workflowLink(t.intake.locationId, item.id)})` : '';
          return `- ${item.name || 'nome assente'}${link}: ${item.ok === true ? 'rilettura registrata positiva' : item.error || 'verifica non positiva'}`;
        }).join('\n') + '\n\n';
      }
      delivery += '## Checkpoint\n\n' + Object.entries(t.fasi).filter(([name]) => !['consegna', 'slack', 'recovery'].includes(name))
        .map(([name, value]) => `- ${name}: ${value.exit ?? value.status ?? 'registrato'}`).join('\n') + '\n';
      if (existsSync(join(dir, 'implement.log'))) delivery += '\n## Ultimo log\n\n```text\n' + coda(readFileSync(join(dir, 'implement.log'), 'utf8'), 12) + '\n```\n';
      if (previousDelivery) delivery += '\n## Referto precedente, con verifiche da completare\n\nIl referto seguente è conservato per la review umana. Non costituisce prova di completamento della run.\n\n' + previousDelivery;
      writeArtifactText(reviewFile, delivery);
    }
    const stato = rigaStato(delivery);
    const pulito = !fallback && statoPulito(stato, attesi);
    if (pulito && !verifiedCompletion(t)) throw new Error('consegna verde senza prove complete e attuali: nessuna promozione Drive');
    let stageDrive = '02-in-corso';
    let recipient;
    try {
      slack = clientSlack();
      const noteFile = join(ROOT, 'client-docs', slug, 'NOTE.md');
      const documento = readFileSync(join(ROOT, 'client-docs', slug, 'documento-operativo.md'), 'utf8');
      const recipientNote = existsSync(noteFile) ? readFileSync(noteFile, 'utf8') : '';
      t.reviewRecipientSourceSha256 = sha256(documento + '\n' + recipientNote);
      recipient = await resolveReviewRecipient({ slack, documento, note: recipientNote });
    } catch (error) {
      recipient = { persona: null, note: `Il connettore Slack non ha risolto il tecnico: ${error.message}` };
    }
    const reviewName = reviewFile.split('/').pop();
    const stage = t.observedDriveStage ?? (t.fasi.drive03 ? '03-fatto' : '02-in-corso');
    const verificaCartellaReview = () => {
      if (!t.drive.id) throw new Error('ID cartella Drive della consegna non registrato');
      const folders = JSON.parse(rclone(['lsjson', `fonte:${stage}/`, '--dirs-only']))
        .filter(folder => folder.Name === t.drive.cartella);
      if (folders.length !== 1) throw new Error('Cartella Drive della consegna mancante o ambigua');
      if (folders[0].ID !== t.drive.id) throw new Error('ID cartella Drive diverso dalla consegna registrata');
    };
    verificaCartellaReview();
    const cartellaReferto = `fonte:${stage}/${t.drive.cartella}/`;
    const copieReferto = () => JSON.parse(rclone(['lsjson', cartellaReferto])).filter(f => f.Name === reviewName);
    if (delivery) {
      // Le due annotazioni appartengono alla stessa versione del referto.
      let testo = delivery;
      if (t.redo) {
        const marker = '\n## Workflow delle run precedenti\n';
        testo = testo.split(marker)[0].trimEnd() + '\n\n' + previousWorkflowNote(t);
      }
      const amended = notaDestinatarioReview(testo, recipient.note);
      if (amended !== delivery) {
        // Se manca la ricevuta, il primo upload potrebbe già contenere il testo con la vecchia nota.
        // Lo identifichiamo prima di ricalcolare l'hash dell'handoff per il nuovo destinatario.
        if (partial && !t.reviewFileId) {
          const copie = copieReferto();
          if (copie.length) {
            if (copie.length !== 1 || !copie[0].ID || copie[0].IsDir
              || remoteHash(cartellaReferto + reviewName) !== t.humanHandoff.reportSha256) {
              throw new Error('file di review Drive non corrisponde alla parziale accettata');
            }
            t.reviewFileId = copie[0].ID;
            fatto(t, 'consegna', { stato, file: rel(reviewFile), sha256: t.humanHandoff.reportSha256 });
          }
        }
        writeArtifactText(reviewFile, amended);
        if (!fallback) {
          const manifest = loadManifest(manifestPath);
          recordPhase({ root: ROOT, manifestFilePath: manifestPath, phase: 'delivery', artifactFile: deliveryFile, status: manifest.phases.delivery.status });
        }
        delivery = amended;
        // Anche la ricevuta appena adottata qui sopra, che ultimoCaricamento non vede.
        const ricevuta = t.fasi.consegna?.sha256 ? t.fasi.consegna : ultimoCaricamento;
        delete t.fasi.consegna;
        if (partial) {
          t.humanHandoff.reportSha256 = sha256(delivery);
          // La parziale si salva qui senza la ricevuta (completionStatus la vuole uguale al referto): l'ultimo caricamento provato resta nell'handoff.
          if (ricevuta) t.humanHandoff.caricato = ricevuta;
          salva(t);
        }
      }
    }
    const caricaReferto = delivery && (!t.fasi.consegna || !t.reviewFileId || t.fasi.consegna.sha256 !== sha256(delivery));
    if (caricaReferto) {
      if (ultimoCaricamento?.file === rel(reviewFile) && copieReferto().length) {
        const remoto = remoteHash(cartellaReferto + reviewName);
        if (remoto !== ultimoCaricamento.sha256 && remoto !== sha256(delivery)) {
          // Il catch salva il checkpoint: senza la ricevuta il giro dopo sovrascriverebbe. La parziale la tiene nell'handoff e resta ripresa dal tick.
          if (!partial) t.fasi.consegna = ultimoCaricamento;
          throw new RefertoDiversoSuDrive('referto su Drive diverso dall\'ultimo caricamento del turno: nessuna sovrascrittura');
        }
      }
      // Una prima copia può essere riuscita senza risposta. Il file già presente deve reggere la rilettura.
      const opzioni = partial && !t.reviewFileId ? ['--ignore-existing'] : [];
      rclone(['copyto', reviewFile, cartellaReferto + reviewName, ...opzioni]);
    }
    cronometra(tempiCliente(slug), 'commit:prova-drive', () => {
      if (!caricaReferto && stage === '03-fatto' && pulito) {
        verificaRefertoCompleto03(t);
        return;
      }
      const found = copieReferto();
      if (found.length !== 1 || !found[0].ID) throw new Error('ID del file di review Drive assente o ambiguo');
      if ((!caricaReferto && found[0].ID !== t.reviewFileId) || remoteHash(cartellaReferto + reviewName) !== sha256(delivery)) {
        throw new Error('file di review Drive non corrisponde al contenuto consegnato');
      }
      if (caricaReferto) {
        t.reviewFileId = found[0].ID;
        delete t.humanHandoff?.caricato;
        fatto(t, 'consegna', { stato, file: rel(reviewFile), sha256: sha256(delivery) });
      }
    });
    if (t.fasi.drive03) stageDrive = '03-fatto';
    const baseKey = `${t.intake.markdownSha256}:${existsSync(join(ROOT, specRel)) ? sha256(readFileSync(join(ROOT, specRel))) : 'no-spec'}:${RUN}`;
    const chiaveStorica = `${baseKey}:${sha256(`${stato}\n${t.reviewFileId}`)}`;
    // Una notifica iniziata dalla versione precedente deve poter riconciliare il suo marker.
    const notificaStorica = t.slackDelivery?.key === chiaveStorica;
    let modulo = null;
    if ((partial || pulito) && !notificaStorica) {
      verificaCartellaReview();
      modulo = await consegnaModulo({ t, dir, cartella: `fonte:${stage}/${t.drive.cartella}/`, rclone, chiaveConsegna: chiaveStorica });
      t.fasi.consegna.moduloRevisione = modulo.nome;
      salva(t);
    }

    if (!t.fasi.commit && (partial || !fallback)) {
      // Il binding che la presa in carico ha scritto in locations.allow.json va con la consegna.
      const paths = [specRel, `client-docs/${slug}/`, 'locations.allow.json'];
      cronometra(tempiCliente(slug), 'commit:git-add', () => gitInFila(ROOT, ['add', '--', ...paths]), (r) => r.status ?? 1);
      const msg = `Run ${slug} ${RUN} del ${new Date().toLocaleDateString('it-IT')}: spec e documento cliente, ${stato ?? 'consegna assente'}`;
      const c = cronometra(tempiCliente(slug), 'commit:git-commit', () => gitInFila(ROOT, ['commit', '-m', msg, '--', ...paths], { env: { ...process.env, GHL_COMMIT_CONSEGNA: '1' } }), (r) => r.status ?? 1);
      const out = `${c.stdout}${c.stderr}`;
      let esito;
      if (c.status === 0) esito = gitInFila(ROOT, ['rev-parse', '--short', 'HEAD']).stdout.trim();
      else if (/nothing to commit|nothing added/.test(out)) esito = 'niente da committare';
      else {
        gitInFila(ROOT, ['restore', '--staged', '--', ...paths]);
        // La prima riga del hook e' il secret scan riuscito: la causa e' la riga col verdetto.
        const righe = out.trim().split('\n').map((r) => r.trim()).filter(Boolean);
        esito = `non fatto: ${righe.findLast((r) => r.startsWith('✗')) ?? righe[0]}`;
      }
      note.push(`commit: ${esito}`);
      fatto(t, 'commit', { esito });
    }

    const key = modulo ? `${chiaveStorica}:${modulo.id}` : chiaveStorica;
    if (delivery) {
      verificaCartellaReview();
      try {
        if (!t.reviewFileId) throw new Error('ID del documento di review non letto su Drive');
        if (t.slackDelivery?.key && t.slackDelivery.key !== key) {
          if (Object.values(t.slackDelivery.messages ?? {}).some(m => ['sending', 'uncertain'].includes(m.status))) throw new Error('notifica precedente incerta: riconciliare prima di una nuova revisione');
          t.slackHistory ??= [];
          t.slackHistory.push(t.slackDelivery);
          delete t.slackDelivery;
        }
        const corpo = corpoSlack(t, { esito: partial ? 'parziale' : pulito ? 'pulita' : 'da-controllare', stato, attesi,
          link: `https://drive.google.com/file/d/${t.reviewFileId}/view`,
          modulo: modulo && `https://drive.google.com/file/d/${modulo.id}/view` });
        fatto(t, 'slack', await notifyReview({ slack, state: t.slackDelivery ??= {}, save: () => salva(t), corpo, recipient, key, canale: slack.channel }));
      } catch (e) {
        note.push(`Slack non notificato: ${e.message}`);
        fatto(t, 'slack', { errore: e.message });
      }
    }

    const notificationProved = t.slackDelivery?.key === key && notificaProvata(t);
    if ((pulito || partial) && notificationProved) {
      if (pulito && !verifiedCompletion(t)) throw new Error('consegna completa senza prove attuali del manifest');
      if (!t.fasi.drive03) {
        const intake = JSON.parse(readFileSync(join(dir, 'intake.json'), 'utf8'));
        const mossa = transitionIntakeDrive({ intake, from: '02-in-corso', to: '03-fatto' });
        t.drive.id = mossa.destinationId ?? t.drive.id;
        t.observedDriveStage = '03-fatto';
      }
      const finalPath = `fonte:03-fatto/${t.drive.cartella}/`;
      const finalFiles = partial ? JSON.parse(rclone(['lsjson', finalPath])) : verificaRefertoCompleto03(t);
      if (modulo && cercaModulo(finalFiles, modulo.nome) !== modulo.id) throw new Error('Modulo PDF non ritrovato in 03-fatto');
      if (partial) {
        const finalReview = finalFiles.filter(file => file.Name === reviewName && file.ID === t.reviewFileId);
        if (t.observedDriveStage !== '03-fatto' || finalReview.length !== 1
          || remoteHash(finalPath + reviewName) !== sha256(delivery)
          || remoteDocumentIdentity(finalPath + t.drive.originale, t.drive.originale, t.intake) !== t.intake.markdownSha256) {
          throw new Error('rilettura finale 03 della consegna parziale non provata');
        }
        fatto(t, 'drive03', { kind: 'human_handoff', fullVerification: false,
          approvalSha256: t.humanHandoff.approvalSha256, reviewFileId: t.reviewFileId,
          reviewSha256: sha256(delivery), sourceSha256: t.intake.markdownSha256 });
      } else if (!t.fasi.drive03) {
        fatto(t, 'drive03');
      }
    }

    fase(slug, 'referto');
    t.esito = { stato, pulito, ...(partial ? { kind: 'human_handoff', fullVerification: false } : {}), at: ora(), slack: t.fasi.slack ?? null, reviewFileId: t.reviewFileId ?? null };
    t.worker = { ...t.worker, status: completionStatus(t) };
    salva(t);
    const vecchio = join(dir, `referto.turno-${RUN}.md`);
    try {
      if (['completed', 'delivered_partial'].includes(t.worker.status) && existsSync(vecchio)) renameSync(vecchio, join(dir, `referto.turno-${RUN}.superato.md`));
    } catch (e) { note.push(`referto vecchio non archiviato: ${e.message}`); }
  } catch (e) {
    // Un ricaricamento fallito non deve far perdere la ricevuta: il giro dopo coprirebbe una correzione su Drive.
    // La parziale resta senza: con la ricevuta vecchia il tick non la riprenderebbe (completionStatus).
    if (!parziale && ultimoCaricamento && !t.fasi.consegna) t.fasi.consegna = ultimoCaricamento;
    note.push(`turno interrotto: ${e.stack ?? e.message}`);
    const conflitto03 = e instanceof Referto03NonVerificato;
    const refertoDiverso = e instanceof RefertoDiversoSuDrive;
    if (!conflitto03 && t.humanHandoff?.status === 'superseded' && !t.fasi.drive03) restoreHumanHandoff(t, `consegna completa interrotta: ${e.message}`, ora());
    const referto = join(dir, `referto.turno-${RUN}.md`);
    const forzaRecovery = `Fai ripartire la recovery al prossimo tick: touch artifacts/${slug}/recovery-force`;
    let ripresa;
    if (refertoDiverso) ripresa = `se una persona ha corretto il file su Drive, salva altrove la correzione e cancella il file dalla cartella: il turno ricarica il suo al prossimo tentativo. ${forzaRecovery}`;
    else try {
      ripresa = ripresaMutanteRifiutata(t) ? `apply incompleto, riprendi lo rifiuta. ${forzaRecovery}`
        : `riprendi dalla fase fallita: node agent/scripts/turno.mjs riprendi --client ${slug}`;
    } catch (verifica) {
      ripresa = `prova dell'apply illeggibile (${verifica.message}), riprendi la rifiuta. ${forzaRecovery}`;
    }
    writeFileSync(referto, `# Turno ${slug} interrotto\n\n${e.message}\n\nCome ripartire: ${ripresa}\n`);
    const v = clientView(t);
    appendFileSync(referto, `\nStato attuale del cliente: ${v.status}, ultima fase ${v.phase ?? '-'} (${v.lastProgressAt ?? '-'}).\n`);
    t.esito = { errore: e.message, at: ora(), alert: avvisa(referto, `interrotto:${slug}:${RUN}:${v.status}:${causa(e.message)}:${causa(t.recovery?.lastError ?? '')}`) };
    // Solo il referto completo: un BLOCCATO rifiutato lascia lavorare la recovery dei workflow.
    if (conflitto03 || (refertoDiverso && !parziale && ultimoCaricamento.file === rel(deliveryFile))) {
      t.esito.codice = conflitto03 ? 'referto_03_non_verificato' : 'referto_diverso_su_drive';
      t.worker = { ...t.worker, status: 'blocked' };
      process.exitCode = 1;
    }
    salva(t);
    avvisato = true;
  } finally {
    try { if (slack) await slack.close(); }
    finally {
      clearInterval(battito);
      rilasciaTutto();
      // Il prosegui staccato di una ripresa manuale ha adottato il lock del cliente: e' lui a lasciarlo.
      if (!SOTTO_WORKER) lascia(lockCliente(slug));
    }
  }
  return { avvisato };
}

function requireSemanticReview(t) {
  const digest = sha256(readFileSync(join(ROOT, 'specs', `${t.slug}.run-${RUN}.json`)));
  const review = t.author?.reviewPath && existsSync(t.author.reviewPath) ? JSON.parse(readFileSync(t.author.reviewPath, 'utf8')) : null;
  if (t.author?.status !== 'approved' || t.author.specSha256 !== digest) {
    throw new Error('review semantica indipendente assente o non legata allo spec attuale: nessun apply');
  }
  const specPath=join(ROOT,'specs',t.slug+'.run-'+RUN+'.json');
  const spec=JSON.parse(readFileSync(specPath,'utf8'));
  if(review?.version===SEMANTIC_REVIEW_VERSION || t.authoringPacket?.semanticPolicy==='groups-v2') loadSemanticExecution({root:ROOT,artifactsDir:join(ROOT,'artifacts',t.slug),spec,specPath,client:t.slug,locationId:t.intake.locationId,turno:t});
  else validateSemanticReview(review,digest);
}

/** riprendi non riparte da un apply registrato che il manifest non prova. */
function ripresaMutanteRifiutata(t) {
  return Boolean(t.fasi.apply?.exit) && !verifiedApply(t);
}

function verifiedApply(t) {
  const specPath = join(ROOT, 'specs', `${t.slug}.run-${RUN}.json`);
  const manifest = loadManifest(join(ROOT, 'artifacts', t.slug, `run-manifest.run-${RUN}.json`));
  if (manifest?.phases?.apply?.status !== 'passed') return false;
  const phases = Object.fromEntries(Object.entries(manifest.phases).filter(([phase]) => ['identity', 'proposal', 'resolution', 'setup', 'plan', 'apply'].includes(phase)));
  return validateManifest({ ...manifest, phases }, { root: ROOT, client: t.slug, location: t.intake.locationId,
    companyId: envCliente(t.slug)?.GHL_COMPANY_ID, run: RUN, specSha256: sha256(readFileSync(specPath)),
    requiredPhases: ['identity', 'setup', 'plan', 'apply'] }).length === 0;
}

function verifiedCompletion(t) {
  return completionErrors(t, { root: ROOT, run: RUN }).length === 0;
}

// --- comandi per una persona ---------------------------------------------------------------

/**
 * Chiude la run e riporta la cartella in 01, segnalata: il documento scartato non riparte da solo.
 * Basta il lock del cliente: lo lancia una persona dalla sua shell, non il tick che ha preso la run.
 * Ripeterlo finisce cio' che una chiamata interrotta ha lasciato.
 */
function scarta(motivo) {
  if (!motivo) throw new Error('--motivo obbligatorio: cosa manca nel documento, con le righe.');
  const slug = assertClientSlug(values.client ?? '');
  OWNER ||= `manuale-scarta-${slug}-${Date.now()}`;
  const presa = prendi(lockCliente(slug), slug, 'scarta');
  if (!presa.preso) throw new Error(`il cliente ${slug} e' in lavorazione in un altro turno: ${presa.out}`);
  const t = leggiTurno(slug);
  const daChiudere = !runChiusa(t);
  try {
    if (!t) throw new Error(`artifacts/${slug}/turno.json assente`);
    if (!/^[A-Za-z0-9_-]{1,16}$/.test(t.run ?? '')) throw new Error('Run del checkpoint non valida.');
    if (daChiudere) chiudiRun(t, { motivo: 'scartata', at: ora(), da: OWNER, stato: completionStatus(t), crm: scritturePossibili(t), fonteNuova: null, nota: motivo });
  } catch (e) {
    if (presa.code !== 10) lascia(lockCliente(slug));
    throw e;
  }
  if (daChiudere) salva(t);
  const note = [];
  let dove = null;
  try { ({ dove } = restituisci(t)); } catch (e) { note.push(`ritorno in 01 non riuscito, lo finisce il prossimo tick: ${e.message}`); }
  const [stage, cartella] = dove ? DOVE_CHIUSA[dove](t.chiusura.cartella) : ['02-in-corso', t.chiusura.cartella.nome02];
  if (dove === 'assente') note.push('cartella non trovata in 01 ne\' in 02 per ID Drive');
  const tg = segnalaScartata(t, { nota: motivo, dove, stage, cartella, note });
  rilasciaTutto();
  console.log(`BLOCCATO documento non processabile\n${motivo}\nrun ${t.chiusura.run} chiusa: ${dove ?? 'cartella ancora in 02'}${note.map(n => `\n- ${n}`).join('')}\nreferto avviso: ${tg}\ncartella: ${stage ? `${stage}/${cartella}` : 'non trovata'}`);
}

/**
 * BLOCCATO.md e la voce in segnalate di un documento scartato. La chiave e' l'impronta della
 * cartella com'e' adesso in 01, se la cartella restituita e' li': quella della presa in carico non
 * fermerebbe una cartella cambiata dopo (scarta su una run gia' chiusa da una fonte nuova).
 */
function segnalaScartata(t, { nota, dove, stage, cartella, note = [] }) {
  const b = new Blocco('documento non processabile', nota,
    "E' il documento, non il cliente: carica la versione con pipeline e automazioni descritte.");
  const cliente = { slug: t.slug, locationId: t.intake.locationId };
  const testo = testoBloccato({ ...b, cliente });
  const dir = join(ROOT, 'artifacts', t.slug);
  const file = join(dir, 'BLOCCATO.md');
  writeFileSync(file, testo);
  if (dove && dove !== 'assente') {
    try { rclone(['copyto', file, `fonte:${stage}/${cartella}/BLOCCATO.md`]); } catch (e) { note.push(`BLOCCATO.md non scritto su Drive: ${e.message}`); }
  }
  let impronta = t.drive.impronta;
  if (['in_01', 'spostata'].includes(dove)) {
    try { impronta = improntaIn01(t.chiusura.cartella.nome01) ?? impronta; } catch (e) { note.push(`impronta della cartella in 01 non letta: ${e.message}`); }
  }
  return segnala(b, { testo, dir, cartella: t.chiusura.cartella.nome01, stage: stage ?? 'nessuno stage', impronta, cliente, note });
}

/** L'impronta che l'intake darebbe adesso alla cartella `nome` di 01 (cartelle.mjs), null se e' vuota. */
function improntaIn01(nome) {
  const files = JSON.parse(rclone(['lsjson', '-R', '--files-only', `fonte:01-da-implementare/${nome}/`]));
  return cartelle(files.map(file => ({ ...file, Path: `${nome}/${file.Path}` })))[0]?.impronta ?? null;
}

// Riletture di oggetti che il setup riusa per nome: ripeterlo non duplica. I tag per la
// latenza di lettura, i calendari per lo slug non salvato senza utenti (Accademia, 19/10).
const SETUP_RIPROVABILE = new Set(['tag-readback', 'calendar-readback']);

function assertRetryableSetupFailure(t, slug) {
  if (t.fasi?.apply?.exit !== 1) throw new RipresaRifiutata('--retry-setup-failure richiede un implement terminato con exit 1.');
  if (!t.fasi?.spec) throw new RipresaRifiutata('--retry-setup-failure richiede uno spec già approvato.');
  try { requireSemanticReview(t); }
  catch (error) { throw new RipresaRifiutata(error.message); }
  const specPath = join(ROOT, 'specs', `${slug}.run-${RUN}.json`);
  if (!existsSync(specPath)) throw new RipresaRifiutata('spec della run assente: recovery rifiutata.');
  const spec = JSON.parse(readFileSync(specPath, 'utf8'));
  const manifestPath = join(ROOT, 'artifacts', slug, `run-manifest.run-${RUN}.json`);
  const manifest = loadManifest(manifestPath);
  const errors = validateManifest(manifest, {
    root: ROOT,
    client: slug,
    location: t.intake?.locationId,
    companyId: envCliente(slug)?.GHL_COMPANY_ID,
    run: RUN,
    specSha256: sha256(readFileSync(specPath)),
    workflowNames: layoutNames(planWorkflowLayout(spec,{priorManifest:manifest})),
    requiredPhases: ['identity'],
  });
  if (errors.length) throw new RipresaRifiutata(`manifest non valido per recovery setup-only: ${errors.join('; ')}`);
  if (manifest.phases.setup?.status !== 'failed'
      || manifest.phases.plan?.status !== 'not_run') {
    throw new RipresaRifiutata('retry rifiutato: setup deve essere l’unica fase fallita e il piano not_run.');
  }
  if (manifest.phases.apply?.status !== 'not_run' || manifest.workflowRecovery
    || !auditSenzaScritture(t, ROOT, { soloWorkflow: true })) {
    throw new RipresaRifiutata('retry setup-only rifiutato: scritture workflow presenti o incerte');
  }
  const setupPath = `artifacts/${slug}/setup.run-${RUN}.json`;
  if (manifest.phases.setup.evidence?.path !== setupPath) throw new RipresaRifiutata('artifact setup non canonico: recovery rifiutata.');
  const setup = JSON.parse(readFileSync(join(ROOT, setupPath), 'utf8'));
  if (!Array.isArray(setup.failed) || !setup.failed.length || setup.failed.some((item) => !SETUP_RIPROVABILE.has(item.kind))) {
    throw new RipresaRifiutata(`retry rifiutato: sono recuperabili automaticamente solo errori ${[...SETUP_RIPROVABILE].join(', ')} isolati.`);
  }
  const inventoryPath = join(ROOT, 'artifacts', slug, 'discovery', 'inventory.json');
  if (!existsSync(inventoryPath)) throw new RipresaRifiutata('inventario precedente assente: recovery rifiutata.');
  const identity = (inventory) => (inventory.workflowsPublic ?? []).map((workflow) =>
    `${workflow.id ?? workflow._id ?? ''}\u0000${workflow.name ?? ''}`).sort();
  const before = identity(JSON.parse(readFileSync(inventoryPath, 'utf8')));
  const discovery = ghl('discover', slug, [], join(ROOT, 'artifacts', slug, 'retry-setup-discover.log'));
  if (discovery.code !== 0) throw new Error('recovery rifiutata: discovery live non riuscita.');
  const after = identity(JSON.parse(readFileSync(inventoryPath, 'utf8')));
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new RipresaRifiutata('recovery rifiutata: i workflow live sono cambiati dall’ultimo inventario.');
  }
  return { manifestId: manifest.manifestId, setupFailures: setup.failed.length };
}

async function riprendi(slug, { retryAuthor = false, retrySetupFailure = false } = {}) {
  const t = leggiTurno(slug);
  if (!t) throw new RipresaRifiutata(`artifacts/${slug}/turno.json assente`);
  RUN = t.run;
  assertRunLegata(t, leggiFonte(t.observedDriveStage ?? '02-in-corso', t));
  if (hasHumanHandoff(t)) throw new RipresaRifiutata('handoff umano accettato: nessuna ripresa mutante della run');
  // Prima di toccare esito: la review BLOCCATO resta quella dell'errore originale, con lo stesso sha.
  if (recordedAccessBlock(join(ROOT, 'artifacts', slug), { client: slug, locationId: t.intake?.locationId })) {
    throw new RipresaRifiutata(`accesso API bloccato o prova sconosciuta in artifacts/${slug}/recovery-access.json: riprendi rifiutato, serve risoluzione verificata`);
  }
  if (retrySetupFailure && retryAuthor) throw new RipresaRifiutata('retry-setup-failure non si combina con recovery autore');
  if (retryAuthor) assertAuthorReopenable(t);
  else if (authorFailed(t)) {
    throw new RipresaRifiutata('tentativi autore consumati: usa --retry-author solo dopo una correzione del runner');
  }
  const presa = prendi(lockCliente(slug), slug, 'ripresa');
  if (!presa.preso) throw new RipresaRifiutata(`lock: ${presa.out}`);
  // I controlli sopra valgono per la copia letta prima della presa: se nel frattempo chi teneva
  // il cliente l'ha riscritta, si ferma invece di scrivere sopra.
  if (JSON.stringify(leggiTurno(slug)) !== JSON.stringify(t)) {
    if (presa.code !== 10 && !SOTTO_WORKER) lascia(lockCliente(slug));
    throw new RipresaRifiutata(`artifacts/${slug}/turno.json cambiato mentre prendevo il lock: rilancia riprendi`);
  }
  // Anche la ripresa manuale senza spec può spostare la cartella da 01 a 02.
  if (!t.fasi.spec && !prendi(BARRIERA, '-', 'raccolta').preso) {
    if (presa.code !== 10 && !SOTTO_WORKER) lascia(lockCliente(slug));
    throw new RipresaRifiutata('selezione o manutenzione in corso: riprendi dopo il rilascio della barriera');
  }
  if (retryAuthor) reopenAuthorBudget(t, { at: ora(), reason: '--retry-author', owner: OWNER });
  delete t.esito;
  if (retrySetupFailure) {
    const recovery = assertRetryableSetupFailure(t, slug);
    t.implementationRecoveryHistory ??= [];
    const at = ora();
    t.implementationRecoveryHistory.push({ at, previousExit: t.fasi.apply.exit, ...recovery });
    t.worker = { ...t.worker, implementationRequested: true, implementationStartedAt: at };
    delete t.fasi.apply;
  } else if (t.fasi?.spec && !t.fasi.apply && !verifiedApply(t)
      && !implementazioneSenzaScritture(t, { root: ROOT })) {
    throw new RipresaRifiutata('scritture precedenti possibili: usare la recovery selettiva della run');
  } else if (ripresaMutanteRifiutata(t)) {
    throw new RipresaRifiutata('apply incompleto: rivedi gli artifact prima di una ripresa mutante esplicita; usa --retry-setup-failure solo se setup è l’unica fase fallita e plan/apply sono not_run');
  }
  for (const f of ['riserva', 'consegna', 'commit', 'slack']) if (t.fasi[f]?.exit || t.fasi[f]?.errore) delete t.fasi[f];
  if (t.fasi.dryrun) delete t.fasi.dryrun;
  t.owner = OWNER;
  salva(t);
  if (t.fasi.spec) return avviaProsegui(t);
  return continua(t);
}


function riprova(cartella) {
  const tolte = togliVoci(SEGNALATE_DIR, SEGNALATE, (v) => v.cartella === cartella);
  scriviVoce(RIPROVE_DIR, cartella, { cartella, at: ora() });
  console.log(`${tolte.length} segnalazioni dimenticate per "${cartella}": il prossimo tick la riprende.`);
}

function stato() {
  console.log(descriviLock());
  const viste = readdirSync(join(ROOT, 'artifacts'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.name))
    .map(entry => leggiTurno(entry.name)).filter(Boolean).map(clientView)
    .sort((a, b) => Number(['completed', 'delivered_partial'].includes(a.status)) - Number(['completed', 'delivered_partial'].includes(b.status)) || a.slug.localeCompare(b.slug));
  console.log('\n| cliente | stato | ultima fase di lavoro | avanzamento | tentativi | ultimo tentativo | prossimo | correzioni | blocco |\n|---|---|---|---|---|---|---|---|---|');
  for (const v of viste) console.log(`| ${v.slug} | ${v.status} | ${v.phase ?? '-'} | ${v.lastProgressAt ?? '-'} | ${v.attempts} | ${v.lastAttemptAt ?? '-'} | ${v.nextRetryAt ?? '-'} | ${v.correzione ?? '-'} | ${(v.block ?? '').replaceAll('|', '/').slice(0, 140)} |`);
}

async function destinatari(slug) {
  assertClientSlug(slug);
  const slack = clientSlack();
  try {
    const dir = join(ROOT, 'client-docs', slug);
    const noteFile = join(dir, 'NOTE.md');
    console.log(JSON.stringify({ slug, ...await resolveReviewRecipient({ slack,
      documento: readFileSync(join(dir, 'documento-operativo.md'), 'utf8'),
      note: existsSync(noteFile) ? readFileSync(noteFile, 'utf8') : '' }) }));
  } finally { await slack.close(); }
}

/** Consegna parziale da policy: l'approvazione la scrive il codice, o si riusa quella gia' accettata. */
async function consegnaParziale(slug, { motivo } = {}) {
  const t = leggiTurno(slug);
  RUN = t.run;
  const rigenera = hasHumanHandoff(t) ? null : consegnaDaRigenerare(ROOT, t);
  if (rigenera) {
    // deliver esce 1 su una run parziale e scrive comunque il file: il codice resta solo come traccia.
    const dir = join(ROOT, 'artifacts', slug);
    const askai = rigenera.reserveRun ? ghl('deliver-askai', slug, ['--run', rigenera.reserveRun], join(dir, 'rigenera-deliver-askai.log')).code : null;
    const deliver = ghl('deliver', slug, ['--spec', `specs/${slug}.run-${RUN}.json`], join(dir, 'rigenera-deliver.log')).code;
    fatto(t, 'rigenera_consegna', { askai, deliver });
  }
  const plan = pianoParziale(ROOT, t, motivo);
  if (!plan) throw new Error('nessun piano di recovery da consegnare in parziale: serve recover con action deliver_partial');
  const approval = hasHumanHandoff(t) ? t.humanHandoff.approval : approvazioneParziale({ root: ROOT, turno: t, plan, at: ora() });
  return prosegui(slug, { reconcileOnly: true, reportOnly: true, parziale: { approval, plan } });
}

async function consegna(slug, { parziale = false } = {}) {
  assertClientSlug(slug);
  OWNER ||= `consegna-${slug}-${Date.now()}`;
  const acquired = prendi(lockCliente(slug), slug, 'consegna');
  if (!acquired.preso) throw new Error(`lock: ${acquired.out}`);
  try {
    // Letto dopo la presa: prima poteva precedere l'ultima scrittura di chi teneva il cliente.
    const t = leggiTurno(slug);
    if (!t) throw new Error('checkpoint di presa in carico assente');
    assertRunLegata(t, null);
    const folders = ['02-in-corso', '03-fatto'].flatMap(stage => lsDirs(stage)
      .filter(folder => folder.Name === t.drive.cartella && (!t.drive.id || folder.ID === t.drive.id)).map(folder => ({ stage, folder })));
    if (folders.length !== 1) throw new Error('cartella di consegna Drive assente o ambigua');
    const { stage } = folders[0];
    const files = JSON.parse(rclone(['lsjson', `fonte:${stage}/${t.drive.cartella}/`]));
    const source = files.filter(file => file.Name === t.drive.originale && !file.IsDir);
    const fonte = source.length === 1 ? leggiFonte(stage, t) : null;
    if (!fonte) throw new Error('originale assente o illeggibile su Drive: la fonte non risulta cambiata, riprova piu\' tardi');
    assertRunLegata(t, fonte);
    t.owner = OWNER; t.observedDriveStage = stage;
    t.recovery ??= {};
    t.recovery.action = 'finish';
    const notes = files.filter(file => file.Name === 'NOTE.md' && !file.IsDir);
    if (notes.length > 1) throw new Error('NOTE.md ambiguo');
    const notePath = join(ROOT, 'client-docs', slug, 'NOTE.md');
    if (notes.length === 1) writeFileSync(notePath, rclone(['cat', `fonte:${stage}/${t.drive.cartella}/NOTE.md`]));
    else if (existsSync(notePath)) rmSync(notePath);
    salva(t);
    return parziale ? await consegnaParziale(slug) : await prosegui(slug, { reconcileOnly: true, reportOnly: !t.fasi.apply });
  } finally { if (!SOTTO_WORKER) lascia(lockCliente(slug)); }
}

// --- main ----------------------------------------------------------------------------------

const [cmd, ...resto] = process.argv.slice(2);
const { values } = parseArgs({ args: resto, options: { client: { type: 'string' }, motivo: { type: 'string' }, cartella: { type: 'string' }, foreground: { type: 'boolean' }, 'retry-author': { type: 'boolean' }, 'retry-setup-failure': { type: 'boolean' }, approval: { type: 'string' } } });
const COMANDI = {
  prepara: () => prepara(values.client),
  implementa: () => implementa(),
  prosegui: () => prosegui(values.client),
  riconcilia: () => prosegui(values.client, { reconcileOnly: true, reportOnly: leggiTurno(values.client)?.recovery?.action === 'report' }),
  recupera: async () => {
    const t = leggiTurno(values.client);
    if (!t || t.owner !== OWNER) throw new Error('recovery non legata al lock corrente');
    if (hasHumanHandoff(t)) throw new Error('handoff umano accettato: nessun retry automatico');
    RUN = t.run;
    fase(t.slug, 'recovery');
    const result = ghl('recover', t.slug, ['--spec', `specs/${t.slug}.run-${t.run}.json`, '--apply'], join(ROOT, 'artifacts', t.slug, 'recovery.log'));
    const errore = result.code === 0 ? null : ([...result.testo.matchAll(/^\w*Error(?: \[\w+\])?: (.+)$/gm)].at(-1)?.[1] ?? `exit ${result.code ?? 'processo interrotto'}`).slice(0, 300);
    t.recovery = { ...t.recovery, lastError: errore, lastErrorAt: ora() };
    fatto(t, 'recovery', { exit: result.code, ...(errore ? { errore } : {}) });
    if (result.code !== 0) {
      const { alert: _avvisoPrecedente, ...esito } = t.esito ?? {};
      t.esito = { ...esito, errore: `recovery fallita (exit ${result.code ?? 'processo interrotto'}): consultare recovery.log`, at: ora() };
      salva(t);
    }
    const seguito = dopoRecovery(t, { root: ROOT, codice: result.code, errore, salva, at: ora() });
    if (seguito === 'attendi' && !errore) return;
    const { avvisato } = seguito === 'ripiego' ? await consegnaParziale(t.slug, { motivo: 'recovery-fallita' })
      : seguito ? { avvisato: false }
      : result.code === 0 && pianoParziale(ROOT, t) ? await consegnaParziale(t.slug)
      : await prosegui(t.slug, { reconcileOnly: true, reportOnly: result.code !== 0 });
    const dopo = leggiTurno(t.slug);
    // Una recovery che esce 0 e lascia il cliente bloccato (es. account sospeso) e' un'attesa
    // che nessuno vede se non avvisa.
    const motivo = errore ?? (completionStatus(dopo) === 'blocked'
      ? result.testo.match(/^RECOVERY_WAIT: .+$/m)?.[0] ?? dopo.esito?.stato ?? 'cliente bloccato dopo la recovery' : null);
    if (motivo && !avvisato) {
      const referto = join(ROOT, 'artifacts', t.slug, `referto.recovery-${RUN}.md`);
      writeFileSync(referto, `# Recovery ${t.slug} ${errore ? 'fallita' : 'conclusa, cliente bloccato'}\n\n${motivo}\n\nLog: artifacts/${t.slug}/recovery.log\n\nPer anticipare il prossimo tentativo: touch artifacts/${t.slug}/recovery-force\n`);
      dopo.esito = { ...dopo.esito, alert: avvisa(referto, `recovery:${t.slug}:${RUN}:${causa(motivo)}`) };
    }
    if (motivo) salva(dopo);
    if (result.code !== 0 && !seguito) process.exitCode = 1;
  },
  scarta: () => scarta(values.motivo),
  riprendi: () => {
    OWNER ||= `manuale-${values.client}-${Date.now()}`;
    return riprendi(values.client, { retryAuthor: values['retry-author'], retrySetupFailure: values['retry-setup-failure'] });
  },
  riprova: () => riprova(values.cartella),
  stato: () => stato(),
  destinatari: () => destinatari(values.client),
  consegna: () => consegna(values.client),
  'consegna-parziale': async () => {
    if (values.approval) throw new Error('--approval non esiste piu: la consegna parziale la decide la policy delle attese (D1) dal piano di recovery');
    await consegna(values.client, { parziale: true });
    const delivered = leggiTurno(values.client);
    if (!delivered || completionStatus(delivered) !== 'delivered_partial'
      || delivered.fasi.drive03?.kind !== 'human_handoff') {
      throw new Error('consegna parziale incompleta: riconciliare le ricevute con la stessa approvazione');
    }
  },
};
if (!COMANDI[cmd]) {
  console.error('uso: node agent/scripts/turno.mjs {prepara|implementa --client|scarta --client --motivo|riprendi --client|riprova --cartella|stato}');
  process.exit(2);
}
try {
  await COMANDI[cmd]();
} catch (e) {
  if (e instanceof RipresaRifiutata) {
    console.log(`RIPRESA_RIFIUTATA ${e.message}`);
    if (OWNER && ['riprendi', 'implementa'].includes(cmd)) rilasciaTutto();
    process.exit(2);
  }
  // Un guasto del codice, non un blocco: referto all'operatore e lock rilasciato, cosi' il tick
  // dopo non resta fermo quattro ore su un lock orfano.
  console.log(`GUASTO ${e.message}`);
  console.error(e.stack);
  if (OWNER && ['prepara', 'implementa', 'riprendi'].includes(cmd)) {
    console.log(`referto avviso: ${avvisaGuasto(ROOT, `guasto:${cmd}:${causa(e.message)}`,
      `# Turno: guasto in \`${cmd}\`\n\n${e.message}\n\n${descriviLock()}\n`)}`);
    rilasciaTutto();
  }
  process.exit(1);
}
