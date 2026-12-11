import test from 'node:test';
import assert from 'node:assert/strict';
import { previewText } from '../src/run/preview.mjs';
test('preview distingue risorse pianificate, pendenti e prova precedente',()=>{
 const text=previewText({run:'B',plan:[{}],workflowResults:[{applicable:false}],plannedResources:[{kind:'calendar',name:'Consulenza'}],manual:['Collegare WhatsApp'],openQuestions:['Mittente da scegliere'],errors:['Campo mancante']});
 assert.ok(text.includes('Workflow pianificati: 1'));assert.ok(text.includes('Workflow bloccati: 1'));
 assert.ok(text.includes('- [ ] calendar: Consulenza'));assert.ok(text.includes('- [ ] Collegare WhatsApp'));
 assert.ok(text.includes('Nessuna scrittura CRM'));assert.ok(text.includes('separata dalla consegna'));
});
