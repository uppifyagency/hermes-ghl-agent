import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

// Lo spec come lo scrive il writer strutturato: propose_requirement per ogni requisito e, se
// completo, finish_authoring di scripts/authoring-fragments.py, serializzati come in
// hermes-file-writer.py. Un test che riprende lo spec deve partire da file che il writer accetta.
const FRAGMENTS = resolve(import.meta.dirname, '../../scripts/authoring-fragments.py');
const WRITE = `import json, runpy, sys
F = runpy.run_path(sys.argv[1])
b, rows, complete = json.loads(sys.argv[2]), json.loads(sys.argv[3]), sys.argv[4] == "1"
spec = F["load_spec"](b, None)
for row in rows:
    spec, _ = F["propose"](b, spec, {**row, "expectedRevision": None})
if complete:
    spec = F["finish"](b, spec, {})
print(json.dumps(spec, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False))`;

export function structuredSpec(binding, requirements, { complete = true } = {}) {
  const written = spawnSync('python3', ['-I', '-c', WRITE, FRAGMENTS, JSON.stringify(binding), JSON.stringify(requirements), complete ? '1' : '0'], { encoding: 'utf8' });
  if (written.status !== 0) throw new Error('spec strutturato di prova: ' + written.stderr);
  return written.stdout;
}

export const requirement = (id, workflows, sourceLines) => ({ id, source_lines: sourceLines, text: 'requisito ' + id, kind: 'requirement',
  disposition: 'executable', depends_on: [], setup: {}, workflows, askai_reserve: [], manual_checklist: [], open_questions: [] });

// La review per requisito che il revisore scrive per uno spec strutturato: binding letto dal prompt,
// una decisione per ogni requisito del ledger. `decide(item)` restituisce [decisione, motivo].
export function reviewV3(prompt, spec, decide = () => ['approved', 'coperto dalla fonte']) {
  const bound = JSON.parse(prompt.match(/Binding obbligatorio: (.*)\n/)[1]);
  return JSON.stringify({ version: 3, ...bound, globalIssues: [], requirements: spec.authoring_progress.items.filter(item => item.kind === 'requirement')
    .map(item => { const [decision, reason] = decide(item); return { id: item.id, sourceLines: item.source_lines, decision, reason }; }) });
}
