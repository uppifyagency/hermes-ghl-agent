const MINUTO = 60_000;
const ORA = 60 * MINUTO;

/**
 * Ogni stato in cui un cliente, o un suo workflow, aspetta qualcosa, e come ne esce da solo.
 *
 * `scadenzaMs` conta da `t.attesa.dal`, la prima volta che il tick osserva lo stato: un record
 * scritto prima di questa tabella prende come inizio il primo tick dopo il deploy, cosi' nessuna
 * uscita scatta tutta insieme sui record vecchi. `null` vuol dire nessuna uscita automatica, e
 * vale solo dove `decide` nomina la ragione. `fuoriCoda`: dopo l'uscita il tick non lo ritenta
 * finche' ne' lo stato ne' un input del cliente cambiano; `rientroConInput: false` lo tiene fuori
 * anche con un input nuovo quando l'uscita richiede un comando esplicito. `consegna`: la riga che
 * finisce nella consegna o nel referto. `slack`: per chi salta un workflow, la frase (it, en) che il messaggio
 * Slack mette accanto al suo nome (src/turno/messaggio-slack.mjs) quando nessun requisito bloccato
 * gli porta un inBreve. `inConsegna`: il codice con cui il workflow entra in una consegna parziale,
 * quando la consegna stessa cambia cio' che gli succede dopo.
 * `decide` rimanda alle decisioni D1-D7 di `.audit/roadmap-20261004/decisioni.tsv`.
 */
export const ATTESE = {
  // Livello workflow: una per decisione bloccata del piano di recovery (src/run/recovery.mjs).
  protected: { livello: 'workflow', uscita: 'salta_workflow', scadenzaMs: 0, decide: 'D1',
    consegna: 'Lasciato intatto: un workflow con questo nome e\' pubblicato, duplicato o di stato non verificato. La pipeline non lo riscrive: guardalo e decidi a mano.',
    slack: { it: 'c\'è già un\'automazione con questo nome, pubblicata, doppia o in uno stato che non abbiamo potuto verificare: non l\'abbiamo toccata.', en: 'an automation with this name already exists, published, duplicated or in a state we could not verify: we did not touch it.' } },
  drift: { livello: 'workflow', uscita: 'salta_workflow', scadenzaMs: 0, decide: 'D1',
    consegna: 'Lasciato com\'e\': e\' stato modificato sul server dopo la nostra ultima scrittura. Confronta impronta e version attese con quelle osservate prima di toccarlo.',
    slack: { it: 'qualcuno l\'ha cambiata dopo di noi: l\'abbiamo lasciata com\'è.', en: 'someone changed it after us: we left it as it is.' } },
  ownership_unproved: { livello: 'workflow', uscita: 'salta_workflow', scadenzaMs: 0, decide: 'D2',
    consegna: 'Lasciato intatto: un draft col nome della run ma senza la nostra ricevuta di creazione nel ledger. Il nome da solo non basta per sovrascriverlo.',
    slack: { it: 'c\'è già una bozza con questo nome che non risulta nostra: non l\'abbiamo sovrascritta.', en: 'a draft with this name already exists and it is not ours: we did not overwrite it.' } },
  execution_cycle_unsafe: { livello: 'workflow', uscita: 'salta_workflow', scadenzaMs: 0, decide: 'auto',
    consegna: 'Saltato: rientrerebbe in se stesso con un ciclo di esecuzione fra workflow. Lo spec va corretto prima di scriverlo.',
    slack: { it: 'ripartirebbe da sola all\'infinito: va corretta prima di scriverla.', en: 'it would restart itself forever: it must be fixed before we write it.' } },
  compiler_not_applicable: { livello: 'workflow', uscita: 'salta_workflow', scadenzaMs: 0, decide: 'auto',
    consegna: 'Lasciato intatto: il workflow o una sua dipendenza non è applicabile nel piano compilato corrente.',
    slack: { it: 'il workflow o una sua dipendenza non era applicabile: non l’abbiamo riscritta.', en: 'the workflow or one of its dependencies could not be applied: we did not rewrite it.' } },
  budget_exhausted: { livello: 'workflow', uscita: 'salta_workflow', scadenzaMs: 0, decide: 'D1',
    consegna: 'Saltato dopo due scritture correttive fallite con le stesse prove. L\'ultimo errore e\' qui sotto.',
    slack: { it: 'il salvataggio non è riuscito neanche al secondo tentativo.', en: 'saving failed on the second attempt too.' } },
  // Una voce che una ripresa potrebbe ancora tentare. Una consegna parziale chiude la lane: dopo
  // l'handoff nessuna ripresa la tocca (allaScansione, recupera in scripts/turno.mjs), quindi vi
  // entra da completare.
  askai_non_chiusa: { livello: 'workflow', uscita: 'salta_workflow', scadenzaMs: 0, decide: 'D1',
    consegna: 'Voce della riserva Ask AI tentata senza chiudere un workflow riletto con passi. Resta da completare: i compilati si consegnano senza aspettarla.',
    inConsegna: 'askai_da_completare' },
  // Una voce che nessuna ripresa ritentera': o il suo budget di riprese e' finito, o la causa non ne ha
  // (un workflow salvato con requisiti unsupported), o il server l'ha esclusa.
  askai_da_completare: { livello: 'workflow', uscita: 'salta_workflow', scadenzaMs: 0, decide: 'D1',
    consegna: 'Voce della riserva Ask AI che la pipeline non ritenta piu\': va completata a mano in review. Se Ask AI ha salvato un draft, il link e\' qui sopra e l\'esito dice cosa manca.',
    slack: { it: 'Ask AI non l\'ha finita e non la ritentiamo: va completata a mano, cosa manca è nella review.', en: 'Ask AI did not finish it and we will not retry: complete it by hand, what is missing is in the review.' } },
  askai_in_corso: { livello: 'workflow', uscita: 'riprova', scadenzaMs: 0, decide: 'auto',
    consegna: null },
  riaperto_senza_riscrittura: { livello: 'workflow', uscita: 'salta_workflow', scadenzaMs: 0, decide: 'D1',
    consegna: 'Cliente riaperto dopo la consegna per riprendere la lane Ask AI: questo compilato andrebbe riscritto, ma la pipeline non riscrive ne\' ricrea un workflow gia\' consegnato. Guardalo in review.',
    slack: { it: 'era già stata consegnata e non la riscriviamo: guardala nella review.', en: 'it was already delivered and we do not rewrite it: check it in the review.' } },
  corrective_cooldown: { livello: 'workflow', uscita: 'riprova', scadenzaMs: 5 * MINUTO, decide: 'auto', consegna: null },
  semantic_blocked: { livello: 'workflow', uscita: 'salta_workflow', scadenzaMs: 0, decide: 'groups-v2', consegna: 'Requisito respinto dopo la correzione automatica, o workflow che chiama un respinto: nessuna scrittura, residuo semantico con la causa.',
    slack: { it: 'l\'abbiamo fermata al controllo sul documento, il motivo è nella review.', en: 'we stopped it at the check against the document, the reason is in the review.' } },
  destinatari_in_attesa: { livello: 'workflow', uscita: 'destinatario_provvisorio', scadenzaMs: 0, decide: 'D4',
    consegna: 'Destinatario ambiguo o assente: task e notifiche all\'utente di servizio con la marca [[DA CONFERMARE]], da rimappare prima della pubblicazione.' },

  // Livello cliente: una per turno.json, decisa dal tick (scripts/turno.mjs raccogliRiprese).
  access_blocked: { livello: 'cliente', uscita: 'fuori_coda', scadenzaMs: 72 * ORA, fuoriCoda: true, decide: 'D3',
    consegna: 'Accesso API bloccato o prova sconosciuta da 72 ore: il cliente esce dalla coda. Nessuna notifica ai revisori. Rientra quando il blocco API risulta risolto.' },
  recovery_retry: { livello: 'cliente', uscita: 'consegna_parziale', scadenzaMs: 24 * ORA, tentativiMax: 8, fuoriCoda: true, decide: 'D1',
    consegna: 'La recovery non ha chiuso in 24 ore o 8 tentativi: consegna parziale coi residui, oppure fuori coda se non c\'e\' un piano da consegnare.' },
  author_retry: { livello: 'cliente', uscita: 'fuori_coda', scadenzaMs: 24 * ORA, tentativiMax: 8, fuoriCoda: true, rientroConInput: true, decide: 'auto',
    consegna: 'L\'autore non riparte da 24 ore o 8 tentativi senza consumare il budget: avvio fallito, sessione uccisa da fuori, revisore assente o correzione non ripristinabile. Il cliente esce dalla coda; un input nuovo o recovery-force lo rimette in coda.' },
  author_failed: { livello: 'cliente', uscita: 'fuori_coda', scadenzaMs: 0, fuoriCoda: true, rientroConInput: true, decide: 'auto',
    consegna: 'Autore fallito in quattro tentativi, senza alcun workflow approvato: BLOCCATO, il cliente esce dalla coda. Un input nuovo apre altri quattro tentativi: NOTE.md nuova o aggiornata, spec modificato, recovery-force, blocco d\'accesso API cambiato.' },
  awaiting_recipient: { livello: 'cliente', uscita: 'solo_canale', scadenzaMs: 2 * ORA, decide: 'D5',
    consegna: 'Tecnico non risolto su Slack dopo 2 ore: la notifica nel canale dei revisori vale come consegnata.' },
  notification_pending: { livello: 'cliente', uscita: 'avviso', scadenzaMs: 24 * ORA, decide: 'auto',
    consegna: 'Notifica Slack non provata da 24 ore: avviso all\'operatore, i tentativi continuano.' },
  delivery_pending: { livello: 'cliente', uscita: 'avviso', scadenzaMs: 24 * ORA, decide: 'auto',
    consegna: 'Passaggio in 03-fatto non provato da 24 ore: avviso all\'operatore, i tentativi continuano.' },
  human_handoff: { livello: 'cliente', uscita: 'avviso', scadenzaMs: 0, decide: 'auto',
    consegna: 'Consegna parziale con prove non piu\' legate a cliente, run, fonte o location: avviso all\'operatore.' },
  source_changed: { livello: 'cliente', uscita: 'nuova_presa', scadenzaMs: 0, decide: 'D6 annullata: riprendi su fonte nuova',
    consegna: 'Fonte Drive cambiata a run aperta: la run si chiude con archivio, la cartella torna in 01 e la fonte nuova rifa\' i cancelli dell\'intake come run nuova. I workflow gia\' scritti restano intatti.' },
  rientro_in_attesa: { livello: 'cliente', uscita: 'avviso', scadenzaMs: 2 * ORA, decide: 'D6 annullata: la run chiusa riparte dall\'intake',
    consegna: 'Run chiusa e non ancora ripresa dall\'intake: avviso all\'operatore col motivo, ripetuto ogni 24 ore finche\' l\'intake non apre la run nuova. Una run scartata da una persona non avvisa: lo dice stato.' },
  fonte_dopo_consegna: { livello: 'cliente', uscita: 'avviso', scadenzaMs: 0, decide: 'D6 annullata: un consegnato si rifa\' solo dalla cartella in 01',
    consegna: 'Documento cambiato su Drive dopo la consegna: la consegna vale per la versione consegnata e resta com\'e\'. Per rifarla, rimetti la cartella in 01-da-implementare. Un avviso per versione del documento.' },

  // Livello cartella: blocchi d'intake in segnalate.json (scripts/turno.mjs blocca).
  intake_transitorio: { livello: 'cartella', uscita: 'riprova', scadenzaMs: 24 * ORA, decide: 'auto',
    consegna: 'Blocco di sessione, rete o contratto: la cartella si ritenta da sola con attesa crescente per 24 ore, poi resta BLOCCATO.' },
  intake_input: { livello: 'cartella', uscita: 'nessuna', scadenzaMs: null, decide: 'input umano: esce con un file, un nome o una configurazione nuova, come oggi',
    consegna: null },
  cartelle_omonime: { livello: 'cartella', uscita: 'nessuna', scadenzaMs: null, decide: 'errore di caricamento su Drive: brief R4 riga 17', consegna: null },
  checkpoint_assente: { livello: 'cartella', uscita: 'nessuna', scadenzaMs: null, decide: 'errore di caricamento su Drive: brief R4 riga 17', consegna: null },
  checkpoint_ambiguo: { livello: 'cartella', uscita: 'nessuna', scadenzaMs: null, decide: 'errore di caricamento su Drive: brief R4 riga 17', consegna: null },
};

/** Il codice con cui un workflow in attesa `codice` entra in una consegna parziale. */
export const attesaInConsegna = codice => ATTESE[codice]?.inConsegna ?? codice;

/** Ogni `new Blocco(titolo, ...)` di scripts/turno.mjs, col suo stato di attesa. */
export const BLOCCHI = {
  'cartella omonima in 02-in-corso': 'intake_input',
  // Stesso documento della run aperta (riga H'): un doppione. Esce quando la run aperta si chiude
  // (scarta) e una persona lancia riprova. Un documento diverso invece chiude la run (riga H).
  'run aperta in 02-in-corso': 'intake_input',
  'nessun documento': 'intake_input',
  'piu documenti': 'intake_input',
  'documento illeggibile': 'intake_input',
  'lettura sorgente temporaneamente indisponibile': 'intake_transitorio',
  'limite lettura sorgente': 'intake_input',
  'lettura sorgente fallita': 'intake_input',
  'location ID': 'intake_input',
  'slug occupato': 'intake_input',
  'location condivisa': 'intake_input',
  intake: 'intake_input',
  'documento non processabile': 'intake_input',
  // Dopo due SPEC_ERRATO sullo spec gia' approvato: con l'inventario dentro author-check (4.7) lo
  // stesso controllo gira prima dell'approvazione, quindi qui arriva solo un cambio di codice.
  'spec non compila': 'intake_input',
  'accesso location non confermato': 'intake_transitorio',
  inventario: 'intake_transitorio',
  // Omonimi nello stesso ambito, voce senza id, name, model o fieldKey: dati della location che
  // ritentare non cambia. Esce quando una persona corregge GHL o il controllo, con riprova.
  'inventario inutilizzabile': 'intake_input',
  'contratto authoring': 'intake_transitorio',
};

/**
 * Una lane Ask AI da riprendere (`plan.ripresaAskAi`, src/run/ripresa-askai.mjs) si riprende
 * prima di ogni consegna.
 * D1: un piano fermo i cui residui (workflow bloccati e voci Ask AI non chiuse) hanno tutti
 * un'uscita che li salta, e almeno un workflow riletto uguale alla nostra scrittura, si consegna
 * in parziale invece di aspettare.
 */
export function azionePiano(plan) {
  if (plan.action !== 'wait') return plan.action;
  if (plan.ripresaAskAi?.riprendi) return 'resume_askai';
  const saltabili = [...plan.blocked, ...(plan.riserva ?? []).filter(r => r.attesa)].every(d => ATTESE[d.attesa]?.uscita === 'salta_workflow');
  return saltabili && plan.decisions.some(d => d.action === 'reuse') ? 'deliver_partial' : 'wait';
}

/**
 * Registra lo stato osservato adesso. Lo stesso codice non tocca niente; un codice diverso
 * riparte da zero; null toglie l'attesa. Ritorna true se `t` e' cambiato.
 */
export function osservaAttesa(t, codice, now = Date.now()) {
  if (!codice) {
    if (!t.attesa) return false;
    delete t.attesa;
    return true;
  }
  if (t.attesa?.codice === codice) return false;
  const riga = ATTESE[codice];
  if (!riga) throw new Error(`stato di attesa senza riga in ATTESE: ${codice}`);
  const dal = new Date(now).toISOString();
  t.attesa = { codice, dal, scadenzaAt: riga.scadenzaMs === null ? null : new Date(now + riga.scadenzaMs).toISOString(), esito: null,
    ...(riga.tentativiMax === undefined ? {} : { tentativiDal: { fingerprint: t.recovery?.fingerprint ?? null, attempts: t.recovery?.attempts ?? 0 } }) };
  return true;
}

/**
 * I tentativi di recovery fatti da quando il cliente e' entrato nell'attesa. Un'impronta nuova li
 * azzera (beginRecovery): da li' contano tutti.
 */
function tentativiNellAttesa(t) {
  const prima = t.attesa.tentativiDal;
  const attempts = t.recovery?.attempts ?? 0;
  return prima && (t.recovery?.fingerprint ?? null) === prima.fingerprint ? attempts - prima.attempts : attempts;
}

/** L'uscita dovuta adesso per il cliente, o null. Una sola volta per attesa. */
export function uscitaDovuta(t, now = Date.now()) {
  const a = t.attesa;
  if (!a || a.esito) return null;
  const riga = ATTESE[a.codice];
  if (!riga || riga.uscita === 'nessuna' || a.scadenzaAt === null) return null;
  const scaduta = now >= Date.parse(a.scadenzaAt)
    || (riga.tentativiMax !== undefined && tentativiNellAttesa(t) >= riga.tentativiMax);
  return scaduta ? { codice: a.codice, uscita: riga.uscita, consegna: riga.consegna } : null;
}

/** `impronta`: l'impronta degli input all'uscita. Un input nuovo rimette in coda chi ne e' uscito. */
export function registraUscita(t, { uscita, riga, impronta = null }, now = Date.now()) {
  t.attesa = { ...t.attesa, esito: { uscita, at: new Date(now).toISOString(), riga, impronta } };
}

/** Il cliente ha gia' preso un'uscita che lo toglie dalla coda, e ne' lo stato ne' gli input sono cambiati. */
export function fuoriCoda(t) {
  return Boolean(t.attesa?.esito && ATTESE[t.attesa.codice]?.fuoriCoda);
}

const INTAKE_PRIMO_RITENTO_MS = 15 * MINUTO;
const INTAKE_RITENTO_MAX_MS = 6 * ORA;

/**
 * Il prossimo ritento di una cartella bloccata da un blocco transitorio (intake_transitorio):
 * 15 minuti che raddoppiano fino a 6 ore, finche' sono passate 24 ore dal primo blocco. Dopo,
 * niente `riprovaDopo`: la cartella resta segnalata come oggi.
 */
export function ritentoIntake(precedente, now = Date.now()) {
  const primaAt = precedente?.primaAt ?? new Date(now).toISOString();
  const tentativi = (precedente?.tentativi ?? 0) + 1;
  const scadenza = Date.parse(primaAt) + ATTESE.intake_transitorio.scadenzaMs;
  const prossimo = now + Math.min(INTAKE_PRIMO_RITENTO_MS * 2 ** (tentativi - 1), INTAKE_RITENTO_MAX_MS);
  return { attesa: 'intake_transitorio', primaAt, tentativi, ...(prossimo < scadenza ? { riprovaDopo: new Date(prossimo).toISOString() } : {}) };
}
