import { IntakeConflict } from './conflict.mjs';
import { config } from '../config.mjs';
import { sourceAdapter } from '../adapters/source.mjs';
import { assertIntakeSourceNames, assertLocationId } from './client-intake.mjs';
import { assertSameDocument, classificaFonte } from './document-identity.mjs';
import { isIntakeCandidateName } from './source-names.mjs';

// The configured source (Google Drive via rclone, or a local folder): src/adapters/source.mjs.
const rcloneDefault = (args) => sourceAdapter(config()).run(args, { maxBuffer: 50 * 1024 * 1024 });
const allowed = new Set(['01-da-implementare:02-in-corso', '02-in-corso:01-da-implementare', '02-in-corso:03-fatto']);
export function transitionIntakeDrive({ intake, from, to, run = rcloneDefault }) {
  if (!allowed.has(`${from}:${to}`)) throw new Error('Transizione Drive intake non ammessa.');
  assertIntakeSourceNames({ folderName: intake.remoteFolder, fileName: intake.originalFile });
  const folder = stage => stage === '01-da-implementare' ? intake.intakeFolder ?? intake.remoteFolder : intake.remoteFolder;
  assertIntakeSourceNames({ folderName: folder(from), fileName: intake.originalFile });
  assertLocationId(intake.locationId);
  if (!/^[a-f0-9]{64}$/.test(intake.markdownSha256 ?? '')) throw new Error('Hash markdown sorgente intake mancante/non valido.');
  const list = stage => JSON.parse(String(run(['lsjson', `fonte:${stage}/`, '--dirs-only']))).filter(entry => entry.Name === folder(stage));
  const readState = () => ({ source: list(from), destination: list(to) });
  const before = readState();
  if (intake.intakeFolder && from === '01-da-implementare' && list('03-fatto').length) throw new IntakeConflict('Cartella destinazione in 03-fatto gia occupata: nuova run rifiutata.');
  if (before.source.length > 1 || before.destination.length > 1) throw new Error('Cartella Drive ambigua: duplicati di nome.');
  if (!before.source.length && !before.destination.length) throw new Error('Cartella Drive mancante in sorgente e destinazione.');
  if (before.source.length && before.destination.length) throw new IntakeConflict('Cartella presente in entrambe le fasi: non unisco documenti.', { driveStage: from });
  if (intake.folderId && [...before.source, ...before.destination].some(entry => entry.ID !== intake.folderId)) throw new IntakeConflict('ID cartella Drive diverso dalla richiesta verificata.', { driveStage: before.source.length ? from : to });
  const checkDocument = stage => {
    const data = run(['cat', `fonte:${stage}/${folder(stage)}/${intake.originalFile}`]);
    assertSameDocument({ bytes: data, fileName: intake.originalFile, intake });
  };
  if (before.source.length) {
    checkDocument(from);
    run(['move', `fonte:${from}/${folder(from)}`, `fonte:${to}/${folder(to)}`, '--delete-empty-src-dirs']);
  }
  const after = readState();
  if (after.source.length && after.destination.length === 1) throw new IntakeConflict('Cartella presente in entrambe le fasi dopo lo spostamento: non unisco documenti.', { driveStage: to });
  if (after.source.length || after.destination.length !== 1) throw new Error('Spostamento Drive non confermato: riprendere la stessa transizione.');
  if (intake.folderId && after.destination[0].ID !== intake.folderId) throw new IntakeConflict('ID cartella Drive cambiato dopo lo spostamento.', { driveStage: to });
  checkDocument(to);
  return { remoteFolder: intake.remoteFolder, from, to, status: before.source.length ? 'moved_verified' : 'already_moved_verified', destinationId: after.destination[0].ID ?? null };
}

/**
 * Riporta in 01 la cartella di una run chiusa (src/turno/chiusura.mjs). Cerca per ID Drive, mai per
 * nome: una cartella rinominata a mano in 02 resta la stessa. Non rilegge il documento: la run e'
 * chiusa proprio perche' e' cambiato, o perche' una persona lo ha scartato, e lo giudica l'intake.
 * Con una cartella omonima gia' in 01 non unisce niente: lascia la vecchia in 02 col nome d'archivio.
 * Lo stesso per una run chiusa da una richiesta nuova in 01: il suo documento vecchio, rimesso in 01,
 * riaprirebbe la run nuova.
 * Un passo per chiamata; chi chiama ripete finche' vede in_01, archiviata o assente.
 * @returns {{dove:'in_01'|'archiviata'|'assente'|'spostata'|'accantonata'}}
 */
export function restituisciCartellaChiusa({ chiusura, run = rcloneDefault }) {
  const { id, nome02, nome01, nomeArchivio } = chiusura.cartella;
  for (const folderName of [nome01, nomeArchivio]) assertIntakeSourceNames({ folderName, fileName: 'documento.txt' });
  const cartelle = stage => JSON.parse(String(run(['lsjson', `fonte:${stage}/`, '--dirs-only'])));
  const sua = entry => id ? entry.ID === id : entry.Name === nome02;
  const in01 = cartelle('01-da-implementare');
  if (id && in01.some(sua)) return { dove: 'in_01' };
  const in02 = cartelle('02-in-corso');
  const mie = in02.filter(sua);
  if (mie.length > 1) throw new Error(`Cartella Drive ambigua in 02-in-corso: ${mie.length} cartelle "${nome02}" e nessun ID nel checkpoint.`);
  if (!mie.length) return { dove: !id && in01.some(entry => entry.Name === nome01) ? 'in_01' : 'assente' };
  const [cartella] = mie;
  assertIntakeSourceNames({ folderName: cartella.Name, fileName: 'documento.txt' });
  if (cartella.Name === nomeArchivio) return { dove: 'archiviata' };
  if (chiusura.motivo === 'richiesta_nuova_in_01' || in01.some(entry => entry.Name === nome01)) {
    if (in02.some(entry => entry.Name === nomeArchivio)) throw new IntakeConflict(`Nome d'archivio gia' occupato in 02-in-corso: "${nomeArchivio}".`, { driveStage: '02-in-corso' });
    run(['move', `fonte:02-in-corso/${cartella.Name}`, `fonte:02-in-corso/${nomeArchivio}`, '--delete-empty-src-dirs']);
    return { dove: 'accantonata' };
  }
  // Il BLOCCATO.md della run chiusa non vale per la richiesta che riparte da 01.
  try { run(['deletefile', `fonte:02-in-corso/${cartella.Name}/BLOCCATO.md`]); } catch {}
  run(['move', `fonte:02-in-corso/${cartella.Name}`, `fonte:01-da-implementare/${nome01}`, '--delete-empty-src-dirs']);
  const dopo = cartelle('01-da-implementare').filter(entry => entry.Name === nome01);
  if (dopo.length !== 1 || (id && dopo[0].ID !== id)) throw new Error('Spostamento in 01-da-implementare non confermato: lo ripete il prossimo tick.');
  return { dove: 'spostata' };
}

/**
 * La fonte di una run su Drive, classificata contro la ricevuta (classificaFonte). Un originale
 * tolto e sostituito da un solo altro documento ammesso, anche con un nome diverso, e' quello: e'
 * cosi' che una persona carica la versione corretta. null se il checkpoint non dice dove sta, se
 * Drive o il parser non rispondono, o se i sostituti sono zero o piu' di uno: nessuna prova.
 */
export function fonteSuDrive(t, { stage = t?.observedDriveStage ?? '02-in-corso', run = rcloneDefault } = {}) {
  if (!t?.drive?.cartella || !t.drive.originale || !t.intake) return null;
  const cartella = `fonte:${stage}/${t.drive.cartella}/`;
  let fileName = t.drive.originale, bytes;
  try { bytes = run(['cat', cartella + fileName]); } catch {
    try {
      const files = JSON.parse(String(run(['lsjson', cartella]))).filter(file => !file.IsDir);
      const documenti = files.map(file => file.Name).filter(isIntakeCandidateName);
      if (files.some(file => file.Name === t.drive.originale) || documenti.length !== 1) return null;
      [fileName] = documenti;
      bytes = run(['cat', cartella + fileName]);
    } catch { return null; }
  }
  return classificaFonte({ bytes, fileName, intake: t.intake });
}
