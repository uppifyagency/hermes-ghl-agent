// Il verdetto "voce fatta" di Ask AI sulle voci di produzione del 26-28/10 (fixture ridotte con
// scripts/askai-sostanza-fixture.mjs). Cio' che abbiamo chiesto deve restare, cio' che GHL mette
// dove il candidato taceva e' lezione. Le mutazioni toccano solo la rilettura, salvo dove dicono.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// sostanza.mjs legge il registro del compilatore, che a import chiede la location.
process.env.GHL_LOCATION_ID = 'fixture-location';
const S = await import('../src/askai/sostanza.mjs');
const D = await import('../src/askai/destinatari.mjs');

const SERVIZIO = 'LOC00000000000000003';
const BAKERY = 'FkwBTCA4s2Xes665ThBY';
const voce = nome => JSON.parse(readFileSync(new URL(`./fixtures/askai/sostanza/${nome}.json`, import.meta.url)));
const ultimo = x => x.giri.at(-1) ?? null;
const richiesta = (x, ammessi = []) => ({
  destinatariAmmessi: ammessi, servizio: SERVIZIO,
  passiVisti: x.giri.filter(g => g.dialogo).flatMap(g => S.passiDi(g.candidato)),
  pendenzeAperte: S.pendenzeAperteDa(ultimo(x)?.finalizzazione),
});
const confronta = (x, ammessi) => S.confrontaSostanza(ultimo(x)?.candidato ?? null, x.readback, richiesta(x, ammessi));
const perdite = c => c.differenze.filter(d => d.classe === 'perdita').map(d => d.regola);
const regole = c => c.differenze.map(d => d.regola);
const scelte = c => c.daScegliere.map(d => d.regola);
const muta = (nome, server, candidato = null) => {
  const x = structuredClone(voce(nome));
  server(x.readback);
  candidato?.(ultimo(x).candidato);
  return x;
};

test('voci reali: la rilettura distingue normalizzazioni e contenuti persi', async t => {
  await t.test('antica 01.2: pagina null -> "" e form [] -> ["select"], da scegliere in review', () => {
    for (const nome of ['antica-01-2-history', 'antica-01-2-viva']) {
      const c = confronta(voce(nome));
      assert.equal(c.esito, 'conforme', nome);
      assert.deepEqual(c.daScegliere.map(d => d.percorso), ['conditions{facebook.pageId}.value', 'conditions{facebook.formId}.value'], nome);
    }
  });
  await t.test('antica 07.4: il nome cambia solo dentro la marca, in ogni giro', () => {
    const x = voce('antica-07-4');
    for (const g of x.giri) assert.equal(S.confrontaSostanza(g.candidato, x.readback, richiesta(x)).esito, 'conforme');
    assert.ok(scelte(confronta(x)).includes('requisito-registro'));
  });
  await t.test('bakery 10: form e chiavi da scegliere, form_submission vuole il modulo', () => {
    const c = confronta(voce('bakery-10'));
    assert.equal(c.esito, 'conforme');
    assert.deepEqual([...new Set(scelte(c))], ['vuoto-sul-server', 'requisito-registro']);
  });
  await t.test('bakery 15: wait loopIdentified true -> false e\' un derivato', () => {
    const c = confronta(voce('bakery-15'));
    assert.equal(c.esito, 'conforme');
    assert.ok(regole(c).includes('derivato:wait-loopIdentified'));
  });
  await t.test('bakery 06 ed effe 01: il passo tolto e\' nominato da una pendenza di GHL', () => {
    for (const nome of ['bakery-06', 'effe-01']) {
      const c = confronta(voce(nome));
      assert.equal(c.esito, 'conforme', nome);
      assert.deepEqual(scelte(c), ['passo-tolto-dichiarato'], nome);
    }
  });
  await t.test('accademia 03: SMS e nota non provano WhatsApp e remove richiesti', () => {
    const c = confronta(voce('accademia-03'));
    assert.equal(c.esito, 'perdita');
    assert.deepEqual(perdite(c), ['passo-tolto', 'passo-tolto']);
    assert.equal(regole(c).filter(r => r === 'passo-sostituito').length, 0);
    // Passo 5, "Notifica app Segreteria didattica": senza destinatario e senza testo su candidato e server.
    assert.deepEqual(c.daScegliere.map(d => [d.indice, d.regola]), [[5, 'destinatario-assente'], [5, 'contenuto-vuoto']]);
  });
  await t.test('accademia 01: i rami con figli tengono il parent del ramo', () => {
    assert.equal(confronta(voce('accademia-01')).esito, 'conforme');
  });
  await t.test('antica 06.1: il trigger non porta la pratica, da scegliere', () => {
    const c = confronta(voce('antica-06-1'));
    assert.equal(c.esito, 'conforme');
    assert.deepEqual(scelte(c), ['contesto-opportunita']);
  });
  await t.test('bakery 03: contactMode non basta al trigger appuntamento', () => {
    const c = confronta(voce('bakery-03'));
    assert.equal(c.esito, 'conforme');
    assert.ok(c.daScegliere.some(d => d.regola === 'requisito-registro' && d.tipo === 'customer_appointment'));
  });
});

test('voci rosse: salvataggio mancato, workflow vuoto, passo tolto restano bocciati', async t => {
  await t.test('antica 04.2: add_task "Risentire il proprietario" tolto', () => {
    const c = confronta(voce('antica-04-2'));
    assert.equal(c.esito, 'perdita');
    assert.deepEqual(c.differenze.filter(d => d.regola === 'passo-tolto').map(d => [d.tipo, d.candidato]), [['add_task', 'Risentire il proprietario']]);
  });
  await t.test('antica 05.1: 6 azioni chieste, 0 salvate', () => {
    const c = confronta(voce('antica-05-1'));
    assert.equal(c.esito, 'perdita');
    assert.ok(c.differenze.some(d => d.regola === 'numero-azioni' && d.candidato === 6 && d.server === 0));
    assert.equal(S.salvato(c), false);
  });
  await t.test('antica 03.3: candidato senza azioni, server vuoto', () => {
    assert.equal(confronta(voce('antica-03-3')).esito, 'vuoto');
  });
  await t.test('bakery 07: GHL dice complete e il passo e\' tolto senza pendenza', () => {
    const c = confronta(voce('bakery-07'));
    assert.equal(c.esito, 'perdita');
    assert.deepEqual(c.differenze.filter(d => d.regola === 'passo-tolto').map(d => d.tipo), ['internal_update_opportunity']);
  });
});

const ramo = b => b.templates.find(t => t.attributes?.branches?.length).attributes.branches[0];
const condizione = b => ramo(b).segments[0].conditions[0];
test('mutazioni: una condizione cambiata e\' una perdita', async t => {
  for (const [nome, fn] of [
    ['conditionOperator has_value -> has_no_value', b => { condizione(b).conditionOperator = 'has_no_value'; }],
    ['conditionSubType phone -> email', b => { condizione(b).conditionSubType = 'email'; }],
  ]) await t.test(`antica 01.3, ramo if/else: ${nome}`, () => {
    assert.deepEqual(perdite(confronta(muta('antica-01-3', fn))), ['contenuto-cambiato']);
  });
  await t.test('antica 01.3, ramo if/else: condizione tolta', () => {
    const c = confronta(muta('antica-01-3', b => { ramo(b).segments[0].conditions = []; }));
    assert.equal(c.esito, 'perdita');
    assert.ok(perdite(c).every(r => r === 'contenuto-perso'));
  });
  await t.test('bakery 15, consenso marketing: conditionValue ["Sì"] -> ["No"]', () => {
    assert.deepEqual(perdite(confronta(muta('bakery-15', b => { condizione(b).conditionValue = ['No']; }))), ['contenuto-cambiato']);
  });
  await t.test('antica 01.3, trigger: operator is-any-of -> is-none-of', () => {
    const c = confronta(muta('antica-01-3', b => { b.triggers[0].conditions[0].operator = 'is-none-of'; }));
    assert.deepEqual(perdite(c), ['condizione-persa', 'condizione-aggiunta']);
  });
  await t.test('antica 01.3, trigger: due condizioni sullo stesso field, il server ne tiene una', () => {
    const tag = v => ({ field: 'contact.tags', operator: 'index-of-true', value: [v] });
    const c = confronta(muta('antica-01-3', b => { b.triggers[0].conditions.push(tag('lead sito')); },
      e => { e.triggers[0].conditions.push(tag('vip'), tag('lead sito')); }));
    assert.deepEqual(perdite(c), ['condizione-persa']);
  });
});

test('mutazioni: una condizione aggiunta dal server e\' una perdita', async t => {
  const contatto = sub => ({ conditionType: 'contact_detail', conditionSubType: sub, conditionOperator: 'has_value' });
  for (const [nome, voceDi, fn] of [
    ['antica 01.3, AND in piu\' nel ramo', 'antica-01-3', b => { ramo(b).segments[0].conditions.push(contatto('tags')); }],
    ['antica 01.3, segmento OR in piu\' nel ramo', 'antica-01-3', b => { ramo(b).segments.push({ operator: 'or', conditions: [contatto('email')] }); }],
    ['antica 01.3, filtro in piu\' sul trigger form', 'antica-01-3', b => { b.triggers[0].conditions.push({ field: 'contact.tags', operator: 'index-of-false', value: ['cliente'] }); }],
    ['bakery 01, filtro sul trigger inbound_webhook', 'bakery-01', b => { b.triggers[0].conditions = [{ field: 'payload.event', operator: '==', value: 'mai' }]; }],
  ]) await t.test(nome, () => {
    assert.deepEqual(perdite(confronta(muta(voceDi, fn))), ['condizione-aggiunta']);
  });
});

test('mutazioni: testo, link, grafo e chiavi nuove', async t => {
  const email = b => b.templates.find(x => x.type === 'email');
  await t.test('antica 01.3, email: href cambiato, testo uguale', () => {
    const link = url => ` <a href="${url}">Prenota</a></p>`;
    const c = confronta(muta('antica-01-3', b => { email(b).attributes.html = email(b).attributes.html.replace('</p>', link('https://altro.example/x')); },
      e => { const a = e.actions.find(x => x.type === 'email'); a.attributes.html = a.attributes.html.replace('</p>', link('https://calendly.com/antica/valutazione')); }));
    assert.deepEqual(perdite(c), ['contenuto-cambiato']);
  });
  await t.test('bakery 15, email: markup diverso e stesso testo resta conforme', () => {
    assert.equal(confronta(muta('bakery-15', b => { email(b).attributes.html = `<div>${email(b).attributes.html}</div>`; })).esito, 'conforme');
  });
  await t.test('antica 01.3, SMS: "<100 euro e >0" diventa "<5000 euro e >0"', () => {
    const sms = s => s.find(x => x.type === 'sms');
    const c = confronta(muta('antica-01-3', b => { sms(b.templates).attributes.body = 'Se il saldo e <5000 euro e >0 richiamaci'; },
      e => { sms(e.actions).attributes.body = 'Se il saldo e <100 euro e >0 richiamaci'; }));
    assert.deepEqual(perdite(c), ['contenuto-cambiato']);
  });
  await t.test('bakery 03, custom code: "a<b" diventa "a<z"', () => {
    const code = 'const ok = a<b && c>d; return ok;';
    const c = confronta(muta('bakery-03', b => { b.templates[0].attributes.code = code.replace('a<b', 'a<z'); }, e => { e.actions[0].attributes.code = code; }));
    assert.deepEqual(perdite(c), ['contenuto-cambiato']);
  });
  await t.test('accademia 03, SMS: il corpo vuoto si aggiunge alle due perdite dei passi richiesti', () => {
    const svuota = l => { l.find(x => x.type === 'sms').attributes.body = ''; };
    assert.deepEqual(perdite(confronta(muta('accademia-03', b => svuota(b.templates), e => svuota(e.actions)))), ['messaggio-vuoto', 'passo-tolto', 'passo-tolto']);
  });
  await t.test('bakery 03, custom code: codice vuoto su candidato e server, da scegliere', () => {
    const c = confronta(muta('bakery-03', b => { b.templates[0].attributes.code = ''; }, e => { e.actions[0].attributes.code = ''; }));
    assert.equal(c.esito, 'conforme');
    assert.ok(c.daScegliere.some(d => d.regola === 'contenuto-vuoto' && d.percorso === 'code'));
  });
  await t.test('antica 01.3: il server chiude un ciclo verso il primo nodo', () => {
    const c = confronta(muta('antica-01-3', b => { b.templates.find(x => x.type === 'sms').next = b.templates[0].id; }));
    assert.deepEqual(c.differenze.filter(d => d.classe === 'perdita').map(d => `${d.regola}:${d.percorso}`), ['struttura:next']);
    assert.equal(S.salvato(c), false);
  });
  await t.test('bakery 15, wait: una chiave nuova messa dal server e\' lezione', () => {
    const c = confronta(muta('bakery-15', b => { b.templates.findLast(x => x.type === 'wait').attributes.nuovaChiaveGhl = { auto: true }; }));
    assert.equal(c.esito, 'conforme');
    assert.ok(c.differenze.some(d => d.regola === 'deciso-dal-server' && d.percorso.startsWith('nuovaChiaveGhl')));
  });
  await t.test('bakery 15, wait: una chiave chiesta e riscritta e\' rossa con lezione candidata', () => {
    const x = structuredClone(voce('bakery-15'));
    const i = x.readback.templates.findLastIndex(t => t.type === 'wait');
    ultimo(x).candidato.actions[i].attributes.nuovaChiaveGhl = 'chiesto';
    x.readback.templates[i].attributes.nuovaChiaveGhl = 'normalizzato';
    const c = confronta(x);
    assert.equal(c.esito, 'perdita');
    assert.ok(c.differenze.some(d => d.lezioneCandidata && d.percorso === 'nuovaChiaveGhl'));
  });
  await t.test('bakery 15, wait: loopIdentified false -> true non e\' il derivato osservato', () => {
    const x = structuredClone(voce('bakery-15'));
    const i = ultimo(x).candidato.actions.findIndex(a => a.attributes?.loopIdentified === true);
    ultimo(x).candidato.actions[i].attributes.loopIdentified = false;
    x.readback.templates[i].attributes.loopIdentified = true;
    assert.deepEqual(perdite(confronta(x)), ['contenuto-cambiato']);
  });
  await t.test('testoNormale toglie i tag solo da un campo HTML, e tiene href', () => {
    assert.equal(S.testoNormale('a<b && c>d'), 'a<b && c>d');
    assert.equal(S.testoNormale('<p>Ciao <a href="https://x.example">qui</a></p>', { html: true }), 'Ciao https://x.example qui');
  });
});

test('destinatari: i tre casi', async t => {
  const notifica = b => b.templates.find(x => x.type === 'internal_notification').attributes.notification;
  const f10 = (server, candidato = null, ammessi = []) => confronta(muta('bakery-10', b => server(notifica(b)),
    candidato && (e => candidato(e.actions.find(x => x.type === 'internal_notification').attributes.notification))), ammessi);
  await t.test('caso 1: il server mette un utente diverso dal chiesto', () => {
    assert.deepEqual(perdite(f10(n => { n.selectedUser = 'UtenteSbagliato000'; })), ['contenuto-cambiato', 'destinatario-non-ammesso']);
  });
  await t.test('caso 1: Ask AI e server concordi su un utente non ammesso', () => {
    const c = f10(n => { n.selectedUser = 'UtenteFuoriUserMap'; }, n => { n.selectedUser = 'UtenteFuoriUserMap'; }, ['UtenteMario']);
    assert.deepEqual(perdite(c), ['destinatario-non-ammesso']);
    assert.equal(S.salvato(c), true);
  });
  await t.test('caso 1: userType user -> all', () => {
    assert.deepEqual(perdite(f10(n => { n.userType = 'all'; })), ['contenuto-cambiato']);
  });
  await t.test('caso 2: il server lascia ["select"], da scegliere', () => {
    const c = f10(n => { n.selectedUser = ['select']; });
    assert.equal(c.esito, 'conforme');
    assert.ok(c.daScegliere.some(d => d.ruolo === 'destinatario'));
  });
  await t.test('caso 2: il server mette un utente dove il candidato taceva', () => {
    assert.deepEqual(perdite(f10(n => { n.selectedUser = 'UtenteX'; }, n => { delete n.selectedUser; }, ['UtenteX'])), ['destinatario-non-chiesto']);
  });
  await t.test('caso 2: selectedUser "" su candidato e server, da scegliere', () => {
    const vuoto = n => { n.selectedUser = ''; };
    assert.ok(f10(vuoto, vuoto).daScegliere.some(d => d.regola === 'vuoto-sul-server' && d.percorso === 'notification.selectedUser'));
  });
  for (const [nome, togli] of [
    ['selectedUser assente', n => { delete n.selectedUser; }],
    ['selectedUser e userType assenti', n => { delete n.selectedUser; delete n.userType; }],
  ]) await t.test(`caso 2: ${nome} su candidato e server, da scegliere`, () => {
    const c = f10(togli, togli);
    assert.equal(c.esito, 'conforme');
    assert.ok(c.daScegliere.some(d => d.regola === 'destinatario-assente' && d.tipo === 'internal_notification'));
  });
  await t.test('caso 2: task senza assignedTo su candidato e server, da scegliere', () => {
    const togli = l => { delete l.find(x => x.type === 'task-notification').attributes.assignedTo; };
    const c = confronta(muta('bakery-12', b => togli(b.templates), e => togli(e.actions)), [SERVIZIO, BAKERY]);
    assert.ok(c.daScegliere.some(d => d.regola === 'destinatario-assente' && d.tipo === 'task-notification'));
  });
  await t.test('caso 3: utente di servizio con la marca, come nella cattura', () => {
    assert.equal(f10(() => {}).esito, 'conforme');
  });
  await t.test('caso 3: utente di servizio senza marca', () => {
    const senzaMarca = n => { n.body = 'Riepilogo schede incomplete'; n.title = 'Scheda'; };
    assert.deepEqual(perdite(f10(senzaMarca, senzaMarca)), ['provvisorio-senza-marca']);
  });
  await t.test('bakery 12: il prompt nomina Oak Street Bakery, che e\' ammesso', () => {
    const x = voce('bakery-12');
    const utenti = [{ id: SERVIZIO, nome: 'Automation Acme Agency' }, { id: BAKERY, nome: 'Oak Street Bakery' }];
    const { ammessi, scartati } = D.destinatariAmmessiDaVoce({ testo: x.prompt, utenti, userMap: {}, servizio: SERVIZIO });
    assert.deepEqual(ammessi, [SERVIZIO, BAKERY].sort());
    assert.deepEqual(scartati, []);
    assert.equal(confronta(x, ammessi).esito, 'conforme');
    const altrove = D.destinatariAmmessiDaVoce({ testo: 'Notifica all\'ufficio', utenti, servizio: SERVIZIO }).ammessi;
    assert.deepEqual([...new Set(perdite(confronta(x, altrove)))], ['destinatario-non-ammesso']);
  });
  await t.test('destinatariAmmessiDaVoce: omonimi e nome solo non ammettono, user_map per nome, email o id', () => {
    const utenti = [{ id: 'a', nome: 'Mario Rossi' }, { id: 'b', nome: 'Mario Rossi' }, { id: 'c', name: 'Luca', email: 'Luca@Example.it' }, { id: 'd', firstName: 'Anna', lastName: 'Bianchi' }];
    const omonimi = D.destinatariAmmessiDaVoce({ testo: 'avvisa Mario Rossi e Luca', utenti });
    assert.deepEqual(omonimi.ammessi, []);
    assert.deepEqual(omonimi.scartati.map(s => s.motivo), ['ambiguo: 2 utenti']);
    const mappa = D.destinatariAmmessiDaVoce({ testo: '', utenti, userMap: { titolare: 'Anna Bianchi', tecnico: 'luca@example.it', ufficio: 'a', altro: 'Nessuno' } });
    assert.deepEqual(mappa.ammessi, ['a', 'c', 'd']);
    assert.deepEqual(mappa.scartati, [{ chiave: 'altro', motivo: 'non risolto' }]);
  });
});

test('esiti senza confronto e richiesta obbligatoria', async t => {
  const x = voce('antica-01-2-viva');
  await t.test('candidato assente col server pieno: senza-candidato, non vuoto', () => {
    assert.equal(S.confrontaSostanza(null, x.readback, S.SENZA_RICHIESTA).esito, 'senza-candidato');
  });
  await t.test('rilettura riassunta senza templates: non-confrontabile', () => {
    const { templates, ...riassunta } = x.readback;
    assert.equal(S.confrontaSostanza(ultimo(x).candidato, { ...riassunta, steps: templates.length }, S.SENZA_RICHIESTA).esito, 'non-confrontabile');
  });
  await t.test('rilettura non draft', () => {
    assert.equal(S.confrontaSostanza(ultimo(x).candidato, { ...x.readback, status: 'published' }, S.SENZA_RICHIESTA).esito, 'non-draft');
  });
  await t.test('senza richiesta, o senza destinatari fuori da una sonda, si ferma', () => {
    assert.throws(() => S.confrontaSostanza(ultimo(x).candidato, x.readback), /richiesta/);
    assert.throws(() => S.confrontaSostanza(ultimo(x).candidato, x.readback, { ...S.SENZA_RICHIESTA, sonda: undefined }), /percorso vivo/);
  });
});
