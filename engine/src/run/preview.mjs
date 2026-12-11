import { join } from 'node:path';
import { writeArtifactText } from './manifest.mjs';
import { riferimentiAperti } from '../compile/campi.mjs';
export function previewText(plan) {
  // Campi che il setup di questa run crea: la chiave del merge tag esiste solo dopo il POST.
  const campi = [...new Set(riferimentiAperti((plan.plan || []).map(w => w.steps)))];
  return ['# Preview della run ' + plan.run, '', 'Nessuna scrittura CRM eseguita da questa preview.',
    'Gli ID planned: descrivono risorse dichiarate, non asset già esistenti.',
    '', 'Workflow pianificati: ' + plan.plan.length,
    'Workflow bloccati: ' + (plan.workflowResults || []).filter(row => !row.applicable).length,
    '', '## Risorse da creare', '',
    ...(plan.plannedResources || []).map(row => '- [ ] ' + row.kind + ': ' + row.name),
    ...(campi.length ? ['', "## Campi risolti all'apply", '', ...campi.map(nome => '- [[CAMPO: ' + nome + ']]')] : []),
    '', '## Configurazioni umane pendenti', '',
    ...(plan.openQuestions || []).map(row => '- [ ] ' + row),
    ...(plan.manual || []).map(row => '- [ ] ' + row),
    '', '## Errori della compilazione', '',
    ...(plan.errors || []).map(row => '- ' + row),
    '', 'Questa preview è separata dalla consegna della precedente apply.'].join('\n') + '\n';
}
export function writePreview(artifactsDir, plan) {
  const path = join(artifactsDir, `preview.run-${plan.run}.md`);
  writeArtifactText(path, previewText(plan));
  return path;
}
