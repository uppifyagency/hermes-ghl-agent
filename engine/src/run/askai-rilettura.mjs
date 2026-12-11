import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isGenerativePost } from '../askai/budget.mjs';
import { classifyAskAi } from '../askai/protocol.mjs';
import { osserva, rivalutaDialogo, esitoDialogo, letturaDa, passiVistiDa, confrontoDaRivalutare, chiusura } from '../askai/dialogo.mjs';
import { VERSIONE_CONFRONTO } from '../askai/sostanza.mjs';
import { exchangeFromResponse, trafficFromExchanges } from '../askai/traffic.mjs';
import { writeArtifactJson } from './manifest.mjs';
import { estraiPrompt, totaliReferto, streamDalTraffico } from './askai-esito.mjs';
import { conservaGenerazione, registraGenerazione } from './askai-current.mjs';

const leggi = file => JSON.parse(readFileSync(file, 'utf8'));
const sha = value => createHash('sha256').update(value).digest('hex');
const ordinato = value => Array.isArray(value) ? value.map(ordinato) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordinato(value[key])])) : value;
const hash = value => sha(JSON.stringify(ordinato(value)));
const richiedi = (condition, motivo) => { if (!condition) throw new Error(motivo); };

function proiezione(back) {
  for (const key of ['id', 'locationId', 'name', 'status', 'version', 'parentId', 'listParentId', 'settings', 'templates', 'triggers']) {
    richiedi(Object.hasOwn(back ?? {}, key) && back[key] !== undefined, `rilettura incompleta: ${key}`);
  }
  richiedi(Array.isArray(back.templates) && Array.isArray(back.triggers)
    && back.settings && typeof back.settings === 'object' && Number.isFinite(back.version), 'rilettura incompleta');
  const { impronta, ...workflow } = back;
  return ordinato(workflow);
}

function immutabile(file, value) {
  if (existsSync(file)) richiedi(hash(leggi(file)) === hash(value), 'prova immutabile alterata');
  else writeArtifactJson(file, value);
}

function arrayDa(file) {
  const value = leggi(file);
  richiedi(Array.isArray(value), `traffico non valido: ${file}`);
  return value;
}

function cartelleStoriche(dir) {
  const history = join(dir, 'history');
  if (!existsSync(history)) return [];
  const out = [];
  const visita = cartella => {
    out.push(cartella);
    for (const entry of readdirSync(cartella, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)))
      if (entry.isDirectory()) visita(join(cartella, entry.name));
  };
  for (const entry of readdirSync(history, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)))
    if (entry.isDirectory()) visita(join(history, entry.name));
  return out;
}

const generativa = x => x.method === 'POST' && /\/v3\/ai\/(?:message|build-workflow)(?:[?#]|$)/.test(x.url ?? '')
  && isGenerativePost(x.url, x.requestBody);

function generazioniDa(dir) {
  const rawFile = join(dir, 'traffic.json');
  const raw = existsSync(rawFile) ? arrayDa(rawFile).filter(generativa) : [];
  if (raw.length) return raw.map(exchange => ({ exchange, file: rawFile }));
  const file = join(dir, 'traffico.json');
  if (!existsSync(file)) return [];
  return streamDalTraffico(arrayDa(file)).map(s => ({ exchange: { method: s.m, ...exchangeFromResponse(s) }, file }))
    .filter(c => generativa(c.exchange));
}

function catturaFinale(dir, journal, id, locationId, storia) {
  const originale = journal.giri.findLast(g => !g.rivalutazione && g.osservazione?.finalizzazione);
  richiedi(originale, 'nessuna finalizzazione nel giornale');
  const candidatoSha = originale.osservazione.candidato?.sha;
  let candidatoFile = null;
  if (candidatoSha !== undefined) {
    richiedi(/^[a-f0-9]{64}$/.test(candidatoSha), 'hash del candidato nel giornale non valido');
    const file = join(dir, 'candidati', `${candidatoSha}.json`);
    if (existsSync(file)) {
      richiedi(sha(JSON.stringify(leggi(file))) === candidatoSha, 'hash del candidato diverso dal giornale');
      candidatoFile = file;
    }
  }
  const completa = c => ({ ...c, classified: classifyAskAi(c.exchange) });
  let cattura = generazioniDa(dir).map(completa).at(-1);
  if (!cattura) {
    const pertinenti = storia.flatMap(generazioniDa).map(completa).filter(c => {
      const raw = c.classified.finalization ?? c.classified.decoded.outputs.findLast(o => o.name === 'finalizeWorkflow')?.output;
      return raw?.target?.workflowId === id && raw.target.locationId === locationId;
    });
    cattura = candidatoSha ? pertinenti.findLast(c => c.classified.expected && sha(JSON.stringify(c.classified.expected)) === candidatoSha) : pertinenti.at(-1);
  }
  richiedi(cattura, 'candidato dello stesso workflow non trovato nel giornale o nella history');
  const { exchange, classified } = cattura;
  richiedi(exchange.response?.complete && classified.decoded.done && classified.terminal
    && ['generato', 'parziale'].includes(classified.kind) && classified.finalization && classified.expected,
  'ultima cattura generativa incompleta o negativa');
  richiedi(classified.finalization.contractVersion === 'workflow-authoring-result-v2'
    && classified.target?.workflowId === id && classified.target.locationId === locationId, 'finalizzazione o target diversi dal workflow');
  if (candidatoSha) richiedi(sha(JSON.stringify(classified.expected)) === candidatoSha, 'candidato della cattura diverso dal giornale');
  return { ...cattura, originale, candidatoFile };
}

function streamDelDialogo(dir, storia, id) {
  const cartelle = storia.filter(cartella => {
    const file = join(cartella, 'dialogo.json');
    if (!existsSync(file)) return false;
    const journal = leggi(file);
    richiedi(journal?.schema === 1 && Array.isArray(journal.giri), 'giornale storico non valido');
    return journal.workflowId === id;
  });
  return [...cartelle, dir].flatMap(cartella => streamDalTraffico(trafficFromExchanges(generazioniDa(cartella).map(c => c.exchange))));
}

function provenienzaPrecedente(row, { dir, sources, old, exchange, richiesta, journal }) {
  try {
    const generation = row.generationOutcome;
    const evidenza = generation?.evidence;
    if (generation?.schema !== 1 || generation.outcome !== 'complete' || generation.source !== 'protocol-reassessment-v1'
      || generation.workflowId !== journal.workflowId || !/^[a-f0-9]{64}$/.test(evidenza?.operationId ?? '')) return null;
    const proofDir = join(dir, 'rivalutazioni', evidenza.operationId);
    const proofFile = join(proofDir, 'prova.json');
    richiedi(evidenza.path === proofFile, 'percorso della prova precedente diverso');
    const proof = leggi(proofFile);
    richiedi(hash(proof) === evidenza.sha256 && proof.operationId === evidenza.operationId
      && hash(proof.sources) === evidenza.operationId && proof.confronto === VERSIONE_CONFRONTO, 'prova precedente non valida');
    richiedi(proof.readbackFile === join(proofDir, 'readback.json'), 'rilettura precedente fuori dalla prova');
    const precedente = leggi(proof.readbackFile);
    richiedi(isDeepStrictEqual(proof.sources, { ...sources, frescaSha256: hash(precedente) })
      && hash(proiezione(old)) === hash(proiezione(precedente)), 'fonti della prova precedente diverse');
    const osservazione = JSON.parse(JSON.stringify(osserva({ exchange, readback: precedente, richiesta })));
    const verdetto = chiusura({ ...osservazione, voce: journal.voce });
    richiedi(['chiusa', 'chiusa-con-pendenze'].includes(verdetto.stato)
      && journal.giri.some(g => isDeepStrictEqual(g.rivalutazione, evidenza) && isDeepStrictEqual(g.osservazione, osservazione)), 'esito della prova precedente diverso');
    return generation;
  } catch { return null; }
}

function directoryVoce(base, n) {
  if (!existsSync(base)) return null;
  const prefix = `${String(n).padStart(2, '0')}-`;
  const dirs = readdirSync(base, { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name.startsWith(prefix));
  richiedi(dirs.length <= 1, 'directory della voce ambigua');
  return dirs[0] ? join(base, dirs[0].name) : null;
}

export function vociDaRivalutare(referto, { artifactsDir }) {
  const base = join(artifactsDir, 'askai', referto.run);
  return (referto.workflows ?? []).flatMap(row => {
    const dir = directoryVoce(base, row.n);
    if (!dir || !existsSync(join(dir, 'dialogo.json'))) return [];
    const journal = leggi(join(dir, 'dialogo.json'));
    richiedi(journal?.schema === 1 && Array.isArray(journal.giri) && journal.voce?.n === row.n
      && journal.voce.nome === row.nomeRichiesto && journal.workflowId === row.id, 'giornale della voce non valido');
    return confrontoDaRivalutare(journal) ? [row.n] : [];
  });
}

export async function rivalutaVoce({ root, dir, client, locationId, run, receiptFile, prompt, row, readWorkflow, destinatari }) {
  let precedenteProvato = null;
  let letturaFallita = false;
  try {
    richiedi(Array.isArray(destinatari?.destinatariAmmessi) && Object.hasOwn(destinatari, 'servizio')
      && (destinatari.servizio === null || typeof destinatari.servizio === 'string'), 'destinatari della rivalutazione obbligatori');
    const receipt = leggi(receiptFile);
    richiedi(receipt.client === client && receipt.locationId === locationId && receipt.reserveRun === run
      && receipt.run && receipt.reserveRun === `${receipt.run}R`, 'binding ricevuta diverso');
    const promptsPath = join(root, receipt.promptsPath);
    richiedi(sha(readFileSync(promptsPath)) === receipt.promptSha256, 'hash prompt diverso dalla ricevuta');
    richiedi(receipt.items?.[prompt.n - 1]?.name === prompt.nomeRichiesto
      && row?.n === prompt.n && row.nomeRichiesto === prompt.nomeRichiesto, 'voce diversa dalla ricevuta');
    const journalFile = join(dir, 'dialogo.json');
    const journalBytes = readFileSync(journalFile);
    const journal = JSON.parse(journalBytes.toString('utf8'));
    const journalShaPrima = sha(journalBytes);
    const protocolFile = join(dir, 'protocol.json');
    const protocolSalvato = existsSync(protocolFile) ? leggi(protocolFile) : null;
    const old = leggi(join(dir, 'readback.json'));
    const esitoStorico = leggi(join(dir, 'esito.json'));
    richiedi(journal.fine && journal.voce?.n === prompt.n && journal.voce.nome === prompt.nomeRichiesto, 'dialogo ancora attivo o voce diversa');
    const id = journal.workflowId;
    richiedi(id && row.id === id && esitoStorico.id === id && old.id === id
      && esitoStorico.n === prompt.n && esitoStorico.nomeRichiesto === prompt.nomeRichiesto
      && old.locationId === locationId && old.name === prompt.nomeRichiesto, 'ownership del workflow non provata');
    const storia = cartelleStoriche(dir);
    const cattura = catturaFinale(dir, journal, id, locationId, storia);
    const { exchange, classified, originale } = cattura;
    if (protocolSalvato) richiedi(isDeepStrictEqual(classified.finalization, protocolSalvato.finalization)
      && isDeepStrictEqual(classified.expected, protocolSalvato.expected)
      && isDeepStrictEqual(protocolSalvato.target, classified.target), 'finalizzazione o target diversi dalle prove originali');
    if (esitoStorico.finalization) richiedi(isDeepStrictEqual(esitoStorico.finalization, classified.finalization), 'finalizzazione diversa dalla prova originale');
    const protocol = protocolSalvato ?? classified;
    const richiesta = { destinatariAmmessi: destinatari.destinatariAmmessi, servizio: destinatari.servizio,
      passiVisti: passiVistiDa(journal, streamDelDialogo(dir, storia, id), id) };
    const historicObservation = osserva({ exchange, readback: old, richiesta });
    const letturaStorica = journal.giri.findLast(g => !g.rivalutazione && g.osservazione?.lettura)?.osservazione.lettura;
    const letturaOriginale = letturaDa(old);
    for (const campo of ['improntaCompleta', 'nome', 'parentId'])
      if (letturaStorica && !Object.hasOwn(letturaStorica, campo)) delete letturaOriginale[campo];
    richiedi(isDeepStrictEqual(originale.osservazione.finalizzazione, historicObservation.finalizzazione)
      && isDeepStrictEqual(letturaStorica, letturaOriginale), 'ultima finalizzazione o lettura diversa dal giornale');
    const sources = {
      confronto: VERSIONE_CONFRONTO,
      destinatariSha256: hash({ ammessi: [...richiesta.destinatariAmmessi].sort(), servizio: richiesta.servizio }),
      passiVistiSha256: hash(richiesta.passiVisti),
      ricevuta: { path: receiptFile, sha256: sha(readFileSync(receiptFile)) },
      promptSha256: receipt.promptSha256, client, locationId, run, n: prompt.n, nome: prompt.nomeRichiesto, workflowId: id,
      exchangeSha256: hash(exchange), finalizzazioneSha256: hash(classified.finalization),
      cattura: { path: cattura.file, sha256: sha(readFileSync(cattura.file)) },
      candidatoSha256: sha(JSON.stringify(classified.expected)),
      candidatoFileSha256: cattura.candidatoFile ? sha(readFileSync(cattura.candidatoFile)) : null,
      protocolSha256: protocolSalvato ? sha(readFileSync(protocolFile)) : null,
      journalSha256: hash({ ...journal, giri: journal.giri.filter(g => !g.rivalutazione) }),
      precedenteSha256: hash(old),
    };
    precedenteProvato = provenienzaPrecedente(row, { dir, sources, old, exchange, richiesta, journal });
    let fresh;
    try { fresh = await readWorkflow(id); }
    catch (error) { letturaFallita = true; throw error; }
    richiedi(fresh?.status === 'draft', 'workflow non draft');
    richiedi(hash(proiezione(old)) === hash(proiezione(fresh)), 'drift dalla rilettura originale');
    const osservazione = osserva({ exchange, readback: fresh, richiesta });
    sources.frescaSha256 = hash(fresh);
    const operationId = hash(sources);
    const proofDir = join(dir, 'rivalutazioni', operationId);
    const proofFile = join(proofDir, 'prova.json');
    const existingProof = existsSync(proofFile) ? leggi(proofFile) : null;
    const proof = {
      schema: 1, confronto: sources.confronto, operationId, at: existingProof?.at ?? new Date().toISOString(), sources,
      prima: esitoDialogo({ ...journal, giri: journal.giri.filter(g => !g.rivalutazione) }),
      readbackFile: join(proofDir, 'readback.json'),
    };
    richiedi(!existingProof || hash(existingProof) === hash(proof), 'prova immutabile diversa');
    immutabile(proof.readbackFile, fresh);
    immutabile(proofFile, proof);
    const evidenza = { operationId, path: proofFile, sha256: hash(proof) };
    const next = rivalutaDialogo(journal, { osservazione, evidenza, at: proof.at });
    writeArtifactJson(journalFile, next);
    const journalShaDopo = sha(readFileSync(journalFile));
    const copertura = esitoStorico.evidenceCoverage;
    const evidenceCoverage = copertura?.schema === 1 && Array.isArray(copertura.levels) ? {
      ...copertura,
      levels: copertura.levels.map(level => level?.path === '.' && Array.isArray(level.files) ? {
        ...level,
        files: level.files.map(file => file?.name === 'dialogo.json' && file.sha256 === journalShaPrima
          ? { ...file, sha256: journalShaDopo } : file),
      } : level),
    } : copertura;
    const verdict = esitoDialogo(next);
    const ok = ['chiusa', 'chiusa-con-pendenze'].includes(verdict.stato);
    const result = registraGenerazione({
      ...row, evidenceCoverage, ok, esito: ok ? 'ok' : 'incompleto', causa: ok ? null : 'rilettura-difforme',
      finalization: classified.finalization, protocol,
      errore: ok ? null : verdict.perche, pendenze: verdict.pendenze, dialogo: verdict,
      confronto: { versione: VERSIONE_CONFRONTO, lezioni: verdict.lezioni, daScegliere: verdict.daScegliere },
      nomeDalBuilder: fresh.name, nomeRispettato: fresh.name === prompt.nomeRichiesto,
      steps: fresh.steps, status: fresh.status, stepTypes: fresh.stepTypes, triggers: fresh.triggers,
      triggerIds: fresh.triggerIds, source: 'rivalutazione-rilettura', rivalutazione: evidenza,
    }, 'protocol-reassessment-v1', evidenza);
    writeArtifactJson(join(dir, 'esito.json'), result);
    return result;
  } catch (error) {
    const motivo = String(error.message);
    return { ...conservaGenerazione(row), ok: false, esito: 'incompleto', causa: 'rivalutazione-rifiutata', errore: motivo,
      generationOutcome: letturaFallita && precedenteProvato ? precedenteProvato : {
        schema: 1, workflowId: row.id ?? null, outcome: 'unproved', source: 'protocol-reassessment-rejected',
        esito: 'incompleto', causa: 'rivalutazione-rifiutata', errore: motivo,
      },
      rivalutazione: { stato: 'rifiutata', motivo: String(error.message) } };
  }
}

export async function rivalutaReferto(referto, { root, artifactsDir, client, locationId, run, only, readWorkflow, destinatariDaVoce }) {
  richiedi(typeof destinatariDaVoce === 'function', 'destinatariDaVoce della rivalutazione obbligatorio');
  richiedi(typeof only === 'string' && /^[1-9]\d*(,[1-9]\d*)*$/.test(only), 'rivalutazione richiede --only con numeri separati da virgole');
  richiedi(referto.client === client && referto.locationId === locationId && referto.run === run
    && referto.generatore === 'ask-ai', 'referto con binding diverso');
  const receiptFile = join(artifactsDir, `askai-reserve.run-${run.slice(0, -1)}.json`);
  const receipt = leggi(receiptFile);
  richiedi(receipt.promptsPath === referto.promptsFile, 'prompt del referto diverso dalla ricevuta');
  const prompts = estraiPrompt(readFileSync(join(root, receipt.promptsPath), 'utf8'));
  const selected = new Set(only.split(',').map(Number));
  richiedi([...selected].every(n => prompts.some(prompt => prompt.n === n)
    && referto.workflows.some(row => row.n === n)), 'numero voce assente dal referto o dai prompt');
  const workflows = [];
  for (const row of referto.workflows) {
    if (!selected.has(row.n)) { workflows.push(row); continue; }
    const prompt = prompts.find(prompt => prompt.n === row.n);
    const base = join(artifactsDir, 'askai', run);
    const dir = directoryVoce(base, row.n);
    richiedi(dir, 'directory della voce assente');
    const destinatari = await destinatariDaVoce(prompt);
    workflows.push(await rivalutaVoce({ root, dir, client, locationId, run,
      receiptFile, prompt, row, readWorkflow, destinatari }));
  }
  return { ...referto, workflows, ...totaliReferto(workflows, { fermato: referto.fermato ?? null }),
    completatoDa: 'deliver-askai: rivalutazione della rilettura; sole letture CRM' };
}
