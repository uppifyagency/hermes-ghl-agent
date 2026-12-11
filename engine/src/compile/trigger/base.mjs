// Trigger gia' collegati. Famiglia 4 li puo' toccare; i nuovi vanno in eventi.mjs.
// Vedi knowledge/compilatore-famiglie.md.
import { T } from '../../ghl/wf-schema.mjs';
import { risolviPerNome, testo } from '../comune.mjs';

// Valori confermati per il filtro sullo status dentro pipeline_stage_entered.
// 'any' non e' uno status GHL: e' la dichiarazione esplicita di non filtrare.
const STATI_TRIGGER_FASE = new Set(['open', 'won', 'lost', 'abandoned', 'any']);

export const trigger = [
  {
    kind: 'pipeline_stage_entered',
    ghl: ['pipeline_stage_updated'],
    compila(t, { r, ctx }) {
      const hit = r.stage(t.pipeline, t.stage);
      if (!hit) return null;
      /*
       * Fino al 23/09/2026 il filtro `opportunity.status == open` era fisso, scritto
       * dal compilatore senza che lo spec potesse saperlo: un'opportunita' spostata
       * in fase e segnata "vinta" nello stesso passaggio non faceva scattare il
       * workflow, e non c'era modo di dichiarare che era voluto. Il default resta
       * `open` apposta: uno spec che non nomina "status" compila esattamente come
       * prima, golden compresi.
       */
      const status = t.status === undefined ? 'open' : t.status;
      if (!STATI_TRIGGER_FASE.has(status)) {
        return r.fail(
          `"${ctx.workflowName}": trigger pipeline_stage_entered con "status" non confermato ` +
          `(${JSON.stringify(t.status)}): usa ${[...STATI_TRIGGER_FASE].join(', ')}.`
        );
      }
      // Id, non nomi: il validatore rifiuta i nomi nel trigger (T.pipelineStageEntered).
      return T.pipelineStageEntered(hit.pipeline.id, hit.stage.id, `Entra in fase "${hit.stage.name}"`, status);
    },
  },
  {
    kind: 'tag_added',
    ghl: ['contact_tag'],
    compila(t, { r, ctx }) {
      // Un `contact_tag` senza tag e' lo stesso difetto del form senza modulo, e qui
      // non ha nemmeno una lettura sensata: un trigger su "nessun tag" non significa
      // niente.
      if (!t.tag) {
        return r.fail(`"${ctx.workflowName}": trigger tag_added senza "tag". Dichiara quale tag lo innesca.`);
      }
      const tag = r.tag(t.tag);
      if (!tag) return null;
      return T.tagAdded(tag);
    },
  },
  {
    kind: 'payment_received',
    ghl: ['payment_received'],
    compila(t, { r, ctx }) {
      return T.paymentReceived(t.note);
    },
  },
  {
    kind: 'trigger_link',
    ghl: ['trigger_link'],
    filtro: 'link.id',
    requisiti: (t) => (testo(t.linkId)
      ? null
      : 'trigger_link senza "linkId": senza il filtro scatta su qualsiasi trigger link della location.'),
    compila(t, { ctx }) {
      return T.triggerLinkClicked(t.linkId, t.name || t.note || 'Link cliccato');
    },
  },
  {
    kind: 'contact_created',
    ghl: ['contact_created'],
    compila(t, { r, ctx }) {
      return T.contactCreated(t.note);
    },
  },
  {
    kind: 'form_submitted',
    ghl: ['form_submission'],
    filtro: 'form.id',
    /*
     * Un `form_submission` senza `formId` scatta su **qualunque** modulo della
     * location. Non e' una configurazione invalida (con un modulo solo e' giusta),
     * ma non deve mai capitare per omissione: nel piano di Acme Sailing ce n'erano due, e
     * la review li dichiarava conformi perche' il piano diceva davvero `conditions: []`.
     *
     * Stessa logica del `trigger_link` senza `linkId`, gia' in CLAUDE.md fra le
     * trappole: il trigger c'e', il filtro no, e la differenza non si vede finche'
     * un contatto non entra in due automazioni che fanno cose diverse.
     *
     * Quindi: o si dichiara il modulo, o si dichiara di volerli tutti. Sta in
     * `requisiti` e non in `compila` perche' la rilettura di Ask AI lo legge da qui.
     */
    requisiti: (t) => ((t.form ?? t.formId) || t.anyForm === true
      ? null
      : 'il trigger form_submission senza modulo scatterebbe su QUALUNQUE modulo della location. '
        + 'Aggiungi "formId" al trigger, oppure "anyForm": true se e\' davvero voluto.'),
    compila(t, { r, ctx }) {
      const modulo = t.form ?? t.formId;
      if (!modulo) return T.formSubmitted(null, t.note);
      /*
       * Il modulo va scritto con il suo ID: con il nome il validatore risponde
       * `400 Referenced asset(s) missing: Form '<nome>'` (Northwind Realty, 23/09/2026, 1 workflow
       * Ask AI su 11). `form` accetta nome o id e si risolve contro l'inventario;
       * `formId` resta per gli spec scritti prima. Un inventario senza `forms` (discover
       * vecchio) non puo' verificare niente: si accetta solo un `formId` esplicito, con
       * un avviso.
       */
      if (!Array.isArray(r.inv.forms)) {
        if (!t.formId) return r.fail(`"${ctx.workflowName}": trigger form_submission con "form" per nome, ma l'inventario non elenca i moduli. Rilancia discover.`);
        r.warn(`"${ctx.workflowName}": formId "${t.formId}" non verificato, l'inventario non elenca i moduli.`);
        return T.formSubmitted(t.formId, t.note);
      }
      const form = risolviPerNome(r, { cosa: 'modulo', elenco: r.inv.forms, valore: modulo });
      if (!form) return null;
      return T.formSubmitted(form.id, t.note);
    },
  },
  {
    kind: 'appointment_status',
    ghl: [],
    compila(t, { r, ctx }) {
      r.fail(`trigger appointment_status in "${ctx.workflowName}" non e' governato: non lo trasformo in customer_appointment senza prova della condizione di stato.`);
      return null;
    },
  },
  {
    kind: 'manual',
    ghl: [],
    compila(t, { r, ctx }) {
      ctx.manual.push(`"${ctx.workflowName}": trigger manuale, il commerciale inserisce il contatto a mano.`);
      return null;
    },
  },
];
