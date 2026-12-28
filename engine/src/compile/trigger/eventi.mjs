// Famiglia 4: trigger nuovi (appuntamento, compleanno, data custom, eventi email,
// scheduler, scadenza task, webhook in ingresso, opportunita', fattura, task).
// Vedi knowledge/compilatore-famiglie.md per come si aggiunge una voce.
//
// Ogni asset nominato nelle condizioni (calendario, form, pipeline, campo) va scritto
// con il suo ID: il validatore di GHL rifiuta i nomi con
// `400 Referenced asset(s) missing` (Northwind Realty, 23/09/2026).
//
// Da dove viene ogni forma (regola 3: niente di indovinato):
//   appointment                  tests/fixtures/golden-askai/era-trigger-appointment.json;
//                                contactMode (enroll): askai-v3/antica-done-senza-finish-350.json
//   customer_appointment         par-trigger.customer_appointment.json (calendario);
//                                senza calendario, T.appointmentBooked (cattura UI)
//   mailgun_email_event          readback Ask AI di ERA, 22/09/2026:
//                                artifacts/_archivio/northwind-realty-2026-09-22/askai/AI1/17-notifica-apertura-email/readback.json
//   contact_changed              par-trigger.contact_changed.json (assegnatario); la casella del
//                                contatto spuntata o tolta e' la condizione che Ask AI ha scritto e il
//                                server ha riletto su tre trigger di due workflow (28/12/2026)
//   invoice                      par-trigger.invoice.json
//   opportunity_created          par-trigger.opportunity_created.json
//   opportunity_decay            par-trigger.opportunity_decay.json
//   opportunity_status_changed   par-trigger.opportunity_status_changed.json
//   customer_reply, task_added   par-trigger.<tipo>.json: Ask AI li scrive senza condizioni,
//                                ed e' l'unica forma vista. Un filtro in piu' chiesto dallo
//                                spec (canale, utente) non ha una forma catturata: e' un
//                                errore, non un trigger che lo ignora.
//   inbound_webhook              par-trigger.inbound_webhook.json, senza condizioni; URL e
//                                mappatura del payload restano nella checklist manuale.
//   birthday_reminder, custom_date_reminder, task_due_date_reminder, scheduler_trigger
//                                Ask AI li scrive SEMPRE senza condizioni, anche quando il
//                                prompt da' campo, anticipo e orario: i par-trigger provano il
//                                tipo, non la configurazione. La configurazione viene dalla
//                                cattura del PUT /workflow/{loc}/trigger/{id} che fa l'editor
//                                (`node bin/ghl.mjs ui`, test-location, 23/09/2026, referti in
//                                artifacts/test-location/ui/f4-salva-*). Solo cio' che e' stato
//                                catturato: "N giorni prima" e, per lo scheduler, la forma cron.
import { T, uid } from '../../ghl/wf-schema.mjs';
import { norm, trigger as busta, valorePresente } from '../comune.mjs';

/** Una condizione di trigger nella forma che il server rilegge. */
const condizione = (field, operator, value, title, type, id = uid()) => ({ operator, field, value, title, type, id });

const nomeTrigger = (t, predefinito) => t.name || t.note || predefinito;

/** Un campo dello spec che chiede una configurazione di cui non abbiamo la forma. */
function nonCatturati(t, campi, ctx, r, perche) {
  const chiesti = campi.filter((k) => valorePresente(t[k]));
  if (!chiesti.length) return false;
  r.fail(
    `"${ctx.workflowName}": trigger ${t.kind} con ${chiesti.map((k) => `"${k}"`).join(', ')}: ${perche} ` +
    'Toglilo dallo spec (il trigger resta senza filtro) oppure scrivilo nella checklist manuale.',
  );
  return true;
}

/** Valore dentro un insieme chiuso; un valore fuori e' un errore (regola 7). */
function uno(r, ctx, t, campo, ammessi) {
  const v = norm(t[campo]);
  if (ammessi.has(v)) return v;
  r.fail(`"${ctx.workflowName}": trigger ${t.kind}: ${campo} "${t[campo]}" non ammesso. Valori provati: ${[...ammessi].join(', ')}.`);
  return null;
}

const idPipeline = (r, t) => r.pipeline(t.pipeline)?.id ?? null;

const inPipeline = (id) => condizione('opportunity.pipelineId', '==', id, 'In pipeline', 'select');

/**
 * Controllo di rilettura comune: il server deve rileggere lo stesso numero di
 * condizioni. controllaRiletturaTrigger (registro.mjs) guarda che ogni condizione
 * mandata ci sia; questo guarda anche che non ne siano comparse altre.
 */
function stesseCondizioni(mandato, riletto) {
  const m = (mandato.conditions || []).length;
  const l = (riletto?.conditions || []).length;
  return m === l ? [] : [`trigger ${mandato.type}: ${m} condizioni mandate, ${l} rilette`];
}

// Enum di stato appuntamento: lo stesso dominio di update_appointment_status
// (knowledge/azioni/capacita.md, enum completo). Ask AI ha scritto "confirmed" (ERA).
const STATI_APPUNTAMENTO = new Set(['new', 'confirmed', 'cancelled', 'showed', 'noshow', 'invalid']);
// Chi entra su un trigger appointment: il valore di contactMode che Ask AI ha scritto e il
// server ha riletto su Harbor Bistro ("guest", "contact" + "guest"; askai-v3/
// antica-done-senza-finish-350.json, delivery AI1R). "contact" e' il default dell'editor
// (help HighLevel, Appointment Status trigger) e non scrive niente: senza "enroll" il
// trigger resta identico a prima. ["contact"] su appointment non e' mai stato riletto.
const CHI_ENTRA = { contact: null, guests: ['guest'], contact_and_guests: ['contact', 'guest'] };

/**
 * Il calendario conferma da solo le prenotazioni: `autoConfirm` letto dalla discovery, o
 * il setup che lo crea in questa run (acceso salvo `auto_confirm: false`, src/setup/setup.mjs).
 * Una prenotazione dal widget su un calendario cosi' nasce "confirmed", mai "new"
 * (`probe-calendario --prenotazione`, test-location, 09/12/2026). Un inventario senza il campo
 * (null) non dice niente, e allora non si blocca.
 */
const confermaDaSolo = (c) => c.autoConfirm === true || (c.previewOnly === true && c.auto_confirm !== false);
// Stati opportunita': gli stessi di update_opportunity (azioni/opportunita.mjs).
const STATI_OPPORTUNITA = new Set(['open', 'won', 'lost']);
// Mailgun: solo "opened" e' stato scritto e riletto (ERA). "clicked" non e' mai stato
// visto in una cattura: finche' non lo e', e' un valore fuori dall'insieme, cioe' un errore.
const EVENTI_EMAIL = new Set(['opened']);
// Fattura: solo "paid" e' stato scritto e riletto.
const STATI_FATTURA = new Set(['paid']);
// contact_changed: hanno una forma catturata l'assegnatario e una casella (campo CHECKBOX) del
// contatto spuntata o tolta.
const ASSEGNATARIO = { field: 'contact.assignedTo', title: 'Assigned User', type: 'select' };
const suAssegnatario = (t) => norm(t.field).replace(/^contact\./, '') === 'assignedto';
const EVENTI_CASELLA = new Map([['selected', 'add-index-of-true'], ['deselected', 'remove-index-of-true']]);

/**
 * "N giorni prima", la condizione che la UI scrive uguale per compleanno, data custom e
 * scadenza task (cattura del PUT /trigger dall'editor, test-location, 23/09/2026). Cambia
 * solo il campo; l'id e' la stringa fissa della UI.
 */
const prima = (field, giorni) => condizione(field, 'time-diff-now-lte', giorni, 'Before no. of days', 'number', 'before-days-in-number');

/** `daysBefore` dello spec: 0 se assente, null (errore registrato) se non e' un intero >= 1. */
function giorniPrima(t, r, ctx) {
  if (t.daysBefore === undefined || t.daysBefore === null) return 0;
  if (Number.isInteger(t.daysBefore) && t.daysBefore >= 1) return t.daysBefore;
  r.fail(`"${ctx.workflowName}": trigger ${t.kind}: "daysBefore" ${JSON.stringify(t.daysBefore)} non valido, serve un intero >= 1.`);
  return null;
}

/**
 * Un trigger che scatta su ogni evento del suo tipo nella location (ogni risposta, ogni
 * task, ogni email aperta) non si scrive per omissione: lo spec deve dire `any: true`,
 * come `anyForm` e `anyCalendar`. I filtri che lo restringerebbero non hanno una forma
 * catturata.
 */
const senzaAny = (cosa) => (t) => (t.any === true
  ? null
  : `senza "any": true scatterebbe su ${cosa} della location, e un filtro piu' stretto non ha una forma catturata. Scrivi "any": true se e' davvero voluto.`);

/** Il calendario per id, o null (errore gia' registrato). */
function calendario(r, t) {
  const c = r.calendar(t.calendar);
  return c ? c.id : null;
}

const senzaCalendario = (t) => (valorePresente(t.calendar) || t.anyCalendar === true
  ? null
  : 'senza "calendar": scatterebbe su QUALUNQUE calendario della location. Aggiungi "calendar", oppure "anyCalendar": true se e\' davvero voluto.');

export const trigger = [
  {
    kind: 'reputation_review_received',
    ghl: ['reputation_review_received'],
    filtro: 'review.rating',
    nota: 'Recensione ricevuta, rating fra due estremi inclusi. Fonte: candidato oak-street-bakery/AI-bisR del 26/10/2026, passoGrezzo riletto.',
    requisiti: (t) => (Array.isArray(t.ratingRange) && t.ratingRange.length === 2
      && t.ratingRange.every((v) => Number.isInteger(v) && v >= 1 && v <= 5)
      && t.ratingRange[0] <= t.ratingRange[1]
      ? null : 'senza "ratingRange" valido: servono due interi ordinati fra 1 e 5.'),
    compila(t) {
      return {
        ...busta('reputation_review_received', nomeTrigger(t, 'Recensione ricevuta'), [
          condizione('review.rating', 'between', [...t.ratingRange], 'Review Rating', 'numerical', 'review.rating'),
        ]),
        masterType: 'internal',
        schedule_config: {},
      };
    },
    rilettura: stesseCondizioni,
  },
  {
    kind: 'appointment',
    ghl: ['appointment'],
    filtro: 'calendar.id',
    nota: 'stato appuntamento su un calendario: calendar.id e appointment.status; "enroll" facoltativo dice chi entra: contact (default), guests, contact_and_guests.',
    requisiti: (t) => senzaCalendario(t)
      || (valorePresente(t.status) ? null : `senza "status": dichiara lo stato che lo fa scattare (${[...STATI_APPUNTAMENTO].join(', ')}).`),
    compila(t, { r, ctx }) {
      const stato = uno(r, ctx, t, 'status', STATI_APPUNTAMENTO);
      if (!stato) return null;
      const entra = valorePresente(t.enroll) ? uno(r, ctx, t, 'enroll', new Set(Object.keys(CHI_ENTRA))) : 'contact';
      if (!entra) return null;
      const conds = [];
      if (t.anyCalendar !== true || valorePresente(t.calendar)) {
        const c = r.calendar(t.calendar);
        if (!c) return null;
        if (stato === 'new' && confermaDaSolo(c)) {
          return r.fail(`"${ctx.workflowName}": trigger appointment con status "new" sul calendario "${c.name}", che conferma da solo ` +
            'le prenotazioni: una prenotazione dal widget nasce "confirmed" e il trigger non scatterebbe mai. Scrivi "status": "confirmed"' +
            (c.previewOnly ? ', oppure "auto_confirm": false su quel calendario in setup.calendars.' : ' (il calendario esiste gia\' con la conferma automatica).'));
        }
        conds.push(condizione('calendar.id', '==', c.id, 'In calendar', 'select'));
      }
      conds.push(condizione('appointment.status', '==', stato, 'Appointment status is', 'select'));
      if (CHI_ENTRA[entra]) conds.push(condizione('contactMode', 'is-any-of', [...CHI_ENTRA[entra]], 'Who should be enrolled into the workflow?', 'input'));
      return busta('appointment', nomeTrigger(t, `Appuntamento ${stato}`), conds);
    },
    rilettura: stesseCondizioni,
  },
  {
    kind: 'customer_appointment',
    ghl: ['customer_appointment'],
    filtro: 'calendar.id',
    nota: 'prenotazione di un appuntamento da parte del contatto, su un calendario.',
    requisiti: senzaCalendario,
    compila(t, { r, ctx }) {
      if (nonCatturati(t, ['status'], ctx, r, 'customer_appointment non filtra per stato: per lo stato usa il trigger "appointment".')) return null;
      if (nonCatturati(t, ['enroll'], ctx, r, 'chi entra (ospiti) non ha una forma catturata su customer_appointment: usa il trigger "appointment".')) return null;
      if (!valorePresente(t.calendar)) return T.appointmentBooked(nomeTrigger(t, 'Appuntamento prenotato'));
      const id = calendario(r, t);
      if (!id) return null;
      return busta('customer_appointment', nomeTrigger(t, 'Appuntamento prenotato'), [
        condizione('calendar.id', '==', id, 'In calendar', 'select'),
      ]);
    },
    rilettura: stesseCondizioni,
  },
  {
    kind: 'mailgun_email_event',
    ghl: ['mailgun_email_event'],
    filtro: 'mailgun.event',
    nota: 'email aperta, su qualunque email inviata (any: true).',
    requisiti: (t) => (valorePresente(t.event) ? null : `senza "event": dichiara quale evento email (${[...EVENTI_EMAIL].join(', ')}).`)
      || senzaAny('ogni email di quell\'evento, inviata da qualunque workflow o campagna,')(t),
    compila(t, { r, ctx }) {
      const evento = uno(r, ctx, t, 'event', EVENTI_EMAIL);
      if (!evento) return null;
      return busta('mailgun_email_event', nomeTrigger(t, `Email ${evento}`), [
        condizione('mailgun.event', '==', evento, 'Event', 'select'),
      ]);
    },
    rilettura: stesseCondizioni,
  },
  {
    kind: 'contact_changed',
    ghl: ['contact_changed'],
    nota: 'cambia l\'assegnatario, o una casella del contatto viene spuntata o tolta.',
    requisiti: (t) => {
      if (!valorePresente(t.field)) return 'senza "field": dichiara assignedTo o il nome di un campo CHECKBOX del contatto.';
      if (suAssegnatario(t)) return null;
      const manca = ['option', 'event'].find((k) => !valorePresente(t[k]));
      return manca ? `contact_changed sul campo "${t.field}" senza "${manca}": una casella vuole "option" (l'opzione) ed "event" (${[...EVENTI_CASELLA.keys()].join(', ')}).` : null;
    },
    compila(t, { r, ctx }) {
      if (suAssegnatario(t)) {
        if (nonCatturati(t, ['option', 'event'], ctx, r, 'l\'assegnatario ha solo il cambio, senza valore.')) return null;
        return busta('contact_changed', nomeTrigger(t, `Cambia ${ASSEGNATARIO.title}`), [
          condizione(ASSEGNATARIO.field, 'has-changed', '', ASSEGNATARIO.title, ASSEGNATARIO.type),
        ]);
      }
      const evento = uno(r, ctx, t, 'event', EVENTI_CASELLA);
      const campo = r.customField(t.field);
      if (!evento || !campo) return null;
      const dove = `"${ctx.workflowName}": trigger contact_changed sul campo "${campo.name}"`;
      if (campo.dataType !== 'CHECKBOX') return r.fail(`${dove} (${campo.dataType}): la forma e' catturata solo per i campi CHECKBOX.`);
      const opzioni = campo.options || [];
      if (!opzioni.includes(t.option)) return r.fail(`${dove}: "${t.option}" non e' fra le opzioni ${JSON.stringify(opzioni)}.`);
      return busta('contact_changed', nomeTrigger(t, `${campo.name}: ${t.option} ${evento === 'selected' ? 'spuntata' : 'tolta'}`), [
        condizione(`contact.${campo.id}`, EVENTI_CASELLA.get(evento), [t.option], campo.name, 'multiselect', campo.id),
      ]);
    },
    rilettura: stesseCondizioni,
  },
  {
    kind: 'invoice',
    ghl: ['invoice'],
    filtro: 'invoice.status',
    nota: 'stato di una fattura.',
    requisiti: (t) => (valorePresente(t.status) ? null : `senza "status": dichiara lo stato della fattura (${[...STATI_FATTURA].join(', ')}).`),
    compila(t, { r, ctx }) {
      const stato = uno(r, ctx, t, 'status', STATI_FATTURA);
      if (!stato) return null;
      return busta('invoice', nomeTrigger(t, 'Fattura pagata'), [
        condizione('invoice.status', '==', stato, 'Invoice Status', 'select', 'invoice-status'),
      ]);
    },
    rilettura: stesseCondizioni,
  },
  {
    kind: 'opportunity_created',
    ghl: ['opportunity_created'],
    filtro: 'opportunity.pipelineId',
    nota: 'opportunita\' creata in una pipeline.',
    requisiti: (t) => (valorePresente(t.pipeline) ? null : 'senza "pipeline": scatterebbe su ogni opportunita\' della location.'),
    compila(t, { r, ctx }) {
      if (nonCatturati(t, ['stage'], ctx, r, 'il filtro sulla fase non ha una forma catturata per questo tipo.')) return null;
      const id = idPipeline(r, t);
      if (!id) return null;
      return busta('opportunity_created', nomeTrigger(t, 'Opportunita\' creata'), [inPipeline(id)]);
    },
    rilettura: stesseCondizioni,
  },
  {
    kind: 'opportunity_changed',
    ghl: ['opportunity_changed'],
    nota: 'variazione di un campo dell\'opportunita\'. La UI catturata non conserva un filtro custom: il primo router del workflow deve verificare il campo specifico.',
    requisiti: (t) => (['field', 'pipeline', 'stage'].some((k) => valorePresente(t[k]))
      ? 'opportunity_changed: la forma catturata non conserva filtri custom, pipeline o fase; usa un router come primo passo.'
      : null),
    compila(t) {
      return T.opportunityChanged(nomeTrigger(t, 'Campo opportunita aggiornato'));
    },
    rilettura: stesseCondizioni,
  },
  {
    kind: 'opportunity_decay',
    ghl: ['opportunity_decay'],
    filtro: 'opportunity.pipelineId',
    nota: 'opportunita\' ferma da N giorni in una pipeline.',
    requisiti: (t) => {
      if (!valorePresente(t.pipeline)) return 'senza "pipeline": scatterebbe su ogni opportunita\' ferma della location.';
      if (!Number.isInteger(t.days) || t.days < 1) return 'senza "days" (intero >= 1): quanti giorni senza attivita\'.';
      return null;
    },
    compila(t, { r, ctx }) {
      if (nonCatturati(t, ['stage'], ctx, r, 'il filtro sulla fase non ha una forma catturata per questo tipo.')) return null;
      const id = idPipeline(r, t);
      if (!id) return null;
      return busta('opportunity_decay', nomeTrigger(t, `Opportunita' ferma da ${t.days} giorni`), [
        inPipeline(id),
        condizione('opportunity.lastActionDate', 'time-diff-now-gte', t.days, 'Duration in days', 'number'),
      ]);
    },
    rilettura: stesseCondizioni,
  },
  {
    kind: 'opportunity_status_changed',
    ghl: ['opportunity_status_changed'],
    filtro: 'opportunity.status',
    nota: 'opportunita\' passata a uno stato (won, lost, open) in una pipeline.',
    requisiti: (t) => {
      if (!valorePresente(t.status)) return `senza "status": dichiara lo stato (${[...STATI_OPPORTUNITA].join(', ')}).`;
      if (!valorePresente(t.pipeline)) return 'senza "pipeline": scatterebbe su ogni pipeline della location.';
      return null;
    },
    compila(t, { r, ctx }) {
      const stato = uno(r, ctx, t, 'status', STATI_OPPORTUNITA);
      if (!stato) return null;
      const id = idPipeline(r, t);
      if (!id) return null;
      return busta('opportunity_status_changed', nomeTrigger(t, `Opportunita' ${stato}`), [
        condizione('opportunity.status', '==', stato, 'Moved to status', 'select', 'moved-to-status'),
        inPipeline(id),
      ]);
    },
    rilettura: stesseCondizioni,
  },
  {
    kind: 'birthday_reminder',
    ghl: ['birthday_reminder'],
    nota: 'il compleanno del contatto; "daysBefore" per anticipare di N giorni.',
    compila(t, { r, ctx }) {
      if (nonCatturati(t, ['offset', 'days', 'before', 'after', 'daysAfter', 'time', 'at', 'hour'], ctx, r,
        'del promemoria compleanno e\' catturato solo l\'anticipo in giorni ("daysBefore"): orario e "dopo" no.')) return null;
      const anticipo = giorniPrima(t, r, ctx);
      if (anticipo === null) return null;
      return busta('birthday_reminder', nomeTrigger(t, 'Compleanno'),
        anticipo ? [prima('contact.dateOfBirth', anticipo)] : []);
    },
    rilettura: stesseCondizioni,
  },
  {
    kind: 'task_due_date_reminder',
    ghl: ['task_due_date_reminder'],
    nota: 'all\'ora di promemoria di un task; "daysBefore" per anticipare di N giorni sulla scadenza.',
    compila(t, { r, ctx }) {
      if (nonCatturati(t, ['offset', 'days', 'hours', 'minutes', 'before', 'after', 'daysAfter', 'time', 'at'], ctx, r,
        'dell\'anticipo sulla scadenza del task la UI offre solo giorni ("daysBefore"): ore e minuti non esistono.')) return null;
      const anticipo = giorniPrima(t, r, ctx);
      if (anticipo === null) return null;
      return busta('task_due_date_reminder', nomeTrigger(t, 'Scadenza task'),
        anticipo ? [prima('task.dueDate', anticipo)] : []);
    },
    rilettura: stesseCondizioni,
  },
  {
    kind: 'task_added',
    ghl: ['task_added'],
    nota: 'task aggiunto a un contatto. Senza filtro sull\'utente: non ha una forma catturata.',
    requisiti: senzaAny('ogni task creato'),
    compila(t, { r, ctx }) {
      if (nonCatturati(t, ['user', 'assignedTo', 'users'], ctx, r, 'il filtro sull\'utente del task non ha una forma catturata.')) return null;
      return busta('task_added', nomeTrigger(t, 'Task aggiunto'));
    },
    rilettura: stesseCondizioni,
  },
  {
    kind: 'customer_reply',
    ghl: ['customer_reply'],
    nota: 'il contatto risponde, su qualunque canale. Il filtro sul canale non ha una forma catturata.',
    requisiti: senzaAny('ogni risposta di ogni contatto, su qualunque canale,'),
    compila(t, { r, ctx }) {
      if (nonCatturati(t, ['channel', 'channels'], ctx, r, 'il filtro sul canale della risposta non ha una forma catturata.')) return null;
      return busta('customer_reply', nomeTrigger(t, 'Il contatto ha risposto'));
    },
    rilettura: stesseCondizioni,
  },
  {
    kind: 'custom_date_reminder',
    ghl: ['custom_date_reminder'],
    filtro: 'contact.customFields',
    nota: 'una data in un campo custom del contatto ("field", di tipo data); "daysBefore" per anticipare.',
    requisiti: (t) => (valorePresente(t.field) ? null : 'senza "field": dichiara il campo data del contatto su cui scatta.'),
    compila(t, { r, ctx }) {
      if (nonCatturati(t, ['offset', 'days', 'before', 'after', 'daysAfter', 'time', 'at', 'hour', 'matchYear'], ctx, r,
        'del promemoria su data e\' catturato solo l\'anticipo in giorni ("daysBefore").')) return null;
      const campo = r.customField(t.field);
      if (!campo) return null;
      if (campo.dataType !== 'DATE') {
        return r.fail(`"${ctx.workflowName}": trigger custom_date_reminder sul campo "${campo.name}", che e' ${campo.dataType}, non una data.`);
      }
      const anticipo = giorniPrima(t, r, ctx);
      if (anticipo === null) return null;
      const conds = [condizione('contact.customFields', 'custom-field-eq', campo.id, 'Contact date field', 'select', 'custom-field')];
      if (anticipo) conds.push(prima('customDateField.dateValue', anticipo));
      // match_year: false come la UI (e come Ask AI): scatta ogni anno sul giorno e mese.
      return { ...busta('custom_date_reminder', nomeTrigger(t, `Data ${campo.name}`), conds), match_year: false };
    },
    rilettura(mandato, riletto) {
      const problemi = stesseCondizioni(mandato, riletto);
      /*
       * Il server ricava dalle condizioni un `custom_date_reminder_config` (campo,
       * anticipo, ora di esecuzione): e' quello che il job dei promemoria legge. Se c'e',
       * deve puntare al campo mandato.
       */
      const campo = mandato.conditions.find((c) => c.field === 'contact.customFields')?.value;
      const config = riletto?.custom_date_reminder_config;
      if (config && config.customDateFieldId !== campo) {
        problemi.push(`trigger custom_date_reminder: custom_date_reminder_config.customDateFieldId ${config.customDateFieldId}, mandato ${campo}`);
      }
      return problemi;
    },
  },
  {
    kind: 'scheduler_trigger',
    ghl: ['scheduler_trigger'],
    filtro: 'scheduler.interval',
    nota: 'ricorrenza con un\'espressione cron ("cron": minuto ora giorno mese giorno-settimana).',
    requisiti: (t) => (valorePresente(t.cron) ? null : 'senza "cron": dichiara la ricorrenza, es. "0 9 25 12 *" per il 25 dicembre alle 9.'),
    compila(t, { r, ctx }) {
      if (nonCatturati(t, ['interval', 'every', 'time', 'at', 'weekday', 'day', 'timezone'], ctx, r,
        'dello scheduler e\' catturata solo la forma cron ("cron"); gli altri intervalli della UI no.')) return null;
      const cron = String(t.cron).trim().replace(/\s+/g, ' ');
      const parti = cron.split(' ');
      // La UI rifiuta le espressioni che scattano piu' di una volta l'ora: il minuto e' un numero solo.
      if (parti.length !== 5 || !/^([0-5]?\d)$/.test(parti[0])) {
        return r.fail(`"${ctx.workflowName}": trigger scheduler_trigger: cron "${t.cron}" non valido. Cinque campi, e il minuto un numero solo (la UI non ammette piu' di un'esecuzione l'ora).`);
      }
      r.warn(`"${ctx.workflowName}": scheduler_trigger "${cron}". Il fuso e' quello della location: controllarlo nell'editor prima di pubblicare.`);
      return busta('scheduler_trigger', nomeTrigger(t, `Scheduler ${cron}`), [
        { operator: '==', field: 'scheduler.interval', value: 'cron', title: 'Interval', type: 'select' },
        { operator: '==', field: 'scheduler.cron.expression', value: cron, title: 'Cron expression', type: 'input' },
      ]);
    },
    rilettura: stesseCondizioni,
  },
  {
    kind: 'inbound_webhook',
    ghl: ['inbound_webhook'],
    nota: 'webhook in ingresso. L\'URL lo mostra l\'editor, e la mappatura del payload si fa nella UI.',
    compila(t, { r, ctx }) {
      /*
       * Ask AI lo scrive senza condizioni (par-trigger.inbound_webhook.json), ed e' la
       * stessa forma che mandiamo. Scritto via API passa validate-workflows con i trigger
       * e si rilegge (prova-voce su test-location, 23/09/2026). Il "A webhook URL is required"
       * del golden Ask AI viene dal suo passo custom_webhook, non dal trigger.
       * Cio' che l'API non fa: consegnare l'URL al sistema che chiama e mappare il
       * payload sui campi del contatto. Va nella checklist manuale, sempre.
       */
      ctx.manual.push(
        `"${ctx.workflowName}": trigger inbound_webhook. Aprire il trigger nell'editor, copiare l'URL del webhook, ` +
        'darlo al sistema che deve chiamarlo e mappare un payload di esempio sui campi del contatto.',
      );
      return busta('inbound_webhook', nomeTrigger(t, 'Inbound Webhook'));
    },
    rilettura: stesseCondizioni,
  },
];
