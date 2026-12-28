import { SENZA_RICHIESTA } from '../src/askai/sostanza.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  osserva, avanza, apriDialogo, limitiDialogo, registraPrompt, registraMossa, chiudiDialogo,
  esitoDialogo, chiusura, parseMossa, ripresaVoce, letturaDa, COSTO_GIRO_MS,
} from '../src/askai/dialogo.mjs';

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/askai-v3/${name}.json`, import.meta.url)));
const oss = (name, extra = {}) => { const f = fixture(name); return osserva({ richiesta: SENZA_RICHIESTA, exchange: f.exchange, readback: f.readback ?? null, ...extra }); };
const voce = { n: 3, nome: '[DLG1019] 02.1 Vinto - Cross Sell', richiedeTrigger: true };
const T0 = 1_000_000;
const nuovo = (limiti = {}) => registraPrompt(apriDialogo({ voce, limiti: { ...limitiDialogo({ laneDeadline: T0 + 3_600_000, generazioniMax: 6 }), ...limiti } }), { at: 'x' });

test('osserva: ogni fixture del dialogo da il kind atteso', () => {
  const card = oss('question-multi');
  assert.equal(card.kind, 'card');
  assert.deepEqual(card.domande[1].opzioni.map(o => o.mapping), ['whatsapp', 'sms', 'both']);
  assert.equal(card.domande[1].opzioni[1].testo, 'SMS');
  assert.equal(oss('truncated-written').kind, 'troncato');
  assert.equal(oss('truncated-written').lettura.azioni, 5);
  const pendente = osserva({ richiesta: SENZA_RICHIESTA, inspect: fixture('inspect-executing').exchange });
  assert.equal(pendente.kind, 'pendente');
  assert.match(pendente.runId, /^20e244cc/);
  assert.equal(oss('resume').kind, 'card');
  const parziale = oss('partial-unsupported-only');
  assert.equal(parziale.kind, 'parziale');
  assert.deepEqual(parziale.finalizzazione.pendenze.map(p => p.disposizione), ['unsupported']);
  assert.deepEqual(parziale.finalizzazione.triggerAttesi, ['opportunity_status_changed']);
  const setup = oss('question-multi-answered');
  assert.equal(setup.kind, 'parziale');
  assert.equal(setup.finalizzazione.pendenze.filter(p => p.disposizione === 'setup_required').length, 5);
  assert.equal(oss('text-question').kind, 'domanda-testuale');
  assert.equal(oss('simple-empty').kind, 'finito');
});

test('chiusura: verdetto solo dalla rilettura e dalla finalizzazione', () => {
  const p = oss('partial-unsupported-only');
  assert.equal(p.conforme, true, 'rilettura live completa: il server rinumera order per ramo');
  const con = chiusura({ lettura: p.lettura, finalizzazione: p.finalizzazione, conforme: true, voce });
  assert.equal(con.stato, 'chiusa-con-pendenze');
  assert.equal(chiusura({ lettura: p.lettura, finalizzazione: p.finalizzazione, conforme: false, voce }).stato, 'incompleta', 'pendenze ammesse ma rilettura diversa dal candidato');
  assert.equal(con.pendenze[0].motivo.startsWith('Il tag "dlg1019 accademia acquistata"'), true);
  assert.equal(chiusura({ lettura: { ...p.lettura, azioni: 0 }, finalizzazione: p.finalizzazione, voce }).stato, 'vuota');
  assert.equal(chiusura({ lettura: { ...p.lettura, trigger: [] }, finalizzazione: p.finalizzazione, voce }).stato, 'incompleta');
  assert.equal(chiusura({ lettura: { ...p.lettura, id: 'altro' }, finalizzazione: p.finalizzazione, voce }).stato, 'incompleta');
  const setup = oss('question-multi-answered');
  assert.equal(chiusura({ lettura: setup.lettura, finalizzazione: setup.finalizzazione, conforme: setup.conforme, voce }).stato, 'chiusa-con-pendenze');
  const errore = { ...p.finalizzazione, pendenze: [{ id: 'r', testo: '', disposizione: 'failed_after_retries', motivo: 'x' }] };
  assert.equal(chiusura({ lettura: p.lettura, finalizzazione: errore, voce }).stato, 'incompleta');
  const completa = { ...p.finalizzazione, outcome: 'complete', pendenze: [] };
  assert.equal(chiusura({ lettura: p.lettura, finalizzazione: completa, conforme: true, voce }).stato, 'chiusa');
  assert.equal(chiusura({ lettura: p.lettura, finalizzazione: completa, conforme: false, voce }).stato, 'incompleta');
});

test('avanza: le mosse meccaniche non passano dal rispondente', () => {
  let d = nuovo();
  const card = avanza(d, oss('question-multi'), { now: T0 });
  assert.equal(card.kind, 'chiedi');
  assert.deepEqual(card.domanda.lecite, ['scegli', 'chiudi']);
  d = registraMossa(card.dialogo, { kind: 'scrivi', testo: 'x' }, { at: 'x' });
  const troncato = avanza(d, oss('truncated-written'), { now: T0 });
  assert.deepEqual(troncato.mossa, { kind: 'riapri' });
  d = registraMossa(troncato.dialogo, troncato.mossa, { at: 'x' });
  const pendente = avanza(d, osserva({ richiesta: SENZA_RICHIESTA, inspect: fixture('inspect-executing').exchange, readback: fixture('truncated-written').readback }), { now: T0 });
  assert.equal(pendente.kind, 'meccanica');
  assert.equal(pendente.mossa.kind, 'riprendi');
  d = registraMossa(pendente.dialogo, pendente.mossa, { at: 'x' });
  const ancora = avanza(d, osserva({ richiesta: SENZA_RICHIESTA, inspect: fixture('inspect-executing').exchange, readback: fixture('truncated-written').readback }), { now: T0 });
  assert.equal(ancora.kind, 'fine');
  assert.equal(ancora.esito.motivo, 'senza-progresso');
});

test('avanza: troncato senza workflow posseduto resta incerta', () => {
  const passo = avanza(nuovo(), { kind: 'troncato', lettura: null }, { now: T0 });
  assert.equal(passo.kind, 'fine');
  assert.equal(passo.esito.motivo, 'incerta');
});

test('avanza: limiti di giri, generazioni e tempo prima di chiedere', () => {
  const card = oss('question-multi');
  const tempo = avanza(nuovo({ scadenzaMs: T0 + COSTO_GIRO_MS - 1 }), card, { now: T0 });
  assert.equal(tempo.esito.motivo, 'tempo');
  assert.equal(avanza(nuovo({ generazioniMax: 1 }), card, { now: T0 }).esito.motivo, 'budget-voce');
  let d = nuovo({ giriMax: 1 });
  const primo = avanza(d, card, { now: T0 });
  d = registraMossa(primo.dialogo, { kind: 'scegli', clarificationId: card.clarificationId, risposte: [] }, { at: 'x' });
  assert.equal(avanza(d, card, { now: T0 }).esito.motivo, 'giri-esauriti');
});

test('avanza: due risposte di fila senza cambiamenti sul server fermano il dialogo', () => {
  const r = { kind: 'risposta', testo: 'ok', lettura: letturaDa(fixture('truncated-written').readback) };
  let d = nuovo();
  let passo = avanza(d, r, { now: T0 });
  d = registraMossa(passo.dialogo, { kind: 'scrivi', testo: 'a' }, { at: 'x' });
  passo = avanza(d, r, { now: T0 });
  assert.equal(passo.kind, 'chiedi');
  d = registraMossa(passo.dialogo, { kind: 'scrivi', testo: 'b' }, { at: 'x' });
  passo = avanza(d, r, { now: T0 });
  assert.equal(passo.kind, 'fine');
  assert.equal(passo.esito.motivo, 'senza-progresso');
});

test('avanza: dopo un parziale, anche un builder inattivo porta al rispondente le pendenze ancora aperte', () => {
  let d = nuovo();
  const parziale = avanza(d, oss('question-multi-answered'), { now: T0 });
  d = registraMossa(parziale.dialogo, { kind: 'scrivi', testo: 'x' }, { at: 'x' });
  const inattivo = avanza(d, { kind: 'inattivo', lettura: letturaDa(fixture('question-multi-answered').readback) }, { now: T0 });
  assert.equal(inattivo.domanda.pendenzeAperte.length, 6);
  assert.equal(inattivo.domanda.pendenzeAperte[0].disposizione, 'setup_required');
});

test('avanza: parziale con soli unsupported chiude senza un altro giro', () => {
  const passo = avanza(nuovo(), oss('partial-unsupported-only'), { now: T0 });
  assert.equal(passo.kind, 'fine');
  assert.equal(passo.esito.stato, 'chiusa-con-pendenze');
  assert.equal(passo.esito.motivo, 'solo-unsupported');
});

test('avanza: parziale con setup_required chiede scrivi o chiudi; chiudi da il verdetto della rilettura', () => {
  const passo = avanza(nuovo(), oss('question-multi-answered'), { now: T0 });
  assert.deepEqual(passo.domanda.lecite, ['scrivi', 'chiudi']);
  const fine = chiudiDialogo(passo.dialogo, { kind: 'chiudi', perche: 'restano scelte sul canvas' }, { now: T0 });
  assert.equal(fine.esito.stato, 'chiusa-con-pendenze');
  assert.equal(fine.esito.pendenze.length, 11);
  assert.deepEqual(fine.esito.pendenze.slice(6), [
    { id: null, testo: 'azione add_contact_tag tags', disposizione: 'setup_required', motivo: 'da scegliere in review' },
    { id: null, testo: 'azione internal_notification notification.selectedUser/notification.assignedOwners',
      disposizione: 'setup_required', motivo: 'il passo internal_notification non ha destinatario' },
    { id: null, testo: 'trigger opportunity_status_changed conditions{opportunity.monetaryValue}.value', disposizione: 'setup_required', motivo: 'da scegliere in review' },
    { id: null, testo: 'trigger opportunity_status_changed conditions{opportunity.pipelineId}.value', disposizione: 'setup_required', motivo: 'da scegliere in review' },
    { id: null, testo: 'trigger opportunity_status_changed conditions{contact.tags}.value', disposizione: 'setup_required', motivo: 'da scegliere in review' },
  ]);
  const vuoto = avanza(nuovo(), { kind: 'parziale', finalizzazione: null, conforme: false, lettura: null }, { now: T0 });
  assert.equal(chiudiDialogo(vuoto.dialogo, { kind: 'chiudi', perche: '' }, { now: T0 }).esito.stato, 'vuota');
});

test('canvas salvato a meta: pendenze ammesse ma rilettura con 2 passi su 5 non chiude', () => {
  const f = fixture('question-multi-answered');
  const meta = structuredClone(f.readback);
  meta.templates = meta.templates.slice(0, 2);
  const passo = avanza(nuovo(), osserva({ richiesta: SENZA_RICHIESTA, exchange: f.exchange, readback: meta }), { now: T0 });
  const fine = chiudiDialogo(passo.dialogo, { kind: 'chiudi', perche: 'restano scelte sul canvas' }, { now: T0 });
  assert.equal(fine.esito.stato, 'incompleta');
  assert.equal(fine.esito.perche, 'numero-azioni workflow.templates.length');
});

test('riproduzione del probe: card, Continue dopo il troncato, card, parziale chiuso', () => {
  let d = nuovo();
  const passi = [];
  const step = (o, mossa = null) => {
    const p = avanza(d, o, { now: T0 });
    passi.push(p.kind === 'chiedi' ? `chiedi:${p.domanda.lecite[0]}` : p.kind === 'meccanica' ? p.mossa.kind : `fine:${p.esito.motivo}`);
    d = p.dialogo;
    if (p.kind === 'fine') return p;
    d = registraMossa(d, mossa ?? p.mossa, { at: 'x' });
    return p;
  };
  const card = oss('question-multi');
  const scelta = parseMossa({ kind: 'scegli', risposte: [{ domandaId: card.domande[0].id, opzione: 'pipeline_cross_sell' }, { domandaId: card.domande[1].id, opzione: 'SMS' }] }, { lecite: ['scegli', 'chiudi'], osservazione: card });
  step(card, scelta.mossa);
  step(oss('question-multi-answered'), { kind: 'scrivi', testo: 'Usa la pipeline Cross Sell.' });
  step(oss('truncated-written'));
  step(osserva({ richiesta: SENZA_RICHIESTA, inspect: fixture('inspect-executing').exchange, readback: fixture('truncated-written').readback }));
  const resume = oss('resume');
  step(resume, { kind: 'scegli', clarificationId: resume.clarificationId, risposte: [{ domandaId: resume.domande[0].id, opzione: resume.domande[0].opzioni[0].testo }] });
  const ultimo = step(oss('partial-unsupported-only'));
  assert.deepEqual(passi, ['chiedi:scegli', 'chiedi:scrivi', 'riapri', 'riprendi', 'chiedi:scegli', 'fine:solo-unsupported']);
  assert.equal(ultimo.esito.stato, 'chiusa-con-pendenze');
  assert.equal(ultimo.esito.lettura.azioni, 8);
  assert.equal(ultimo.esito.generazioni, 5);
  assert.equal(ultimo.esito.domandeViste, 2);
});

test('parseMossa: rifiuta cio che la UI non puo eseguire o che non e lecito', () => {
  const card = oss('question-multi');
  const q = { lecite: ['scegli', 'chiudi'], osservazione: card };
  const [a, b] = card.domande;
  assert.equal(parseMossa('{nope', q).ok, false);
  assert.match(parseMossa({ kind: 'scrivi', testo: 'x' }, q).motivo, /non lecita/);
  assert.match(parseMossa({ kind: 'scegli', risposte: [{ domandaId: a.id, opzione: 'Pipeline Cross Sel' }, { domandaId: b.id, opzione: 'SMS' }] }, q).motivo, /non fra quelle/);
  assert.match(parseMossa({ kind: 'scegli', risposte: [{ domandaId: a.id, opzione: 'Pipeline Cross Sell' }] }, q).motivo, /a meta'/);
  assert.match(parseMossa({ kind: 'scegli', risposte: [{ domandaId: 'inventata', opzione: 'SMS' }] }, q).motivo, /non nella card/);
  const ok = parseMossa({ kind: 'scegli', risposte: [{ domandaId: b.id, opzione: 'sms' }, { domandaId: a.id, opzione: 'Pipeline Cross Sell' }] }, q);
  assert.deepEqual(ok.mossa.risposte.map(r => r.opzione), ['Pipeline Cross Sell', 'SMS']);
  const t = { lecite: ['scrivi', 'chiudi'], osservazione: { kind: 'risposta' } };
  assert.match(parseMossa({ kind: 'scrivi', testo: 'x'.repeat(601) }, t).motivo, /massimo 600/);
  assert.match(parseMossa({ kind: 'scrivi', testo: 'Poi pubblica il workflow.' }, t).motivo, /pubblicazione/);
  assert.equal(parseMossa({ kind: 'scrivi', testo: 'Usa SMS. Resta in draft, non pubblicare.' }, t).ok, true);
  assert.equal(parseMossa({ kind: 'scrivi', testo: 'Lascia le campagne alla revisione manuale; non modificare altri workflow.' }, t).ok, true);
  assert.match(parseMossa({ kind: 'scrivi', testo: 'Copia i passi anche negli altri workflow del corso.' }, t).motivo, /altri workflow/);
  for (const testo of ['Non esitare a pubblicare il workflow.', 'no problem, publish it', 'Then activate it.', 'Let it go live after review.',
    'Turn it on when done.', 'Attivalo subito.', 'Usa SMS, non non pubblicare.', 'Non pubblicarlo adesso, pubblica domani.', 'Make it active.']) {
    assert.equal(parseMossa({ kind: 'scrivi', testo }, t).ok, false, testo);
  }
  assert.equal(parseMossa({ kind: 'scrivi', testo: 'Solo draft: non pubblicare e non modificare altri workflow.' }, t).ok, true);
  assert.equal(parseMossa({ kind: 'scrivi', testo: "Crea un'attivita' per la segreteria." }, t).ok, true);
  assert.equal(parseMossa({ kind: 'riprendi', runId: 'x' }, t).ok, false);
  assert.equal(parseMossa({ kind: 'chiudi', perche: 'basta' }, t).mossa.kind, 'chiudi');
});

test('ripresaVoce: chiusa non si tocca, aperta continua lo stesso workflow, senza workflow riparte', () => {
  const p = avanza(nuovo(), oss('partial-unsupported-only'), { now: T0 });
  const lettura = p.esito.lettura;
  assert.equal(ripresaVoce(p.dialogo, lettura), 'chiusa');
  const aperta = avanza(nuovo(), oss('question-multi-answered'), { now: T0 }).dialogo;
  assert.equal(ripresaVoce(aperta, letturaDa(fixture('question-multi-answered').readback)), 'continua-dialogo');
  assert.equal(ripresaVoce(aperta, null), 'eliminata');
  assert.equal(ripresaVoce(null, lettura), 'nuovo-tentativo');
  const ritoccata = { ...letturaDa(fixture('question-multi-answered').readback), impronta: 'ritoccata dal revisore' };
  assert.equal(ripresaVoce(aperta, ritoccata), 'modificata', 'draft toccato dopo la nostra ultima rilettura: non si riapre');
  assert.equal(ripresaVoce(p.dialogo, { ...lettura, impronta: 'ritoccata dal revisore' }), 'modificata');
  const ripreso = apriDialogo({ voce, precedente: aperta, limiti: aperta.limiti });
  assert.equal(ripreso.inizioPassaggio, aperta.giri.length);
  assert.equal(ripreso.workflowId, aperta.workflowId);
  assert.equal(esitoDialogo(ripreso).generazioni, 1);
});

test('B4: un dialogo aperto non continua un workflow rinominato o spostato a mano dopo la nostra rilettura', () => {
  const aperta = avanza(nuovo(), oss('question-multi-answered'), { now: T0 }).dialogo;
  const lettura = { ...letturaDa(fixture('question-multi-answered').readback), nome: voce.nome, parentId: 'cartella-voce' };
  const atteso = { nomeDalBuilder: 'Cross Sell (builder)', parentId: 'cartella-voce', cartella: true };
  assert.equal(ripresaVoce(aperta, lettura, atteso), 'continua-dialogo');
  assert.equal(ripresaVoce(aperta, { ...lettura, nome: 'Cross Sell (builder)' }, atteso), 'continua-dialogo', 'il nome del builder non e una modifica');
  assert.equal(ripresaVoce(aperta, { ...lettura, nome: 'Cross Sell, rifatto da Camilla' }, atteso), 'modificata');
  assert.equal(ripresaVoce(aperta, { ...lettura, parentId: 'cartella-del-revisore' }, atteso), 'modificata');
  assert.equal(ripresaVoce(aperta, { ...lettura, parentId: null }, atteso), 'modificata', 'tolto dalla cartella');
  assert.equal(ripresaVoce(aperta, { ...lettura, parentId: 'altra' }, { ...atteso, cartella: false }), 'continua-dialogo', 'una voce senza cartella nel layout non si giudica per cartella');
  assert.equal('nome' in letturaDa({ id: 'x', name: 'N', parentId: 'p' }) && letturaDa({ id: 'x', name: 'N', parentId: 'p' }).parentId, 'p');
  assert.equal(letturaDa({ id: 'x', name: 'N' }).impronta, letturaDa({ id: 'x', name: 'Altro', parentId: 'p' }).impronta, 'nome e cartella fuori dall impronta dei giornali gia scritti');
});

test('ripresa con card aperta: l inspect waiting_for_clarification torna la card del giornale, mai inattivo', () => {
  const card = oss('card-dopo-errore-strumento');
  assert.equal(card.kind, 'card');
  const giornale = { ...avanza(nuovo(), card, { now: T0 }).dialogo, workflowId: 'wf' };
  const d = apriDialogo({ voce, precedente: giornale, limiti: giornale.limiti });
  const inspect = fixture('inspect-card-in-attesa').exchange;
  const ripresa = osserva({ richiesta: SENZA_RICHIESTA, inspect, dialogo: d, readback: { id: 'wf', status: 'draft' } });
  assert.equal(ripresa.kind, 'card');
  assert.equal(ripresa.clarificationId, card.clarificationId);
  assert.deepEqual(ripresa.domande, card.domande);
  const passo = avanza(d, ripresa, { now: T0 });
  assert.equal(passo.kind, 'chiedi');
  assert.deepEqual(passo.domanda.lecite, ['scegli', 'chiudi'], 'con una card aperta non si scrive');
  const ignota = osserva({ richiesta: SENZA_RICHIESTA, inspect, dialogo: apriDialogo({ voce, limiti: giornale.limiti }) });
  assert.equal(ignota.kind, 'card-non-supportata', 'card aperta che il giornale non conosce: si ferma senza scrivere');
  assert.equal(ignota.clarificationId, card.clarificationId);
});

/** Una generazione completa e conforme, dalla cattura parziale senza i suoi residui. */
const readFinito = () => { const p = oss('partial-unsupported-only'); return { ...p, kind: 'finito', finalizzazione: { ...p.finalizzazione, outcome: 'complete', pendenze: [] } }; };

test('esito: gli errori di pubblicazione dell\'ultima generazione restano pendenze da configurare', () => {
  const errore = { stepId: 's9', stepName: 'Scrivi in chat', stepType: 'messenger', message: 'Required facebook integration is not connected for this location.', blocca: 'pubblicazione' };
  const completo = readFinito();
  const chiuso = o => esitoDialogo(avanza(nuovo(), o, { now: T0 }).dialogo);
  assert.equal(chiuso(completo).stato, 'chiusa');
  const con = chiuso({ ...completo, erroriSalvataggio: [errore] });
  assert.equal(con.stato, 'chiusa-con-pendenze');
  assert.deepEqual(con.pendenze, [{ id: null, testo: 'passo messenger "Scrivi in chat"', disposizione: 'setup_required', motivo: errore.message }]);
});

test('esito: un errore corretto da una generazione successiva non torna, uno ancora aperto sopravvive alla riapertura', () => {
  const errore = { stepId: 's9', stepName: 'Scrivi in chat', stepType: 'messenger', message: 'non collegata', blocca: 'pubblicazione' };
  const completo = readFinito();
  const giro = (osservazione, mossa = null) => ({ osservazione, mossa });
  const d = (...giri) => ({ ...nuovo(), workflowId: completo.lettura.id, fine: { motivo: 'finito', at: 'x' }, giri });
  const rotto = { ...completo, erroriSalvataggio: [errore] };
  assert.equal(esitoDialogo(d(giro(rotto), giro(completo))).stato, 'chiusa');
  assert.equal(esitoDialogo(d(giro(completo), giro(rotto), giro({ ...completo, kind: 'inattivo' }))).stato, 'chiusa-con-pendenze');
  for (const kind of ['risposta', 'domanda-testuale'])
    assert.equal(esitoDialogo(d(giro(rotto), giro({ kind, testo: 'Fatto.', lettura: completo.lettura, verifica: completo.verifica }))).stato, 'chiusa-con-pendenze', kind);
  assert.equal(esitoDialogo(d(giro(rotto), { ...giro(completo), rivalutazione: { operationId: 'o' } })).stato, 'chiusa-con-pendenze');
});
