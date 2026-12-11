// La consegna di una voce chiusa dal dialogo: residui verbatim in checklist, e
// "domanda saltata" solo quando una domanda c'e' stata davvero.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.GHL_CLIENT = 'dialogo-fixture';
process.env.GHL_LOCATION_ID = 'FIXTURELOCATION0002';

const { motivoVuoto, todoWorkflow, statoConsegna, componi, componiSlack } = await import('../src/run/deliver-askai.mjs');
const { esitiRiserva } = await import('../src/run/riserva-askai.mjs');

const pendenza = { id: 'req_01', testo: 'Crea il tag nuovo "dlg1019 accademia acquistata".', disposizione: 'unsupported', motivo: 'Il tag non puo\' essere creato come risorsa autonoma qui.' };
const daConfigurare = { id: 'req_02', testo: 'Avvisa il titolare.', disposizione: 'setup_required', motivo: 'Scegliere in UI l\'utente da avvisare.' };
const chiusa = { n: 1, nomeRichiesto: 'V', nomeDalBuilder: 'V', nomeRispettato: true, id: 'wf-1', ok: true, esito: 'ok', steps: 8, status: 'draft', triggers: [{ type: 'opportunity_status_changed' }], stepTypes: ['if_else'], pendenze: [pendenza], dialogo: { stato: 'chiusa-con-pendenze' } };

test('una pendenza che non e\' setup_required e\' logica non costruita: workflow presente, consegna non completa, voce di riserva non chiusa', () => {
  assert.equal(motivoVuoto(chiusa), null, 'non e\' un vuoto da rigenerare');
  const stato = statoConsegna({ promptTotali: 1, workflows: [chiusa] });
  assert.equal(stato.completo, false, 'una logica lasciata da fare a mano non e\' una consegna completa');
  assert.deepEqual([stato.N, stato.M, stato.vuoti], [1, 1, []]);
  assert.equal(statoConsegna({ promptTotali: 1, workflows: [{ ...chiusa, pendenze: [] }] }).completo, true);
  const todo = todoWorkflow(chiusa).map(item => item.testo);
  assert.ok(todo.some(testo => testo.startsWith('Costruire a mano in `V` (unsupported)') && testo.includes(pendenza.motivo) && testo.includes(pendenza.testo)), todo.join('\n'));
  const [riga] = esitiRiserva({ items: [{ name: 'V', source_section: 'righe 1-2', reason: 'r' }] }, { workflows: [chiusa] });
  assert.equal(riga.chiusa, false);
  assert.match(riga.motivo, /^Ask AI ha salvato il workflow ma non ha costruito 1 requisiti della fonte: \(unsupported\) /);
});

test('una voce con sole configurazioni setup_required resta chiusa e completa: le configurazioni vanno in checklist', () => {
  const configurata = { ...chiusa, pendenze: [daConfigurare] };
  assert.equal(statoConsegna({ promptTotali: 1, workflows: [configurata] }).completo, true);
  const todo = todoWorkflow(configurata).map(item => item.testo);
  assert.ok(todo.includes(`Configurare in review in \`V\` (setup_required): ${daConfigurare.motivo} Fonte: «${daConfigurare.testo}»`), todo.join('\n'));
  const [riga] = esitiRiserva({ items: [{ name: 'V', source_section: 'righe 1-2', reason: 'r' }] }, { workflows: [configurata] });
  assert.equal(riga.chiusa, true);
  assert.deepEqual(riga.pendenze, [daConfigurare]);
});

test('setup_required dice "domanda saltata" solo con una domanda vista', () => {
  const vuota = { n: 1, nomeRichiesto: 'V', id: null, ok: false, causa: 'setup_required' };
  assert.doesNotMatch(motivoVuoto({ ...vuota, domandeViste: 0 }), /domanda saltata/);
  assert.match(motivoVuoto({ ...vuota, domandeViste: 1 }), /^domanda saltata: requisito setup_required/);
});

test('un dialogo aperto ha la sua frase e non e\' un vuoto da rigenerare da zero', () => {
  assert.match(motivoVuoto({ n: 1, nomeRichiesto: 'V', id: null, ok: false, causa: 'dialogo-aperto' }), /la ripresa continua lo stesso workflow \(causa `dialogo-aperto`\)/);
});

test('la consegna con una riserva chiusa: setup_required resta completa in checklist, ogni altra disposizione e\' parziale', async () => {
  const { calcolaStatoConsegna, rigaRiserva, vociDaFareRiserva } = await import('../src/run/deliver.mjs');
  const items = { items: [{ name: 'V', source_section: 'righe 1-2', reason: 'r' }] };
  const stato = (workflow) => {
    const riserva = esitiRiserva(items, { workflows: [workflow] });
    return calcolaStatoConsegna({ righe: riserva.map(rigaRiserva), applied: [], review: {}, riserva });
  };
  assert.equal(stato({ ...chiusa, pendenze: undefined, dialogo: { stato: 'chiusa' } }).stato, 'completa');
  const configurata = stato({ ...chiusa, pendenze: [daConfigurare] });
  assert.equal(configurata.stato, 'completa');
  assert.deepEqual(vociDaFareRiserva(configurata), [`Configurare in review in V (setup_required): ${daConfigurare.motivo} Fonte: «${daConfigurare.testo}»`]);
  for (const disposizione of ['unsupported', 'not_applied', 'failed_after_retries']) {
    const nonCostruita = stato({ ...chiusa, pendenze: [daConfigurare, { ...pendenza, disposizione }] });
    assert.equal(nonCostruita.stato, stato({ ...chiusa, ok: false, esito: 'vuoto', steps: 0, pendenze: undefined }).stato, `${disposizione}: come una voce tentata e non chiusa`);
    assert.deepEqual([nonCostruita.partialRun, nonCostruita.riservaFallita.length, nonCostruita.riservaDaConfigurare.length], [true, 1, 1], disposizione);
    const [voce, configurazione, ...altro] = vociDaFareRiserva(nonCostruita);
    assert.ok(voce.startsWith(`V: Ask AI ha salvato il workflow ma non ha costruito 1 requisiti della fonte: (${disposizione})`) && voce.includes(pendenza.testo), voce);
    assert.match(voce, /in piu' 1 configurazioni da scegliere in review/);
    assert.deepEqual([configurazione, altro], [`Configurare in review in V (setup_required): ${daConfigurare.motivo} Fonte: «${daConfigurare.testo}»`, []], 'la configurazione resta alla persona anche se la voce non e\' chiusa');
  }
});

test('una voce salvata con passi e non chiusa tiene id e trigger nella riga di consegna; una senza passi no', async () => {
  const { rigaRiserva } = await import('../src/run/deliver.mjs');
  const items = { items: [{ name: 'V', source_section: 'righe 1-2', reason: 'r' }] };
  const [salvata] = esitiRiserva(items, { workflows: [chiusa] }).map(rigaRiserva);
  assert.deepEqual([salvata.simbolo, salvata.id, salvata.steps, salvata.trigger], ['✗', 'wf-1', 8, 'opportunity_status_changed']);
  const [vuota] = esitiRiserva(items, { workflows: [{ ...chiusa, ok: false, esito: 'vuoto', steps: 0, pendenze: undefined }] }).map(rigaRiserva);
  assert.deepEqual([vuota.simbolo, vuota.id], ['✗', null]);
  const [cancellata] = esitiRiserva(items, { workflows: [{ ...chiusa, ok: false, causa: 'senza-trigger', pendenze: undefined, guscioCancellato: true }] }).map(rigaRiserva);
  assert.deepEqual([cancellata.simbolo, cancellata.id], ['✗', null], 'un guscio cancellato dalla lane non si linka');
  for (const status of [null, undefined]) {
    const [nonDraft] = esitiRiserva(items, { workflows: [{ ...chiusa, status }] }).map(rigaRiserva);
    assert.equal(nonDraft.id, null, `status ${status}: la lane non l'ha riletto draft, la consegna non lo linka come draft`);
  }
});

test('la consegna Ask AI con logica non costruita ha un solo stato, INCOMPLETO, nel documento e su Slack', () => {
  const referto = { client: 'dialogo-fixture', run: 'AI9', locationId: 'FIXTURELOCATION0002', riusciti: 1, stepGenerati: 8, promptTotali: 1, workflows: [chiusa] };
  const testo = componi(referto);
  assert.doesNotMatch(testo, /PRONTO PER REVISIONE UMANA|PARZIALE/);
  assert.match(testo, /^Stato: INCOMPLETO: 1\/1 workflow con passi, 1 con requisiti che Ask AI non ha costruito\.$/m);
  assert.match(testo, /^- 01\. V: 1 requisiti della fonte che Ask AI non ha costruito, nella checklist sotto\.$/m);
  const checklist = testo.slice(testo.indexOf('## Checklist'));
  assert.ok(checklist.includes(`- [ ] Costruire a mano in \`V\` (unsupported): ${pendenza.motivo} Fonte: «${pendenza.testo}»`), checklist);
  const slack = componiSlack(referto);
  assert.match(slack, /^⚠️ INCOMPLETO/);
  assert.match(slack, /^Stato: INCOMPLETO — 1\/1 workflow con passi, 1 con requisiti che Ask AI non ha costruito;/m);
  assert.doesNotMatch(slack, /PARZIALE/);
  assert.match(slack, /^- 01\. V: 1 requisiti della fonte che Ask AI non ha costruito$/m);
});

test('la consegna Ask AI con sole configurazioni setup_required e\' pronta, con le configurazioni in checklist', () => {
  const referto = { client: 'dialogo-fixture', run: 'AI9', locationId: 'FIXTURELOCATION0002', riusciti: 1, stepGenerati: 8, promptTotali: 1, workflows: [{ ...chiusa, pendenze: [daConfigurare] }] };
  const testo = componi(referto);
  assert.match(testo, /^Stato: PRONTO PER REVISIONE UMANA/m);
  assert.ok(testo.slice(testo.indexOf('## Checklist')).includes(`- [ ] Configurare in review in \`V\` (setup_required): ${daConfigurare.motivo}`));
  assert.match(componiSlack(referto), /^✅ Consegna/);
});

test('con una voce mancante e logica non costruita la consegna resta INCOMPLETO e le elenca entrambe', () => {
  const testo = componi({ client: 'dialogo-fixture', run: 'AI9', locationId: 'FIXTURELOCATION0002', riusciti: 1, stepGenerati: 8, promptTotali: 2, workflows: [chiusa] });
  assert.match(testo, /^Stato: INCOMPLETO: 1\/2 workflow con passi, 1 con requisiti che Ask AI non ha costruito\.$/m);
  assert.match(testo, /^- 01\. V: 1 requisiti della fonte che Ask AI non ha costruito, nella checklist sotto\.$/m);
});
