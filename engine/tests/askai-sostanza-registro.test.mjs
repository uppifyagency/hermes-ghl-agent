// Le tabelle del confronto di sostanza (src/askai/sostanza.mjs) e il registro del compilatore
// (src/compile/registro.mjs) dicono la stessa cosa. Una voce nuova del registro che scrive un
// destinatario, un messaggio al contatto o un trigger con requisiti fa fallire questo file finche'
// la sua riga non c'e': senza, la rilettura di Ask AI la lascerebbe passare in silenzio.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const inventario = JSON.parse(readFileSync(new URL('./fixtures/inventory.json', import.meta.url)));
process.env.GHL_LOCATION_ID = inventario.location.id;
// Come tests/banco-voci.test.mjs: l'inventario di fixture non elenca moduli ne' campi a opzioni.
inventario.forms ??= [{ id: 'FormFixture0000000001', name: 'Modulo fixture' }];
if (!inventario.customFields.some((f) => f.dataType === 'SINGLE_OPTIONS' && f.model === 'contact' && f.options?.length)) {
  inventario.customFields.push({ id: 'SceltaFixture0000001', name: 'Scelta fixture', dataType: 'SINGLE_OPTIONS', model: 'contact', options: ['Alfa', 'Beta'] });
}
if (!inventario.customFields.some((f) => f.dataType === 'SINGLE_OPTIONS' && f.model === 'opportunity' && f.options?.length)) {
  inventario.customFields.push({ id: 'SceltaOppFixture0001', name: 'Scelta opportunita fixture', dataType: 'SINGLE_OPTIONS', model: 'opportunity', options: ['Uno', 'Due'] });
}
if (!inventario.customFields.some((f) => f.dataType === 'CHECKBOX' && f.model === 'contact' && f.options?.length)) {
  inventario.customFields.push({ id: 'CaselleFixture000001', name: 'Caselle fixture', dataType: 'CHECKBOX', model: 'contact', options: ['Uno', 'Due'] });
}
const S = await import('../src/askai/sostanza.mjs');
const R = await import('../src/compile/registro.mjs');
const { casiDellaVoce, compilaCaso } = await import('../src/compile/casi-voce.mjs');

const tipoBase = g => g.split(':')[0];
const tipiGhl = v => [...new Set(v.ghl.map(tipoBase))].filter(t => t !== 'transition');
const draft = (templates, triggers = []) => ({ status: 'draft', templates, triggers });
const confronta = (candidato, rilettura) => S.confrontaSostanza(candidato, rilettura, S.SENZA_RICHIESTA);

/** I percorsi degli attributi in cui `cerca` trova un valore. Una lista di scalari e' una foglia sola, come in sostanza. */
function percorsiCon(v, cerca, percorso = '', out = []) {
  if (Array.isArray(v) && v.every(x => x === null || typeof x !== 'object')) { if (v.some(cerca)) out.push(percorso); return out; }
  if (Array.isArray(v)) { v.forEach((x, i) => percorsiCon(x, cerca, `${percorso}[${i}]`, out)); return out; }
  if (v && typeof v === 'object') { for (const [k, x] of Object.entries(v)) percorsiCon(x, cerca, percorso ? `${percorso}.${k}` : k, out); return out; }
  if (cerca(v)) out.push(percorso);
  return out;
}

const UTENTI = new Set(inventario.users.map(u => u.id));
// Percorsi che ripetono un destinatario gia' coperto da un'altra chiave dello stesso passo.
const COPIE_DEL_DESTINATARIO = { assign_user: { 'traffic_index[].id': 'ripete user_list per la ripartizione del traffico' } };

test('registro: ogni chiave in cui una voce scrive un destinatario ha ruolo destinatario', () => {
  for (const v of R.vociAzioni().filter(x => x.destinatario)) {
    const visti = [];
    for (const caso of casiDellaVoce(v.spec)) {
      const { esito, pezzo } = compilaCaso(caso, inventario);
      assert.deepEqual(esito.errors, [], caso.file);
      for (const t of pezzo) for (const p of percorsiCon(t.attributes, x => UTENTI.has(x))) {
        visti.push(p);
        if (COPIE_DEL_DESTINATARIO[t.type]?.[p.replace(/\[\d+\]/g, '[]')]) continue;
        assert.equal(S.ruoloDi({ elemento: 'azione', percorso: p }), 'destinatario', `${v.spec} (${caso.file}): ${t.type}.${p}`);
      }
    }
    assert.ok(visti.length, `${v.spec}: nessun caso in tests/fixtures/golden-askai/casi/ scrive un utente`);
  }
});

test('registro: ogni messaggio al contatto ha la riga in CORPI o un\'esenzione col motivo', () => {
  for (const v of R.vociAzioni().filter(x => x.messaggioAlContatto)) for (const tipo of tipiGhl(v)) {
    const riga = S.CORPI[tipo], esenzione = S.ESENZIONI_CORPI?.[tipo];
    assert.ok(Boolean(riga) !== Boolean(esenzione), `${v.spec} -> ${tipo}: serve una riga in CORPI oppure in ESENZIONI_CORPI, una sola`);
    if (esenzione) assert.match(esenzione, /\w{4,}/, `${tipo}: esenzione senza motivo`);
  }
});

test('CORPI: la chiave e\' quella che il compilatore scrive, e vuota sui due lati boccia il passo', () => {
  for (const v of R.vociAzioni().filter(x => x.messaggioAlContatto)) for (const tipo of tipiGhl(v).filter(t => S.CORPI[t])) {
    const casi = casiDellaVoce(v.spec);
    assert.ok(casi.length, `${v.spec}: nessun caso`);
    for (const caso of casi) {
      const { pezzo } = compilaCaso(caso, inventario);
      const i = pezzo.findIndex(t => t.type === tipo);
      for (const k of S.CORPI[tipo]) {
        assert.notEqual(S.stato(pezzo[i].attributes[k]), 'assente', `${tipo}.${k}: il compilatore non scrive questa chiave (${caso.file})`);
        assert.equal(confronta({ actions: pezzo }, draft(structuredClone(pezzo))).esito, 'conforme', `${caso.file}: base`);
        const vuoto = structuredClone(pezzo);
        vuoto[i].attributes[k] = '';
        const c = confronta({ actions: vuoto }, draft(structuredClone(vuoto)));
        assert.equal(c.esito, 'perdita', `${tipo}.${k} vuoto sui due lati`);
        assert.ok(c.differenze.some(d => d.regola === 'messaggio-vuoto' && d.percorso === k), `${tipo}.${k}: ${S.descriviPerdite(c)}`);
      }
    }
  }
});

test('form_submission: il requisito del modulo sta nel registro, non in compila', () => {
  const v = R.voceTrigger('form_submitted');
  assert.match(String(v.requisiti?.({ kind: 'form_submitted' })), /senza modulo/);
  assert.equal(v.requisiti({ kind: 'form_submitted', formId: 'f1' }), null);
  assert.equal(v.requisiti({ kind: 'form_submitted', form: 'Contatti' }), null);
  assert.equal(v.requisiti({ kind: 'form_submitted', anyForm: true }), null);
  const { esito } = compilaCaso({ voce: 'form_submitted', tipo: 'trigger', trigger: { kind: 'form_submitted' }, passi: [{ type: 'sms', body: 'x' }] }, inventario);
  assert.ok(esito.errors.some(e => e.includes('form_submission senza modulo')), esito.errors.join('\n'));
});

// Trigger con requisiti il cui filtro non e' un solo field: la rilettura si accontenta di una condizione piena.
const SENZA_FIELD_DEL_FILTRO = {
  contact_changed: 'il field e\' il campo del contatto scelto, e la condizione has-changed ha valore vuoto',
  opportunity_changed: 'field, pipeline o stage: il filtro dipende da cosa nomina lo spec',
  task_added: '"any": true e\' la sola forma catturata, nessun filtro',
  customer_reply: '"any": true e\' la sola forma catturata, nessun filtro',
};

test('registro: ogni trigger con requisiti dichiara il field del filtro, e il compilatore lo scrive', () => {
  const filtri = R.filtriTrigger?.();
  assert.ok(filtri instanceof Map, 'registro.filtriTrigger() non esiste');
  for (const v of R.vociTrigger()) {
    const motivo = v.requisiti?.({ kind: v.kind });
    if (!motivo) continue;
    for (const g of v.ghl) assert.deepEqual(filtri.get(g), { kind: v.kind, field: v.filtro ?? null, motivo }, `${v.kind} -> ${g}`);
    if (SENZA_FIELD_DEL_FILTRO[v.kind]) { assert.equal(v.filtro, undefined, `${v.kind}: ha il field, togli l'eccezione`); continue; }
    assert.equal(typeof v.filtro, 'string', `${v.kind}: requisiti senza "filtro" (il field della condizione che il compilatore scrive)`);
    const casi = casiDellaVoce(v.kind);
    assert.ok(casi.length, `${v.kind}: nessun caso`);
    for (const caso of casi) {
      const { esito, pezzo } = compilaCaso(caso, inventario);
      assert.deepEqual(esito.errors, [], caso.file);
      assert.ok(pezzo.conditions.some(c => c.field === v.filtro && S.stato(c.value) === 'valore'), `${caso.file}: nessuna condizione ${v.filtro} piena`);
    }
  }
});

test('rilettura: il filtro del trigger e\' il field del registro, non una condizione piena qualsiasi', async t => {
  const trigger = (type, conditions) => ({ type, name: type, conditions });
  const sms = [{ id: 'a1', type: 'sms', name: 'S', attributes: { body: 'ciao' } }];
  const scelte = s => confronta({ actions: sms, triggers: [s] }, draft(structuredClone(sms), [structuredClone(s)])).daScegliere.filter(d => d.regola === 'requisito-registro').map(d => d.tipo);
  await t.test('form_submission con un filtro sui tag e senza form.id', () => {
    assert.deepEqual(scelte(trigger('form_submission', [{ field: 'contact.tags', operator: '==', value: 'x', title: 'Tag' }])), ['form_submission']);
    assert.deepEqual(scelte(trigger('form_submission', [{ field: 'form.id', operator: '==', value: 'f1', title: 'Form' }])), []);
  });
  await t.test('trigger_link con un filtro che non e\' link.id', () => {
    assert.deepEqual(scelte(trigger('trigger_link', [{ field: 'contact.tags', operator: '==', value: 'x', title: 'Tag' }])), ['trigger_link']);
    assert.deepEqual(scelte(trigger('trigger_link', [{ field: 'link.id', operator: '==', value: 'l1', title: 'Trigger link' }])), []);
  });
});

// La pratica la porta il trigger o il ramo "Opportunity Found" di un find_opportunity, come per il
// compilatore (erroriContestoOpportunita): una pratica appena creata non e' quella che l'update seleziona.
test('rilettura: un passo sulla pratica vuole la pratica del trigger o del ramo trovato', async t => {
  const aggiorna = { type: 'update_opportunity', name: 'Aggiorna', status: 'won' };
  const compila = (trigger, passi) => {
    const { esito, templates, workflow } = compilaCaso({ voce: 'update_opportunity', tipo: 'azione', trigger, passi }, inventario);
    assert.deepEqual(esito.errors, []);
    return { templates, triggers: workflow.triggers };
  };
  const contesto = ({ templates, triggers }) => confronta({ actions: templates, triggers }, draft(structuredClone(templates), structuredClone(triggers)))
    .daScegliere.filter(d => d.regola === 'contesto-opportunita').map(d => templates[d.indice].name);
  const fase = { kind: 'pipeline_stage_entered', pipeline: '{{inv.pipeline}}', stage: '{{inv.fase}}' };
  const trova = compila({ kind: 'contact_created' }, [{ type: 'find_opportunity', name: 'Trova', pipeline: '{{inv.pipeline}}', branches: [
    { when: 'found', steps: [aggiorna] }, { when: 'not_found', steps: [{ type: 'add_contact_tag', name: 'Tag', tags: ['{{inv.tag}}'] }] }] }]);

  await t.test('update nel ramo trovato, o con un trigger che porta la pratica', () => {
    assert.deepEqual(contesto(trova), []);
    assert.deepEqual(contesto(compila(fase, [aggiorna])), []);
  });
  await t.test('update nel ramo "non trovato"', () => {
    const x = structuredClone(trova);
    const [trovato, nonTrovato] = x.templates.filter(n => n.type === 'transition');
    [trovato.next, nonTrovato.next] = [nonTrovato.next, trovato.next];
    assert.deepEqual(contesto(x), ['Aggiorna']);
  });
  await t.test('update dopo create_opportunity, con un trigger che non porta la pratica', () => {
    const x = compila(fase, [{ type: 'create_opportunity', name: 'Crea', pipeline: '{{inv.pipeline}}', stage: '{{inv.fase}}' }, aggiorna]);
    x.triggers = [{ type: 'contact_created', name: 'Contatto creato', conditions: [] }];
    assert.deepEqual(contesto(x), ['Aggiorna']);
  });
});

const tipiContenuto = () => new Set(R.vociAzioni().filter(v => v.contenuto).flatMap(tipiGhl));
/** I valori delle chiavi `chiavi` a ogni profondita' degli attributi; con `vuota` le svuota. */
function conChiave(v, chiavi, { vuota = false } = {}, out = []) {
  if (Array.isArray(v)) { v.forEach(x => conChiave(x, chiavi, { vuota }, out)); return out; }
  if (!v || typeof v !== 'object') return out;
  for (const [k, x] of Object.entries(v)) {
    if (chiavi.includes(k)) { out.push(x); if (vuota) v[k] = Array.isArray(x) ? [] : ''; } else conChiave(x, chiavi, { vuota }, out);
  }
  return out;
}

test('registro: ogni passo che senza contenuto non fa niente ha la riga in CONTENUTI, e solo lui', () => {
  const tipi = tipiContenuto();
  assert.ok(tipi.size, 'nessuna voce del registro dichiara "contenuto"');
  for (const t of tipi) assert.ok(S.CONTENUTI[t], `${t}: la voce dichiara "contenuto", serve la riga in CONTENUTI`);
  for (const t of Object.keys(S.CONTENUTI)) assert.ok(tipi.has(t), `CONTENUTI.${t}: nessuna voce del registro con "contenuto" scrive questo tipo`);
});

test('CONTENUTI: il compilatore scrive la chiave, e vuota sui due lati il passo resta da scegliere', () => {
  const voci = R.vociAzioni().filter(x => x.contenuto);
  assert.ok(voci.length, 'nessuna voce del registro dichiara "contenuto"');
  for (const v of voci) for (const tipo of tipiGhl(v)) {
    const casi = casiDellaVoce(v.spec);
    assert.ok(casi.length, `${v.spec}: nessun caso in tests/fixtures/golden-askai/casi/`);
    for (const caso of casi) {
      const { esito, pezzo } = compilaCaso(caso, inventario);
      assert.deepEqual(esito.errors, [], caso.file);
      const i = pezzo.findIndex(t => t.type === tipo);
      const chiavi = S.CONTENUTI[tipo];
      const scelte = azioni => confronta({ actions: azioni }, draft(structuredClone(azioni))).daScegliere.filter(d => d.regola === 'contenuto-vuoto' && d.indice === i);
      assert.ok(conChiave(pezzo[i].attributes, chiavi).some(x => S.stato(x) === 'valore'), `${tipo}: il compilatore non scrive ${chiavi.join(' ne\' ')} (${caso.file})`);
      assert.deepEqual(scelte(pezzo), [], `${caso.file}: base`);
      const vuoto = structuredClone(pezzo);
      conChiave(vuoto[i].attributes, chiavi, { vuota: true });
      assert.equal(scelte(vuoto).length, 1, `${tipo}: ${S.CONTENUTI[tipo].join('/')} vuoti sui due lati (${caso.file})`);
    }
  }
});

// Chiavi di una condizione che non sono sostanza: l'id lo rigenera il server, il title e' l'etichetta
// GHL del field (DERIVATI titolo-condizione).
const NON_SOSTANZA_CONDIZIONE = { id: 'identificativo rigenerato dal server', title: 'etichetta GHL del field' };
const chiaveDi = p => p.split('.').at(-1).replace(/\[\d+\]$/, '');

test('ruoli: nessuna chiave di una condizione del trigger o di if_else cade in altro', () => {
  const altro = [];
  let condizioniViste = 0;
  const controlla = (nome, elemento, valore, percorso) => {
    for (const p of percorsiCon(valore, () => true)) {
      const intero = `${percorso}${p.startsWith('[') ? '' : '.'}${p}`;
      if (NON_SOSTANZA_CONDIZIONE[chiaveDi(intero)]) continue;
      condizioniViste++;
      if (S.ruoloDi({ elemento, percorso: intero }) === 'altro') altro.push(`${nome}: ${elemento}.${intero}`);
    }
  };
  for (const v of R.vociTrigger()) for (const caso of casiDellaVoce(v.kind)) {
    const { pezzo } = compilaCaso(caso, inventario);
    (pezzo?.conditions ?? []).forEach((c, j) => {
      for (const p of percorsiCon(c, () => true).map(p => `conditions[${j}].${p}`))
        if (!NON_SOSTANZA_CONDIZIONE[chiaveDi(p)] && S.ruoloDi({ elemento: 'trigger', percorso: p }) === 'altro') altro.push(`${caso.file}: trigger.${p}`);
    });
  }
  const casiIf = casiDellaVoce('if_else');
  assert.ok(casiIf.length, 'if_else: nessun caso');
  for (const caso of casiIf) {
    const { templates } = compilaCaso(caso, inventario);
    for (const r of templates.filter(t => t.type === 'router')) (r.attributes.branches ?? []).forEach((b, j) => {
      for (const p of percorsiCon(b.segments ?? [], () => true).map(p => `branches[${j}].segments${p.startsWith('[') ? '' : '.'}${p}`))
        if (!NON_SOSTANZA_CONDIZIONE[chiaveDi(p)] && S.ruoloDi({ elemento: 'azione', percorso: p }) === 'altro') altro.push(`${caso.file}: router.${p}`);
    });
  }
  const dir = new URL('./fixtures/askai/sostanza/', import.meta.url);
  for (const file of readdirSync(dir).filter(f => f.endsWith('.json'))) {
    const x = JSON.parse(readFileSync(new URL(file, dir)));
    for (const lato of [...x.giri.map(g => g.candidato), x.readback].filter(Boolean)) {
      for (const t of lato.triggers ?? []) controlla(file, 'trigger', t.conditions ?? [], 'conditions');
      for (const a of lato.actions ?? lato.templates ?? []) if (a.type === 'if_else')
        for (const [j, b] of (a.attributes?.branches ?? []).entries()) controlla(file, 'azione', b.segments ?? [], `branches[${j}].segments`);
    }
  }
  assert.ok(condizioniViste > 0, 'nessuna condizione nelle fixture Ask AI');
  assert.deepEqual([...new Set(altro.map(x => x.replace(/\[\d+\]/g, '[]')))], []);
});

test('struttura: un parent diverso sul server cambia il ramo del passo', () => {
  const x = JSON.parse(readFileSync(new URL('./fixtures/askai/sostanza/accademia-01.json', import.meta.url)));
  const candidato = x.giri.at(-1).candidato;
  assert.equal(confronta(candidato, x.readback).esito, 'conforme');
  const i = candidato.actions.findIndex(a => a.type === 'sms' && a.parent);
  assert.ok(i >= 0, 'la fixture non ha un SMS dentro un ramo');
  const parent = x.readback.templates[i].parent;
  x.readback.templates[i].parent = 'ramo-diverso';
  const c = confronta(candidato, x.readback);
  assert.equal(c.esito, 'perdita');
  assert.deepEqual(c.differenze.filter(d => d.regola === 'struttura').map(d => [d.indice, d.percorso, d.candidato, d.server]),
    [[i, 'parent', candidato.actions[i].parent, 'ramo-diverso']]);
  assert.notEqual(parent, 'ramo-diverso');
});
