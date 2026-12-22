import { layoutEntry } from '../run/workflow-layout.mjs';
import { reserveErrors, reserveChecklist } from './askai-reserve.mjs';
// Compilatore: spec (nomi umani) -> piano eseguibile (id GHL reali).
//
// Sta in mezzo di proposito. Lo spec lo scrive un modello leggendo il documento
// cliente e parla per nomi ("Marta", "Offerta inviata"); GHL vuole id. Qui i
// nomi si risolvono contro l'inventario vero della location, e ogni nome che non
// esiste diventa un errore PRIMA che si scriva una riga sull'account del cliente.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { LOCATION, ROOT } from '../ghl/client.mjs';
import { TIPI_CON_STEP_INDEX, UNVERIFIED_TRIGGERS, chain } from '../ghl/wf.mjs';
import { DIFETTO_CATENA, controllaCatena } from '../ghl/wf-schema.mjs';
import {
  RECIPIENT_OUTCOMES,
  RECIPIENT_RESOLVER_VERSION,
  formatRecipientIssue,
  normalizeRecipientIntent,
  recipientAssertionsForStep,
  recipientInputForStep,
  PROVISIONAL_PERSON_CODES,
  candidateLabels,
  isAmbiguousPersonCode,
  provisionalCause,
  recipientOutcomeIsApplicable,
  resolveRecipient,
} from './recipient-resolver.mjs';
import { inventoryFingerprint, validateRecipientResolutionArtifact } from '../run/recipient-resolution.mjs';
import { STEP_DROPPED, norm, testo } from './comune.mjs';
import { nomiAzioni, vociAzioni, voceAzione, voceTrigger } from './registro.mjs';
import { workflowExecutionCycleErrors, planWorkflowDependencies } from './workflow-dependencies.mjs';
import { tagUsageWarnings } from './tag-usage.mjs';
import { FORMA_CAMPO, NOME_CONTATTO, campiNeiTesti, nomiVicini } from './campi.mjs';
import {
  erroriContestoOpportunita,
  passiSenzaPratica,
  inserisciFindPrimaDegliUpdate,
  triggerPortaOpportunita,
} from './trigger/contesto-opportunita.mjs';
import { nomeUtm } from '../setup/utm.mjs';

export { STEP_DROPPED };

/** Un campo fra piu' omonimi. Uno del setup ha solo un id provvisorio, che dopo l'apply non vale. */
const candidatoCampo = (x) => `${x.fieldKey ?? x.model} (${x.previewOnly ? "dal setup, senza id prima dell'apply" : `id ${x.id}`})`;

function candidateForService(service, inv) {
  const locationId = inv?.location?.id || inv?.location?._id || inv?.location?.locationId || inv?._meta?.locationId || LOCATION;
  return {
    userId: service.id,
    name: service.name,
    email: service.email,
    role: service.role,
    membership: { confirmed: true, locationId },
  };
}

class Resolver {
  constructor(inv, {
    userMap = {},
    recipientPolicy = {},
    recipientProposals = {},
    resolutionArtifact = null,
    campiSoloPerNome = false,
  } = {}) {
    this.inv = inv;
    // Lo spec scritto dall'autore cita i campi custom solo con [[CAMPO: nome]]; lo storico
    // con la chiave grezza resta compilabile.
    this.campiSoloPerNome = campiSoloPerNome;
    this.mergeTagNonVerificati = new Set();
    this.taskSenzaScadenza = [];
    // `setup.user_map` dello spec, normalizzato una volta sola: "nome nel documento" →
    // "nome esatto dell'utente su questa location".
    this.userMap = Object.fromEntries(Object.entries(userMap).map(([k, v]) => [norm(k), v]));
    this.recipientPolicy = recipientPolicy || {};
    this.recipientProposals = recipientProposals || {};
    this.resolutionArtifact = resolutionArtifact || null;
    this.recipientResolutions = [];
    // Set per entrambi, e per la stessa ragione: lo stesso utente mancante ricorre in
    // 24 step, e 24 righe identiche seppelliscono le due che contano davvero. Gli
    // errori avevano ancora un array, quindi il difetto lo avevano al contrario —
    // sono la lista che uno legge per prima.
    this._errors = new Set();
    this._warnings = new Set();
    this._errorEvents = [];
    this._warningEvents = [];
  }

  get errors() { return [...this._errors]; }
  get warnings() { return [...this._warnings]; }
  get errorEvents() { return [...this._errorEvents]; }
  get warningEvents() { return [...this._warningEvents]; }

  fail(msg) { this._errors.add(msg); this._errorEvents.push(msg); return null; }
  warn(msg) { this._warnings.add(msg); this._warningEvents.push(msg); }

  pipeline(name) {
    const hits = (this.inv.pipelines || []).filter((x) => norm(x.name) === norm(name));
    if (hits.length > 1) return this.fail(`pipeline "${name}" ambigua: più pipeline hanno lo stesso nome.`);
    const p = hits[0];
    if (!p) {
      return this.fail(
        `pipeline "${name}" non esiste sulla location. ` +
        `Disponibili: ${(this.inv.pipelines || []).map((x) => x.name).join(', ')}`
      );
    }
    return p;
  }

  stage(pipelineName, stageName) {
    const p = this.pipeline(pipelineName);
    if (!p) return null;
    const stageHits = p.stages.filter((x) => norm(x.name) === norm(stageName));
    if (stageHits.length > 1) return this.fail(`fase "${stageName}" ambigua nella pipeline "${p.name}": nomi duplicati.`);
    const s = stageHits[0];
    if (!s) {
      return this.fail(
        `fase "${stageName}" non esiste nella pipeline "${p.name}". ` +
        `Disponibili: ${p.stages.map((x) => x.name).join(' → ')}`
      );
    }
    return { pipeline: p, stage: s };
  }

  lostReason(name) {
    const reasons = this.inv.lostReasons || [];
    const hits = reasons.filter((item) => norm(item.name) === norm(name));
    if (hits.length > 1) return this.fail(`lost reason "${name}" ambigua: più motivi hanno lo stesso nome.`);
    const hit = hits[0];
    if (!hit?.id) {
      return this.fail(
        `lost reason "${name}" non esiste o non ha id nella location. ` +
        'Esegui setup --apply e rileggi il catalogo prima di compilare.',
      );
    }
    return hit.id;
  }

  /**
   * L'account di test ha un solo utente: i referenti del documento non esistono.
   * Va risolto sempre su un utente reale, perche' l'API valida gli asset
   * referenziati e rifiuta il salvataggio con ASSET_USER_NOT_FOUND.
   */
  testRecipientFallbackAllowed() {
    return this.recipientPolicy.environment === 'virgin-test'
      && this.recipientPolicy.allowlistEnvironment === 'virgin-test'
      && typeof this.recipientPolicy.testRecipientFallbackEmail === 'string'
      && this.recipientPolicy.testRecipientFallbackEmail.trim() !== '';
  }

  /**
   * Il destinatario di servizio: l'utente Acme Agency che sta su ogni location cliente
   * (`GHL_USER_ID`, "Automation Acme Agency"). Non e' un destinatario indovinato: e' una
   * scelta dichiarata nell'env e ratificata dall'allowlist, e serve a una cosa sola —
   * far esistere in draft il task o la notifica che il documento chiede quando la
   * persona a cui andrebbe non e' ancora un utente GHL. Il 14/09/2026 un solo campo
   * ha fermato 13 workflow su 32 per questo.
   *
   * Vale solo fuori dal test: sul virgin-test il bypass verso l'email di prova viene
   * prima. E vale solo se l'utente e' davvero nella membership della location.
   */
  serviceAssignee() {
    const id = this.recipientPolicy.serviceAssigneeUserId;
    if (typeof id !== 'string' || !id.trim() || this.testRecipientFallbackAllowed()) return null;
    const raw = (this.inv.users || []).find((user) => String(user?.id || user?._id || user?.userId) === id.trim());
    if (!raw) return null;
    return {
      ...raw,
      id: id.trim(),
      name: raw.name || [raw.firstName, raw.lastName].filter(Boolean).join(' ') || id.trim(),
      email: raw.email ?? raw.mail ?? null,
      role: raw.role ?? raw.roles?.role ?? null,
    };
  }

  /**
   * La scala dei ripieghi (servizio, passo tolto) e' attiva solo se l'env dichiara
   * il destinatario di servizio: senza, il compilatore resta quello di prima e
   * una persona mancante e' un errore bloccante.
   */
  degradedModeAllowed() {
    const id = this.recipientPolicy.serviceAssigneeUserId;
    return typeof id === 'string' && id.trim() !== '' && !this.testRecipientFallbackAllowed();
  }

  /** Cosa chiedeva il documento, per la marca e per la lista "da fare a mano". */
  static richiesto(intent) {
    return intent?.name || intent?.email || intent?.role || intent?.userId || '(destinatario non indicato)';
  }

  /** I candidati di un nome ambiguo, per la marca e la nota; `null` per una persona assente. */
  static candidati(failed) {
    return isAmbiguousPersonCode(failed?.code) ? candidateLabels(failed.candidates) : null;
  }

  serviceAssigneeFallback(originalIntent, failed, path, field) {
    const service = this.serviceAssignee();
    if (!service) return null;
    const richiesto = Resolver.richiesto(originalIntent);
    this.recipientResolutions.push({
      path,
      resolverVersion: RECIPIENT_RESOLVER_VERSION,
      outcome: RECIPIENT_OUTCOMES.WARNING,
      code: 'service_assignee_fallback',
      reason: `${provisionalCause(richiesto, failed?.code, failed?.candidates)} [${failed?.code || 'unresolved'}]: assegnato in via provvisoria all'utente di servizio ${service.name}`,
      intent: originalIntent,
      method: 'service_assignee',
      evidence: ['user_id_exists', 'location_membership', 'declared_service_assignee'],
      warnings: ['destinatario provvisorio: la marca [[DA CONFERMARE]] nel titolo va rimappata prima della pubblicazione'],
      candidates: failed?.candidates || [],
      selected: candidateForService(service, this.inv),
      serviceFallback: true,
      requestedIntent: originalIntent,
      requestedCode: failed?.code || null,
    });
    this.warn(`destinatario ${field || 'user'} "${richiesto}" non risolto [${failed?.code || 'unresolved'}]: task/notifica assegnati in via provvisoria a "${service.name}"; la marca nel titolo va rimappata prima della pubblicazione.`);
    return { ...service, serviceFallback: { richiesto, code: failed?.code || null, service: service.name, candidati: Resolver.candidati(failed) } };
  }

  /**
   * Un passo che nomina una persona inesistente e non puo' avere un ripiego (chi
   * PRENDE IN CARICO l'opportunita' o il contatto non puo' essere l'account di
   * servizio) viene tolto dal workflow, e il workflow resta in piedi. La decisione
   * e' registrata come `stepDropped`: la delivery la elenca fra le cose da fare a
   * mano e il preflight non la conta come blocco.
   */
  dropUnresolved(originalIntent, failed, path, field) {
    const richiesto = Resolver.richiesto(originalIntent);
    this.recipientResolutions.push({
      path,
      resolverVersion: RECIPIENT_RESOLVER_VERSION,
      ...failed,
      stepDropped: true,
      requestedIntent: originalIntent,
    });
    this.warn(`destinatario ${field || 'user'} "${richiesto}" non risolto [${failed?.code || 'unresolved'}]: il passo che lo usa e' stato tolto, il workflow resta.`);
    return { dropped: true, richiesto, code: failed?.code || null, candidati: Resolver.candidati(failed) };
  }

  testRecipientFallback(originalIntent, path, field) {
    const fallback = this.resolveUser(
      normalizeRecipientIntent({ email: this.recipientPolicy.testRecipientFallbackEmail }, {
        path,
        field: 'recipient',
        legacy: false,
      }),
      { path, field: 'recipient', legacy: false, allowTestFallback: false },
    );
    if (!fallback) return null;
    const entry = this.recipientResolutions.at(-1);
    if (entry?.path === path) {
      entry.code = 'test_recipient_fallback';
      entry.testFallback = true;
      entry.requestedIntent = originalIntent;
      entry.reason = `intento destinatario non risolto: fallback test-only verso ${fallback.email}`;
    }
    this.warn(`destinatario non risolto (${field || 'recipient'}): bypass test-only verso "${fallback.email}"; valido solo su location virgin-test ratificata.`);
    return fallback;
  }

  resolveUser(name, { role = undefined, email = undefined, path = null, field = null, legacy = true, proposal = null, allowTestFallback = true, onUnresolved = 'fail' } = {}) {
    const intent = name?.valid === true
      ? name
      : normalizeRecipientIntent(name, { role, email, path, field, legacy });
    if (!intent.valid && !intent.conflicts?.length && allowTestFallback && this.testRecipientFallbackAllowed()) {
      return this.testRecipientFallback(intent, path, field);
    }
    if (!intent.valid && !intent.conflicts?.length && onUnresolved === 'service' && this.serviceAssignee()) {
      return this.serviceAssigneeFallback(intent, { code: 'recipient_missing', candidates: [] }, path, field);
    }
    const proposed = proposal || this.recipientProposals[path] || null;
    let resolved = resolveRecipient(intent, this.inv, {
      locationId: this.inv.location?.id
        || this.inv.location?._id
        || this.inv.location?.locationId
        || this.inv._meta?.locationId
        || LOCATION,
      userMap: this.userMap,
      proposal: proposed,
      roleAliases: this.inv.roleAliases || this.recipientPolicy.roleAliases || {},
      policy: this.recipientPolicy,
    });
    if (allowTestFallback && this.testRecipientFallbackAllowed()
      && ['user_not_found', 'role_not_found'].includes(resolved.code)
      && !intent.conflicts?.length) {
      return this.testRecipientFallback(intent, path, field);
    }

    /*
     * Il ripiego, nell'ordine: prima il bypass di test, poi il destinatario di
     * servizio (task e notifiche), poi il passo tolto (assegnazioni di proprieta').
     * Solo per i codici di PROVISIONAL_PERSON_CODES (persona assente o ambigua): un intento
     * conflittuale o uno spec malformato restano errori dello spec.
     */
    if (onUnresolved !== 'fail' && this.degradedModeAllowed() && !intent.conflicts?.length && PROVISIONAL_PERSON_CODES.has(resolved.code)) {
      if (onUnresolved === 'service') {
        const fallback = this.serviceAssigneeFallback(intent, resolved, path, field);
        if (fallback) return fallback;
      }
      if (onUnresolved === 'drop') return this.dropUnresolved(intent, resolved, path, field);
    }

    const previous = this.resolutionArtifact?.entries?.find((entry) => entry.path === path);
    // Una scelta provvisoria non e' una decisione da difendere: quando il nome vero
    // arriva (user_map, scheda) la nuova risoluzione deve passare, non chiedere approvazione.
    if (previous && [RECIPIENT_OUTCOMES.ACCEPTED, RECIPIENT_OUTCOMES.WARNING].includes(previous.outcome)
      && previous.code !== 'service_assignee_fallback' && previous.serviceFallback !== true) {
      const previousSelected = previous.selected || previous;
      const previousId = previous.userId || previousSelected.userId;
      const currentId = resolved.selected?.userId;
      const sameIdentity = previousId && currentId === previousId
        && String(previousSelected.email ?? '') === String(resolved.selected?.email ?? '')
        && String(previousSelected.role ?? '') === String(resolved.selected?.role ?? '')
        && String(previousSelected.name ?? '') === String(resolved.selected?.name ?? '');
      if (sameIdentity) {
        resolved = { ...resolved, reused: true, code: 'resolution_artifact_reuse' };
      } else {
        resolved = {
          ...resolved,
          outcome: RECIPIENT_OUTCOMES.APPROVAL,
          code: 'resolution_stale',
          reason: 'la risoluzione versionata non combacia piu\' con l\'utente live: serve approvazione',
          selected: null,
        };
      }
    }

    this.recipientResolutions.push({
      path,
      resolverVersion: RECIPIENT_RESOLVER_VERSION,
      ...resolved,
    });
    if (!recipientOutcomeIsApplicable(resolved.outcome)) {
      this.fail(formatRecipientIssue(resolved, `destinatario ${field || 'user'}`));
      return null;
    }

    if (resolved.outcome === RECIPIENT_OUTCOMES.WARNING) {
      this.warn(`destinatario ${field || 'user'} "${intent.name || intent.email || intent.role || intent.userId}": ${resolved.reason}`);
    }
    const selected = resolved.selected;
    const raw = (this.inv.users || []).find((user) => String(user?.id || user?._id || user?.userId) === selected.userId);
    return raw ? { ...raw, id: selected.userId, name: selected.name, email: selected.email, role: selected.role } : {
      id: selected.userId,
      name: selected.name,
      email: selected.email,
      role: selected.role,
    };
  }

  userForStep(step, legacyField, { path = null, onUnresolved = 'fail' } = {}) {
    const intent = recipientInputForStep(step, legacyField, { path, legacy: true });
    return this.resolveUser(intent, { path, field: legacyField, legacy: intent.legacy, onUnresolved });
  }

  /**
   * L'id dell'utente, o `null`. Nessun ripiego: `|| USER` prendeva l'utente di
   * servizio di `clients/<slug>.env` ogni volta che un nome non si risolveva, e
   * `resolveUser` aveva gia' fallito con un errore — quindi il compilatore
   * proseguiva con l'utente sbagliato E la run veniva bloccata dall'errore, oppure
   * (peggio) il nome era assente, non c'era errore, e il task partiva verso
   * l'account di servizio. Chi puo' ripiegare lo fa esplicitamente.
   */
  user(name, options = {}) { return this.resolveUser(name, options)?.id || null; }

  /** Alcuni payload GHL portano il nome dell'utente, non il suo id. */
  userName(name, options = {}) { return this.resolveUser(name, options)?.name || null; }

  /**
   * GHL crea i tag al primo uso, quindi un nome sbagliato non da' errore: crea un
   * tag gemello. "no recensione" e "no-recensione" diventano due tag distinti e
   * meta' delle automazioni guarda quello sbagliato. Qui i quasi-omonimi si
   * riconoscono e si riusa quello che esiste gia'.
   */
  tag(name) {
    const tags = this.inv.tags || [];
    const exactHits = tags.filter((tag) => norm(tag) === norm(name));
    if (exactHits.length > 1) return this.fail(`tag "${name}" duplicato nella location: risoluzione ambigua.`);
    if (exactHits.length === 1) return exactHits[0];

    const loose = (s) => norm(s).replace(/[\s_-]+/g, '');
    const looseHits = tags.filter((tag) => loose(tag) === loose(name));
    if (looseHits.length > 1) {
      return this.fail(`tag "${name}" ambiguo: quasi-omonimi presenti (${looseHits.join(', ')}).`);
    }
    if (looseHits.length === 1) {
      const near = looseHits[0];
      this.warn(`tag "${name}" non esiste, ma "${near}" si': uso quello esistente per non crearne un gemello.`);
      return near;
    }

    return this.fail(
      `tag "${name}" non esiste sulla location: nessun tag implicito. ` +
      'Dichiaralo nel blocco setup.tags e riesegui setup/read-back prima di compilare.'
    );
  }

  /** Risolve un campo custom CONTACT, per nome umano o field id. */
  customField(name) {
    return this.customFieldForModel(name, 'contact');
  }

  /** Risolve un campo custom OPPORTUNITY, per nome umano o field id. */
  opportunityCustomField(name) {
    return this.customFieldForModel(name, 'opportunity');
  }

  customFieldForModel(name, model) {
    const fields = this.inv.customFields || [];
    const hits = fields.filter((x) => norm(x.id) === norm(name)
      || (x.model === model && norm(x.name) === norm(name)));
    if (hits.length > 1) return this.fail(`campo custom ${model} "${name}" ambiguo, piu' campi corrispondono: ${hits.map(candidatoCampo).join(', ')}. Indica il campo per id.`);
    const f = hits[0];
    if (!f) {
      return this.fail(
        `campo custom ${model} "${name}" non esiste sulla location. ` +
        `Disponibili: ${fields.filter((x) => x.model === model).map((x) => x.name).join(', ') || '(nessuno)'}`
      );
    }
    if (f.model !== model) {
      return this.fail(`campo custom "${name}" appartiene al modello "${f.model}", non a ${model}.`);
    }
    return f;
  }

  /**
   * `[[CAMPO: nome]]` -> `{{<fieldKey>}}`. Nome o id, qualunque modello. GHL ammette lo stesso
   * nome su contact e opportunity: allora il nome non basta e si cita per id. Un campo del setup di questa run, in dry-run,
   * non ha ancora la chiave: il riferimento resta e si risolve all'apply.
   */
  campoCitato(nome, dove) {
    const fields = this.inv.customFields || [];
    let hits = fields.filter((x) => norm(x.id) === norm(nome) || norm(x.name) === norm(nome));
    // Gli UTM standard esistono su contatto e opportunità con lo stesso nome (setup/utm.mjs):
    // il nome vuol dire il contatto, quello dell'opportunità si cita per id.
    if (hits.length === 2 && nomeUtm({ name: nome }) && hits.some((x) => x.model === 'opportunity')) {
      const contatto = hits.filter((x) => (x.model || 'contact') === 'contact');
      if (contatto.length === 1) hits = contatto;
    }
    if (hits.length > 1) {
      return this.fail(`${dove}: campo "${nome}" ambiguo, piu' campi custom corrispondono: ${hits.map(candidatoCampo).join(', ')}. `
        + 'Cita per id quello giusto: [[CAMPO: <id>]].');
    }
    const f = hits[0];
    if (!f) {
      const vicini = nomiVicini(nome, fields.map((x) => x.name));
      return this.fail(`${dove}: campo "${nome}" non esiste sulla location. ` + (vicini.length
        ? `Nomi vicini: ${vicini.map((v) => `"${v}"`).join(', ')}.`
        : 'Nessun nome simile in inventory.customFields: dichiaralo in setup.custom_fields se la fonte lo chiede.'));
    }
    if (f.previewOnly) return `[[CAMPO: ${nome}]]`;
    if (typeof f.fieldKey !== 'string' || !f.fieldKey.startsWith(`${f.model}.`)) {
      return this.fail(`${dove}: campo "${f.name}" senza fieldKey nell'inventario: rilancia la discovery prima di compilare.`);
    }
    return `{{${f.fieldKey}}}`;
  }

  /**
   * Un `{{contact.x}}` o `{{opportunity.x}}` scritto a mano: uno standard letto dalla
   * location, il nome che il compilatore stesso scrive, o la chiave di un campo custom.
   * Se l'inventario non porta le chiavi per confrontarlo, il tag finisce in un solo
   * avviso a fine compilazione invece di fermare uno spec storico.
   */
  mergeTagGrezzo(modello, chiave, dove) {
    const tag = `{{${modello}.${chiave}}}`;
    if (tag === NOME_CONTATTO) return;
    const fields = this.inv.customFields || [];
    const campo = fields.find((f) => !f.previewOnly && f.fieldKey === `${modello}.${chiave}`);
    if (campo) {
      if (this.campiSoloPerNome) {
        this.fail(`${dove}: ${tag} e' il campo custom "${campo.name}": negli spec nuovi scrivi [[CAMPO: ${campo.name}]], mai la chiave a mano.`);
      }
      return;
    }
    const standard = this.inv.standardFields?.[modello];
    if (Array.isArray(standard) && standard.includes(chiave)) return;
    const chiaviNote = Array.isArray(standard)
      && fields.filter((f) => f.model === modello).every((f) => !f.previewOnly && typeof f.fieldKey === 'string');
    if (!chiaviNote) {
      this.mergeTagNonVerificati.add(tag);
      return;
    }
    const altroModello = fields.find((f) => f.fieldKey === `${modello === 'contact' ? 'opportunity' : 'contact'}.${chiave}`);
    const vicini = nomiVicini(chiave.replace(/_/g, ' '), fields.map((f) => f.name));
    this.fail(`${dove}: ${tag} non e' un campo della location ne' uno standard ${modello}. ` +
      (altroModello ? `Il campo "${altroModello.name}" e' ${altroModello.model}: scrivi [[CAMPO: ${altroModello.name}]].`
        : `Per un campo custom scrivi ${FORMA_CAMPO}` + (vicini.length ? `; nomi vicini: ${vicini.map((v) => `"${v}"`).join(', ')}.` : '.')));
  }

  /** Risolve un calendario, per nome umano o id, prima di scrivere un link. */
  calendar(name) {
    const calendars = this.inv.calendars || [];
    const hits = calendars.filter((x) => norm(x.id) === norm(name) || norm(x.name) === norm(name));
    if (hits.length > 1) return this.fail(`calendario "${name}" ambiguo: più calendari corrispondono.`);
    const c = hits[0];
    if (!c) {
      return this.fail(
        `calendario "${name}" non esiste sulla location. ` +
        `Disponibili: ${calendars.map((x) => x.name).join(', ') || '(nessuno)'}`
      );
    }
    return c;
  }
}

/*
 * I requisiti di ogni passo (il minimo perche' uno step faccia qualcosa) e la sua
 * traduzione in JSON GHL non stanno piu' qui: stanno nella voce del registro, un
 * modulo per famiglia (src/compile/registro.mjs, knowledge/compilatore-famiglie.md).
 *
 * Non e' una validazione di schema: e' l'elenco preciso dei difetti che i quattro
 * livelli di prova non vedono. Un `sms` senza `body` diventa `{attachments: []}`
 * (`JSON.stringify` butta gli `undefined`), il server lo accetta, la rilettura
 * conta uno step, la review confronta un atteso `undefined` e passa, e nello
 * screenshot lo step c'e'. Quattro verdi su un SMS vuoto che parte davvero.
 */

/** I passi che scrivono al contatto: la voce lo dichiara con `messaggioAlContatto`. */
const MESSAGGI_CONTATTO = new Set(vociAzioni()
  .filter((voce) => voce.messaggioAlContatto)
  .flatMap((voce) => [voce.spec, ...(voce.alias || [])]));


function contaMessaggi(passi = []) {
  return passi.reduce((n, passo) => {
    const propri = MESSAGGI_CONTATTO.has(passo?.type) ? 1 : 0;
    const rami = Array.isArray(passo?.branches)
      ? passo.branches.reduce((totale, ramo) => totale + contaMessaggi(ramo?.steps || []), 0)
      : 0;
    return n + propri + rami;
  }, 0);
}

/**
 * Messaggi che UN contatto riceve sul percorso piu' lungo. In sequenza si
 * sommano; le uscite di un passo con rami sono alternative, e nulla segue il
 * ramo (preflightSpec vieta un passo che biforca in mezzo alla catena), quindi
 * vale il massimo fra i rami.
 */
function messaggiPerPercorso(passi = []) {
  return passi.reduce((n, passo) => {
    const propri = MESSAGGI_CONTATTO.has(passo?.type) ? 1 : 0;
    const rami = Array.isArray(passo?.branches)
      ? Math.max(0, ...passo.branches.map((ramo) => messaggiPerPercorso(ramo?.steps || [])))
      : 0;
    return n + propri + rami;
  }, 0);
}

function haGoto(passi = []) {
  return passi.some((passo) => passo?.type === 'goto'
    || (Array.isArray(passo?.branches) && passo.branches.some((ramo) => haGoto(ramo?.steps || []))));
}

function goalTopLevel(passi = []) {
  return passi.find((passo) => passo?.type === 'goal' || passo?.type === 'workflow_goal');
}

/**
 * Un workflow che manda piu' messaggi allo stesso contatto lungo un percorso
 * deve dichiarare cosa interrompe la sequenza. Senza questo cancello il piano
 * puo' essere tecnicamente valido e continuare a scrivere a chi ha gia' risposto
 * o pagato. I rami sono alternativi e non si sommano; un goto riporta il
 * contatto su passi gia' contati, e allora si contano tutti i messaggi.
 *
 * `message_exit.mode: "none"` e' l'eccezione esplicita per i flussi in cui non
 * esiste un evento di uscita: non produce uno step GHL, ma obbliga lo spec a
 * spiegare la decisione. Un goal dentro un ramo non vale: i router vietano gia'
 * quel passo e l'uscita deve essere leggibile a livello di workflow.
 */
export function validateMessageExitPolicy(workflow) {
  const passi = workflow?.steps || [];
  const messaggi = haGoto(passi) ? contaMessaggi(passi) : messaggiPerPercorso(passi);
  if (messaggi < 2) return null;

  if (goalTopLevel(workflow.steps || [])) return null;

  const uscita = workflow.message_exit;
  if (uscita?.mode === 'none' && testo(uscita.reason)) return null;

  return `"${workflow.name}": ${messaggi} messaggi al contatto senza uscita esplicita. ` +
    'Aggiungi uno step "goal" valido, oppure "message_exit": { "mode": "none", "reason": "..." }. ' +
    'Il compilatore non inventa il tag che interrompe la sequenza.';
}

/**
 * La busta dello spec, prima di guardarci dentro.
 *
 * `run` sta qui e non e' pignoleria: e' il pezzo di nome di ogni artifact
 * (`plan.run-<RUN>.json`, `applied.run-<RUN>.json`) e il prefisso di ogni
 * workflow scritto. Con `run` assente `run.mjs` scriveva `plan.run-undefined.json`
 * e prefissava `[undefined] `, mentre `review.mjs` ha `spec.run || 'A'` scritto
 * dentro: la review confrontava il server con il piano di un'ALTRA run, quella di
 * ieri, e diceva conforme. Due nomi di file diversi per la stessa run e' un modo
 * silenzioso di revisionare il lavoro sbagliato.
 */
export function checkSpec(spec) {
  if (spec?.authoring_progress !== undefined && (typeof spec.authoring_progress !== 'object'
      || spec.authoring_progress === null || Array.isArray(spec.authoring_progress)
      || spec.authoring_progress.complete !== true)) {
    return ['authoring_progress.complete deve essere true: spec parziale, nessuna implementazione ammessa.'];
  }

  const err = [];
  if (!spec || typeof spec !== 'object') return ['lo spec non e\' un oggetto JSON.'];
  if (!testo(spec.client)) err.push('manca "client": e\' il nome che la guardia confronta con l\'account vero.');
  if (!testo(spec.run)) {
    err.push('manca "run": e\' il nome degli artifact e il prefisso dei workflow. Senza, la review confronta il server col piano di un\'altra run.');
  } else if (!/^[A-Za-z0-9_-]{1,16}$/.test(spec.run)) {
    err.push(`"run": "${spec.run}" non e\' utilizzabile in un nome di file: usa lettere, cifre, - o _ (max 16).`);
  }
  if (spec.setup !== undefined && (spec.setup === null || typeof spec.setup !== 'object' || Array.isArray(spec.setup))) {
    err.push('"setup" deve essere un oggetto: chiave -> lista di asset.');
  } else {
    for (const key of Object.keys(spec.setup ?? {})) {
      if (!/^[a-zA-Z0-9_-]+$/.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) err.push(`setup: chiave ${JSON.stringify(key)} non valida.`);
    }
  }
  if (!Array.isArray(spec.workflows) || spec.workflows.length === 0) {
    err.push('"workflows" assente o vuoto: non c\'e\' niente da compilare.');
  } else {
    const names = new Set();
    spec.workflows.forEach((w, i) => {
      if (!w || typeof w !== 'object' || Array.isArray(w)) {
        err.push(`workflows[${i}] non e\' un oggetto: il workflow non e\' compilabile.`);
        return;
      }
      if (!testo(w.name)) {
        err.push(`workflows[${i}] senza "name": e\' la chiave dell\'idempotenza, e un workflow senza nome non si ritrova alla run dopo.`);
      } else {
        const key = w.name.trim().toLowerCase();
        if (names.has(key)) err.push(`nome workflow duplicato: "${w.name}"`);
        names.add(key);
      }
    });
    const inspectShape = (steps, path) => {
      if (!Array.isArray(steps)) {
        err.push(`${path} deve essere un array.`);
        return;
      }
      for (const [stepIndex, step] of steps.entries()) {
        const stepPath = `${path}[${stepIndex}]`;
        if (!step || typeof step !== 'object' || Array.isArray(step)) {
          err.push(`${stepPath} deve essere un oggetto.`);
          continue;
        }
        if (voceAzione(step.type)?.rami) {
          if (!Array.isArray(step.branches)) {
            err.push(`${stepPath}.branches deve essere un array.`);
            continue;
          }
          for (const [branchIndex, branch] of step.branches.entries()) {
            if (!branch || typeof branch !== 'object' || Array.isArray(branch)) {
              err.push(`${stepPath}.branches[${branchIndex}] deve essere un oggetto.`);
              continue;
            }
            inspectShape(branch.steps, `${stepPath}.branches[${branchIndex}].steps`);
          }
        }
      }
    };
    spec.workflows.forEach((workflow, index) => {
      if (workflow && typeof workflow === 'object' && !Array.isArray(workflow)) {
        inspectShape(workflow.steps, `workflows[${index}].steps`);
      }
    });
  }
  return err;
}

function sourceBindingErrors(spec, { root = ROOT, requireSourceHash = false, requireClientSource = false } = {}) {
  const errors = [];
  const sourceDoc = spec?.source_doc;
  const sourceHash = spec?.source_sha256;
  if (!requireSourceHash && !sourceHash) return errors;
  if (typeof sourceDoc !== 'string' || !sourceDoc.trim()) {
    errors.push('manca "source_doc": serve il documento sorgente per verificare lo spec.');
    return errors;
  }
  if (isAbsolute(sourceDoc)) {
    errors.push('"source_doc" deve essere un percorso relativo al progetto, non assoluto.');
    return errors;
  }
  if (requireClientSource && !/^client-docs\//.test(sourceDoc)) {
    errors.push('"source_doc" deve puntare a client-docs/ nel percorso mutante: il documento e\' input non fidato.');
  }
  const absolute = resolve(root, sourceDoc);
  const rel = relative(root, absolute);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    errors.push('"source_doc" esce dalla radice del progetto.');
    return errors;
  }
  if (!existsSync(absolute)) {
    errors.push(`documento sorgente "${sourceDoc}" non esiste.`);
    return errors;
  }
  let realRoot;
  let realSource;
  try {
    realRoot = realpathSync(root);
    realSource = realpathSync(absolute);
  } catch {
    errors.push(`documento sorgente "${sourceDoc}" non e' leggibile.`);
    return errors;
  }
  const realRel = relative(realRoot, realSource);
  if (realRel.startsWith('..') || isAbsolute(realRel)) {
    errors.push('"source_doc" punta fuori dalla radice tramite symlink.');
    return errors;
  }
  let sourceStat;
  try { sourceStat = statSync(realSource); } catch {
    errors.push(`documento sorgente "${sourceDoc}" non e' leggibile.`);
    return errors;
  }
  if (!sourceStat.isFile()) {
    errors.push(`documento sorgente "${sourceDoc}" non e' un file regolare.`);
    return errors;
  }
  const actualHash = createHash('sha256').update(readFileSync(realSource)).digest('hex');
  if (!/^[0-9a-f]{64}$/i.test(String(sourceHash || ''))) {
    errors.push('"source_sha256" deve essere un SHA-256 esadecimale di 64 caratteri.');
  } else if (actualHash !== String(sourceHash).toLowerCase()) {
    errors.push(`"source_sha256" non combacia con i byte di ${sourceDoc}.`);
  }
  return errors;
}

export function preflightSpec(spec, options = {}) {
  const specErrors = checkSpec(spec);
  const errors = [...specErrors, ...sourceBindingErrors(spec, options), ...reserveErrors(spec)];
  if (!spec || typeof spec !== 'object' || !Array.isArray(spec.workflows)) return [...new Set(errors)];
  if (!specErrors.length) errors.push(...workflowExecutionCycleErrors(spec, options.workflowLayout ? planWorkflowDependencies(spec,{workflowLayout:options.workflowLayout}) : undefined).map(issue => issue.error));

  const knownStepTypes = nomiAzioni();
  // Un ramo puo' essere vuoto ("altrimenti termina"): i golden Ask AI ne hanno molti e il
  // server li salva. La catena principale del workflow invece deve avere almeno un passo.
  // Un contenitore (if_else, multi-path) o un goto non "fa" niente da solo: conta
  // solo cio' che sta dentro i suoi rami. `inspectSteps` restituisce quanti passi
  // "che fanno qualcosa" (ne' contenitore ne' goto) trova, contando anche dentro i
  // rami annidati: un ramo puo' restare vuoto, ma il workflow intero deve averne
  // almeno uno da qualche parte, altrimenti scrive un router/multi-path vuoto che
  // non fa mai niente (revisione avversariale, difetto A).
  const inspectSteps = (steps, path, ramo = false) => {
    if (steps === undefined && ramo) return 0;
    if (!Array.isArray(steps) || (!steps.length && !ramo)) {
      errors.push(`${path}: la catena deve contenere almeno un passo.`);
      return 0;
    }
    let reali = 0;
    for (const [index, step] of steps.entries()) {
      const at = `${path}[${index}]`;
      if (!step || typeof step !== 'object' || Array.isArray(step)) {
        errors.push(`${at}: passo non e' un oggetto.`);
        continue;
      }
      if (!testo(step.type)) {
        errors.push(`${at}: manca "type".`);
        continue;
      }
      if (!knownStepTypes.has(step.type)) {
        errors.push(`${at}: tipo step "${step.type}" non governato dal compilatore.`);
        continue;
      }
      const voce = voceAzione(step.type);
      const requirement = voce.requisiti?.(step);
      if (requirement) errors.push(`${at}: ${requirement}`);
      const recipientFields = voce.destinatario || null;
      if (recipientFields) {
        for (const issue of recipientAssertionsForStep(step, recipientFields, at)) {
          errors.push(`${at}: ${issue}`);
        }
      }
      if (voce.biforca && index < steps.length - 1) {
        const nome = step.type === 'if_else' ? 'if_else/router' : step.type;
        errors.push(`${at}: ${nome} non e' l'ultimo passo della catena; metti il passo successivo dentro un ramo.`);
      }
      if (voce.rami) {
        for (const [branchIndex, branch] of (step.branches || []).entries()) {
          reali += inspectSteps(branch?.steps, `${at}.branches[${branchIndex}].steps`, true);
        }
      } else if (step.type !== 'goto') {
        reali += 1;
      }
    }
    return reali;
  };

  for (const [index, workflow] of spec.workflows.entries()) {
    if (!workflow || typeof workflow !== 'object') continue;
    const at = `workflows[${index}]`;
    const passiReali = inspectSteps(workflow.steps, `${at}.steps`);
    if (Array.isArray(workflow.steps) && workflow.steps.length && passiReali === 0) {
      errors.push(
        `${at}.steps: nessun passo che faccia qualcosa (solo contenitori vuoti come if_else/multi-path, ` +
        'e/o goto): il workflow scriverebbe un router o un multi-path che non fa mai niente. Un ramo puo\' ' +
        'restare vuoto ("altrimenti non fare niente"), ma almeno un percorso del workflow deve avere un passo.',
      );
    }
    const triggerRequirement = voceTrigger(workflow.trigger?.kind)?.requisiti?.(workflow.trigger);
    if (triggerRequirement) errors.push(`${at}: trigger ${workflow.trigger.kind}: ${triggerRequirement}`);
    const messageExit = validateMessageExitPolicy(workflow);
    if (messageExit) errors.push(messageExit);
  }
  return [...new Set(errors)];
}

/** Un passo dello spec -> uno step GHL. Ignoto = errore, non un passo saltato in silenzio. */
function compileStep(s, r, ctx, path = null) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) {
    return r.fail(`"${ctx.workflowName}" — passo non e' un oggetto compilabile.`);
  }
  const voce = voceAzione(s.type);
  if (voce?.destinatario) {
    const shapeErrors = recipientAssertionsForStep(s, voce.destinatario, path);
    if (shapeErrors.length) {
      for (const error of shapeErrors) {
        r.fail(`"${ctx.workflowName}" — passo "${s.name || s.type}": ${error}`);
      }
      return null;
    }
  }
  const vuoto = voce?.requisiti?.(s);
  if (vuoto) return r.fail(`"${ctx.workflowName}" \u2014 passo "${s.name || s.type}": ${vuoto}`);
  if (!voce) {
    r.fail(`passo di tipo "${s.type}" sconosciuto in "${ctx.workflowName}"`);
    return null;
  }
  return voce.compila(s, {
    r,
    ctx,
    path,
    // I passi annidati (rami di una biforcazione) passano da qui: requisiti,
    // destinatari e voce ignota valgono anche dentro un ramo.
    compila: (passo, percorso) => compileStep(passo, r, ctx, percorso),
  });
}

function compileTrigger(t, r, ctx) {
  const voce = voceTrigger(t.kind);
  if (!voce) {
    r.fail(`trigger di tipo "${t.kind}" sconosciuto in "${ctx.workflowName}"`);
    return null;
  }
  const vuoto = voce.requisiti?.(t);
  if (vuoto) return r.fail(`"${ctx.workflowName}": trigger ${t.kind}: ${vuoto}`);
  return voce.compila(t, { r, ctx });
}

/*
 * Passi che leggono qualcosa dal trigger. Un `wait` su appuntamento aspetta l'orario
 * dell'appuntamento CHE HA FATTO PARTIRE il workflow, e un `wait` overdue la scadenza
 * della fattura del trigger: con un trigger che non porta ne' l'uno ne' l'altra il
 * server salva e `validate-workflows` dice valido (prova-voce wait-appointment e
 * wait-overdue, con contact_created), e a runtime non si aspetta niente. La mappa e'
 * quella della UI (`ud` in WaitStepV2, bundle dell'editor): appointment ->
 * appointment/customer_appointment, overdue -> invoice. ⚠ `overdue` e' la scadenza di
 * una FATTURA ("Invoice due date", "What will happen after invoice overdue"), non di
 * un task.
 */
const ATTESE_DAL_TRIGGER = {
  appointment: { trigger: ['appointment', 'customer_appointment'], cosa: "l'appuntamento del trigger" },
  overdue: { trigger: ['invoice'], cosa: 'la fattura del trigger' },
};

/*
 * Vincoli della sola UI: l'editor disabilita queste azioni nella barra laterale se il
 * workflow non ha uno dei trigger elencati (funzione `s` in AsideSection, bundle), ma il
 * server le salva e le valida anche senza (prova-voce ivr_say e respond_on_comment,
 * senza trigger: valid). Per questo sono avvisi. update_appointment_status non ha un
 * vincolo nella UI: aggiorna l'appuntamento del trigger, e senza non ne ha uno.
 */
const TRIGGER_ATTESI_UI = {
  ivr_say: ['ivr_incoming_call'],
  ivr_hangup: ['ivr_incoming_call'],
  ivr_gather: ['ivr_incoming_call'],
  ivr_collect_voicemail: ['ivr_incoming_call'],
  ivr_connect_call: ['ivr_incoming_call'],
  fb_interactive_messenger: ['facebook_comment_on_post', 'customer_reply'],
  ig_interactive_messenger: ['ig_comment_on_post', 'customer_reply'],
  respond_on_comment: ['facebook_comment_on_post', 'ig_comment_on_post', 'tiktok_comment_on_post'],
  update_appointment_status: ['appointment', 'customer_appointment'],
};

/*
 * Lo Scheduler non iscrive contatti: "It does not enroll contacts. Steps that require a
 * contact are skipped; the run continues to the next supported step" (help.gohighlevel.com,
 * Workflow Trigger - Scheduler, articolo 155000006653, letto il 09/12/2026). Un elenco dei
 * passi ammessi, non dei vietati: una voce nuova del registro resta fuori finche' qualcuno
 * non la ammette. Sono i buoni usi dell'articolo che il registro sa scrivere.
 */
const AMMESSI_CON_SCHEDULER = new Set(['internal_notification', 'task-notification', 'webhook', 'custom_webhook', 'update_custom_value']);

/** I passi compilati, rami compresi, che lo Scheduler salterebbe. */
function passiVersoIlContatto(steps) {
  return steps.flatMap((s) => [
    ...(AMMESSI_CON_SCHEDULER.has(s.type) ? [] : [s]),
    ...[...(s.rami || []), ...(s.percorsi || [])].flatMap((ramo) => passiVersoIlContatto(ramo.passi || [])),
  ]);
}

/** Le variabili fra passi: `{{custom_code.1.output}}` -> tipo e stepIndex. */
const RIFERIMENTO_PASSO = /\{\{\s*([a-z][a-z_-]*)\.(\d+)(?=[.\s}])/g;

function stringhe(v, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => stringhe(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => stringhe(x, out));
  return out;
}

/**
 * Quanti passi "che fanno qualcosa" ci sono nel piano gia' compilato, contando
 * dentro i rami di un if_else (`.rami[].passi`) e le uscite di un multi-path
 * (`.percorsi[].passi`) ricorsivamente. Un contenitore senza figli non conta, un
 * `goto` nemmeno: sono la stessa nozione di "passo reale" di `inspectSteps` in
 * `preflightSpec`, qui applicata DOPO che `dropUnresolved` ha tolto i passi verso
 * una persona che non e' un utente della location (revisione avversariale,
 * difetto A: un `assign_*` tolto da entrambi i rami di un if_else svuotava la
 * catena senza che nessuno se ne accorgesse, perche' il passo if_else stesso
 * restava e teneva `steps.length` a 1).
 */
function contaPassiReali(steps) {
  let reali = 0;
  for (const s of steps || []) {
    if (!s) continue;
    if (s.rami) {
      for (const r of s.rami) reali += contaPassiReali(r.passi || []);
    } else if (s.percorsi) {
      for (const perc of s.percorsi) reali += contaPassiReali(perc.passi || []);
    } else if (s.type !== 'goto') {
      reali += 1;
    }
  }
  return reali;
}

/* I sottotipi di condizione `opportunities` che leggono la pratica: stato, pipeline, fase. */
const SOTTOTIPI_PRATICA = { status: 'stato', pipelineId: 'pipeline', pipelineStageId: 'fase' };

/** I sottotipi di pratica nominati dalle condizioni di un nodo router o if_else, a qualunque profondita'. */
function condizioniSuPratica(attributi) {
  const visti = new Set();
  const visita = (v) => {
    if (Array.isArray(v)) { v.forEach(visita); return; }
    if (!v || typeof v !== 'object') return;
    if (v.conditionType === 'opportunities' && SOTTOTIPI_PRATICA[v.conditionSubType]) visti.add(SOTTOTIPI_PRATICA[v.conditionSubType]);
    Object.values(v).forEach(visita);
  };
  visita(attributi);
  return [...visti];
}

/**
 * Controlli che guardano il workflow intero, non il passo da solo: la coerenza fra i
 * passi e il trigger, e le variabili che nominano un passo precedente per stepIndex.
 * Lavorano sui template come li scrivera' `chain()`, che assegna anche `stepIndex`.
 */
export function controllaWorkflow(wf, steps, trigger, r, manual = []) {
  let templates;
  try {
    templates = chain(steps);
  } catch (err) {
    /*
     * Due famiglie di eccezioni arrivano da chain() (wf.mjs), e solo una era gia'
     * prevista quando questo catch e' nato (commit d2b9bbc, prima del goto):
     *
     *   - "non e' l'ultimo (della sua catena)": un passo che biforca (if_else,
     *     multi-path, o un goto: hanno tutti `biforca: true`) in mezzo alla
     *     catena. Lo stesso identico errore lo da' gia' `inspectSteps` dentro
     *     `preflightSpec`, sullo spec grezzo, PRIMA che si arrivi a compilare
     *     ("la voce" del commento originale): rialzarlo qui sarebbe un secondo
     *     errore identico per lo stesso difetto. Si tiene il silenzio di prima.
     *   - tutto il resto: risolviGoto() (bersaglio inesistente o in avanti,
     *     ciclo senza wait). Nessun altro punto del compilatore li vede: prima
     *     finivano inghiottiti qui, `plan`/`preflightSpec` dicevano 0 errori, e
     *     `apply` moriva con uno stack trace dentro `saveWorkflow` quando
     *     chiamava di nuovo chain() per scrivere davvero (revisione
     *     avversariale, difetto B). Diventano un fail strutturato.
     */
    if (!String(err?.message || '').includes("non e' l'ultimo")) {
      r.fail(`"${wf?.name}" — ${err.message}`);
    }
    return;
  }
  const nome = wf?.name;
  for (const problema of controllaCatena(templates)) r.fail(`"${nome}": ${DIFETTO_CATENA} ${problema}`);
  if (wf?.trigger?.kind === 'scheduler_trigger') {
    for (const s of passiVersoIlContatto(steps)) {
      r.fail(`"${nome}" — passo "${s.name}" (${s.type}): scheduler_trigger non iscrive contatti e GHL salta i passi che ne ` +
        'servono uno (help.gohighlevel.com, articolo 155000006653). Con lo scheduler restano internal_notification, task, ' +
        'webhook, custom_webhook e update_custom_value, senza rami ne\' attese. Per un messaggio a tutti i contatti in un giorno fisso (auguri) usa ' +
        'il trigger "manual" e una riga in manual_checklist per lanciarlo dalla smart list quel giorno.');
    }
  }
  const tipiTrigger = new Set(trigger?.type ? [trigger.type] : (voceTrigger(wf?.trigger?.kind)?.ghl || []));
  const descriviTrigger = tipiTrigger.size ? [...tipiTrigger].join(', ') : 'nessun trigger';

  for (const errore of erroriContestoOpportunita(steps, { triggerKind: wf?.trigger?.kind })) {
    r.fail(`"${nome}": ${errore}`);
  }

  // Un'attesa su una data dell'opportunita' vuole la pratica in contesto come l'update: dal
  // trigger o dal ramo found di un find_opportunity.
  const attesaSenzaPratica = passiSenzaPratica(templates, triggerPortaOpportunita(wf?.trigger?.kind), new Set(['wait']));
  for (const t of templates) {
    const attesa = t.type === 'wait' ? ATTESE_DAL_TRIGGER[t.attributes?.type] : null;
    if (attesa && !attesa.trigger.some((x) => tipiTrigger.has(x))) {
      r.fail(`"${nome}" — passo "${t.name}": attesa "${t.attributes.type}" aspetta ${attesa.cosa}, ` +
        `ma il trigger e' ${descriviTrigger}. Serve un trigger ${attesa.trigger.join(' o ')}: il server la salva e la valida ` +
        'lo stesso, e a runtime non aspetta niente.');
    }
    const dataOpportunita = t.type === 'wait' && String(t.attributes?.dynamicSpecificDate ?? '').startsWith('{{opportunity.');
    if (dataOpportunita && attesaSenzaPratica.has(t.id)) {
      r.fail(`"${nome}" — passo "${t.name}": attesa fino a ${t.attributes.dynamicSpecificDate} senza un'opportunita' in contesto ` +
        `(trigger ${descriviTrigger}). La porta un trigger di opportunita' (src/compile/trigger/contesto-opportunita.mjs) o il ramo found ` +
        'di un find_opportunity; il ramo not_found non ne ha. Senza, la data e\' vuota e a runtime non si aspetta niente.');
    }
    const attesi = TRIGGER_ATTESI_UI[t.type];
    if (attesi && !attesi.some((x) => tipiTrigger.has(x))) {
      r.warn(`"${nome}" — passo "${t.name}" (${t.type}): la UI lo abilita solo con un trigger ${attesi.join(' o ')}, ` +
        `qui ${descriviTrigger}. Il server lo salva e lo valida, ma a runtime il passo non ha da cosa partire.`);
    }
  }

  /*
   * Una condizione su stato, pipeline o fase senza la pratica in contesto (trigger di contatto,
   * o dopo una creazione, che non la seleziona) non e' un errore: bloccarla fermava 49 workflow
   * in 35 spec. Il motore legge un'opportunita' del contatto che nessuno ha provato quale sia.
   */
  const condizioniSenzaPratica = passiSenzaPratica(templates, triggerPortaOpportunita(wf?.trigger?.kind), new Set(['router', 'if_else']));
  for (const t of templates) {
    const su = condizioniSenzaPratica.has(t.id) ? condizioniSuPratica(t.attributes) : [];
    if (!su.length) continue;
    const riga = `"${nome}": NON VERIFICATO, l'if_else "${t.name}" confronta ${su.join(' e ')} dell'opportunita' senza un'opportunita' ` +
      `in contesto (trigger ${descriviTrigger}): legge l'opportunita' del contatto che sceglie il motore, non una pratica precisa. ` +
      'Provare con un contatto di prova che ha due opportunita\' (pipeline, fase o stato diversi) e controllare quale ramo prende ' +
      'prima di pubblicare.';
    if (!manual.includes(riga)) manual.push(riga);
  }

  const perId = new Map(templates.map((t) => [t.id, t]));
  for (const t of templates) {
    const antenati = [];
    for (let p = perId.get(t.parentKey); p; p = perId.get(p.parentKey)) antenati.push(p);
    for (const testo of stringhe(t.attributes)) {
      for (const [, tipo, n] of testo.matchAll(RIFERIMENTO_PASSO)) {
        if (!TIPI_CON_STEP_INDEX.has(tipo)) continue;
        const indice = Number(n);
        if (antenati.some((a) => a.type === tipo && a.stepIndex === indice)) continue;
        const altrove = templates.find((a) => a.type === tipo && a.stepIndex === indice);
        r.fail(`"${nome}" — passo "${t.name}": la variabile {{${tipo}.${indice}...}} ` +
          (altrove
            ? `nomina "${altrove.name}", che non viene prima di questo passo sul suo percorso (sta dopo o in un altro ramo).`
            : `nomina il ${tipo} numero ${indice}, che nel workflow non c'e'. I passi ${tipo} si numerano da 1 nell'ordine del workflow.`));
      }
    }
  }
}

/**
 * @returns {{plan: Array, errors: string[], warnings: string[], manual: string[], unverified: string[]}}
 */
export function compile(spec, inventory, {
  workflowLayout = null,
  fromName,
  fromEmail,
  recipientPolicy = spec?.recipient_policy || {},
  recipientProposals = spec?.recipient_proposals || {},
  resolutionArtifact = null,
  client = null,
  manifestId = null,
  source = null,
  campiSoloPerNome = false,
} = {}) {
  const resolutionErrors = resolutionArtifact
    ? validateRecipientResolutionArtifact(resolutionArtifact, {
      client: client ?? '',
      manifestId: manifestId ?? '',
      locationId: inventory?.location?.id
        ?? inventory?.location?._id
        ?? inventory?.location?.locationId
        ?? inventory?._meta?.locationId,
      companyId: inventory?.location?.companyId
        ?? inventory?.location?.company_id
        ?? inventory?.location?.company?.id,
      run: spec?.run,
      resolverVersion: RECIPIENT_RESOLVER_VERSION,
      inventorySha256: inventoryFingerprint(inventory),
    })
    : [];
  const r = new Resolver(inventory, {
    userMap: spec?.setup?.user_map || {},
    recipientPolicy,
    recipientProposals,
    resolutionArtifact,
    campiSoloPerNome,
  });
  // La busta prima del contenuto: se `run` manca, il piano che sto per produrre
  // finisce in un file che la review non andra' a cercare.
  const globalErrors = [...checkSpec(spec), ...reserveErrors(spec)];
  if (!globalErrors.length && workflowLayout) {
    globalErrors.push(...workflowExecutionCycleErrors(spec,planWorkflowDependencies(spec,{workflowLayout})).map(issue=>issue.error));
  }
  globalErrors.push(...resolutionErrors.map((error) => `resolution: ${error}`));
  for (const e of globalErrors) r.fail(e);
  if (globalErrors.length) {
    const manual = [...(spec?.manual_checklist || [])];
    const malformedWorkflows = Array.isArray(spec?.workflows) ? spec.workflows : [];
    return {
      plan: [],
      errors: r.errors,
      globalErrors: [...new Set(globalErrors)],
      warnings: r.warnings,
      workflowResults: malformedWorkflows.map((wf, index) => ({
        name: workflowLayout?.workflows.find(row=>row.lane==='deterministic'&&row.index===index)?.finalName ?? wf?.name ?? `workflows[${index}]`,
        source: wf?.source_section,
        outcome: RECIPIENT_OUTCOMES.BLOCKED,
        applicable: false,
        errors: [...new Set(globalErrors)],
        warnings: [],
        recipientResolutions: [],
      })),
      recipientResolutions: [],
      recipientResolverVersion: RECIPIENT_RESOLVER_VERSION,
      manual,
      unverified: [],
      openQuestions: spec?.open_questions || [],
      locationId: LOCATION,
    };
  }
  const manual = [...(spec.manual_checklist || []), ...reserveChecklist(spec)];
  const plan = [];
  const compilati = new Set();
  const workflowResults = [];
  const unverified = new Set();

  const seen = new Set();
  // I nomi dei workflow di questo spec, senza prefisso: add_to_workflow li riconosce
  // come fratelli e li cerca sul server come `[RUN] Nome` (voce in opportunita.mjs).
  const fratelli = (spec.workflows || []).map((w) => w?.name).filter((n) => typeof n === 'string');
  for (const [index, wf] of (spec.workflows || []).entries()) {
    const errorsBefore = r.errorEvents.length;
    const warningsBefore = r.warningEvents.length;
    if (seen.has(wf.name)) {
      const duplicate = `nome workflow duplicato: "${wf.name}"`;
      r.fail(duplicate);
      globalErrors.push(duplicate);
    }
    seen.add(wf.name);

    const ctx = { workflowName: wf.name, workflowIndex: index, manual, fromName, fromEmail, run: spec.run, fratelli, workflowLayout, finalName: workflowLayout ? layoutEntry(workflowLayout,wf.name).finalName : null };
    const uscita = validateMessageExitPolicy(wf);
    if (uscita) r.fail(uscita);
    const trigger = wf.trigger ? compileTrigger(wf.trigger, r, ctx) : null;
    if (trigger && UNVERIFIED_TRIGGERS.has(trigger.type)) unverified.add(trigger.type);

    const dove = (passo) => `"${wf.name}"${passo ? ` — passo "${passo}"` : ''}`;
    const rawSteps = Array.isArray(wf.steps) ? campiNeiTesti(wf.steps, {
      risolvi: (nome, passo) => r.campoCitato(nome, dove(passo)),
      grezzo: (modello, chiave, passo) => r.mergeTagGrezzo(modello, chiave, dove(passo)),
      malformato: (_testo, passo) => r.fail(`${dove(passo)}: riferimento a un campo senza i due punti. La forma e' ${FORMA_CAMPO}.`),
    }) : [];
    if (!Array.isArray(wf.steps)) r.fail(`"${wf.name}" — "steps" deve essere un array.`);
    const stepsConFind = inserisciFindPrimaDegliUpdate(rawSteps, {
      opportunita: triggerPortaOpportunita(wf.trigger?.kind),
    });
    const compiled = stepsConFind.map((s, stepIndex) => compileStep(
      s,
      r,
      ctx,
      `/workflows/${index}/steps/${stepIndex}`,
    ));
    const droppedSteps = compiled.filter((s) => s === STEP_DROPPED).length;
    const steps = compiled.filter((s) => s !== STEP_DROPPED);
    const compilatiPerBene = steps.length > 0 && steps.every(Boolean);
    if (compilatiPerBene) controllaWorkflow(wf, steps, trigger, r, manual);
    const workflowErrors = r.errorEvents.slice(errorsBefore);
    const workflowWarnings = r.warningEvents.slice(warningsBefore);
    // Stessa regola di preflightSpec (difetto A), ma dopo dropUnresolved: un
    // if_else/multi-path che resta come UNICO passo di primo livello con tutti i
    // rami svuotati da un passo tolto non e' "senza passi" per `steps.length`
    // (il contenitore c'e' ancora), ma non fa niente lo stesso.
    const passiReali = compilatiPerBene ? contaPassiReali(steps) : 0;
    if (!steps.length) {
      workflowErrors.push(droppedSteps
        ? `"${wf.name}" resta senza passi: ${droppedSteps === 1 ? 'l\'unico passo nomina' : 'tutti i passi nominano'} persone che non sono utenti di questa location`
        : `"${wf.name}" non ha nessuno step compilabile`);
    } else if (compilatiPerBene && passiReali === 0) {
      workflowErrors.push(
        `"${wf.name}" non fa niente: dopo aver tolto i passi verso persone che non sono utenti di questa ` +
        'location restano solo contenitori vuoti (if_else/multi-path) e/o goto, nessun passo che agisca.',
      );
    }
    const complete = workflowErrors.length === 0 && steps.length > 0 && steps.every(Boolean)
      && Boolean(!wf.trigger || trigger || wf.trigger.kind === 'manual');
    const recipientResolutions = r.recipientResolutions.filter((entry) =>
      String(entry.path || '').startsWith(`/workflows/${index}/`));
    const hasApproval = recipientResolutions.some((entry) => entry.outcome === RECIPIENT_OUTCOMES.APPROVAL);
    const outcome = complete
      ? (workflowWarnings.length || recipientResolutions.some((entry) => entry.outcome === RECIPIENT_OUTCOMES.WARNING)
        ? RECIPIENT_OUTCOMES.WARNING
        : RECIPIENT_OUTCOMES.ACCEPTED)
      : (hasApproval ? RECIPIENT_OUTCOMES.APPROVAL : RECIPIENT_OUTCOMES.BLOCKED);
    const workflowResult = {
      name: workflowLayout ? layoutEntry(workflowLayout,wf.name).finalName : wf.name,
      source: wf.source_section,
      outcome,
      applicable: complete,
      errors: [...new Set(workflowErrors)],
      warnings: [...new Set(workflowWarnings)],
      recipientResolutions,
      droppedSteps,
      provisionalRecipients: recipientResolutions.filter((entry) => entry.code === 'service_assignee_fallback').length,
    };
    workflowResults.push(workflowResult);
    if (complete) {
      compilati.add(wf.name);
      plan.push({
        name: workflowLayout ? layoutEntry(workflowLayout,wf.name).finalName : wf.name,
        ...(workflowLayout && layoutEntry(workflowLayout,wf.name).folderName ? {folderName:layoutEntry(workflowLayout,wf.name).folderName} : {}),
        triggers: trigger ? [trigger] : [],
        // Distingue "nessun trigger perche' e' manuale" da "il trigger non si e' risolto":
        // nel report leggerli uguali nasconde un errore.
        triggerFailed: Boolean(wf.trigger) && !trigger && wf.trigger.kind !== 'manual',
        steps,
        source: wf.source_section,
        ...(wf.message_exit ? { messageExit: wf.message_exit } : {}),
      });
    }
  }

  // Dopo il ciclo: un avviso sullo spec intero non cambia l'esito di un singolo workflow.
  for (const warning of tagUsageWarnings(spec, { source })) r.warn(warning);
  const senzaScadenza = r.taskSenzaScadenza.filter((t) => compilati.has(t.workflow)).map((t) => `${t.workflow} / ${t.passo}`);
  if (senzaScadenza.length) {
    r.warn(`${senzaScadenza.length} task senza scadenza nello spec: messa a 1 giorno, scelta nostra e non del documento, ` +
      `perche' un task senza scadenza impedisce all'editor di pubblicare il workflow. Da controllare: ${senzaScadenza.join('; ')}.`);
  }
  if (r.mergeTagNonVerificati.size) {
    r.warn(`merge tag non verificati: l'inventario non porta fieldKey e standardFields per confrontarli ` +
      `(inventario di prima della discovery con le chiavi, o campi che il setup di questa run deve ancora creare): ` +
      `${[...r.mergeTagNonVerificati].sort().join(', ')}.`);
  }

  return {
    plan,
    errors: r.errors,
    globalErrors: [...new Set(globalErrors)],
    warnings: r.warnings,
    workflowResults,
    recipientResolutions: r.recipientResolutions,
    recipientResolverVersion: RECIPIENT_RESOLVER_VERSION,
    manual,
    unverified: [...unverified],
    openQuestions: spec.open_questions || [],
    locationId: LOCATION,
  };
}
