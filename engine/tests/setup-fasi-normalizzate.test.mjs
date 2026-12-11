// Il caso Northwind Realty del 22/09/2026: lo spec di setup chiedeva la fase "3° colloquio /
// colloquio convalida", la location aveva gia' "3° colloquio / colloquio convalida (due
// calendari)". Il confronto letterale (`norm`, trim+lowercase) non li vedeva uguali, e
// `setup --apply` ha creato una fase doppia nella pipeline "Acquisizione": Hermes se n'e'
// accorto dopo e ha dovuto scrivere in corsa `scripts/remove-setup-stage.mjs` per toglierla.
//
// Prima versione di questo file: un suffisso fra parentesi tolto bastava per riconoscere
// la fase da sola. La revisione del 23/09/2026 ha trovato il rischio: "Colloquio" e
// "Colloquio (annullato)" combaciano allo stesso modo, e il secondo puo' essere apposta
// una fase diversa. Decisione del product lead: si riconosce da sola SOLO una differenza
// di maiuscole/spazi/accenti; una differenza che sparisce solo togliendo un suffisso fra
// parentesi FERMA il setup (anche in dry-run) con un errore che dice il nome esatto da
// mettere nello spec, come per il caso ambiguo.
//
// Si prova qui la normalizzazione e il piano che ne deriva, senza rete: sono estratte da
// `setup()` proprio per questo.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Prima dell'import: `client.mjs` legge GHL_LOCATION_ID al caricamento e si rifiuta di
// partire senza. Qui non si parla col server, ma la catena di import ci passa lo stesso.
process.env.GHL_LOCATION_ID ||= 'FIXTURELOCATION0002';
const { normFaseSicura, normFaseLasca, pianificaFasiPipeline, assertFasiRisolte } = await import('../src/setup/setup.mjs');

const FASE_CORTA = '3° colloquio / colloquio convalida';
const FASE_VERA = '3° colloquio / colloquio convalida (due calendari)';

function pipelineAcquisizione(nomeFase) {
  return [{
    name: 'Acquisizione',
    stages: [
      { id: 's1', name: 'Nuovo lead' },
      { id: 's2', name: nomeFase },
      { id: 's3', name: 'Contratto firmato' },
    ],
  }];
}

test('normFaseSicura: maiuscole, spazi attorno a "/" e "-", e accenti non contano', () => {
  assert.equal(normFaseSicura('3° Colloquio/Colloquio Convalida'), normFaseSicura(FASE_CORTA));
  assert.equal(normFaseSicura('1° colloquio - qualifica'), normFaseSicura('1° colloquio-qualifica'));
  assert.equal(normFaseSicura('Società'), normFaseSicura('Societa'));
});

test('normFaseSicura: NON toglie un suffisso fra parentesi, di proposito', () => {
  assert.notEqual(normFaseSicura(FASE_CORTA), normFaseSicura(FASE_VERA));
  assert.notEqual(normFaseSicura('Colloquio'), normFaseSicura('Colloquio (annullato)'));
});

test('normFaseLasca: come normFaseSicura, in piu\' toglie un suffisso finale fra parentesi', () => {
  assert.equal(normFaseLasca(FASE_CORTA), normFaseLasca(FASE_VERA));
  assert.equal(normFaseLasca('Colloquio'), normFaseLasca('Colloquio (annullato)'));
});

test('nomi davvero diversi restano diversi su entrambe le normalizzazioni', () => {
  assert.notEqual(normFaseSicura(FASE_CORTA), normFaseSicura('2° colloquio - ROI'));
  assert.notEqual(normFaseLasca(FASE_CORTA), normFaseLasca('2° colloquio - ROI'));
});

test('differenza di sole maiuscole/spazi/accenti: riconosciuta da sola, nessuno stop', () => {
  const want = [{ name: 'Acquisizione', stages: ['Nuovo lead', '3° Colloquio/Colloquio Convalida', 'Contratto firmato'] }];
  const existing = pipelineAcquisizione(FASE_CORTA); // la location ha il nome "corto", scritto diverso
  const { pipes, fasiRiconosciute, fasiAmbigue, fasiDaConfermare } = pianificaFasiPipeline(want, existing);

  assert.deepEqual(fasiAmbigue, []);
  assert.deepEqual(fasiDaConfermare, []);
  assert.equal(pipes.daCreare.length, 0);
  assert.equal(pipes.daEstendere.length, 0, 'nessuna fase davvero mancante: niente PUT');
  assert.deepEqual(pipes.ok, ['Acquisizione']);
  assert.equal(fasiRiconosciute.length, 1);
  assert.equal(fasiRiconosciute[0].esistente, FASE_CORTA);
  assert.doesNotThrow(() => assertFasiRisolte({ fasiAmbigue, fasiDaConfermare }));
});

test('caso ERA esatto: il suffisso "(due calendari)" non si riconosce da solo, il setup si ferma', () => {
  const want = [{ name: 'Acquisizione', stages: ['Nuovo lead', FASE_CORTA, 'Contratto firmato'] }];
  const existing = pipelineAcquisizione(FASE_VERA);
  const { pipes, fasiRiconosciute, fasiAmbigue, fasiDaConfermare } = pianificaFasiPipeline(want, existing);

  assert.deepEqual(fasiAmbigue, []);
  assert.deepEqual(fasiRiconosciute, [], 'un suffisso fra parentesi non e\' un riconoscimento automatico');
  assert.equal(fasiDaConfermare.length, 1);
  assert.equal(fasiDaConfermare[0].pipeline, 'Acquisizione');
  assert.equal(fasiDaConfermare[0].richiesta, FASE_CORTA);
  assert.deepEqual(fasiDaConfermare[0].candidati, [FASE_VERA]);
  // e non prova nemmeno a crearla: non e' ne' "ok" ne' "da estendere" con quel nome
  assert.equal(pipes.daEstendere.length, 0);

  assert.throws(
    () => assertFasiRisolte({ fasiAmbigue, fasiDaConfermare }),
    (err) => {
      assert.match(err.message, /fasi da chiarire/);
      assert.match(err.message, new RegExp(`usa .*"${FASE_VERA.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`), 'deve dire il nome esatto da mettere nello spec');
      return true;
    },
  );
});

test('"Colloquio" contro "Colloquio (annullato)": stesso rischio, stesso stop', () => {
  const want = [{ name: 'Acquisizione', stages: ['Colloquio'] }];
  const existing = [{ name: 'Acquisizione', stages: [{ id: 's1', name: 'Colloquio (annullato)' }] }];
  const { fasiRiconosciute, fasiDaConfermare } = pianificaFasiPipeline(want, existing);

  assert.deepEqual(fasiRiconosciute, [], 'non e\' detto che sia la stessa fase: "annullato" puo\' essere uno stato vero');
  assert.equal(fasiDaConfermare.length, 1);
  assert.deepEqual(fasiDaConfermare[0].candidati, ['Colloquio (annullato)']);
  assert.throws(() => assertFasiRisolte({ fasiAmbigue: [], fasiDaConfermare }), /fasi da chiarire/);
});

test('un nome di fase davvero nuovo continua a essere proposto per la creazione', () => {
  const want = [{ name: 'Acquisizione', stages: ['Nuovo lead', 'Fase Mai Vista Prima'] }];
  const existing = pipelineAcquisizione(FASE_VERA);
  const { pipes, fasiRiconosciute, fasiAmbigue, fasiDaConfermare } = pianificaFasiPipeline(want, existing);

  assert.deepEqual(fasiAmbigue, []);
  assert.deepEqual(fasiDaConfermare, []);
  assert.equal(pipes.daCreare.length, 0);
  assert.equal(pipes.daEstendere.length, 1);
  assert.deepEqual(pipes.daEstendere[0].mancanti, ['Fase Mai Vista Prima']);
  assert.doesNotThrow(() => assertFasiRisolte({ fasiAmbigue, fasiDaConfermare }));
});

test('due fasi esistenti che combaciano allo stesso modo (sicuro): ambiguo, ci si ferma', () => {
  const want = [{ name: 'Acquisizione', stages: ['3° colloquio/colloquio convalida'] }];
  // Due fasi esistenti diverse solo per spaziatura attorno a "/" (`norm`, trim+lowercase,
  // non basta a vederle uguali alla richiesta: serve normFaseSicura), nessuna delle due
  // tocca un suffisso fra parentesi.
  const existing = [{
    name: 'Acquisizione',
    stages: [
      { id: 's1', name: '3° colloquio / colloquio convalida' },
      { id: 's2', name: '3°  colloquio /colloquio  convalida' },
    ],
  }];
  const { fasiAmbigue, fasiDaConfermare } = pianificaFasiPipeline(want, existing);
  assert.equal(fasiAmbigue.length, 1);
  assert.equal(fasiAmbigue[0].candidati.length, 2);
  assert.deepEqual(fasiDaConfermare, []);
  assert.throws(() => assertFasiRisolte({ fasiAmbigue, fasiDaConfermare }), /ambigua/);
});

test('assertFasiRisolte: senza problemi non fa nulla', () => {
  assert.doesNotThrow(() => assertFasiRisolte({ fasiAmbigue: [], fasiDaConfermare: [] }));
  assert.doesNotThrow(() => assertFasiRisolte());
});

test('un match esatto (norm) non passa nemmeno dalla normalizzazione: nessun falso riconoscimento', () => {
  const want = [{ name: 'Acquisizione', stages: ['Nuovo lead'] }];
  const existing = pipelineAcquisizione(FASE_VERA);
  const { fasiRiconosciute, fasiDaConfermare } = pianificaFasiPipeline(want, existing);
  assert.deepEqual(fasiRiconosciute, [], '"Nuovo lead" combacia gia\' alla lettera, non e\' un riconoscimento');
  assert.deepEqual(fasiDaConfermare, []);
});
