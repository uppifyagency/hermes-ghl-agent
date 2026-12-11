// Discovery: impara dagli oggetti GHL veri invece di indovinare.
//
// Due workflow sulla location ("01. Nuovo lead", "02. Da chiamare") sono stati
// configurati a mano nella UI e hanno proprio i trigger che al builder mancano
// (ingresso in fase di pipeline). Leggerne il payload esatto e' l'unico modo
// onesto di confermare la forma prima di scrivere 20 workflow su un account cliente.
//
//   npm run discover
//
// Scrive artifacts/discovery/*.json e stampa un referto leggibile.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ARTIFACTS, ROOT, CLIENT, LOCATION, COMPANY, pit, isMain } from './client.mjs';
import { listWorkflows, getWorkflow, getTriggers, savedEmptyDraft, UNVERIFIED_TRIGGERS } from './wf.mjs';
import { assertExistingPathInside } from '../paths.mjs';
import { loadManifest, sha256File, validateManifest } from '../run/manifest.mjs';
import { trustedReservedWorkflow } from '../run/workflow-ledger.mjs';
import { InventarioInutilizzabile, rigaMarcatore, voce } from './inventario-inutilizzabile.mjs';

export { InventarioInutilizzabile };

const OUT = join(ARTIFACTS, 'discovery');
const log = (...a) => console.log('[discover]', ...a);

const write = (name, data) => {
  mkdirSync(OUT, { recursive: true, mode: 0o700 });
  const file = join(OUT, name);
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
};

export const requireArray = (data, key, label) => {
  if (!data || typeof data !== 'object' || !Array.isArray(data[key])) {
    throw new Error(`response ${label} senza array ${key}: inventario parziale, mi fermo`);
  }
  return data[key];
};

const collezioneDi = (label) => label.replace(/\[.*$/, '');

export const requireMemberId = (value, label) => {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || !value.id.trim()) {
    throw new InventarioInutilizzabile(collezioneDi(label), `${label} senza id`, [voce(value)]);
  }
  return value;
};

export const requireMemberName = (value, label) => {
  if (!value || typeof value !== 'object' || typeof value.name !== 'string' || !value.name.trim()) {
    throw new InventarioInutilizzabile(collezioneDi(label), `${label} senza name`, [voce(value)]);
  }
  return value;
};

/**
 * `ambito` separa gli spazi dei nomi. Per i customFields e' il model: GHL ammette lo stesso nome
 * su contact e opportunity, e il compilatore li risolve per model o per id.
 */
export const assertUniqueNames = (items, label, ambito = () => '') => {
  const seen = new Map();
  for (const item of items) {
    const nome = String(item?.name || '').trim().toLowerCase();
    if (!nome) continue;
    const dove = ambito(item);
    const key = `${dove}\u0000${nome}`;
    if (seen.has(key)) {
      throw new InventarioInutilizzabile(collezioneDi(label), `${dove ? `${label} ${dove}` : label} con nome duplicato "${item.name}": risoluzione ambigua`,
        [seen.get(key), item].map(voce));
    }
    seen.set(key, item);
  }
  return items;
};

/**
 * I nomi degli utenti non sono un'identita': due persone possono chiamarsi allo
 * stesso modo. L'ID invece deve essere unico nell'inventory, altrimenti il resolver
 * non puo' produrre una decisione deterministica.
 */
export const assertUniqueUserIds = (items) => {
  const seen = new Set();
  for (const item of items) {
    const id = String(item?.id || '').trim();
    if (!id) continue;
    if (seen.has(id)) throw new InventarioInutilizzabile('users', `users con id duplicato "${id}"`, items.filter((u) => String(u?.id || '').trim() === id).map(voce));
    seen.add(id);
  }
  return items;
};

function canonicalLocation(data) {
  const source = data?.location ?? data;
  const id = source?.id ?? source?._id ?? source?.locationId;
  const name = source?.name ?? source?.businessName ?? source?.companyName;
  const companyId = source?.companyId ?? source?.company_id ?? source?.company?.id;
  if (typeof id !== 'string' || !id.trim()) throw new InventarioInutilizzabile('location', 'location senza id');
  if (typeof name !== 'string' || !name.trim()) throw new InventarioInutilizzabile('location', 'location senza name', [{ id }]);
  if (typeof companyId !== 'string' || !companyId.trim()) throw new Error('location senza companyId: membership non verificabile, mi fermo');
  if (id.trim() !== String(LOCATION).trim()) throw new Error(`location risposta diversa dal target: attesa ${LOCATION}, letta ${id}`);
  if (COMPANY && companyId.trim() !== String(COMPANY).trim()) throw new Error(`company location diversa dal target: attesa ${COMPANY}, letta ${companyId}`);
  return { ...source, id: id.trim(), name: name.trim(), companyId: companyId.trim() };
}

const percorsoStandard = (model) => `/locations/${LOCATION}/customFields/search?parentId=&skip=0&limit=500` +
  `&documentType=field&model=${model}&query=&includeStandards=true`;

/** Le chiavi senza prefisso dei campi `standard` di un modello; null se la risposta non le porta. */
export const chiaviStandard = (model) => (d) => {
  const rows = Array.isArray(d?.customFields) ? d.customFields : [];
  const chiavi = rows.filter((f) => f?.standard === true && typeof f.fieldKey === 'string')
    .map((f) => f.fieldKey.startsWith(`${model}.`) ? f.fieldKey.slice(model.length + 1) : f.fieldKey)
    .filter((k) => /^[a-z0-9_]+$/i.test(k));
  return chiavi.length ? [...new Set(chiavi)] : null;
};

/** Inventario leggibile via PIT: pipeline, fasi, tag, campi, utenti, calendari. */
export async function inventory({ read = pit, saveInventory = (inv) => write('inventory.json', inv),
  reservationContext = activeReservationContext(), getReservedWorkflow = getWorkflow, readReservedTriggers = getTriggers,
} = {}) {
  /**
   * Le letture PIT falliscono a intermittenza (visto dal vivo sull'endpoint utenti).
   * Un inventario degradato in silenzio e' peggio di un errore: il compilatore
   * legge "nessun tag" come "il tag non esiste" e ne crea un gemello, e "nessun
   * utente" come "il referente non c'e'". Quindi: un retry, poi si alza.
   * `required: false` solo per cio' che nessuna decisione usa.
   */
  const grab = async (label, path, pick, { required = true, transport = read } = {}) => {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const r = await transport('GET', path);
      if (r.ok) return pick ? pick(r.data) : r.data;
      if (attempt === 1) {
        log(`! ${label}: ${r.status}, riprovo`);
        await new Promise((res) => setTimeout(res, 1500));
        continue;
      }
      if (required) {
        throw new Error(
          `lettura "${label}" fallita (${r.status}) dopo 2 tentativi. ` +
          `Meglio fermarsi: su un inventario incompleto il compilatore prende decisioni sbagliate.`
        );
      }
      log(`! ${label}: ${r.status}, non critico: proseguo senza`);
      return null;
    }
  };

  const location = await grab('location', `/locations/${LOCATION}`, canonicalLocation);
  const requests = {
    pipelines: () => grab('pipelines', `/opportunities/pipelines?locationId=${LOCATION}`, (d) =>
      assertUniqueNames(requireArray(d, 'pipelines', 'pipelines').map((p, pipelineIndex) => {
        requireMemberId(p, `pipelines[${pipelineIndex}]`);
        requireMemberName(p, `pipelines[${pipelineIndex}]`);
        const stages = assertUniqueNames(requireArray(p, 'stages', `pipelines[${pipelineIndex}].stages`).map((s, stageIndex) => {
          requireMemberId(s, `pipelines[${pipelineIndex}].stages[${stageIndex}]`);
          requireMemberName(s, `pipelines[${pipelineIndex}].stages[${stageIndex}]`);
          return { id: s.id, name: s.name, position: s.position };
        }), `stages pipeline "${p.name}"`);
        return { id: p.id, name: p.name, stages };
      }), 'pipelines')),
    tags: () => grab('tags', `/locations/${LOCATION}/tags`, (d) => {
      const names = requireArray(d, 'tags', 'tags').map((t, index) => {
        if (!t || typeof t.name !== 'string' || !t.name.trim()) throw new InventarioInutilizzabile('tags', `tags[${index}] senza name`);
        return t.name;
      });
      assertUniqueNames(names.map((name) => ({ name })), 'tags');
      const loose = new Map();
      for (const name of names) {
        const key = name.trim().toLowerCase().replace(/[\s_-]+/g, '');
        const list = loose.get(key) || [];
        list.push(name);
        loose.set(key, list);
      }
      for (const [key, list] of loose) {
        if (list.length > 1) throw new InventarioInutilizzabile('tags', `tags quasi-omonimi ambigui (${key}): ${list.join(', ')}`, list.map((name) => ({ name })));
      }
      return names;
    }),
    // `?model=all` e' obbligatorio: senza, l'endpoint restituisce solo i campi
    // contact e quelli opportunity risultano inesistenti. Il setup li ricreerebbe
    // a ogni giro (400 "gia' esistente") e non sarebbe piu' idempotente.
    customFields: () => grab('customFields', `/locations/${LOCATION}/customFields?model=all`, (d) =>
      assertUniqueNames(requireArray(d, 'customFields', 'customFields').map((f, index) => {
        requireMemberId(f, `customFields[${index}]`);
        requireMemberName(f, `customFields[${index}]`);
        if (typeof f.model !== 'string' || !f.model.trim()) throw new InventarioInutilizzabile('customFields', `customFields[${index}] senza model`, [voce(f)]);
        // La chiave del merge tag non si calcola dal nome (lo slug di GHL toglie gli accenti
        // senza traslitterare, e le collisioni sono ignote): si legge, o il campo non si cita.
        if (typeof f.fieldKey !== 'string' || !f.fieldKey.startsWith(`${f.model}.`)) {
          throw new InventarioInutilizzabile('customFields', `customFields[${index}] "${f.name}" senza fieldKey ${f.model}.*`, [voce(f)]);
        }
        return {
          id: f.id,
          name: f.name,
          dataType: f.dataType,
          model: f.model,
          fieldKey: f.fieldKey,
          options: f.options ?? f.picklistOptions,
          picklistOptions: f.picklistOptions,
        };
      }), 'customFields', (f) => f.model)),
    customValues: () => grab('customValues', `/locations/${LOCATION}/customValues`, (d) =>
      requireArray(d, 'customValues', 'customValues').map((v) => ({ id: v.id, name: v.name })), { required: false }),
    lostReasons: () => grab('lostReasons', `/opportunities/lost-reason?locationId=${LOCATION}`, (d) =>
      assertUniqueNames(requireArray(d, 'lostReasons', 'lostReasons').map((r, index) => {
        const item = { id: r?._id ?? r?.id, name: r?.name };
        requireMemberId(item, `lostReasons[${index}]`);
        requireMemberName(item, `lostReasons[${index}]`);
        return item;
      }), 'lostReasons'), { required: false }),
    users: () => grab('users', `/users/?locationId=${LOCATION}`, (d) => {
      const rows = requireArray(d, 'users', 'users').map((u, index) => {
        requireMemberId(u, `users[${index}]`);
        requireMemberName(u, `users[${index}]`);
        return {
          id: u.id,
          name: u.name,
          email: u.email,
          role: u.roles?.role ?? u.role,
          jobRole: u.jobRole ?? u.job_role,
          title: u.title,
          recipientRole: u.recipientRole ?? u.recipient_role,
          roles: u.roles,
          permissions: u.permissions ?? u.roles?.permissions,
          companyId: u.companyId ?? u.company_id ?? u.company?.id,
          locationId: u.locationId ?? u.location_id,
          locationIds: u.locationIds ?? u.location_ids ?? u.roles?.locationIds ?? u.roles?.location_ids,
          active: u.active,
          status: u.status,
          deleted: u.deleted,
          membership: u.membership ?? u.membershipStatus ?? u.locationMembership,
        };
      });
      return assertUniqueUserIds(rows);
    }),
    calendars: () => grab('calendars', `/calendars/?locationId=${LOCATION}`, (d) =>
      assertUniqueNames(requireArray(d, 'calendars', 'calendars').map((c, index) => {
        requireMemberId(c, `calendars[${index}]`);
        requireMemberName(c, `calendars[${index}]`);
        return { id: c.id, name: c.name, slug: c.slug ?? null, widgetSlug: c.widgetSlug ?? null, autoConfirm: c.autoConfirm ?? null };
      }), 'calendars'), { required: false }),
    // I form entrano nell'inventario da quando `setup` li crea: senza la lista, il
    // confronto per nome vedrebbe sempre zero e ogni ri-run creerebbe un doppione.
    // Il campo id qui e' `_id`, non `id`, e sbagliarlo fa fallire l'idempotenza in silenzio.
    forms: () => grab('forms', `/forms/?locationId=${LOCATION}&limit=100`, (d) =>
      assertUniqueNames(requireArray(d, 'forms', 'forms').map((f, index) => {
        const row = { id: f._id ?? f.id, name: f.name };
        requireMemberId(row, `forms[${index}]`);
        requireMemberName(row, `forms[${index}]`);
        return row;
      }), 'forms'), { required: false }),
    workflowsPublic: () => grab('workflows(PIT)', `/workflows/?locationId=${LOCATION}`, async (d) => {
      const rows = [];
      for (const [index, w] of requireArray(d, 'workflows', 'workflows').entries()) {
        requireMemberId(w, `workflows[${index}]`);
        if (typeof w.name !== 'string' || !w.name.trim()) {
          const reservation = currentHarvestReservation(reservationContext);
          if (!reservation) requireMemberName(w, `workflows[${index}]`);
          const [workflow, triggers] = await Promise.all([getReservedWorkflow(w.id), readReservedTriggers(w.id)]);
          const owned = proveEmptyReservation(reservation, w, workflow, triggers);
          if (!owned) throw new Error(`workflows[${index}] senza name e prova reservation: inventario incompleto`);
          rows.push({ id: w.id, name: owned.name, status: w.status, observedName: workflow.name ?? null,
            recoveryReserved: true, recoveryIncomplete: true, draftVerified: w.status === 'draft' });
          continue;
        }
        requireMemberName(w, `workflows[${index}]`);
        rows.push({ id: w.id, name: w.name, status: w.status, ...(w.parentId ? {parentId:w.parentId} : {}) });
      }
      return rows;
    }, { required: false, transport: read === pit
      ? async () => ({ ok:true, data:{workflows:await listWorkflows({allowDuplicateNames:true,allowIncomplete:Boolean(currentHarvestReservation(reservationContext))})} })
      : read }),
    // Le chiavi standard dei merge tag ({{contact.first_name}}), dalla location e non da un
    // elenco a mano. Facoltative: se mancano, il compilatore declassa il controllo ad avviso.
    // In serie, non in parallelo: il pool resta a tre letture concorrenti.
    standardFields: async () => {
      const contact = await grab('standardFields contact', percorsoStandard('contact'), chiaviStandard('contact'), { required: false });
      const opportunity = contact && await grab('standardFields opportunity', percorsoStandard('opportunity'), chiaviStandard('opportunity'), { required: false });
      return contact && opportunity ? { contact, opportunity } : null;
    },
  };

  const entries = Object.entries(requests);
  const results = new Array(entries.length);
  let next = 0;
  let failure = null;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (!failure && next < entries.length) {
      const index = next++;
      try {
        results[index] = await entries[index][1]();
      } catch (error) {
        failure ??= error instanceof Error ? error : new Error(`lettura inventario fallita: ${String(error)}`);
      }
    }
  }));
  if (failure) throw failure;
  const inv = { location, ...Object.fromEntries(entries.map(([key], index) => [key, results[index]])) };

  // Una location vergine puo' avere zero pipeline o zero utenti nel catalogo. La
  // risposta completa e' valida; sara' il resolver a bloccare soltanto gli step che
  // richiedono l'asset mancante. Un container assente o malformato resta bloccante.
  const locationCompanyId = String(inv.location.companyId).trim();
  const scopedUsers = inv.users || [];
  const usersLocationScoped = scopedUsers.length > 0 && scopedUsers.every((user) => {
    const ids = user.locationIds || (user.locationId ? [user.locationId] : []);
    return Array.isArray(ids) && ids.map(String).includes(LOCATION);
  });
  const usersCompanyScoped = scopedUsers.length > 0 && scopedUsers.every((user) =>
    String(user.companyId || '').trim() === locationCompanyId);
  inv._meta = {
    usersLocationScoped,
    usersCompanyScoped,
    locationId: LOCATION,
    source: `/users/?locationId=${LOCATION}`,
  };

  await saveInventory(inv);
  log('pipeline:', (inv.pipelines || []).length,
      '| tag:', (inv.tags || []).length,
      '| campi:', (inv.customFields || []).length,
      '| utenti:', (inv.users || []).length);
  for (const p of inv.pipelines || []) log(`  pipeline "${p.name}": ${p.stages.map((s) => s.name).join(' → ')}`);
  return inv;
}

/*
 * I workflow della location possono portare segreti veri negli attributi (la chiave
 * OpenAI di chatgpt, l'api_secret di google_analytics, l'authorization di un webhook,
 * l'header "Authorization: Bearer ..." di un custom_webhook): workflow-shapes.json e
 * trigger-samples.json sono artifact che finiscono nei backup, quindi il valore si
 * oscura per nome del campo, qualunque sia il suo tipo (stringa o oggetto), non solo
 * quando e' una stringa.
 */
const CAMPO_SEGRETO = /^(api[_-]?key|api[_-]?secret|client[_-]?secret|access[_-]?token|refresh[_-]?token|token|secret|authorization|bearer|password)$/i;
// Header spediti come array di coppie {key, value}: qui il nome del segreto non sta
// nella chiave dell'oggetto ("key"/"value" sono sempre gli stessi) ma nel VALORE di
// `key` (es. {key: "Authorization", value: "Bearer ..."}).
const HEADER_SEGRETO = /^(authorization|x-api-key|api-key|x-auth-token|cookie)$/i;
const REDACTED = '[REDACTED]';

const isHeaderPair = (v) =>
  v && typeof v === 'object' && !Array.isArray(v) &&
  typeof v.key === 'string' && Object.prototype.hasOwnProperty.call(v, 'value');

const redact = (x) => {
  if (x === null || x === undefined || x === '') return x; // niente da nascondere
  if (typeof x === 'string' && /^\[REDACTED/.test(x)) return x; // gia' oscurato, idempotente
  return REDACTED;
};

export function oscuraSegreti(v) {
  if (Array.isArray(v)) return v.map(oscuraSegreti);
  if (!v || typeof v !== 'object') return v;
  const headerPair = isHeaderPair(v);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => {
    if (headerPair && k === 'value' && HEADER_SEGRETO.test(String(v.key || ''))) return [k, redact(x)];
    if (CAMPO_SEGRETO.test(k)) return [k, redact(x)];
    return [k, oscuraSegreti(x)];
  }));
}

function activeReservationContext() {
  return { root: ROOT, client: CLIENT, location: LOCATION, companyId: COMPANY,
    run: process.env.RUN, specSha256: process.env.GHL_SPEC_SHA256, manifestId: process.env.GHL_MANIFEST_ID };
}

function currentHarvestReservation(context) {
  if (!context?.manifestId) return null;
  const { root, client, run, location, companyId, specSha256, manifestId } = context;
  if (!root || !client || !run || !location || !companyId || !specSha256) {
    throw new Error('harvest reservation context incompleto');
  }
  const manifestPath = join('artifacts', client, `run-manifest.run-${run}.json`);
  const manifest = loadManifest(assertExistingPathInside(root, resolve(root, manifestPath), 'harvest manifest'));
  const errors = validateManifest(manifest, { root, client, run, location, companyId, specSha256, allowPartialPhases: true });
  if (manifest?.manifestId !== manifestId) errors.push('manifestId diverso dalla run corrente');
  if (errors.length) throw new Error(`harvest reservation binding invalido: ${errors.join('; ')}`);
  const specPath = assertExistingPathInside(root, resolve(root, manifest.specPath), 'harvest spec');
  const spec = JSON.parse(readFileSync(specPath, 'utf8'));
  if (sha256File(specPath) !== specSha256 || (spec.source_sha256 ?? null) !== manifest.sourceSha256
    || (spec.source_doc ?? null) !== manifest.sourceDoc || (spec.run || 'A') !== run) {
    throw new Error('harvest reservation source/spec cambiato');
  }
  if (typeof manifest.sourceDoc !== 'string' || !/^[0-9a-f]{64}$/i.test(manifest.sourceSha256 || '')) {
    throw new Error('harvest reservation source binding incompleto');
  }
  const sourcePath = assertExistingPathInside(root, resolve(root, manifest.sourceDoc), 'harvest source');
  if (sha256File(sourcePath) !== manifest.sourceSha256) {
    throw new Error('harvest reservation source bytes cambiati');
  }
  if (manifest.workflowRecovery && manifest.workflowRecovery.schemaVersion !== 1) {
    throw new Error('harvest reservation schema non supportata');
  }
  return { root, client, run, manifestPath, manifest };
}

function proveEmptyReservation(reservation, row, workflow, triggers) {
  const candidates = Object.entries(reservation?.manifest.workflowRecovery?.workflows || {})
    .filter(([name, entry]) => ['reserved', 'name_intent'].includes(entry.state)
      && (entry.id === row.id || name === row.name));
  if (candidates.length > 1) throw new Error(`workflow ${row.id}: riserva corrente ambigua, harvest incompleto`);
  if (!candidates.length) return null;
  const [name, entry] = candidates[0];
  const workflowData = workflow?.workflowData;
  const validContainers = (workflowData == null || typeof workflowData === 'object' && !Array.isArray(workflowData))
    && (workflowData?.templates === undefined || Array.isArray(workflowData.templates))
    && (workflow?.templates === undefined || Array.isArray(workflow.templates));
  const proof = row.id === entry.id && validContainers && (row.name ?? null) === (workflow.name ?? null)
    && trustedReservedWorkflow({ ...reservation, name, workflow, triggers, status: row.status,
      allowIncomplete: row.status === undefined || !row.name });
  if (!proof) throw new Error(`workflow ${row.id}: riserva corrente modificata o non verificabile, harvest incompleto`);
  return { name, entry, proof };
}

/** Payload reale di trigger e step dei workflow esistenti. Serve la sessione admin. */
export async function harvestShapes({
  list = listWorkflows, get = getWorkflow, readTriggers = getTriggers, save = write,
  reservationContext = activeReservationContext(),
} = {}) {
  const reservation = currentHarvestReservation(reservationContext);
  const rows = await list({ allowDuplicateNames: true, allowIncomplete: Boolean(reservation) });
  log('workflow sulla location:', rows.length);

  const shapes = [];
  const triggerSamples = {};
  const skippedReservations = [];

  for (const row of rows) {
    const [wf, triggers] = await Promise.all([
      get(row.id),
      readTriggers(row.id),
    ]);
    // Read-only discovery can omit an owned shell before identity repair.
    const reserved = proveEmptyReservation(reservation, row, wf, triggers);
    if (reserved) {
      const { name, entry, proof } = reserved;
      skippedReservations.push({ id: row.id, name, status: row.status ?? null, listStatus: row.status ?? null,
        draftVerified: row.status === 'draft', version: proof.version,
        state: entry.state, observedName: wf.name ?? null, listName: row.name ?? null,
        reason: 'journal-proven empty reservation', completed: false,
        manifestId: reservation.manifest.manifestId, shellHash: entry.shellHash });
      continue;
    }
    if (!row.name) throw new Error(`workflow ${row.id} senza nome e prova reservation: harvest incompleto`);
    const templates = wf.workflowData?.templates || wf.templates || (savedEmptyDraft(row.status, wf) ? [] : undefined);
    if (!Array.isArray(templates)) {
      throw new Error(`workflow ${row.id} senza workflowData.templates: harvest incompleto`);
    }
    shapes.push({ id: row.id, name: row.name, status: row.status, triggers: oscuraSegreti(triggers), steps: oscuraSegreti(templates) });

    for (const t of triggers) {
      if (!t?.type) continue;
      triggerSamples[t.type] ??= t; // primo esemplare per tipo
    }
  }

  save('workflow-shapes.json', shapes);
  save('trigger-samples.json', oscuraSegreti(triggerSamples));
  save('skipped-reservations.json', skippedReservations);
  if (skippedReservations.length) log('riserve vuote escluse dalla raccolta:', skippedReservations.length);

  const found = Object.keys(triggerSamples);
  log('tipi di trigger trovati dal vivo:', found.join(', ') || '(nessuno)');

  const stillMissing = [...UNVERIFIED_TRIGGERS].filter((t) => !found.includes(t));
  if (stillMissing.length) {
    log('! trigger ancora NON confermati:', stillMissing.join(', '));
    log('  configurane uno a mano nella UI su un workflow di prova, poi rilancia questo comando.');
  } else {
    log('tutti i trigger richiesti hanno un esemplare reale.');
  }

  const stepTypes = [...new Set(shapes.flatMap((s) => s.steps.map((x) => x.type)))];
  log('tipi di step trovati dal vivo:', stepTypes.join(', ') || '(nessuno)');

  return { shapes, triggerSamples, stillMissing, skippedReservations };
}

if (isMain(import.meta.url)) {
  try {
    await inventory();
  } catch (e) {
    if (!(e instanceof InventarioInutilizzabile)) throw e;
    console.log(rigaMarcatore(e));
    console.error(`Error: ${e.message}`);
    process.exit(1);
  }
  const { hasSession } = await import('./client.mjs');
  // implement legge solo l'inventario: le forme dei workflow non le usa nessun passo della catena.
  if (process.argv.includes('--solo-inventario')) {
    log('inventario soltanto: forme dei workflow non lette.');
  } else if (!hasSession()) {
    log('sessione admin assente: salto la lettura dei payload interni.');
    log('lancia `npm run session`, poi rilancia `npm run discover`.');
  } else {
    await harvestShapes();
  }
  log('scritto in', OUT.replace(process.cwd() + '/', ''));
}
