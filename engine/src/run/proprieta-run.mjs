// Cosa ha scritto una run, letto dai file che la run stessa ha lasciato. Serve a
// `reset-owned` (scripts/reset-owned.mjs) e non tocca la rete: il controllo dal vivo
// (draft, trigger attivi, dati reali) lo fa lo script sui bersagli che escono da qui.
//
// Due lane, due prove di ownership:
//
//   - la pipeline (`implement`): applied.run-<RUN>.json e' un ARRAY di righe workflow
//     (src/run/run.mjs, `daScrivere`), senza busta {client, locationId}: ogni riga porta
//     `nostro` (true se scritta o ricordata da questa run, false se e' un workflow
//     preesistente lasciato stare) e l'`id`. L'identita' del file — che il documento
//     stesso non porta — viene da run-manifest.run-<RUN>.json (vedi `fileDellaRun`).
//     setup.run-<RUN>.json porta invece la busta: calendari, form, campi, fasi, custom
//     value;
//   - Ask AI (`askai-run`, applied con `generatore: "ask-ai"`): applied.workflows[].id
//     piu' gli id che le cartelle del prompt provano, askai/<RUN>/<prompt>/ con
//     readback.json, traffico.json, tentativo-*/ e history/*/. Il builder crea un
//     workflow per tentativo, e un tentativo fallito non finisce in applied (id null,
//     "lista workflow sovrapposta"): senza le cartelle quei workflow restano sulla
//     location. Non c'e' setup.run-<RUN>.json: Ask AI non crea asset.
//
// Fino al 23/09/2026 questo file trattava ENTRAMBE le lane come se applied fosse sempre
// un oggetto con `client`/`locationId`/`workflows`: vero per Ask AI, mai vero per la
// pipeline (che scrive un array nudo). Ogni run della pipeline reale si fermava con
// "applied.run-<RUN>.json e' di undefined/undefined" — reset-owned non aveva mai
// funzionato su una run vera della pipeline, solo sui fixture dei test che scrivevano
// la busta sbagliata.
//
// Un id trovato solo nella lista della location o nel testo di un errore non entra:
// la prova e' un file scritto dalla run per QUEL prompt.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { loadManifest, manifestFile, sha256File } from './manifest.mjs';

const leggi = (file) => JSON.parse(readFileSync(file, 'utf8'));
const cartella = (p) => existsSync(p) && statSync(p).isDirectory();
const ID = /^[A-Za-z0-9-]{8,64}$/;

/**
 * L'id del workflow dal traffico catturato di un tentativo: la validate-workflows che
 * la UI chiama sul workflow che il builder ha appena riempito.
 */
export function idDaTraffico(file) {
  if (!existsSync(file)) return null;
  try {
    const rows = leggi(file);
    for (const row of rows) {
      const fromPath = String(row?.u || '').match(/\/workflow\/[^/]+\/([A-Za-z0-9-]+)\/validate-workflows/);
      if (fromPath) return fromPath[1];
      if (/\/validate-workflows(?:\?|$)/.test(String(row?.u || ''))) {
        const fromBody = String(row?.b || '').match(/"_id":"([A-Za-z0-9-]+)"/);
        if (fromBody) return fromBody[1];
      }
    }
  } catch { /* artifact incompleto: il workflow resta da verificare */ }
  return null;
}

/**
 * Gli id che la lane ha provato suoi in un tentativo: `idNostri` di esito.json, i nuovi
 * workflow che compaiono nel traffico di creazione catturato. Copre il guscio nato da
 * una creazione dopo la quale il builder non si e' mai aperto (harbor-sofas, 27/10/2026):
 * nessuna validate-workflows, nessun readback, ma una ricevuta di creazione.
 */
export function idDaEsito(file) {
  if (!existsSync(file)) return [];
  try {
    const ids = leggi(file)?.idNostri;
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && ID.test(id)) : [];
  } catch { return []; }
}

function idDaReadback(file) {
  if (!existsSync(file)) return null;
  try { return leggi(file)?.id || null; } catch { return null; }
}

/** Le cartelle di cattura di un prompt: la sua, i tentativi, la history. */
export function catture(dir) {
  const out = [dir];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    if (/^tentativo-\d+$/.test(e.name)) out.push(join(dir, e.name));
    if (e.name === 'history') {
      for (const h of readdirSync(join(dir, 'history'), { withFileTypes: true })) {
        if (!h.isDirectory()) continue;
        out.push(join(dir, 'history', h.name));
        for (const t of readdirSync(join(dir, 'history', h.name), { withFileTypes: true })) {
          if (t.isDirectory() && /^tentativo-\d+$/.test(t.name)) out.push(join(dir, 'history', h.name, t.name));
        }
      }
    }
  }
  return out;
}

/**
 * I workflow di una run, con la fonte di ciascuno. `artifacts` e' la cartella del
 * cliente (artifacts/<slug>). Restituisce `{ lane, workflows: [{ id, fonti }] }`.
 */
export function workflowDellaRun({ artifacts, run, applied }) {
  const appliedIsArray = Array.isArray(applied);
  const lane = (!appliedIsArray && applied?.generatore === 'ask-ai') ? 'askai' : 'pipeline';
  const perId = new Map();
  const aggiungi = (id, fonte) => {
    if (typeof id !== 'string' || !ID.test(id)) return;
    if (!perId.has(id)) perId.set(id, { id, fonti: [] });
    perId.get(id).fonti.push(fonte);
  };
  if (appliedIsArray) {
    /*
     * La riga di `daScrivere` (src/run/run.mjs) porta `nostro`: true per un workflow
     * scritto in questa run o ricordato da una precedente (`memoria`), false per un
     * workflow che esisteva gia' con lo stesso nome e che la run ha lasciato stare
     * (nessuna memoria di lui). Una riga NON nostra puo' comunque avere un `id` — e'
     * lo snapshot del workflow altrui — e sarebbe un bersaglio di cancellazione
     * sbagliato se contasse. Solo `nostro === true` entra.
     */
    for (const w of applied) {
      if (w?.nostro === true) aggiungi(w?.id, `applied.run-${run}.json`);
    }
  } else {
    for (const w of applied?.workflows || []) aggiungi(w?.id, `applied.run-${run}.json`);
  }
  if (lane === 'askai') {
    const radice = join(artifacts, 'askai', run);
    if (cartella(radice)) {
      for (const p of readdirSync(radice, { withFileTypes: true })) {
        if (!p.isDirectory()) continue;
        for (const c of catture(join(radice, p.name))) {
          const rel = c.slice(artifacts.length + 1);
          aggiungi(idDaReadback(join(c, 'readback.json')), `${rel}/readback.json`);
          aggiungi(idDaTraffico(join(c, 'traffico.json')), `${rel}/traffico.json`);
          for (const id of idDaEsito(join(c, 'esito.json'))) aggiungi(id, `${rel}/esito.json`);
        }
      }
    }
  }
  return { lane, workflows: [...perId.values()] };
}

/**
 * I due file della run, con i controlli di busta: stesso cliente e location, e il
 * setup obbligatorio solo per la lane della pipeline.
 *
 * Una run che si e' fermata dopo il setup (o e' della lane pipeline e non e' mai
 * arrivata ad `apply`) non ha `applied.run-<RUN>.json`. Prima questo era un errore
 * secco anche quando setup.run-<RUN>.json c'era, e l'unica cosa da riportare indietro
 * erano le pipeline e i tag che il setup aveva creato: `reset-owned` non aveva modo di
 * riconoscerli. Manca `applied` non vuol dire "niente da resettare" — vuol dire
 * "nessun workflow da resettare": `workflowDellaRun` con `applied: null` restituisce
 * infatti una lista vuota, correttamente.
 */
/**
 * Una fase del manifest che combacia col file che dovrebbe provare: registrata come
 * `passed`, con un'evidenza presente il cui sha256 e' ESATTAMENTE quello del file
 * sul disco adesso (non quello che aveva quando la fase e' stata scritta: il file
 * potrebbe essere cambiato, o essere un altro file con lo stesso nome lasciato da un
 * tentativo diverso con la stessa lettera di run).
 */
function faseCombacia(manifest, phase, file) {
  const fase = manifest?.phases?.[phase];
  if (!fase || fase.status === 'not_run' || !fase.evidence?.present || !fase.evidence?.sha256) return false;
  if (!existsSync(file)) return false;
  try {
    return sha256File(file) === fase.evidence.sha256;
  } catch {
    return false;
  }
}

/**
 * Se `setup.run-<RUN>.json` e' davvero della STESSA run di questo `reset`, non solo
 * della stessa lettera. Difetto trovato dalla revisione avversariale del
 * 23/09/2026: `fileDellaRun` agganciava qualunque `setup.run-<RUN>.json` che
 * combaciasse client+location, anche se veniva da un tentativo diverso fermato dopo
 * il setup (es. un tentativo della pipeline interrotto prima di `apply`, poi una run
 * Ask AI che riusa la stessa lettera — Ask AI non crea mai un setup, quindi quello
 * che reset-owned troverebbe e' SEMPRE quello vecchio). Con reset-owned esteso a
 * pipeline e tag (non solo workflow), la posta di sbagliarsi e' salita: cancellare
 * una pipeline o un tag di un tentativo diverso, magari ancora in uso altrove.
 *
 * La prova e' `run-manifest.run-<RUN>.json` (src/run/manifest.mjs), che ogni fase
 * registra con l'impronta del proprio artifact. Non basta pero' che la fase `setup`
 * combaci: la lane Ask AI chiama `initializeManifest` col PROPRIO specPath (il file
 * dei prompt, non uno spec compilato) e la mette in un `try/catch` che **inghiotte**
 * l'errore quando la validazione fallisce (specSha256 diverso da quello registrato
 * dal tentativo della pipeline) — la run continua, scrive `applied.run-<RUN>.json`
 * da sola, e il manifest resta quello VECCHIO, intatto, con la fase `setup` ancora
 * "passed" e la sua evidenza ancora combaciante col file (nessuno l'ha toccato). Per
 * questo si controlla ANCHE la fase `apply`, quando `applied.run-<RUN>.json` esiste:
 * se il manifest non la registra con l'evidenza giusta, il manifest non sta
 * descrivendo QUESTO applied, e quindi non si puo' fidarsi nemmeno della fase
 * `setup` che porta appresso. Una run fermata dopo il setup e senza applied (la
 * pipeline che si e' fermata li') non ha questo secondo controllo da superare: non
 * c'e' nessun applied con cui essere in conflitto.
 */
export function setupProvatoDallaRun({ artifacts, run, fileSetup, fileApplied, appliedEsiste }) {
  const manifest = loadManifest(manifestFile(artifacts, run));
  if (!manifest) return false;
  if (!faseCombacia(manifest, 'setup', fileSetup)) return false;
  if (appliedEsiste && !faseCombacia(manifest, 'apply', fileApplied)) return false;
  return true;
}

export function fileDellaRun({ artifacts, run, client, locationId }) {
  const fileApplied = join(artifacts, `applied.run-${run}.json`);
  const fileSetup = join(artifacts, `setup.run-${run}.json`);
  const appliedEsiste = existsSync(fileApplied);
  const setupEsiste = existsSync(fileSetup);
  if (!appliedEsiste && !setupEsiste) {
    throw new Error(`reset bloccato: manca applied.run-${run}.json (e anche setup.run-${run}.json: questa run non ha lasciato niente da riconoscere)`);
  }
  const applied = appliedEsiste ? leggi(fileApplied) : null;
  const appliedIsArray = Array.isArray(applied);
  const lane = (!appliedIsArray && applied?.generatore === 'ask-ai') ? 'askai' : 'pipeline';
  // Solo la lane pipeline ha un setup: se applied esiste ed e' quella lane, il setup
  // resta obbligatorio com'era. Se applied manca, il setup e' l'unica prova che questa
  // run ha lasciato qualcosa (verificato sopra), e la lane e' pipeline per definizione:
  // Ask AI non scrive mai un setup.run-<RUN>.json.
  if (!setupEsiste && lane === 'pipeline' && appliedEsiste) {
    throw new Error(`reset bloccato: manca setup.run-${run}.json (run della pipeline)`);
  }
  const setup = setupEsiste ? leggi(fileSetup) : null;
  /*
   * L'identita' di applied.run-<RUN>.json si legge in due modi diversi a seconda
   * della lane, perche' solo Ask AI scrive la busta {client, locationId}. La
   * pipeline scrive un array nudo (`daScrivere`, src/run/run.mjs): il documento
   * non porta nessun campo da confrontare, quindi la prova sostitutiva e' il
   * manifest, con la stessa logica di `setupProvatoDallaRun` sotto — client e
   * location registrati al momento della scrittura, e l'impronta esatta della
   * fase `apply` che deve combaciare col file sul disco ADESSO. Senza manifest,
   * o con un'impronta che non combacia, fail-closed: si dice cosa manca invece
   * di indovinare un proprietario.
   */
  if (appliedIsArray) {
    const manifest = loadManifest(manifestFile(artifacts, run));
    if (!manifest || manifest.client !== client || manifest.locationId !== locationId) {
      throw new Error(
        `reset bloccato: applied.run-${run}.json e' un array (lane pipeline, senza busta client/locationId) e ` +
        `run-manifest.run-${run}.json non conferma che sia di ${client}/${locationId}: nessun'altra prova di proprieta' per questo file`
      );
    }
    if (!faseCombacia(manifest, 'apply', fileApplied)) {
      throw new Error(
        `reset bloccato: applied.run-${run}.json non e' provato da run-manifest.run-${run}.json ` +
        `(la fase apply non risulta "passed"/"partial" con l'impronta di questo file, o il file e' cambiato dopo la registrazione)`
      );
    }
  } else if (applied && (applied.client !== client || applied.locationId !== locationId)) {
    throw new Error(`reset bloccato: applied.run-${run}.json e' di ${applied.client}/${applied.locationId}, non di ${client}/${locationId}`);
  }
  if (setup && (setup.client !== client || setup.locationId !== locationId)) {
    throw new Error(`reset bloccato: setup.run-${run}.json e' di ${setup.client}/${setup.locationId}, non di ${client}/${locationId}`);
  }
  // Il legame provato: solo quando c'e' davvero un setup da agganciare (askai senza
  // setup non ha niente da provare, e resta com'era: setup: {}).
  const setupProvato = setupEsiste ? setupProvatoDallaRun({ artifacts, run, fileSetup, fileApplied, appliedEsiste }) : true;
  return { applied, setup: setup || {}, lane, setupProvato };
}
