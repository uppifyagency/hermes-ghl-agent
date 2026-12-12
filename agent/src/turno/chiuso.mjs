import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual, parseEnv } from 'node:util';
import { completedRunErrors, loadManifest } from '@hermes-ghl-agent/engine';
import { recoveryAction } from './lifecycle.mjs';
import { classificaFonte } from '../intake/document-identity.mjs';
import { fonteDopoConsegna, runChiusa } from './chiusura.mjs';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/**
 * Un cliente consegnato resta chiuso finche' Drive tiene la review, l'originale e le note che
 * avevamo provato. Se l'elenco remoto e le attese non sono cambiati non scarica niente;
 * altrimenti riscarica e confronta la review per byte e l'originale per markdown,
 * e registra la nuova prova se regge. Un originale diverso (classificaFonte) non riapre la
 * consegna: resta valida per la versione consegnata, e `t.fonteDopoConsegna` registra la nuova.
 *
 * `cat(percorso)` restituisce i byte del file remoto. Ritorna null se la chiusura regge,
 * 'finish' se la consegna va rifatta.
 */
export function verificaChiuso(t, stage, folder, remoteFiles, { root, cat, salva }) {
  const name = t.fasi.consegna.file?.split('/').pop();
  const documento = readFileSync(join(root, 'client-docs', t.slug, 'documento-operativo.md'), 'utf8');
  const closedProof = {
    files: remoteFiles.filter(file => [name, t.drive.originale, 'NOTE.md'].includes(file.Name))
      .map(file => [file.Name, file.ID, file.Size, file.ModTime, file.Hashes?.md5 ?? null]).sort((a, b) => a[0].localeCompare(b[0])),
    expected: [t.reviewFileId, t.fasi.consegna.sha256, t.intake.markdownSha256, t.reviewRecipientSourceSha256, sha256(documento)],
  };
  if (isDeepStrictEqual(t.closedProof, closedProof)) {
    // Drive elenca di nuovo i file gia' provati: il documento consegnato e' tornato.
    if (fonteDopoConsegna(t, { esito: 'uguale' }, {})) salva(t);
    return null;
  }
  if (isDeepStrictEqual(t.fonteDopoConsegna?.prova, closedProof)) return null;
  const remoto = (file) => `fonte:${stage}/${folder.Name}/${file}`;
  let fonte = null;
  try { fonte = classificaFonte({ bytes: cat(remoto(t.drive.originale)), fileName: t.drive.originale, intake: t.intake }); } catch {}
  // La review consegnata si ripara anche dopo un documento cambiato: la consegna resta quella.
  const proof = remoteFiles.filter(file => file.Name === name && file.ID === t.reviewFileId);
  if (proof.length !== 1 || sha256(cat(remoto(name))) !== t.fasi.consegna.sha256) return 'finish';
  if (fonte?.esito === 'diversa') {
    if (fonteDopoConsegna(t, fonte, { at: new Date().toISOString(), prova: closedProof })) salva(t);
    return null;
  }
  const notes = remoteFiles.filter(file => file.Name === 'NOTE.md' && !file.IsDir);
  const text = notes.length === 1 ? cat(remoto('NOTE.md')).toString('utf8') : '';
  if (!fonte || t.reviewRecipientSourceSha256 !== sha256(documento + '\n' + text)) return 'finish';
  fonteDopoConsegna(t, fonte, {});
  t.closedProof = closedProof;
  salva(t);
  return null;
}

/**
 * Perche' la run `run` di `t` non e' provata completa, dal manifest e dallo spec della run.
 * Lancia se lo spec manca: e' quello che ha riaperto gradiente il 04/10.
 */
export function completionErrors(t, { root, run = t.run }) {
  const manifest = loadManifest(join(root, 'artifacts', t.slug, `run-manifest.run-${run}.json`));
  if (!manifest) return [`run-manifest.run-${run}.json assente o illeggibile`];
  const env = join(root, 'clients', `${t.slug}.env`);
  return completedRunErrors(manifest, { root, client: t.slug, location: t.intake.locationId,
    companyId: existsSync(env) ? parseEnv(readFileSync(env, 'utf8')).GHL_COMPANY_ID : undefined, run,
    specSha256: sha256(readFileSync(join(root, 'specs', `${t.slug}.run-${run}.json`))) });
}

/** L'azione che il tick sceglie su un checkpoint prima di rileggere Drive: null se la chiusura regge. */
export function azioneChiusura(t, { root }) {
  if (runChiusa(t)) return { action: null, errori: [] };
  const action = recoveryAction(t);
  if (action) return { action, errori: [] };
  try {
    const errori = completionErrors(t, { root });
    return { action: errori.length ? 'finish' : null, errori };
  } catch (e) { return { action: 'finish', errori: [e.message] }; }
}
