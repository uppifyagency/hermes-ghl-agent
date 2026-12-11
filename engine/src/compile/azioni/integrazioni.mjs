// Famiglia 3: integrazioni esterne (Instagram, Messenger, Slack, Google, Stripe, IVR, ...).
// Vedi knowledge/compilatore-famiglie.md per come si aggiunge una voce.
//
// Una voce che richiede un account collegato sul cliente deve fermarsi in compilazione
// se l'inventario non lo mostra: niente ripiego automatico su sms o email
// (knowledge/trappole/api-scrittura.md, WhatsApp).
//
// L'inventario di discover non elenca account Facebook, audience, offerte membership,
// campagne affiliate, clienti Stripe: per queste voci l'id lo scrive lo spec per
// esteso, il compilatore non lo cerca e non lo inventa, e la checklist manuale dice che
// la verifica e' il parere di validate-workflows (notaIntegrazione).
//
// Forme: golden Ask AI (tests/fixtures/golden-askai/par-*.json) dove c'e', altrimenti
// il catalogo che il client manda ad Ask AI (artifacts/test-location/ai-builder/actionConfigs.json);
// i campi obbligatori dai validatori della UI (knowledge/azioni/registro-bundle.json).
import { passo, testo } from '../comune.mjs';
import { notaIntegrazione, notaSegreto, requisitoSegreto, riletturaSegreto, segnapostoSegreto, stessiValori } from './famiglia3-strumenti.mjs';

const METODI_WEBHOOK = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const CON_CORPO = new Set(['POST', 'PUT', 'PATCH']);
const VALUTA = /^[A-Z]{3}$/;
/** Un campo del contatto come valore ({{contact.stripe_customer_id}}): cambia per ogni contatto. */
const CAMPO_CONTATTO = /^\{\{\s*contact\.[A-Za-z0-9_.]+\s*\}\}$/;
const numeroPositivo = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number(v) > 0;
const jsonValido = (t) => { try { JSON.parse(t); return true; } catch { return false; } };

/** Una voce che scrive un solo id di un asset dell'integrazione, chiesto allo spec. */
const conId = ({ spec, attributo, campo, integrazione, cosa, extra = {} }) => ({
  spec,
  ghl: [spec],
  requisiti: (s) => (testo(s[campo]) ? null : `${spec} senza "${campo}": il server risponde "${cosa} is required".`),
  compila(s, { ctx }) {
    notaIntegrazione(ctx, s, integrazione, `l'id "${s[campo]}"`);
    return passo(spec, s.name || spec, { ...extra, [attributo]: s[campo] });
  },
  rilettura: stessiValori(attributo),
});

export const azioni = [
  {
    // Golden: par-custom_webhook.json (inviata con url vuoto, respinta "webhook-missing-url").
    spec: 'custom_webhook',
    ghl: ['custom_webhook'],
    requisiti: (s) => {
      if (!testo(s.url) || !/^https:\/\//.test(s.url)) return 'custom_webhook senza "url" https: il server risponde "A webhook URL is required."';
      const metodo = s.method ?? null;
      if (!METODI_WEBHOOK.has(metodo)) return `custom_webhook senza "method" valido (${[...METODI_WEBHOOK].join(', ')}).`;
      if (CON_CORPO.has(metodo) && !testo(s.body)) return `custom_webhook ${metodo} senza "body": la UI lo pretende (request_body_required).`;
      if (testo(s.body) && (s.contentType ?? 'application/json') === 'application/json' && !jsonValido(s.body)) {
        return 'custom_webhook: "body" non e\' JSON valido (la UI risponde invalid_json_format). I segnaposto {{...}} vanno fra virgolette.';
      }
      if (s.headers !== undefined || s.parameters !== undefined || s.authorization !== undefined) {
        return 'custom_webhook: "headers", "parameters" e "authorization" non sono ancora supportati dal compilatore (forma mai riletta).';
      }
      return null;
    },
    compila(s, { ctx }) {
      ctx.manual.push(`"${ctx.workflowName}", passo "${s.name || s.type}": manda dati del contatto a ${s.url} (${s.method}). Verificare che il destinatario sia del cliente e autorizzato a riceverli.`);
      return passo('custom_webhook', s.name || 'Webhook', {
        event: 'CUSTOM',
        method: s.method,
        url: s.url,
        body: { contentType: s.contentType ?? 'application/json', rawData: s.body ?? '', keyValueData: [] },
        headers: [],
        parameters: [],
        authorization: { type: 'NONE', data: null },
        saveResponse: false,
        webhookResponse: { selectedContact: '' },
      });
    },
    rilettura: stessiValori('url', 'method', 'body.rawData'),
  },
  {
    // Golden: par-google_analytics.json (inviata con il solo action_type).
    spec: 'google_analytics',
    ghl: ['google_analytics'],
    requisiti: (s) =>
      !testo(s.measurementId) ? 'google_analytics senza "measurementId" (G-...): la UI lo pretende.'
      : !testo(s.event) ? 'google_analytics senza "event": nessun evento da mandare.'
      : requisitoSegreto(s, { campoEnv: 'apiSecretEnv', campoLetterale: 'apiSecret', voce: 'google_analytics', cosa: 'l\'api secret del Measurement Protocol' }),
    compila(s, { ctx }) {
      notaIntegrazione(ctx, s, 'una proprieta\' Google Analytics 4', 'il measurement id');
      notaSegreto(ctx, s, s.apiSecretEnv, 'l\'api secret GA4');
      return passo('google_analytics', s.name || 'Evento Google Analytics', {
        type: 'google_analytics',
        action_type: 'google_analytics_4',
        measurement_id: s.measurementId,
        api_secret: segnapostoSegreto(s.apiSecretEnv),
        event: s.event,
      });
    },
    rilettura: (m, r) => [...stessiValori('measurement_id', 'event')(m, r), ...riletturaSegreto('api_secret')(m, r)],
  },
  {
    // Nessun golden: catalogo Ask AI { type, currency, conversion_value } + il nome
    // della conversione che la UI pretende e il tipo che il server pretende
    // ("Conversion Type is required.", prova-voce del 23/09). Classe UI k3: il tipo e'
    // una conversione dell'account (nome = tipo, piu' conversion_action_id) oppure
    // "Other" con un nome libero.
    spec: 'google_adword',
    ghl: ['google_adword'],
    requisiti: (s) =>
      !testo(s.conversionName) ? 'google_adword senza "conversionName": la UI lo pretende (conversion_name_required).'
      : !testo(s.conversionType) ? 'google_adword senza "conversionType": il server risponde "Conversion Type is required." (test-location, 23/09). Usa "Other" (nome libero in conversionName) o il nome di una conversione dell\'account con "conversionActionId".'
      : s.conversionType !== 'Other' && !testo(s.conversionActionId) ? `google_adword: "conversionType" ${JSON.stringify(s.conversionType)} non e' "Other": vuole "conversionActionId", l'id della conversione nell'account Google Ads del cliente (la UI li scrive insieme).`
      : s.conversionType !== 'Other' && s.conversionName !== s.conversionType ? 'google_adword: con una conversione dell\'account, "conversionName" deve essere uguale a "conversionType" (la UI li scrive uguali).'
      : !numeroPositivo(s.conversionValue) ? 'google_adword senza "conversionValue" positivo.'
      : !VALUTA.test(String(s.currency ?? '')) ? 'google_adword senza "currency" (codice di tre lettere, es. EUR): il default di Ask AI e\' USD.'
      : null,
    compila(s, { ctx }) {
      notaIntegrazione(ctx, s, 'un account Google Ads', 'il nome della conversione');
      if (s.conversionType !== 'Other') {
        ctx.manual.push(`"${ctx.workflowName}", passo "${s.name || s.type}": conversione Google Ads "${s.conversionType}" (id ${s.conversionActionId}) dichiarata dallo spec: verificare che esista nell'account del cliente.`);
      }
      return passo('google_adword', s.name || 'Conversione Google Ads', {
        type: 'google_adword',
        currency: s.currency,
        conversion_value: String(s.conversionValue),
        conversion_name: s.conversionName,
        conversion_type: s.conversionType,
        ...(s.conversionType !== 'Other' ? { conversion_action_id: s.conversionActionId } : {}),
      });
    },
    rilettura: stessiValori('conversion_name', 'conversion_type', 'currency'),
  },
  {
    // Nessun golden: catalogo Ask AI (connection_type INTEGRATION), piena in campagna.
    spec: 'facebook_conversion_api',
    ghl: ['facebook_conversion_api'],
    requisiti: (s) =>
      !testo(s.eventName) ? 'facebook_conversion_api senza "eventName" (es. Lead, Purchase).'
      : !testo(s.pixelId) ? 'facebook_conversion_api senza "pixelId": la UI lo pretende (meta_dataset_id_required).'
      : s.value !== undefined && !VALUTA.test(String(s.currency ?? '')) ? 'facebook_conversion_api con "value" senza "currency" (codice di tre lettere).'
      : null,
    compila(s, { ctx }) {
      notaIntegrazione(ctx, s, 'l\'integrazione Meta (pixel)', 'il pixel id');
      return passo('facebook_conversion_api', s.name || 'Meta Conversion API', {
        type: 'facebook_conversion_api',
        event_type: 'funnel_event',
        access_token: '',
        event_name: s.eventName,
        pixel_id: s.pixelId,
        currency: s.currency ?? 'USD',
        connection_type: 'INTEGRATION',
        ...(s.value !== undefined ? { value: String(s.value) } : {}),
      });
    },
    rilettura: stessiValori('event_name', 'pixel_id'),
  },
  ...['facebook_add_to_custom_audience', 'facebook_remove_from_custom_audience'].map((spec) => ({
    // Golden: par-facebook_*_custom_audience.json (inviata con id vuoti, respinta:
    // "A Facebook ad account must be selected.; A custom audience must be selected.").
    spec,
    ghl: [spec],
    requisiti: (s) =>
      !testo(s.accountId) ? `${spec} senza "accountId": "A Facebook ad account must be selected."`
      : !testo(s.audienceId) ? `${spec} senza "audienceId": "A custom audience must be selected."`
      : null,
    compila(s, { ctx }) {
      notaIntegrazione(ctx, s, 'un account pubblicitario Facebook', 'l\'id di account e audience');
      return passo(spec, s.name || spec, { type: spec, facebook_account_id: s.accountId, facebook_custom_audience_id: s.audienceId });
    },
    rilettura: stessiValori('facebook_account_id', 'facebook_custom_audience_id'),
  })),
  {
    // Golden: par-stripe_one_time_charge.json (inviata col solo type, respinta:
    // "Amount is required.; Currency is required.; Description is required.; Stripe Customer is required.").
    spec: 'stripe_one_time_charge',
    ghl: ['stripe_one_time_charge'],
    requisiti: (s) =>
      !numeroPositivo(s.amount) ? 'stripe_one_time_charge senza "amount" positivo: "Amount is required."'
      : !VALUTA.test(String(s.currency ?? '').toUpperCase()) ? 'stripe_one_time_charge senza "currency" (tre lettere): "Currency is required."'
      : !testo(s.description) ? 'stripe_one_time_charge senza "description": "Description is required."'
      : !testo(s.customerId) ? 'stripe_one_time_charge senza "customerId": "Stripe Customer is required."'
      : !CAMPO_CONTATTO.test(s.customerId) && s.fixedCustomer !== true
        ? 'stripe_one_time_charge: "customerId" fisso addebiterebbe lo STESSO cliente Stripe per ogni contatto. Usa un campo del contatto ({{contact.<campo>}}), o dichiara "fixedCustomer": true se e\' davvero voluto.'
        : s.fixedCustomer !== undefined && typeof s.fixedCustomer !== 'boolean' ? 'stripe_one_time_charge: "fixedCustomer" deve essere true o false.'
          : null,
    compila(s, { ctx }) {
      notaIntegrazione(ctx, s, 'un account Stripe', 'il cliente Stripe');
      ctx.manual.push(
        `"${ctx.workflowName}", passo "${s.name || s.type}": ADDEBITO REALE di ${s.amount} ${String(s.currency).toLowerCase()} su Stripe a ogni contatto che entra, una volta pubblicato. ` +
        'Unita\' di "amount" non verificata: centesimi o unita\'? Controllare nella UI prima di pubblicare.' +
        (s.fixedCustomer === true ? ` Cliente Stripe FISSO (${s.customerId}) dichiarato con fixedCustomer: tutti i contatti addebitano lui.` : ''),
      );
      return passo('stripe_one_time_charge', s.name || 'Addebito Stripe', {
        type: 'stripe_one_time_charge',
        amount: String(s.amount),
        currency: String(s.currency).toLowerCase(),
        description: s.description,
        stripe_customer_id: s.customerId,
      });
    },
    rilettura: stessiValori('amount', 'currency', 'stripe_customer_id'),
  },
  // Golden: par-membership_*_offer.json (inviata col solo type, respinta "Offer is required.").
  conId({ spec: 'membership_grant_offer', attributo: 'offer_id', campo: 'offerId', integrazione: 'un\'offerta membership', cosa: 'Offer', extra: { type: 'membership_grant_offer' } }),
  conId({ spec: 'membership_revoke_offer', attributo: 'offer_id', campo: 'offerId', integrazione: 'un\'offerta membership', cosa: 'Offer', extra: { type: 'membership_revoke_offer' } }),
  // Golden: par-*_affiliate_campaign.json (inviata vuota, respinta "Campaign is required.").
  // Il campo e' campaign_id: validatore Eke della UI (affiliate_campaign_required).
  conId({ spec: 'add_to_affiliate_campaign', attributo: 'campaign_id', campo: 'campaignId', integrazione: 'il modulo affiliate', cosa: 'Campaign' }),
  conId({ spec: 'remove_from_affiliate_campaign', attributo: 'campaign_id', campo: 'campaignId', integrazione: 'il modulo affiliate', cosa: 'Campaign' }),
  {
    // Golden: par-add_to_affiliate_manager.json (inviata vuota; il workflow e' stato
    // respinto per altri due step). La UI non ha campi obbligatori (validatore Ike vuoto).
    spec: 'add_to_affiliate_manager',
    ghl: ['add_to_affiliate_manager'],
    senzaRequisiti: 'il validatore della UI (Ike) non pretende nessun campo e Ask AI la scrive con attributes {}.',
    compila(s, { ctx }) {
      notaIntegrazione(ctx, s, 'il modulo affiliate');
      return passo('add_to_affiliate_manager', s.name || 'Aggiungi ad Affiliate Manager', {});
    },
  },
  {
    // Golden: par-update_affiliate.json. "active" e' l'unico valore visto (formaAskAi).
    spec: 'update_affiliate',
    ghl: ['update_affiliate'],
    requisiti: (s) => (s.state === 'active' ? null
      : `update_affiliate: "state" ${JSON.stringify(s.state)} non supportato; l'unico valore visto e' "active" ("Affiliate State is required.").`),
    compila(s, { ctx }) {
      notaIntegrazione(ctx, s, 'il modulo affiliate');
      return passo('update_affiliate', s.name || 'Aggiorna affiliate', { affiliate_state: s.state });
    },
    rilettura: stessiValori('affiliate_state'),
  },
  {
    // Nessun golden: catalogo Ask AI, piena nella campagna 11/09 con apiKey (senza:
    // "API Key is required."). La chiave e' dell'account OpenAI del cliente: nello spec
    // solo il nome della variabile (apiKeyEnv), nel piano il segnaposto.
    spec: 'chatgpt',
    ghl: ['chatgpt'],
    requisiti: (s) =>
      !testo(s.prompt) ? 'chatgpt senza "prompt": la UI lo pretende (chatgpt_prompt_required).'
      : s.temperature !== undefined && !(Number(s.temperature) >= 0 && Number(s.temperature) <= 1) ? 'chatgpt: "temperature" fra 0 e 1.'
      : requisitoSegreto(s, { campoEnv: 'apiKeyEnv', campoLetterale: 'apiKey', voce: 'chatgpt', cosa: 'la chiave OpenAI del cliente (senza, il server risponde "API Key is required.")' }),
    compila(s, { ctx }) {
      ctx.manual.push(`"${ctx.workflowName}", passo "${s.name || s.type}": GPT con la chiave OpenAI del cliente, consuma crediti di quell'account a ogni esecuzione.`);
      notaSegreto(ctx, s, s.apiKeyEnv, 'la chiave OpenAI');
      return passo('chatgpt', s.name || 'GPT', {
        type: 'chatgpt',
        apiKey: segnapostoSegreto(s.apiKeyEnv),
        event: 'simple-prompt',
        model: s.model ?? 'gpt-6-luna',
        temperature: String(s.temperature ?? '0.2'),
        promptText: s.prompt,
        actionType: 'custom',
        actionParams: { message: '', categories: [], length: '', from: '', to: '', memoryKeyToggle: false, memoryKeyType: 'action', memoryKeyCustom: '' },
        memoryKey: '',
        excludeFromHistory: false,
        excludeInstructionsFromHistory: false,
      });
    },
    rilettura: (m, r) => [...stessiValori('promptText', 'model')(m, r), ...riletturaSegreto('apiKey')(m, r)],
  },
  {
    // Golden: par-workflow_ai_generate_image.json (inviata con prompt vuoto, respinta:
    // "Prompt: String must contain at least 1 character(s)").
    spec: 'workflow_ai_generate_image',
    ghl: ['workflow_ai_generate_image'],
    requisiti: (s) => (testo(s.prompt) ? null : 'workflow_ai_generate_image senza "prompt": "Prompt: String must contain at least 1 character(s)".'),
    compila(s, { ctx }) {
      ctx.manual.push(`"${ctx.workflowName}", passo "${s.name || s.type}": generazione immagine AI, consuma crediti AI della location a ogni esecuzione.`);
      return passo('workflow_ai_generate_image', s.name || 'Immagine AI', {
        type: 'workflow_ai_generate_image',
        model: 'gpt-image-2',
        prompt: s.prompt,
        additionalSettings: { size: '1:1', quality: 'auto', background: 'auto', outputFormat: 'png' },
      });
    },
    rilettura: stessiValori('prompt'),
  },
];
