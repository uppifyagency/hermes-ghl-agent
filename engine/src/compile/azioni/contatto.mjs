// Famiglia 1: passi sul contatto (cercarlo, crearlo, togliergli l'assegnatario).
// Vedi knowledge/compilatore-famiglie.md per come si aggiunge una voce. Il multi-path
// (`find_contact`) usa gli strumenti di opportunita.mjs, e chain() lo lega.
import { fileURLToPath } from 'node:url';
import { uid } from '../../ghl/wf-schema.mjs';
import { loadAllowlist } from '../../ghl/guard.mjs';
import { lista, passo, testo, valorePresente } from '../comune.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Se il contatto si puo' copiare da `corrente` alle `locations`. `allowWrite` autorizza
 * NOI a scrivere workflow su una location, non a travasare dati personali fra clienti:
 * per quello la destinazione deve dichiarare nell'allowlist
 * `copyContactsFrom: ["<id location sorgente>"]`, scritto da una persona. Oggi nel file
 * vero non c'e' per nessuna location, quindi la voce e' sempre bloccata, di proposito.
 * Pura (l'allowlist la passa chi chiama) per poterla provare su un'allowlist di fixture.
 */
export function verificaCopia(allow, corrente, locations) {
  const ids = [];
  for (const nome of locations) {
    const hits = Object.entries(allow || {}).filter(([id, rule]) => id === nome || rule?.client === nome);
    if (hits.length !== 1) {
      return { errore: `copy_contact_to_subaccount verso "${nome}": ${hits.length ? 'ambigua' : 'non e\' in locations.allow.json'}. Copiare un contatto in una location non ratificata e' una scrittura fuori confine.` };
    }
    const [id, rule] = hits[0];
    if (id === corrente) return { errore: `copy_contact_to_subaccount verso la location corrente (${id}): copierebbe il contatto su se stesso.` };
    if (rule.allowWrite !== true) return { errore: `copy_contact_to_subaccount verso "${nome}": allowWrite non e' true in locations.allow.json.` };
    if (!Array.isArray(rule.copyContactsFrom)) {
      return { errore: `copy_contact_to_subaccount verso "${nome}" (${id}): la destinazione non dichiara "copyContactsFrom" in locations.allow.json. ` +
        'allowWrite autorizza a scrivere workflow, non a copiare dati personali fra clienti: serve che una persona scriva ' +
        `"copyContactsFrom": ["${corrente}"] nella voce di ${id}, dopo aver verificato che il trasferimento e' autorizzato.` };
    }
    if (!rule.copyContactsFrom.includes(corrente)) {
      return { errore: `copy_contact_to_subaccount verso "${nome}" (${id}): la location sorgente ${corrente} non e' in "copyContactsFrom" della destinazione.` };
    }
    ids.push(id);
  }
  return { ids };
}
import { compilaUscite, requisitiUscite, riletturaMultiPath } from './opportunita.mjs';

/**
 * I campi standard del contatto con cui si cerca o si crea, e il loro `title`. Sono i
 * quattro che Ask AI ha scritto e che il server ha tenuto (golden par-find_contact,
 * par-create_update_contact): non si aggiungono campi a memoria.
 */
const CAMPI_CONTATTO = { email: 'Email', phone: 'Phone', name: 'Full Name', id: 'Contact ID' };

function requisitiCampi(s, ammessi) {
  if (!lista(s.fields)) return `${s.type} senza "fields": [{ "field": "${ammessi[0]}", "value": "..." }].`;
  for (const [i, f] of s.fields.entries()) {
    if (!ammessi.includes(f?.field)) return `${s.type}, campo ${i}: "field" ${JSON.stringify(f?.field)} non governato: usa ${ammessi.join(', ')}.`;
    if (!valorePresente(f.value)) return `${s.type}, campo "${f.field}": manca "value". Un campo vuoto cerca (o scrive) il niente.`;
  }
  return null;
}

const campo = (f) => ({ field: f.field, value: f.value, title: CAMPI_CONTATTO[f.field], type: 'string', date: '' });

/** Uscita user-defined di find_contact (golden par-find_contact, par-transition). */
const uscitaContatto = (condizione, nome, primaria) => {
  const id = uid();
  const attributes = { type: condizione, description: nome, cat: 'multi-path' };
  return {
    transizione: { condition: condizione, conditionType: 'user-defined', isPrimaryBranch: primaria, name: nome, attributes, id },
    nodo: { id, name: nome, type: 'transition', attributes, condition: condizione, conditionType: 'user-defined', isPrimaryBranch: primaria, cat: 'transition' },
  };
};

export const azioni = [
  {
    spec: 'find_contact',
    ghl: ['find_contact', 'transition'],
    rami: true,
    biforca: true,
    /*
     * Cerca un contatto per campo e biforca: Contact Found / Contact Not Found. Forma:
     * golden par-find_contact (riletta e validata). Nessun `workflowsActionType` sullo
     * step; `isHybridAction` e `hybridActionType` dentro attributes.
     */
    requisiti: (s) => requisitiCampi(s, Object.keys(CAMPI_CONTATTO)) || requisitiUscite(s, ['found', 'not_found']),
    rilettura: riletturaMultiPath,
    compila(s, { path, compila }) {
      const found = uscitaContatto('contact_found', 'Contact Found', true);
      const notFound = uscitaContatto('contact_not_found', 'Contact Not Found', false);
      const percorsi = compilaUscite(s, [{ when: 'found', nodo: found.nodo }, { when: 'not_found', nodo: notFound.nodo }], { path, compila });
      if (!percorsi) return null;
      const name = s.name || 'Cerca contatto';
      return {
        ...passo('find_contact', name, {
          transitions: [found.transizione, notFound.transizione],
          type: 'find_contact',
          name,
          __name__: name,
          convertToMultipath: true,
          cat: 'multi-path',
          hybridActionType: 'find_contact',
          isHybridAction: true,
          fields: s.fields.map(campo),
        }),
        cat: 'multi-path',
        convertToMultipath: true,
        percorsi,
      };
    },
  },
  {
    spec: 'create_update_contact',
    ghl: ['create_update_contact'],
    /*
     * Crea (o aggiorna, se il campo di unicita' combacia) un contatto. Forma: golden
     * par-create_update_contact (validata): `fields` con la stessa forma di
     * find_contact, e nessun `type` dentro attributes. Solo i campi standard gia' visti
     * tenuti dal server; `id` no, perche' un contatto nuovo non ha un id da scrivere.
     * Per scrivere un campo custom del contatto del workflow c'e' update_contact_field.
     */
    requisiti: (s) => requisitiCampi(s, ['email', 'phone', 'name']),
    compila(s) {
      return passo('create_update_contact', s.name || 'Crea contatto', { fields: s.fields.map(campo) });
    },
  },
  {
    spec: 'remove_assigned_user',
    ghl: ['remove_assigned_user'],
    senzaRequisiti: 'l\'azione non ha campi: toglie l\'assegnatario al contatto del workflow (bundle: attributiIniziali solo `type`).',
    compila(s) {
      return passo('remove_assigned_user', s.name || 'Rimuovi utente assegnato', { type: 'remove_assigned_user' });
    },
  },
  {
    spec: 'copy_contact_to_subaccount',
    ghl: ['copy_contact_to_subaccount'],
    /*
     * Copia il contatto in un'altra location. Scrive FUORI dalla location del workflow,
     * quindi la destinazione passa dallo stesso confine delle nostre scritture:
     * dev'essere in locations.allow.json con `allowWrite: true` (letta come la legge la
     * guardia, mai modificata) e diversa dalla location corrente. Si nomina per id o
     * per il `client` esatto dell'allowlist. Ask AI la lascia con `newLocations: []` e il
     * validatore la respinge ("Select at least one sub-account", par-copy_contact).
     *
     * La forma degli attributi e' quella del golden e del bundle; che `newLocations`
     * voglia gli id come stringhe e' dedotto (la UI ha `selectLocation`), non provato:
     * non abbiamo una seconda location di test, quindi niente prova dal vivo per scelta.
     */
    requisiti: (s) => {
      if (!lista(s.locations) || !s.locations.every(testo)) return 'copy_contact_to_subaccount senza "locations": in quale location copiare il contatto?';
      for (const k of ['withTags', 'withCustomFields', 'updateIfExists']) {
        if (s[k] !== undefined && typeof s[k] !== 'boolean') return `copy_contact_to_subaccount: "${k}" deve essere true o false.`;
      }
      return null;
    },
    compila(s, { r, ctx }) {
      const corrente = r.inv?.location?.id || process.env.GHL_LOCATION_ID;
      let allow;
      try {
        allow = loadAllowlist(ROOT);
      } catch (e) {
        return r.fail(`"${ctx.workflowName}": copy_contact_to_subaccount senza allowlist leggibile: ${String(e.message).split('\n')[0]}`);
      }
      const esito = verificaCopia(allow, corrente, s.locations);
      if (esito.errore) return r.fail(`"${ctx.workflowName}": ${esito.errore}`);
      const ids = esito.ids;
      ctx.manual.push(`"${ctx.workflowName}": copy_contact_to_subaccount copia dati personali verso ${ids.join(', ')}: ` +
        'confermare per iscritto che il trasferimento fra i due clienti e\' autorizzato prima di pubblicare.');
      return passo('copy_contact_to_subaccount', s.name || 'Copia contatto', {
        type: 'copy_contact_to_subaccount',
        newLocations: ids,
        withTags: s.withTags ?? false,
        withCustomFields: s.withCustomFields ?? false,
        tags: [],
        updateIfExists: s.updateIfExists ?? false,
      });
    },
  },
];
