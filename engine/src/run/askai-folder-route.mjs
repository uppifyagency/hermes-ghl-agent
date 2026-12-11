import { createHash } from 'node:crypto';
export function workflowCreationBody(url, method, body, { location, parentId }) {
  const parsed = new URL(url);
  if (
    method !== 'POST' ||
    parsed.hostname !== 'backend.leadconnectorhq.com' ||
    parsed.pathname !== `/workflow/${location}`
  )
    return null;
  // La UI crea il workflow senza `type`; si rifiuta solo un tipo diverso, come una cartella.
  if (!body || (body.type !== undefined && body.type !== 'workflow')) throw new Error('POST Ask AI inatteso: solo la creazione di un workflow');
  return { ...body, parentId };
}

export function verifyAskAiFolder(result, { row, parentId, intercepted }) {
  if (intercepted !== 1 || !row || row.parentId !== parentId) {
    result.ok = false;
    throw new Error('cartella Ask AI non confermata dalla rilettura');
  }
  result.parentId = parentId;
  return result;
}

export function askAiFolders(prompts, text, { reserve, priorManifest } = {}) {
  if (reserve?.workflowLayout && !reserve.workflowLayout.legacy) {
    const expected = reserve.items || [];
    if (
      createHash('sha256').update(text).digest('hex') !== reserve.promptSha256 ||
      expected.length !== prompts.length ||
      expected.some(
        (item, index) =>
          item.name !== prompts[index].nomeRichiesto ||
          typeof item.folderName !== 'string' ||
          !item.folderName.trim(),
      )
    ) {
      throw new Error('prompt e cartelle della riserva non corrispondono alla ricevuta');
    }
  }
  return new Map(
    prompts.map((prompt) => [
      prompt.nomeRichiesto,
      reserve
        ? (reserve.items.find((item) => item.name === prompt.nomeRichiesto)?.folderName ?? null)
        : priorManifest && !priorManifest.workflowFolders
          ? null
          : 'Altre automazioni',
    ]),
  );
}
