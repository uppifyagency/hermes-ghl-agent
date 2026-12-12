import test from 'node:test';
import assert from 'node:assert/strict';
import { corpoSlack } from '../src/turno/messaggio-slack.mjs';
import { ATTESE } from '../src/turno/attese.mjs';
import { semanticExecutionPlan, SEMANTIC_REVIEW_VERSION } from '../../engine/src/run/semantic-review.mjs';
import { sourceResiduals } from '../../engine/src/run/source-residuals.mjs';
import { gruppo, voci } from './helpers/slack-voci.mjs';

const LINK = 'https://drive.google.com/file/d/REVIEW/view';
const parziale = (handoff, extra = {}) => corpoSlack({ cliente: "Danilo Degasperi's Account", humanHandoff: handoff, ...extra }, { esito: 'parziale', stato: '## Stato: CONSEGNATO PARZIALE', attesi: handoff.expected, link: LINK });
const ultimaRiga = testo => testo.split('\n').at(-1);

const semantico = (id, workflows, extra = {}) => ({ id, name: `Testo tecnico di ${id}: dettagli`, text: `Testo tecnico di ${id}: dettagli`, disposition: 'semantic-blocked', cause: 'requisito-bloccato',
  workflows, finalNames: workflows.map(w => `[AI1] ${w}`), attesa: 'semantic_blocked', ...extra });
const engineering = (id, text) => ({ id, name: text, text, disposition: 'engineering-gap', attesa: 'source_engineering_gap' });
const saltato = (name, attesa) => ({ name: `[AI1] ${name}`, attesa });

// La forma del caso harbor-cafe del 04/11: quattro workflow bloccati da tre requisiti, un
// bloccato senza workflow, e requisiti engineering con lo stesso id dei bloccati.
const danilo = inBreve => ({ saved: 19, expected: 23, residui: [
  saltato('Messaggi fuori orario - WhatsApp', 'semantic_blocked'), saltato('Messaggi fuori orario - email', 'semantic_blocked'),
  saltato('01.2 Creazione della richiesta', 'semantic_blocked'), saltato('Promemoria scadenze', 'semantic_blocked'),
  semantico('fuori-orario', ['Messaggi fuori orario - WhatsApp', 'Messaggi fuori orario - email'], inBreve ? { inBreve: 'risponderebbe più volte alla stessa persona.' } : {}),
  { ...semantico('ingresso-richiesta', ['Creazione della richiesta'], inBreve ? { inBreve: 'per ora si avvia solo a mano.' } : {}), finalNames: ['[AI1] 01.2 Creazione della richiesta'] },
  semantico('chiusa-interruzione', [], inBreve ? { inBreve: 'i promemoria continuerebbero dopo la chiusura.' } : {}),
  semantico('promemoria-scadenze', ['Promemoria scadenze'], inBreve ? { inBreve: 'manda gli avvisi anche a pratica chiusa.' } : {}),
  engineering('fuori-orario', 'Fuori orario risposta sul canale di arrivo, una volta per periodo'),
  engineering('smistamento', 'Smistamento email/WhatsApp per Categoria: principale customer_reply'),
  engineering('dedup', 'Attestazione dedup e mapping'),
] });

test('consegna parziale con inBreve: risultato in cima, primo passo col link, gruppi con voci, conteggi in fondo', () => {
  assert.equal(parziale(danilo(true)), [
    'Danilo Degasperi: 19 automazioni su 23 sono scritte nel CRM, ancora spente.',
    '',
    'Inizia da qui (2 minuti): apri la review e leggi "[AI1] Messaggi fuori orario - WhatsApp".',
    LINK,
    '',
    'Mancano queste 4:',
    '1. [AI1] Messaggi fuori orario - WhatsApp: risponderebbe più volte alla stessa persona.',
    '2. [AI1] Messaggi fuori orario - email: risponderebbe più volte alla stessa persona.',
    '3. [AI1] 01.2 Creazione della richiesta: per ora si avvia solo a mano.',
    '4. [AI1] Promemoria scadenze: manda gli avvisi anche a pratica chiusa.',
    '',
    'Richiesta del documento non fatta:',
    '5. i promemoria continuerebbero dopo la chiusura.',
    '',
    'Nella review trovi anche 2 pezzi da fare a mano.',
  ].join('\n'));
});

test('consegna parziale senza inBreve: la frase di riserva una volta nel titolo, i requisiti si contano in una riga sola', () => {
  const testo = parziale(danilo(false));
  assert.deepEqual(gruppo(testo, 'Mancano queste 4, fermate al controllo sul documento:'), ['Messaggi fuori orario - WhatsApp', 'Messaggi fuori orario - email', '01.2 Creazione della richiesta', 'Promemoria scadenze']
    .map(nome => `[AI1] ${nome}`));
  assert.doesNotMatch(testo, /\d\. .*fermata al controllo/, 'la riserva non si ripete su ogni voce');
  assert.equal(gruppo(testo, 'Richiest'), null, 'un gruppo senza voci non si mostra');
  assert.equal(ultimaRiga(testo), 'Nella review trovi anche 1 richiesta del documento non fatta e 2 pezzi da fare a mano.');
  assert.doesNotMatch(testo, /Testo tecnico|Fonte:|righe|Smistamento|Attestazione|pronte|Le altre/);
});

test('una voce senza inBreve accanto a una con la sua frase: la riserva resta sulla voce', () => {
  const testo = parziale({ saved: 1, expected: 3, residui: [saltato('Ferma', 'semantic_blocked'), saltato('Toccata', 'drift')] });
  assert.deepEqual(gruppo(testo, 'Mancano queste 2:').sort(), [`[AI1] Ferma: ${ATTESE.semantic_blocked.slack.it}`, `[AI1] Toccata: ${ATTESE.drift.slack.it}`]);
});

test('piu requisiti sullo stesso workflow: le loro frasi in fila dopo il nome', () => {
  const testo = parziale({ saved: 1, expected: 2, residui: [saltato('Unico', 'semantic_blocked'),
    semantico('a', ['Unico'], { inBreve: 'scrive due volte.' }), semantico('b', ['Unico'], { inBreve: 'non si ferma mai.' })] });
  assert.deepEqual(gruppo(testo, 'Manca questa:'), ['[AI1] Unico: scrive due volte. non si ferma mai.']);
});

test('solo requisiti senza inBreve: nessun gruppo, il primo passo porta alla sezione della review che li elenca', () => {
  const testo = parziale({ saved: 13, expected: 13, residui: [engineering('ponte', 'Ponte da costruire')] });
  assert.equal(testo, ['Danilo Degasperi: 13 automazioni su 13 sono scritte nel CRM, ancora spente.', '',
    'Inizia da qui (2 minuti): apri la review e leggi "Requisiti sorgente non implementati".', LINK, '',
    'Nella review trovi 1 pezzo da fare a mano.'].join('\n'));
});

test('un requisito omesso va fra le richieste non fatte, mai fra i pezzi a mano', () => {
  const testo = parziale({ saved: 13, expected: 13, residui: [semantico('missing', [], { cause: 'omesso', inBreve: 'nessuno avviserebbe il cliente del rinnovo.' })] });
  assert.deepEqual(gruppo(testo, 'Richiesta del documento non fatta:'), ['nessuno avviserebbe il cliente del rinnovo.']);
  assert.doesNotMatch(testo, /a mano|Nella review trovi/);
});

// Un requisito approvato con un pezzo a mano nomina anche un workflow che chiama un bloccato: il
// residuo 'chiama-bloccato' porta l'id del requisito approvato, e il pezzo a mano spariva.
function chiamanteDiUnBloccato(cambia = () => {}) {
  const digest = 'a'.repeat(64), sourceSha256 = 'b'.repeat(64);
  const workflows = [{ name: 'Indipendente', trigger: { kind: 'manual' }, steps: [{ type: 'add_contact_tag', tags: ['ok'] }] },
    { name: 'Partner', trigger: { kind: 'manual' }, steps: [{ type: 'add_contact_tag', tags: ['blocked'] }] },
    { name: 'Chiamante', trigger: { kind: 'manual' }, steps: [{ type: 'add_to_workflow', workflow: 'Partner' }] }];
  const spec = { client: 'Fixture', run: 'A', source_sha256: sourceSha256, setup: { tags: ['ok', 'blocked'] }, workflows, askai_reserve: [],
    authoring_progress: { items: [{ id: 'send', kind: 'requirement', disposition: 'engineering-gap', text: 'Invia la conferma: il ponte col gestionale va fatto a mano', refs: ['/workflows/0', '/workflows/2'] },
      { id: 'partner', kind: 'requirement', text: 'Contatta il partner', refs: ['/workflows/1'] }] } };
  const review = { version: SEMANTIC_REVIEW_VERSION, specSha256: digest, sourceSha256, binding: { client: 'fixture', run: 'A', locationId: 'location' }, globalIssues: [],
    requirements: [{ id: 'send', sourceLines: [1, 1], decision: 'approved', reason: 'ok' },
      { id: 'partner', sourceLines: [2, 2], decision: 'blocked', reason: 'Manca sequenza', inBreve: 'il partner non verrebbe mai chiamato.' }] };
  cambia(spec);
  const piano = semanticExecutionPlan({ spec, review, digest, sourceSha256, client: 'fixture', run: 'A', locationId: 'location' });
  const finale = nome => `[A] ${nome}`;
  const residui = [...piano.blocked.map(b => ({ name: finale(b.name), attesa: 'semantic_blocked' })),
    ...sourceResiduals(spec, { phases: { plan: { semanticExecution: { residuals: piano.residuals } } } }).map(r => ({ ...r, name: r.text,
      ...(r.disposition === 'semantic-blocked' ? { attesa: 'semantic_blocked', finalNames: (r.workflows ?? []).map(finale) } : { attesa: 'source_engineering_gap' }) }))];
  return { saved: 1, expected: workflows.length, residui };
}

test('un pezzo a mano resta anche quando il suo requisito nomina un workflow che chiama un bloccato', () => {
  const handoff = chiamanteDiUnBloccato();
  assert.deepEqual(handoff.residui.filter(r => r.disposition).map(r => `${r.disposition}:${r.id}${r.cause ? '/' + r.cause : ''}`).sort(),
    ['engineering-gap:send', 'semantic-blocked:partner/requisito-bloccato', 'semantic-blocked:send/chiama-bloccato'], 'la forma riprodotta');
  const testo = parziale(handoff);
  assert.deepEqual(gruppo(testo, 'Mancano queste 2:').sort(), ["[A] Chiamante: aspetta un'altra automazione che manca.", '[A] Partner: il partner non verrebbe mai chiamato.']);
  assert.equal(ultimaRiga(testo), 'Nella review trovi anche 1 pezzo da fare a mano.');
});

test('un requisito approvato che condivide il workflow con un bloccato non aggiunge righe: la voce tiene la frase del bloccato', () => {
  const handoff = chiamanteDiUnBloccato(spec => spec.authoring_progress.items[0].refs.push('/workflows/1'));
  assert.deepEqual(handoff.residui.filter(r => r.disposition).map(r => `${r.disposition}:${r.id}${r.cause ? '/' + r.cause : ''}`).sort(),
    ['engineering-gap:send', 'semantic-blocked:partner/requisito-bloccato', 'semantic-blocked:send/chiama-bloccato', 'semantic-blocked:send/workflow-condiviso'], 'la forma riprodotta');
  const testo = parziale(handoff);
  assert.deepEqual(gruppo(testo, 'Mancano queste 2:').sort(), ["[A] Chiamante: aspetta un'altra automazione che manca.", '[A] Partner: il partner non verrebbe mai chiamato.']);
  assert.equal(ultimaRiga(testo), 'Nella review trovi anche 1 pezzo da fare a mano.');
  assert.doesNotMatch(testo, /undefined|null/);
});

test('consegna pulita: tutte pronte, primo passo apri la review, e la parziale che sostituisce', () => {
  const t = { cliente: 'Palestra Sole', humanHandoff: { status: 'superseded', saved: 11, expected: 12, supersededBy: { previous: { drive03: { at: '2026-10-03T10:00:00Z' } } } } };
  assert.equal(corpoSlack(t, { esito: 'pulita', stato: '## Stato: 12/12 conformi al piano e validi per GHL', attesi: 12, link: LINK }), [
    'Palestra Sole: tutte le 12 automazioni sono pronte, ancora spente.',
    'Sostituisce la consegna parziale del 03/10/2026 (11 su 12 scritte nel CRM). Quella review resta nella cartella.',
    '',
    'Inizia da qui (2 minuti): apri la review.',
    LINK,
  ].join('\n'));
});

test('consegna da controllare: lo stato letto resta, senza fingere che sia pronta e senza dire cosa sostituisce', () => {
  const t = { cliente: 'Nicodemo', handoffRiaperti: [{ drive03: { at: '2026-10-03T10:00:00Z' }, handoff: { saved: 1, expected: 2 } }] };
  const testo = corpoSlack(t, { esito: 'da-controllare', stato: '## Stato: 29/30 conformi, 1 da sistemare', attesi: 30, link: LINK });
  assert.equal(testo.split('\n').slice(0, 2).join('\n'), 'Nicodemo: la consegna è da controllare.\nStato: 29/30 conformi, 1 da sistemare');
  assert.doesNotMatch(testo, /pronte|Sostituisce/);
});

test('al massimo cinque voci per gruppo, il resto contato nella riga finale', () => {
  const nomi = ['Uno', 'Due', 'Tre', 'Quattro', 'Cinque', 'Sei', 'Sette'];
  const testo = parziale({ saved: 3, expected: 10, residui: nomi.map(n => saltato(n, 'drift')) });
  const elencate = gruppo(testo, 'Mancano queste 5:');
  assert.equal(elencate.length, 5);
  assert.equal(elencate[0], `[AI1] Uno: ${ATTESE.drift.slack.it}`);
  assert.equal(ultimaRiga(testo), 'Nella review trovi anche 2 altre automazioni che mancano.');
  assert.doesNotMatch(testo, /Sei|Sette/);
});

test('una voce Ask AI col draft sul CRM va fra le scritte da completare, le altre fra le mancanti', () => {
  const testo = parziale({ saved: 37, expected: 40, scritte: 38, residui: [saltato('In trattativa', 'ownership_unproved'),
    { ...saltato('R01 Recensioni', 'askai_da_completare'), draft: true }, saltato('R02 Privacy', 'askai_da_completare')] });
  assert.match(testo, /^Danilo Degasperi: 38 automazioni su 40 sono scritte nel CRM, ancora spente, e 1 di queste è da completare a mano\.\n\n/);
  assert.deepEqual(gruppo(testo, 'Mancano queste 2:'), [`[AI1] In trattativa: ${ATTESE.ownership_unproved.slack.it}`, `[AI1] R02 Privacy: ${ATTESE.askai_da_completare.slack.it}`]);
  assert.deepEqual(gruppo(testo, 'Da completare a mano, la bozza è già nel CRM:'), [`[AI1] R01 Recensioni: ${ATTESE.askai_da_completare.slack.it}`]);
  assert.deepEqual(voci(testo).length, 3);
});

test('un handoff di prima di inConsegna con voci askai_non_chiusa non promette avvisi: nessuna ripresa le tocca dopo la consegna', () => {
  const testo = parziale({ saved: 37, expected: 40, residui: [saltato('In trattativa', 'ownership_unproved'), saltato('R01 Recensioni', 'askai_non_chiusa'), saltato('R02 Privacy', 'askai_non_chiusa')] });
  assert.match(testo, /^Danilo Degasperi: 37 automazioni su 40 sono scritte nel CRM, ancora spente\.\n\n/);
  assert.deepEqual(gruppo(testo, 'Mancano queste 3:'), [`[AI1] In trattativa: ${ATTESE.ownership_unproved.slack.it}`,
    `[AI1] R01 Recensioni: ${ATTESE.askai_da_completare.slack.it}`, `[AI1] R02 Privacy: ${ATTESE.askai_da_completare.slack.it}`]);
  assert.doesNotMatch(testo, /in lavorazione|vi avvisiamo/i);
});

test('il testo non porta mai trattino lungo ne caratteri che Slack riscrive', () => {
  const testo = parziale({ saved: 1, expected: 2, residui: [saltato('Q&A \u2014 <urgente>', 'drift')] });
  assert.doesNotMatch(testo, /[\u2014&<>]/);
  assert.match(testo, /leggi "\[AI1\] Q e A, urgente"\./);
});

test('un residuo con un attesa senza frase Slack ferma il messaggio invece di inventarla', () => {
  assert.throws(() => parziale({ saved: 1, expected: 2, residui: [saltato('X', 'corrective_cooldown')] }), /senza frase Slack in ATTESE/);
});

test('ogni attesa che salta un workflow dice a Slack perche, da se o col codice con cui entra nella consegna', () => {
  const salta = Object.entries(ATTESE).filter(([, a]) => a.uscita === 'salta_workflow');
  assert.ok(salta.length >= 8);
  for (const [codice, a] of salta) assert.deepEqual(Object.keys(ATTESE[a.inConsegna ?? codice].slack ?? {}).sort(), ['en', 'it'], `${codice}: frase Slack`);
  assert.deepEqual(Object.keys(ATTESE).filter(codice => ATTESE[codice].inConsegna), ['askai_non_chiusa']);
});
