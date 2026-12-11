import { leggiAlberoWorkflow } from './letture-workflow.mjs';

export async function ensureWorkflowFolder(name, { read, mutate, location }) {
  if (typeof name !== 'string' || !name.trim()) throw new Error('nome cartella obbligatorio');
  const find = (rows) => rows.filter((row) => row.type === 'directory' && row.name === name);
  const existing = find(await leggiAlberoWorkflow(read, location));
  if (existing.length > 1) throw new Error(`cartella ambigua: ${name}`);
  if (existing[0]) return existing[0].id;
  const { risposta } = await mutate({
    metodo: 'POST',
    path: `/workflow/${location}`,
    corpo: () => ({ type: 'directory', parentId: null, name }),
  });
  const id = risposta?.id ?? risposta?.data?.id;
  if (!id) throw new Error(`cartella ${name}: POST senza id`);
  const back = find(await leggiAlberoWorkflow(read, location));
  if (back.length !== 1 || back[0].id !== id || back[0].parentId !== null)
    throw new Error(`cartella ${name}: rilettura non conforme`);
  return id;
}

export async function assertWorkflowFolder(name, id, docParentId, { read, location }) {
  const rows = await leggiAlberoWorkflow(read, location);
  const directories = rows.filter((row) => row.type === 'directory' && row.name === name);
  if (directories.length !== 1) throw new Error(`cartella non risolta univocamente: ${name}`);
  const workflow = rows.find((row) => row.id === id && (row.type ?? 'workflow') === 'workflow');
  const parentId = directories[0].id;
  if (!workflow || workflow.parentId !== parentId || docParentId !== parentId) {
    throw new Error(`workflow ${id}: cartella diversa o non verificata, spostamento rifiutato`);
  }
  return parentId;
}
