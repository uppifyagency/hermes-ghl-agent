// Legge un workflow della location e ne stampa il documento con i passi, in sola lettura.
//
//   node bin/ghl.mjs workflow-leggi --client <slug> --id <workflowId>                 documento e trigger
//   node bin/ghl.mjs workflow-leggi --client <slug> --id <workflowId> --condizioni    solo le condizioni dei rami e delle attese
//
// Serve a vedere cosa il server tiene davvero, per esempio dopo una modifica fatta nella UI.
import { osserva } from '../src/ghl/wf.mjs';
import { condizioniDi } from '../src/run/controllo-consegna.mjs';

const i = process.argv.indexOf('--id');
const id = i >= 0 ? process.argv[i + 1] : null;
if (!id) throw new Error('manca --id <workflowId>');
const { wf, triggers } = await osserva(id);
const templates = wf?.workflowData?.templates || wf?.templates || [];
if (!process.argv.includes('--condizioni')) {
  console.log(JSON.stringify({ wf, triggers }, null, 2));
} else {
  const righe = condizioniDi(templates);
  console.log(JSON.stringify(righe, null, 2));
}
