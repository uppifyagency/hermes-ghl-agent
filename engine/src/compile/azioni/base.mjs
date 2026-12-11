// Voci di base, senza famiglia: contatto, tag, campi, obiettivo, codice e webhook.
// Le tiene il lead. Vedi knowledge/compilatore-famiglie.md.
import { A } from '../../ghl/wf-schema.mjs';
import { hasNewRecipientFields, recipientInputForStep } from '../recipient-resolver.mjs';
import { STEP_DROPPED, cancelloPubblicato, lista, notaPassoTolto, risolviWorkflow, testo, valorePresente } from '../comune.mjs';

/*
 * Cosa fa chi ARRIVA all'obiettivo senza averlo raggiunto. I tre valori sono
 * l'insieme chiuso della UI (`unmetOptions` nel bundle: end_this_workflow → `exit`,
 * continue_anyway → `continue`, wait_until_goal_met → `wait`). Lo spec li scrive in
 * chiaro perche' un `whenUnmet` sbagliato non da' errore: il workflow si salva e i
 * contatti prendono una strada diversa da quella che il documento descrive.
 */
const AZIONE_GOAL = { exit: 'exit', continue: 'continue', wait: 'wait' };

// Insieme chiuso dichiarato dalla definizione del goal. Se lo spec omette
// `condizione`, A.goal conserva il default storico `add_contact_tag`; se lo
// dichiara, non va perso né sostituito con una scelta del compilatore.
const CONDIZIONI_GOAL = new Set([
  'email_event', 'link_click', 'add_contact_tag', 'remove_contact_tag',
  'appointment_status', 'payment_received', 'form_submission',
  'document_status', 'invoice_paid', 'review_request_clicked',
  'user_replied', 'task_status',
]);

/*
 * SINGLE_OPTIONS e CHECKBOX vogliono il valore come STRINGA, una sola opzione. Il
 * validatore rifiuta l'array: «multiselect takes a string or an array of
 * strings/numbers; every other type takes a string or a number» (prova-voce su
 * test-location, 04/10/2026, knowledge/azioni/confermate.md). L'array non vuoto che si
 * chiedeva qui veniva da `options`, che serve a CREARE il campo, non a valorizzarlo.
 */
const UNA_OPZIONE = new Set(['SINGLE_OPTIONS', 'CHECKBOX']);

/** Lo spec scrive "X" o ["X"]: esce "X", che deve stare fra le opzioni quando l'inventario le porta. */
function unaOpzione(campo, valore) {
  const scelte = Array.isArray(valore) ? valore : [valore];
  if (scelte.length !== 1 || !testo(scelte[0])) {
    return { errore: `campo custom "${campo.name}" di tipo ${campo.dataType}: il valore e' una sola opzione, "X" o ["X"] (ricevuto ${JSON.stringify(valore)}).` };
  }
  const opzioni = campo.options || [];
  if (opzioni.length && !opzioni.includes(scelte[0])) {
    return { errore: `campo custom "${campo.name}": "${scelte[0]}" non e' fra le opzioni del campo (${opzioni.join(', ')}).` };
  }
  return { valore: scelte[0] };
}

export const azioni = [
  {
    spec: 'add_contact_tag',
    ghl: ['add_contact_tag'],
    requisiti: (s) => (lista(s.tags) ? null : 'add_contact_tag senza "tags": step che non aggiunge niente.'),
    compila(s, { r, ctx, path, compila }) {
      const tags = (s.tags || []).map((tag) => r.tag(tag));
      if (tags.some((tag) => !tag)) return null;
      return A.addTag(tags, s.name);
    },
  },
  {
    spec: 'remove_contact_tag',
    ghl: ['remove_contact_tag'],
    requisiti: (s) => (lista(s.tags) ? null : 'remove_contact_tag senza "tags": step che non toglie niente.'),
    compila(s, { r, ctx, path, compila }) {
      const tags = (s.tags || []).map((tag) => r.tag(tag));
      if (tags.some((tag) => !tag)) return null;
      return A.removeTag(tags, s.name);
    },
  },
  {
    spec: 'update_contact_field',
    ghl: ['update_contact_field'],
    contenuto: true,
    requisiti: (s) => {
      const fields = Array.isArray(s.fields)
        ? s.fields
        : (testo(s.field) ? [{ field: s.field, value: s.value }] : []);
      if (!fields.length) return 'update_contact_field senza "fields": non aggiorna nessun campo.';
      const err = fields.find((f) => !testo(f?.field) || !valorePresente(f?.value));
      return err ? 'update_contact_field con campo o valore mancante: ogni voce richiede "field" e "value".' : null;
    },
    compila(s, { r, ctx, path, compila }) {
      const wanted = Array.isArray(s.fields)
        ? s.fields
        : [{ field: s.field, value: s.value }];
      const fields = wanted.map((f) => {
        const hit = r.customField(f.field);
        if (!hit) return null;
        if (!UNA_OPZIONE.has(hit.dataType)) return { field: hit.id, value: f.value, title: hit.name, type: hit.dataType };
        const { valore, errore } = unaOpzione(hit, f.value);
        if (errore) return r.fail(errore);
        return { field: hit.id, value: valore, title: hit.name, type: hit.dataType };
      });
      if (fields.some((f) => !f)) return null;
      return A.updateContactField({ name: s.name, fields });
    },
  },
  {
    spec: 'dnd_contact',
    ghl: ['dnd_contact'],
    requisiti: (s) => {
      if (!['enable', 'disable'].includes(s.mode)) {
        return `dnd_contact con "mode" non governato (${JSON.stringify(s.mode)}): usa enable o disable globale.`;
      }
      return null;
    },
    compila(s, { r, ctx, path, compila }) {
      return A.dndContact({ name: s.name, mode: s.mode });
    },
  },
  {
    spec: 'contact_engagement_score',
    ghl: ['contact_engagement_score'],
    requisiti: (s) =>
      !['Add', 'Subtract'].includes(s.operator)
        ? `contact_engagement_score con operator non confermato (${JSON.stringify(s.operator)}): usa Add o Subtract.`
        : !Number.isInteger(s.points) || s.points <= 0
          ? 'contact_engagement_score senza "points" intero positivo.'
          : null,
    compila(s, { r, ctx, path, compila }) {
      return A.contactEngagementScore({ name: s.name, operator: s.operator, points: s.points });
    },
  },
  {
    spec: 'generate_booking_link',
    ghl: ['calendars_generate_one_time_booking_link'],
    requisiti: (s) => (testo(s.calendar) ? null : 'generate_booking_link senza "calendar".'),
    compila(s, { r, ctx, path, compila }) {
      const calendar = r.calendar(s.calendar);
      if (!calendar) return null;
      return A.generateOneTimeBookingLink({ name: s.name, calendarId: calendar.id });
    },
  },
  {
    spec: 'assign_contact',
    ghl: ['assign_user'],
    destinatario: ['user', 'users', 'assignTo'],
    /*
     * `assign_contact` senza utenti e' uno step che il server RIFIUTA — "Add at least
     * one user to assign" — quindi qui il costo di sbagliare e' una run morta a meta',
     * non un difetto silenzioso. Vale comunque la voce: fermarsi in compilazione dice
     * quale passo dello spec e' incompleto, il 400 del server dice solo un id.
     */
    requisiti: (s) => {
      const hasNew = hasNewRecipientFields(s);
      const utenti = hasNew
        ? (recipientInputForStep(s, 'user').valid ? [s.recipient ?? s.recipient_role ?? s.recipient_email] : [])
        : [].concat(s.user ?? s.users ?? []).filter((x) => testo(x));
      if (!utenti.length) return 'assign_contact senza "user"/"users": il server risponde "Add at least one user to assign".';
      if (s.pesi && Object.keys(s.pesi).some((n) => !utenti.includes(n))) {
        return `"pesi" nomina qualcuno che non e' fra gli utenti del passo: ${Object.keys(s.pesi).join(', ')} contro ${utenti.join(', ')}.`;
      }
      if (s.pesi && Object.values(s.pesi).some((v) => !(Number(v) > 0))) {
        return 'un peso <= 0 in "pesi": quell\'utente non riceverebbe mai un contatto, che e\' come non metterlo in lista.';
      }
      return null;
    },
    compila(s, { r, ctx, path, compila }) {
      /*
       * Uno o piu' utenti. Con piu' di uno e' la ROTAZIONE fra commerciali, che
       * `assign_user` sa fare da sola: `da-collegare.md` §5 la dava per fattibile
       * solo con `workflow_split` e n rami, e non e' vero — la distribuzione sta
       * dentro l'azione (`traffic_weightage` / `traffic_index`).
       *
       * `pesi` e' opzionale e va per nome: `{ "Marco": 2, "Giulia": 1 }` manda a
       * Marco due contatti su tre. Senza pesi la distribuzione e' pari.
       */
      const nomi = hasNewRecipientFields(s)
        ? [s.recipient ?? s.recipient_role ?? s.recipient_email]
        : [].concat(s.user ?? s.users ?? []);
      const risolti = nomi.map((n, index) => {
        const u = hasNewRecipientFields(s)
          ? r.userForStep(s, 'user', { path, onUnresolved: 'drop' })
          : r.resolveUser(n, { path: `${path || ''}/users/${index}`, field: 'user', legacy: true, onUnresolved: 'drop' });
        return { nome: n, id: u?.id ?? null, dropped: u?.dropped === true, richiesto: u?.richiesto, code: u?.code };
      });
      if (risolti.some((x) => !x.id && !x.dropped)) return null;
      // In una rotazione si toglie chi non c'e'; senza nessuno resta, si toglie il passo.
      const rimasti = risolti.filter((x) => x.id);
      if (!rimasti.length) {
        const primo = risolti.find((x) => x.dropped);
        notaPassoTolto(ctx, s, primo);
        return STEP_DROPPED;
      }
      for (const via of risolti.filter((x) => x.dropped)) {
        ctx.manual.push(
          `"${ctx.workflowName}" — passo "${s.name || s.type}": "${via.richiesto}" tolto dalla rotazione ` +
          `[${via.code || 'unresolved'}]; restano ${rimasti.map((x) => x.nome).join(', ')}. Quando esiste su GHL: user_map e rilancio.`,
        );
      }
      risolti.splice(0, risolti.length, ...rimasti);
      const pesi = s.pesi
        ? Object.fromEntries(risolti.map(({ nome, id }) => [id, s.pesi[nome] ?? 1]))
        : null;
      return A.assignContact({
        name: s.name,
        utenti: risolti.map((x) => x.id),
        pesi,
        soloNonAssegnati: !!s.soloNonAssegnati,
      });
    },
  },
  {
    spec: 'add_notes',
    ghl: ['add_notes'],
    requisiti: (s) => (testo(s.body) ? null : 'nota senza "body": si attacca al contatto una nota vuota.'),
    compila(s, { r, ctx, path, compila }) {
      return A.addNote(s.body, s.name);
    },
  },
  {
    spec: 'goal',
    alias: ['workflow_goal'],
    ghl: ['workflow_goal'],
    /*
     * L'obiettivo di uscita. Due difetti, entrambi silenziosi.
     *
     * Senza `tag` non c'e' condizione: un obiettivo che non si raggiunge mai, cioe' uno
     * step che non fa niente e che nessun livello di prova guarda.
     *
     * Senza `whenUnmet` invece la scelta la prenderebbe il compilatore, e cambia cosa
     * riceve un contatto vero: `exit` lo fa uscire dalla sequenza, `continue` gliela fa
     * finire, `wait` lo tiene fermo li'. Non e' un default da indovinare.
     */
    requisiti: (s) =>
      !testo(s.tag) ? 'goal senza "tag": l\'obiettivo non si raggiunge mai, e lo step non fa niente.'
      : !AZIONE_GOAL[s.whenUnmet] ? `goal senza "whenUnmet" valido (${JSON.stringify(s.whenUnmet)}): dichiara cosa fa chi arriva senza aver raggiunto l'obiettivo — ${Object.keys(AZIONE_GOAL).join(', ')}.`
      : s.condizione !== undefined && !CONDIZIONI_GOAL.has(s.condizione)
        ? `goal con "condizione" non confermata (${JSON.stringify(s.condizione)}): usa ${[...CONDIZIONI_GOAL].join(', ')}.`
      : null,
    compila(s, { r, ctx, path, compila }) {
      // Il tag passa dal `Resolver` come per `add_contact_tag`: un quasi-omonimo
      // creerebbe un tag gemello, e l'obiettivo guarderebbe quello sbagliato.
      const goalTag = r.tag(s.tag);
      if (!goalTag) return null;
      return A.goal({
        name: s.name,
        tag: goalTag,
        azione: AZIONE_GOAL[s.whenUnmet],
        condizione: s.condizione,
      });
    },
  },
  {
    spec: 'custom_code',
    ghl: ['custom_code'],
    contenuto: true,
    requisiti: (s) => (testo(s.code) ? null : 'custom_code senza "code".'),
    compila(s, { r, ctx, path, compila }) {
      return A.customCode({ name: s.name, code: s.code });
    },
  },
  {
    spec: 'webhook',
    ghl: ['webhook'],
    requisiti: (s) => (testo(s.url) ? null : 'webhook senza "url": non chiama niente.'),
    compila(s, { r, ctx, path, compila }) {
      return A.webhook({ name: s.name, url: s.url, method: s.method });
    },
  },
  {
    spec: 'remove_from_workflow',
    ghl: ['remove_from_workflow'],
    requisiti: (s) => {
      if (!lista(s.workflowIds)) return 'remove_from_workflow senza "workflowIds": non toglie da nessun workflow.';
      if (s.allowPublished !== undefined && typeof s.allowPublished !== 'boolean') return 'remove_from_workflow: "allowPublished" deve essere true o false.';
      return null;
    },
    /*
     * Ogni voce di `workflowIds` e' un id o un nome, e si risolve all'id come in
     * add_to_workflow. Prima passava cosi' com'era: lo spec scrive il nome del fratello
     * ("Appuntamento prenotato") e il server, al validate, rispondeva
     * "Referenced asset(s) missing: Workflow 'Appuntamento prenotato'" (Corte Alta AI1,
     * 03/10: 4 workflow su 29).
     */
    compila(s, { r, ctx }) {
      const trovati = s.workflowIds.map((valore) => risolviWorkflow(r, ctx, valore, { passo: 'remove_from_workflow' }));
      if (trovati.some((wf) => !wf)) return null;
      const ammessi = trovati.map((wf) => cancelloPubblicato(r, ctx, s, wf, { passo: 'remove_from_workflow',
        effetto: "toglierebbe contatti veri da un'automazione che gira" }));
      if (ammessi.includes(false)) return null;
      return A.removeFromWorkflow([...new Set(trovati.map((wf) => wf.id))], s.name);
    },
  },
];
