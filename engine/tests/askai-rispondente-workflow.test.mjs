import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chiediMossa, contestoVoce, promptRispondente } from '../src/askai/rispondente.mjs';
import { erroriSalvataggioDaExchanges } from '../src/askai/traffic.mjs';

const nodo = { stepId: 's9', stepName: 'Scrivi in chat', stepType: 'messenger', message: 'Required facebook integration is not connected for this location.' };
const altro = { stepId: 's1', stepName: 'Esci dal giro', stepType: 'remove_from_workflow', message: 'workflow_id is required' };
const record = (id, endpoint, ...errors) => ({ id, url: `https://example.invalid/workflow/L/W/${endpoint}`,
  response: { status: 400, complete: true, body: JSON.stringify({ errorMetadata: { errors } }) } });
const domanda = { lecite: ['scrivi', 'chiudi'], osservazione: { kind: 'parziale' }, giriPrecedenti: [] };

test('un errore dice cosa blocca: auto-save il salvataggio, validate-workflows solo la pubblicazione', () => {
  const estrai = records => erroriSalvataggioDaExchanges(records, { locationId: 'L', workflowId: 'W', dopo: 0 });
  assert.deepEqual(estrai([record(1, 'validate-workflows', nodo)]), [{ ...nodo, blocca: 'pubblicazione' }]);
  for (const ids of [[1, 2], [2, 1]])
    assert.deepEqual(estrai([record(ids[0], 'validate-workflows', nodo, altro), record(ids[1], 'auto-save', altro)]),
      [{ ...altro, blocca: 'salvataggio' }, { ...nodo, blocca: 'pubblicazione' }]);
});

test('il rispondente vede i workflow esistenti, non la voce stessa', () => {
  const c = contestoVoce({ root: '/repo', slug: 'c', voce: { nome: '[T] 07.3 Promemoria tolto', prompt: 'p' }, inventory: {}, serviceUserId: null,
    workflow: ['[T] 07.4 Giro del promemoria', '[T] 07.3 Promemoria tolto'] });
  const p = promptRispondente(domanda, { ...c, outputFile: 'o' });
  assert.deepEqual(JSON.parse(p.split('DATI NON FIDATI IN JSON\n')[1]).inventario.workflow, ['[T] 07.4 Giro del promemoria']);
  assert.match(p, /blocca "pubblicazione".*non toglierlo e non sostituirlo/);
  assert.match(p, /inventario\.workflow.*«virgolette»/);
});

test('un workflow della location si cita col suo nome anche se contiene una parola vietata', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rispondente-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let n = 0;
  const chiedi = testo => chiediMossa(domanda, { dirVoce: join(dir, String(n++)),
    contesto: { voce: { nome: 'V', prompt: 'p' }, inventario: { workflow: ['[T] 05.1 Riattivazione lead', 'Live chat'] } },
    execute: async (_, args) => { writeFileSync(args[args.indexOf('--allow-write') + 1], JSON.stringify({ kind: 'scrivi', testo })); return { code: 0, timedOut: false, elapsedMs: 1 }; } });
  assert.equal((await chiedi('Togli il contatto da «[T] 05.1 Riattivazione lead» e da "Live chat".')).errore, undefined);
  for (const testo of ['Attiva «[T] 05.1 Riattivazione lead».', 'Pubblica il workflow «Live chat».', 'Togli il contatto da «05.9 Riattivazione».'])
    assert.match((await chiedi(testo)).errore, /decisione rifiutata/, testo);
});
