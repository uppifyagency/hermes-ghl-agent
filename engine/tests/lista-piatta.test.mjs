import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leggiAlberoWorkflow, ordinaComeAlbero } from '../src/ghl/letture-workflow.mjs';

const ALBERO = [
  { id: 'w-root-b', name: 'B radice', type: 'workflow', status: 'draft', parentId: null },
  { id: 'd-uno', name: 'Uno', type: 'directory', parentId: null },
  { id: 'w-root-a', name: 'A radice', type: 'workflow', status: 'published', parentId: null },
  { id: 'd-due', name: 'Due', type: 'directory', parentId: null },
  { id: 'd-uno-x', name: 'X annidata', type: 'directory', parentId: 'd-uno' },
  { id: 'w-uno-1', name: 'C dentro uno', type: 'workflow', status: 'draft', parentId: 'd-uno' },
  { id: 'w-uno-x-1', name: 'D profondo', type: 'workflow', status: 'draft', parentId: 'd-uno-x' },
  { id: 'w-uno-x-2', name: 'A profondo', type: 'workflow', status: 'draft', parentId: 'd-uno-x' },
  { id: 'w-due-1', name: 'E dentro due', type: 'workflow', status: 'draft', parentId: 'd-due' },
];

const perNome = (a, b) => a.name.localeCompare(b.name);

// Il server delle due letture: per cartelle con `parentId`, piatta senza. `piatta`
// sostituisce la risposta piatta per mettere in scena una condizione che non regge.
function server(righe = ALBERO, { piatta } = {}) {
  const chiamate = [];
  const chiama = async (metodo, path) => {
    chiamate.push(path);
    assert.equal(metodo, 'GET');
    const query = new URL(path, 'https://finto.invalid').searchParams;
    const offset = Number(query.get('offset')), limit = Number(query.get('limit'));
    if (!query.has('parentId')) {
      const tutte = [...righe].sort(perNome);
      const pagina = { rows: tutte.slice(offset, offset + limit), count: tutte.length };
      return piatta ? piatta({ pagina, offset, limit, tutte }) : pagina;
    }
    const parent = query.get('parentId');
    const figli = righe.filter((r) => (r.parentId ?? 'root') === (parent === 'root' ? 'root' : parent)).sort(perNome);
    return { rows: figli.slice(offset, offset + limit), count: figli.length };
  };
  return { chiama, chiamate };
}

const perCartelle = (chiamate) => chiamate.filter((p) => p.includes('parentId='));
const piatte = (chiamate) => chiamate.filter((p) => !p.includes('parentId='));

async function attesoPerCartelle(righe = ALBERO, opzioni) {
  const { chiama } = server(righe, { piatta: () => ({}) });
  return leggiAlberoWorkflow(chiama, 'loc', opzioni);
}

test('lista piatta: stesso array della lettura per cartelle su un albero a profondita 2, su piu pagine', async () => {
  const atteso = await attesoPerCartelle(ALBERO, { pageSize: 2 });
  assert.equal(atteso.length, ALBERO.length);
  const { chiama, chiamate } = server();
  assert.deepEqual(await leggiAlberoWorkflow(chiama, 'loc', { pageSize: 2 }), atteso);
  assert.equal(perCartelle(chiamate).length, 0, 'nessuna lettura per cartelle quando la piatta e provata');
  assert.equal(piatte(chiamate).length, 5, '9 righe a 2 per pagina');
  assert.deepEqual(piatte(chiamate).map((p) => new URL(p, 'https://x.invalid').searchParams.get('offset')), ['0', '2', '4', '6', '8']);
});

test('lista piatta: una sola chiamata quando le righe stanno in una pagina', async () => {
  const { chiama, chiamate } = server();
  assert.deepEqual(await leggiAlberoWorkflow(chiama, 'loc'), await attesoPerCartelle());
  assert.deepEqual(chiamate, ['/workflow/loc/list?limit=100&offset=0&sortBy=name&sortOrder=asc']);
});

test('lista piatta: count raggiunto su una pagina piena chiede la pagina dopo, che deve essere vuota', async () => {
  const { chiama, chiamate } = server();
  assert.deepEqual(await leggiAlberoWorkflow(chiama, 'loc', { pageSize: 3 }), await attesoPerCartelle(ALBERO, { pageSize: 3 }));
  assert.equal(chiamate.length, 4);
});

test('lista piatta: location vuota con count 0 in una chiamata', async () => {
  const { chiama, chiamate } = server([]);
  assert.deepEqual(await leggiAlberoWorkflow(chiama, 'loc'), []);
  assert.equal(chiamate.length, 1);
});

test('ordinaComeAlbero: radice nell ordine del server, poi i figli di ogni cartella nell ordine in cui compaiono', () => {
  const righe = [
    { id: 'b', type: 'directory', name: 'B', parentId: '' },
    { id: 'figlio-a', type: 'workflow', name: 'F', parentId: 'a' },
    { id: 'a', type: 'directory', name: 'A', parentId: null },
    { id: 'figlio-b', type: 'workflow', name: 'G', parentId: 'b' },
    { id: 'w', type: 'workflow', name: 'W', parentId: null },
  ];
  assert.deepEqual(ordinaComeAlbero(righe).map((r) => r.id), ['b', 'a', 'w', 'figlio-b', 'figlio-a']);
});

const ripieghi = [
  ['1: pagina senza rows', { piatta: () => ({ count: ALBERO.length }) }],
  ['1: count assente', { piatta: ({ pagina }) => ({ rows: pagina.rows }) }],
  ['1: count non intero', { piatta: ({ pagina }) => ({ ...pagina, count: String(pagina.count) }) }],
  ['1: count diverso fra le pagine', { pageSize: 4, piatta: ({ pagina, offset }) => ({ ...pagina, count: offset === 0 ? 9 : 10 }) }],
  ['2: location in rate limit', { piatta: ({ pagina }) => ({ ...pagina, isLocationRateLimited: true }) }],
  ['3: count oltre le righe', { piatta: ({ pagina }) => ({ ...pagina, count: pagina.count + 1 }) }],
  ['3: count sotto le righe', { piatta: ({ pagina }) => ({ ...pagina, count: pagina.count - 1 }) }],
  ['3: count senza cartelle', { piatta: ({ pagina, tutte }) => ({ ...pagina, count: tutte.filter((r) => r.type === 'workflow').length }) }],
  ['3: count senza cartelle chiuso da una pagina piena', { pageSize: 6, piatta: ({ pagina, tutte }) => ({ ...pagina, count: tutte.filter((r) => r.type === 'workflow').length }) }],
  ['4: id ripetuto', { pageSize: 5, piatta: ({ pagina, offset }) => ({ ...pagina, rows: offset === 5 ? [pagina.rows[0], ...pagina.rows.slice(1, 3), { ...pagina.rows[0] }] : pagina.rows }) }],
  ['5: parentId di una cartella assente', { piatta: ({ pagina }) => ({ ...pagina, rows: pagina.rows.map((r) => (r.id === 'w-due-1' ? { ...r, parentId: 'd-sparita' } : r)) }) }],
  ['5: parentId di un workflow', { piatta: ({ pagina }) => ({ ...pagina, rows: pagina.rows.map((r) => (r.id === 'w-due-1' ? { ...r, parentId: 'w-root-a' } : r)) }) }],
  ['6: ciclo fra cartelle', { piatta: ({ pagina }) => ({ ...pagina, rows: pagina.rows.map((r) => (r.id === 'd-uno' ? { ...r, parentId: 'd-uno-x' } : r)) }) }],
  ['7: solo la radice con count coerente', { piatta: ({ tutte, offset, limit }) => { const radice = tutte.filter((r) => !r.parentId); return { rows: radice.slice(offset, offset + limit), count: radice.length }; } }],
  ['7: righe annidate senza parentId', { piatta: ({ pagina }) => ({ ...pagina, rows: pagina.rows.map(({ parentId, ...r }) => r) }) }],
  ['8: hasMore a righe complete', { piatta: ({ pagina }) => ({ ...pagina, hasMore: true }) }],
  ['8: total diverso da count', { piatta: ({ pagina }) => ({ ...pagina, total: 99 }) }],
  ['6: cartella figlia di se stessa',{ piatta: ({ pagina }) => ({ ...pagina, rows: pagina.rows.map((r) => (r.id === 'd-due' ? { ...r, parentId: 'd-due' } : r)) }) }],
];

for (const [nome, { pageSize, piatta }] of ripieghi) {
  test(`lista piatta non provata (${nome}): ripiego con il risultato della lettura per cartelle`, async () => {
    const opzioni = pageSize ? { pageSize } : {};
    const atteso = await attesoPerCartelle(ALBERO, opzioni);
    const { chiama, chiamate } = server(ALBERO, { piatta });
    assert.deepEqual(await leggiAlberoWorkflow(chiama, 'loc', opzioni), atteso);
    assert.ok(perCartelle(chiamate).length > 0, 'la lettura per cartelle e partita');
  });
}

test('lista piatta: il ripiego conserva gli errori della lettura per cartelle', async () => {
  const doppione = [...ALBERO, { id: 'd-uno', name: 'Uno bis', type: 'directory', parentId: 'd-due' }];
  const { chiama } = server(doppione);
  await assert.rejects(leggiAlberoWorkflow(chiama, 'loc'), /ID duplicato d-uno/);
});

const fermi = [
  ['riga senza id', { id: undefined, name: 'Senza', type: 'workflow' }, /riga senza id\/type valido/],
  ['tipo non valido', { id: 'w-strano', name: 'Strano', type: 'folder' }, /riga senza id\/type valido/],
  ['identita di un altra location', { id: 'w-altrove', name: 'Altrove', type: 'workflow', locationId: 'altra' }, /location diversa/],
  ['cartella senza nome', { id: 'd-muta', name: '', type: 'directory' }, /cartella senza nome/],
];

for (const [nome, riga, errore] of fermi) {
  test(`lista piatta: ${nome} ferma la lettura senza ripiego`, async () => {
    const { chiama, chiamate } = server([...ALBERO, { parentId: null, ...riga }]);
    await assert.rejects(leggiAlberoWorkflow(chiama, 'loc'), errore);
    assert.equal(perCartelle(chiamate).length, 0);
  });
}

test('lista piatta: un errore di trasporto ferma la lettura senza ripiego', async () => {
  const chiamate = [];
  const chiama = async (_, path) => {
    chiamate.push(path);
    throw new Error('GET lista: 502');
  };
  await assert.rejects(leggiAlberoWorkflow(chiama, 'loc'), /GET lista: 502/);
  assert.equal(chiamate.length, 1);
});

test('lista piatta: oltre maxPages ferma la lettura senza ripiego', async () => {
  const { chiama, chiamate } = server();
  await assert.rejects(leggiAlberoWorkflow(chiama, 'loc', { pageSize: 2, maxPages: 3 }), /oltre 3 pagine/);
  assert.equal(perCartelle(chiamate).length, 0);
});

test('lista piatta: oltre maxDirectories ferma la lettura come la lettura per cartelle', async () => {
  await assert.rejects(attesoPerCartelle(ALBERO, { maxDirectories: 3 }), /oltre il limite cartelle/);
  const { chiama } = server();
  await assert.rejects(leggiAlberoWorkflow(chiama, 'loc', { maxDirectories: 3 }), /oltre il limite cartelle/);
  assert.equal((await leggiAlberoWorkflow(chiama, 'loc', { maxDirectories: 4 })).length, ALBERO.length);
});
