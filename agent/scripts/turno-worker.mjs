#!/usr/bin/env node
import { AGENT_DIR, config } from '../src/config.mjs';
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { readJsonState, writeJsonAtomic } from '@hermes-ghl-agent/engine';
import { BARRIERA, SLOTS, battito, cronLock, envLock, leggiLock, lockCliente, manutenzione, rilasciaPropri, slotFile } from '../src/turno/locks.mjs';
import { completionStatus, implementazioneGiaRichiesta } from '../src/turno/lifecycle.mjs';
import { buildAndReview, BOUNDED_TIMEOUT_MS, assertAuthorReopenable, assertHumanSpecCorrection } from '../src/turno/runtime.mjs';
import { fonteSuDrive } from '../src/intake/drive-transition.mjs';
import { assertNodeRuntime } from '@hermes-ghl-agent/engine';
import { avvisaGiro, avvisaLoginFermo, avvisoArrivato } from '../src/turno/avvisi.mjs';
import { loginFermi } from '@hermes-ghl-agent/engine';

// Un worker che finisce bene non porta l'errore di un tentativo fallito prima: il monitor lo mostrerebbe come blocco.
const senzaErrore = ({ error, failureKind, ...worker } = {}) => worker;

/*
 * Un figlio di `bounded` muore al suo timeout. Chi gli gira dentro deve conoscere
 * quell'istante: la lane Ask AI ci calcola il budget e si ferma da sola con
 * `tempo-esaurito`, invece di essere uccisa a meta' voce lasciando un guscio sul
 * CRM del cliente. Il 26/10/2026 il ramo di ripresa dopo recovery lanciava implement
 * senza la scadenza e la lane si e' data 25 minuti dentro un processo che ne aveva 18.
 */
// Harbor Cafe, 28/10/2026: in 30 minuti la lane Ask AI ha tentato 6 voci su 13.
const TURNO = join(AGENT_DIR, 'scripts/turno.mjs');
export const IMPLEMENTATION_TIMEOUT_MS = 60 * 60_000;

/** Il figlio e' uscito con GUASTO e il suo avviso e' arrivato, oppure ha rifiutato senza guasto: vale l'ultimo referto stampato. */
function figlioHaAvvisato(output = '') {
  const referti = [...String(output ?? '').matchAll(/^referto avviso: (.*)$/gm)];
  return /^RIPRESA_RIFIUTATA\b/m.test(output ?? '') || avvisoArrivato(referti.at(-1)?.[1]);
}

export function scadenzaFiglio(timeoutMs, startedAt = Date.now()) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('timeout positivo obbligatorio');
  if (!Number.isFinite(startedAt)) throw new Error('avvio del figlio non valido');
  return new Date(startedAt + timeoutMs).toISOString();
}

export function preparedTurn(output, { root, owner, expectedSlug = null }) {
  const matches = output.split('\n').filter((line) => line.startsWith('SCRIVI_SPEC '));
  if (matches.length !== 1) throw new Error('prepara non ha prodotto un solo packet');
  const value = JSON.parse(matches[0].slice('SCRIVI_SPEC '.length));
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.slug) || value.owner !== owner) throw new Error('packet con slug o proprietario non valido');
  if (expectedSlug && value.slug !== expectedSlug) throw new Error('il packet appartiene a un cliente diverso dalla ripresa esplicita');
  const statePath = join(root, 'artifacts', value.slug, 'turno.json');
  const turno = readJsonState(statePath);
  if (!turno || turno.owner !== owner || turno.slug !== value.slug) throw new Error('packet non legato al turno salvato');
  assertPacketBinding(root, turno, value.packet);
  return { turno, packet: value.packet, statePath };
}

function assertPacketBinding(root, turno, packet) {
  if (!/^[A-Za-z0-9_-]+$/.test(turno.run)) throw new Error('run del turno non valida');
  const expectedPacket = join(root, 'artifacts', turno.slug, `authoring.run-${turno.run}.md`);
  const expectedSpec = join(root, 'specs', `${turno.slug}.run-${turno.run}.json`);
  if (packet?.path !== expectedPacket || packet.specPath !== expectedSpec || packet.sourceSha256 !== turno.intake?.markdownSha256) throw new Error('binding del packet non valido');
  const parts = relative(root, expectedPacket).split('/');
  for (let i = 1; i <= parts.length; i++) {
    const path = join(root, ...parts.slice(0, i));
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error('packet symlink vietato');
  }
  if (!existsSync(expectedPacket)) throw new Error('packet assente');
}

export async function runTurnoWorker({ root = config().workspace, owner = process.env.GHL_CRON_OWNER,
  resumeClient = null, recoverClient = null, retryAuthor = false,
  reviewCorrection = false, correctionBy = null, correctionReason = null,
  pid = process.pid, env = process.env, lock, releaseOwned, beat, execute, author, correct, notify, notifyLogin, heartbeatMs = 60_000, applyTimeoutMs = IMPLEMENTATION_TIMEOUT_MS, turnoScript = TURNO } = {}) {
  try { assertNodeRuntime(); } catch (error) {
    return { status: 'blocked', block: 'node-runtime', code: 1, error: error.message };
  }
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(owner ?? '')) throw new Error('proprietario del worker assente o non valido');
  if (recoverClient && (resumeClient || retryAuthor || reviewCorrection)) throw new Error('--recover-client non si combina con la ripresa autore');
  if (reviewCorrection && (!resumeClient || retryAuthor)) throw new Error('--review-correction richiede --resume-client e non si combina con la ripresa autore');
  if (!reviewCorrection && (correctionBy || correctionReason)) throw new Error('--by e --reason valgono solo con --review-correction');
  if (recoverClient && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(recoverClient)) throw new Error('cliente di recovery non valido');
  if (resumeClient && !retryAuthor && !reviewCorrection) throw new Error('una ripresa esplicita richiede --retry-author o --review-correction');
  if (retryAuthor && !resumeClient) throw new Error('--retry-author richiede --resume-client');
  if (resumeClient && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(resumeClient)) throw new Error('cliente di ripresa non valido');
  const workerEnv = { ...env, GHL_CRON_OWNER: owner, HERMES_SESSION_ID: owner, GHL_CRON_WORKER_PID: String(pid) };
  // Lo slot si prende per primo e non si passa ai figli: barriera e cliente li prende
  // `turno.mjs` con lo stesso owner, e il finally li rilascia tutti per owner.
  lock ??= (file, ...args) => cronLock(root, file, owner, args, envLock(file, pid));
  releaseOwned ??= () => rilasciaPropri(root, owner);
  beat ??= () => battito(root, owner);
  let slot = null;
  for (let n = 1; n <= SLOTS && !slot; n++) {
    const taken = lock(slotFile(n), 'take', '-', 'worker');
    if (taken.code === 0 || taken.code === 11) slot = slotFile(n);
    else if (taken.code !== 20 && taken.code !== 10) throw new Error(`slot non acquisito: ${taken.out}`);
  }
  if (!slot) return { status: 'busy', code: 0 };
  // Uno slot preso mentre una manutenzione prendeva la barriera: si lascia, la manutenzione aspetta gli slot.
  const barriera = leggiLock(root, BARRIERA);
  if (barriera?.inizializzazione || manutenzione(barriera)) {
    lock(slot, 'release');
    return { status: 'busy', code: 0 };
  }
  const avviato = Date.now();
  // Vero quando un figlio ha gia' mandato il suo referto, o ha rifiutato senza guasto: il worker non ne manda un secondo.
  let heartbeat, statePath, failureKind, avvisato = false;
  try {
    heartbeat = setInterval(beat, heartbeatMs);
    heartbeat.unref();
    if (!execute || !author || (reviewCorrection && !correct)) {
      const runtime = await import('../src/turno/runtime.mjs');
      execute ??= runtime.runBounded;
      author ??= runtime.authorAndReview;
      correct ??= runtime.reviewHumanSpecCorrection;
    }
    const bounded = async (command, args, { startedAt = Date.now(), ...options } = {}) => {
      const logPrima = options.log && existsSync(options.log) ? statSync(options.log).size : 0;
      const result = await execute(command, args, { ...options, env: { ...workerEnv, ...options.env,
        GHL_CRON_OWNER: owner, HERMES_SESSION_ID: owner, GHL_CRON_WORKER_PID: String(pid),
        GHL_IMPLEMENTATION_DEADLINE_AT: scadenzaFiglio(options.timeoutMs ?? BOUNDED_TIMEOUT_MS, startedAt) } });
      // Con un log il figlio non restituisce l'output: il suo referto si legge da cio' che ha aggiunto al file.
      if (result.code !== 0) avvisato ||= figlioHaAvvisato(!options.log ? result.output
        : existsSync(options.log) ? readFileSync(options.log).subarray(logPrima).toString() : '');
      return result;
    };
    if (reviewCorrection) {
      // Solo review: niente autore, niente implementazione. Se approvata, recoveryAction()
      // vede author.status approved e il tick successivo prosegue con 'implement'.
      // Un rifiuto del cancello non tocca turno.json: statePath si assegna solo dopo.
      const presa = lock(lockCliente(resumeClient), 'take', resumeClient, 'correzione-spec');
      if (![0, 10, 11].includes(presa.code)) return { status: 'busy', slug: resumeClient, code: 0 };
      // Letto sotto il lock: la copia di prima poteva precedere l'ultima scrittura di un altro turno.
      const file = join(root, 'artifacts', resumeClient, 'turno.json');
      let turno = readJsonState(file);
      if (turno?.slug !== resumeClient) throw new Error('correzione rifiutata: cliente diverso nel turno');
      assertPacketBinding(root, turno, turno.authoringPacket);
      assertHumanSpecCorrection({ root, turno, by: correctionBy, reason: correctionReason, fonte: fonteSuDrive(turno) });
      statePath = file;
      turno.worker = { pid, owner, status: 'reviewing-correction', startedAt: new Date().toISOString() };
      writeJsonAtomic(statePath, turno);
      await correct({ root, turno, packet: turno.authoringPacket, by: correctionBy, reason: correctionReason, execute: bounded });
      turno = readJsonState(statePath);
      turno.worker = { ...turno.worker, status: 'review-approved', stoppedAt: new Date().toISOString() };
      writeJsonAtomic(statePath, turno);
      return { status: 'review-approved', slug: resumeClient, code: 0 };
    }
    if (resumeClient) {
      const prior = readJsonState(join(root, 'artifacts', resumeClient, 'turno.json'));
      if (prior?.slug !== resumeClient) throw new Error('ripresa rifiutata: cliente diverso nel turno');
      assertAuthorReopenable(prior);
    }
    if (recoverClient) {
      const prior = readJsonState(join(root, 'artifacts', recoverClient, 'turno.json'));
      if (prior?.slug !== recoverClient || !implementazioneGiaRichiesta(prior)) throw new Error('recovery mirata richiede un turno esistente con implementazione già richiesta');
    }
    const entrypoint = resumeClient
      ? [turnoScript, 'riprendi', '--client', resumeClient, '--retry-author']
      : [turnoScript, 'prepara', ...(recoverClient ? ['--client', recoverClient] : [])];
    const prepared = await bounded(process.execPath, entrypoint, { cwd: root, timeoutMs: 5 * 60_000 });
    if (resumeClient && /^RIPRESA_RIFIUTATA\b/m.test(prepared.output ?? '')) return { status: 'rejected', slug: resumeClient, code: 0 };
    if (prepared.timedOut) throw new Error('prepara scaduto dopo 5 minuti');
    if (prepared.code !== 0) throw new Error(`prepara fallito (exit ${prepared.code})`);
    if (/^(?:SILENZIO|BLOCCATO)\b/m.test(prepared.output ?? '')) return { status: 'idle', code: 0 };
    const handoffs = (prepared.output ?? '').split('\n').filter(line => line.startsWith('RIPRENDI_CONSEGNA '));
    if (handoffs.length) {
      if (handoffs.length !== 1) throw new Error('più consegne nello stesso turno');
      const handoff = JSON.parse(handoffs[0].slice('RIPRENDI_CONSEGNA '.length));
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(handoff.slug) || handoff.owner !== owner) throw new Error('consegna non legata al worker');
      if (recoverClient && handoff.slug !== recoverClient) throw new Error('handoff recovery appartiene a un cliente diverso');
      statePath = join(root, 'artifacts', handoff.slug, 'turno.json');
      const current = readJsonState(statePath);
      if (current?.slug !== handoff.slug || current.owner !== owner) throw new Error('checkpoint della consegna non valido');
      current.worker = { ...current.worker, pid, owner, status: 'finishing' };
      writeJsonAtomic(statePath, current);
      if (!(recoverClient ? ['finish', 'report', 'setup_retry', 'recover', 'partial'] : ['finish', 'report', 'implement', 'setup_retry', 'recover', 'partial']).includes(handoff.action ?? 'report')) throw new Error('azione di ripresa non valida');
      const args = handoff.action === 'implement' ? [turnoScript, 'implementa', '--client', handoff.slug, '--foreground']
        : handoff.action === 'setup_retry' ? [turnoScript, 'riprendi', '--client', handoff.slug, '--retry-setup-failure', '--foreground']
        : handoff.action === 'recover' ? [turnoScript, 'recupera', '--client', handoff.slug, '--foreground']
        : handoff.action === 'partial' ? [turnoScript, 'consegna-parziale', '--client', handoff.slug]
        : [turnoScript, 'riconcilia', '--client', handoff.slug, '--foreground'];
      const finished = await bounded(process.execPath, args,
        { cwd: root, log: join(root, 'artifacts', handoff.slug, 'reconcile.log'), timeoutMs: applyTimeoutMs });
      if (finished.timedOut) throw new Error('riconciliazione scaduta');
      if (finished.code !== 0) throw new Error(`riconciliazione fallita (${handoff.action ?? 'report'}, exit ${finished.code})`);
      const final = readJsonState(statePath);
      const status = completionStatus(final);
      final.worker = { ...senzaErrore(final.worker), status, stoppedAt: new Date().toISOString() };
      writeJsonAtomic(statePath, final);
      return { status, slug: handoff.slug, code: 0 };
    }
    if (recoverClient) throw new Error('recovery mirata non può avviare authoring o nuovo intake');
    const parsed = preparedTurn(prepared.output ?? '', { root, owner, expectedSlug: resumeClient });
    statePath = parsed.statePath;
    let turno = parsed.turno;
    turno.worker = { ...turno.worker, pid, owner, status: 'authoring', startedAt: new Date().toISOString() };
    writeJsonAtomic(statePath, turno);
    if (turno.fasi?.apply || turno.worker.implementationRequested) throw new Error('apply gia registrato, serve ripresa esplicita');
    try{turno=await buildAndReview({root,turno,packet:parsed.packet,execute:bounded,author});}
    catch(error){if(error.code==='AUTHOR_PREFLIGHT')failureKind='author-preflight';throw error;}
    const implementationStartedAt = new Date();
    const implementationDeadlineAt = scadenzaFiglio(applyTimeoutMs, implementationStartedAt.getTime());
    turno.worker = { ...turno.worker, status: 'implementing', implementationRequested: true,
      implementationStartedAt: implementationStartedAt.toISOString(), implementationDeadlineAt };
    writeJsonAtomic(statePath, turno);
    const implemented = await bounded(process.execPath, [turnoScript, 'implementa', '--client', turno.slug, '--foreground'], {
      cwd: root, log: join(root, 'artifacts', turno.slug, 'turno.log'), timeoutMs: applyTimeoutMs,
      startedAt: implementationStartedAt.getTime(),
    });
    if (implemented.timedOut || implemented.code === null) throw new Error('implementazione interrotta o scaduta, nessuna ri-run automatica');
    if (implemented.code !== 0) throw new Error(`implement uscito con ${implemented.code}: consegna non verde, la recovery riparte dal piano`);
    turno = readJsonState(statePath);
    if (turno.esito?.errore) throw new Error(turno.esito.errore);
    // implementa esce con 0 anche quando author-check respinge lo spec (SPEC_ERRATO): l'ha contato in fasi.dryrun in questo giro.
    if (!turno.fasi?.apply && Date.parse(turno.fasi?.dryrun?.at) >= implementationStartedAt.getTime()) throw new Error(`spec respinto dal controllo offline (tentativo ${turno.fasi.dryrun.falliti}): dettaglio in artifacts/${turno.slug}/author-check.log`);
    if (!turno.fasi?.apply || !turno.esito || turno.esito.bloccato) throw new Error('implementazione senza esito di consegna, nessun successo dichiarato');
    const status = completionStatus(turno);
    turno.worker = { ...senzaErrore(turno.worker), status, stoppedAt: new Date().toISOString(), ...(status === 'completed' ? { completedAt: new Date().toISOString() } : {}) };
    writeJsonAtomic(statePath, turno);
    return { status, slug: turno.slug, code: 0 };
  } catch (error) {
    let slug = null;
    if (statePath) {
      const turno = readJsonState(statePath);
      slug = turno.slug ?? null;
      // `implementa` e la recovery registrano nell'esito l'avviso che hanno gia' mandato in questo giro.
      avvisato ||= avvisoArrivato(turno.esito?.alert) && Date.parse(turno.esito.at) >= avviato;
      turno.worker = { ...turno.worker, status: 'failed', error: error.message, ...(failureKind ? { failureKind } : {}), stoppedAt: new Date().toISOString() };
      turno.esito = { ...turno.esito, errore: error.message, at: new Date().toISOString() };
      writeJsonAtomic(statePath, turno);
    }
    // Il tick e' gia' uscito con 0: senza questo avviso il giro fallito resta solo nel log del tick.
    let alert = null;
    if (!avvisato && notify) try { alert = notify({ slug, errore: error.message }); } catch (e) { alert = `non inviato: ${e.message}`; }
    return { status: 'failed', ...(statePath ? { slug } : {}), error: error.message, ...(alert ? { alert } : {}), code: 1 };
  } finally {
    clearInterval(heartbeat);
    // Il marcatore non scade (PR 11): un cliente nuovo lo vede come blocco transitorio, che avvisa solo dopo 24 ore.
    if (notifyLogin) for (const fermo of loginFermi(root)) try { console.error(`login fermo (${fermo.file}): avviso ${notifyLogin(fermo)}`); } catch (e) { console.error(`login fermo: avviso non inviato: ${e.message}`); }
    releaseOwned();
    lock(slot, 'release');
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: { owner: { type: 'string' }, 'resume-client': { type: 'string' }, 'recover-client': { type: 'string' }, 'retry-author': { type: 'boolean' },
    'review-correction': { type: 'boolean' }, by: { type: 'string' }, reason: { type: 'string' } } });
  try {
    const root = config().workspace;
    const result = await runTurnoWorker({ root, notify: (avviso) => avvisaGiro(root, avviso), notifyLogin: (fermo) => avvisaLoginFermo(root, fermo), owner: values.owner ?? process.env.GHL_CRON_OWNER, resumeClient: values['resume-client'] ?? null, recoverClient: values['recover-client'] ?? null, retryAuthor: values['retry-author'] ?? false,
      reviewCorrection: values['review-correction'] ?? false, correctionBy: values.by ?? null, correctionReason: values.reason ?? null });
    console.log(JSON.stringify(result)); process.exitCode = result.code;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
