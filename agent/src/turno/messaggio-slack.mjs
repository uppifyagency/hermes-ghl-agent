import { ATTESE, attesaInConsegna } from './attese.mjs';
import { TITOLO_REQUISITI_SORGENTE } from '@hermes-ghl-agent/engine';
import { formatDate, msg } from '../i18n.mjs';
import { config } from '../config.mjs';

// The delivery message for reviewers: the result on top, then a two-minute first step with the
// link, then a few short items. Reasons stay in the review document. Pure: turno in, text out,
// in the configured language (src/i18n.mjs). notifyReview only adds the mention and the marker.

const VOCI_PER_GRUPPO = 5;

/** @typedef {'pulita' | 'parziale' | 'da-controllare'} Esito */

// Slack salva `&`, `<` e `>` come entita' HTML, e la certificazione confronta l'hash del testo
// riletto con quello inviato: il corpo non li contiene mai.
const pulisci = s => String(s).replace(/&/g, ' e ').replace(/[<>]/g, '').replace(/\s*\u2014\s*/g, ', ').replace(/\s+/g, ' ').trim();

// t.cliente e' il nome della location, e lo spec lo porta come identita' (spec.client): si accorcia
// solo qui, dove lo legge una persona.
const nomeCliente = (cliente, L) => String(cliente ?? '').replace(/'s Account$/i, '').trim() || L('slack.client');

const delGiorno = (at, lang) => formatDate(at, { lang, timeZone: config().timezone });

// Un handoff di prima dei draft Ask AI non chiusi contati sul CRM porta solo `saved`.
const scritte = h => h.scritte ?? h.saved;

/** La consegna parziale che questa sostituisce: superata da una completa, o riaperta per Ask AI (src/turno/ripresa-askai.mjs). */
function superata(t, lang) {
  const h = t.humanHandoff, r = t.handoffRiaperti?.at(-1);
  if (h?.status === 'superseded') return { data: delGiorno(h.supersededBy.previous?.drive03?.at, lang), scritte: scritte(h), totale: h.expected };
  if (r && !r.ripristinato) return { data: delGiorno(r.drive03?.at, lang), scritte: scritte(r.handoff), totale: r.handoff.expected };
  return null;
}

const rigaSuperata = (s, L) => L('slack.supersedes', s);

const GRUPPI = {
  mancano: { titolo: 'slack.group.mancano',
    // When every item has only the check's reserve sentence, the sentence goes once in the title.
    titoloAlControllo: 'slack.group.mancanoAlControllo', conta: 'slack.count.mancano' },
  // Written to the CRM and counted as written, but to finish by hand: Ask AI drafts not closed.
  daCompletare: { titolo: 'slack.group.daCompletare', conta: 'slack.count.daCompletare' },
  nonFatte: { titolo: 'slack.group.nonFatte', conta: 'slack.count.nonFatte' },
  aMano: { titolo: 'slack.group.aMano', conta: 'slack.count.aMano' },
};

// Solo questi residui fermano il requisito stesso. Un 'chiama-bloccato' porta l'id di un requisito
// approvato, che puo' avere anche il suo engineering-gap: quel pezzo a mano resta.
const FERMANO_IL_REQUISITO = new Set(['requisito-bloccato', 'omesso']);


/**
 * I residui dell'handoff come righe a gruppi. Un workflow ha sempre una riga, col suo nome e un
 * perche': l'inBreve dei requisiti che lo bloccano, o la frase della sua attesa. Un requisito ha
 * testo solo se il revisore ha scritto inBreve; senza, si conta.
 */
function righeDaResidui(residui, L, lang) {
  const workflow = residui.filter(r => !r.disposition);
  const requisiti = residui.filter(r => r.disposition);
  const voci = new Map(workflow.map(w => {
    // Un handoff di prima di inConsegna porta il codice del piano.
    const attesa = ATTESE[attesaInConsegna(w.attesa)];
    if (typeof attesa?.slack?.[lang] !== 'string') throw new Error(`residuo ${w.name} con attesa ${w.attesa} senza frase Slack in ATTESE`);
    return [w.name, { gruppo: w.draft ? 'daCompletare' : 'mancano', nome: w.name, inBreve: [], riserva: attesa.slack[lang],
      semantica: w.attesa === 'semantic_blocked', chiama: false }];
  }));
  const semantici = requisiti.filter(r => r.disposition === 'semantic-blocked');
  const requisitiRighe = [];
  for (const r of semantici) {
    const nomi = (r.finalNames ?? []).filter(nome => voci.has(nome));
    if (r.cause === 'chiama-bloccato' && nomi.length) { for (const nome of nomi) voci.get(nome).chiama = true; continue; }
    if (r.cause === 'omesso' || !nomi.length) requisitiRighe.push({ gruppo: 'nonFatte', testo: r.inBreve ?? null });
    else if (r.inBreve) for (const nome of nomi) voci.get(nome).inBreve.push(r.inBreve);
  }
  // Un engineering-gap con l'id di un requisito fermato e' lo stesso pezzo, gia' detto sopra.
  const fermati = new Set(semantici.filter(r => FERMANO_IL_REQUISITO.has(r.cause)).map(r => r.id));
  for (const r of requisiti.filter(r => r.disposition === 'engineering-gap' && !fermati.has(r.id))) requisitiRighe.push({ gruppo: 'aMano', testo: r.inBreve ?? null });
  return [
    ...[...voci.values()].map(v => {
      // A workflow stopped because it calls a blocked one: its requirement is approved and has no inBreve.
      const frasi = v.inBreve.length ? v.inBreve : [v.chiama ? L('slack.callsBlocked') : v.riserva];
      const alControllo = v.semantica && !v.chiama && !v.inBreve.length;
      return { gruppo: v.gruppo, testo: `${v.nome}: ${frasi.join(' ')}`, nome: v.nome, alControllo, leggi: v.nome };
    }),
    ...requisitiRighe.map(r => ({ ...r, leggi: TITOLO_REQUISITI_SORGENTE })),
  ];
}

const elenco = (parti, L) => parti.length > 1 ? `${parti.slice(0, -1).join(', ')} ${L('slack.and')} ${parti.at(-1)}` : parti[0];

function contata(n, elencate, { uno, tanti, altra, altre }) {
  return `${n} ${elencate ? `${n === 1 ? altra : altre} ` : ''}${n === 1 ? uno : tanti}`;
}

function pulita({ attesi, prima }, L) {
  return {
    risultato: attesi === 1 ? L('slack.clean.one') : L('slack.clean.many', attesi),
    sotto: prima ? [rigaSuperata(prima, L)] : [],
    passo: L('slack.openReview'),
  };
}

function daControllare({ stato }, L) {
  return {
    risultato: L('slack.check.result'),
    sotto: [String(stato ?? L('slack.check.unverified')).replace(/^## /, '')],
    passo: L('slack.check.step'),
  };
}

// A full review is not proven on a partial delivery: the automations are written, not ready.
function parziale({ handoff, prima }, L, lang) {
  const righe = righeDaResidui(handoff.residui, L, lang);
  const blocchi = [], conteggi = [];
  let numero = 0, leggi = null;
  for (const [chiave, { titolo, titoloAlControllo, conta }] of Object.entries(GRUPPI)) {
    const delGruppo = righe.filter(r => r.gruppo === chiave);
    const mostrate = delGruppo.filter(r => r.testo).slice(0, VOCI_PER_GRUPPO);
    leggi ??= mostrate[0]?.leggi ?? null;
    const comune = titoloAlControllo && mostrate.length > 0 && mostrate.every(r => r.alControllo);
    if (mostrate.length) blocchi.push('', L(comune ? titoloAlControllo : titolo, mostrate.length),
      ...mostrate.map(r => `${++numero}. ${pulisci(comune ? r.nome : r.testo)}`));
    const restano = delGruppo.length - mostrate.length;
    if (restano) conteggi.push(contata(restano, mostrate.length > 0, L(conta)));
  }
  leggi ??= righe[0]?.leggi;
  // Written includes the drafts to complete: the result says so, so written and missing add up.
  const daCompletare = righe.filter(r => r.gruppo === 'daCompletare').length;
  return {
    risultato: L('slack.partial.result', { scritte: scritte(handoff), totale: handoff.expected, diCui: L('slack.partial.ofWhich', daCompletare) }),
    sotto: prima ? [rigaSuperata(prima, L)] : [],
    passo: leggi ? L('slack.partial.read', pulisci(leggi)) : L('slack.openReview'),
    coda: [...blocchi, ...(conteggi.length ? ['', L('slack.partial.alsoInReview', { anche: numero > 0, elenco: elenco(conteggi, L) })] : [])],
  };
}

const COMPOSITORI = {
  pulita: (t, { attesi }, L, lang) => pulita({ attesi, prima: superata(t, lang) }, L),
  // A delivery that needs checking never says what it replaces.
  'da-controllare': (t, { stato }, L) => daControllare({ stato }, L),
  parziale: (t, _c, L, lang) => parziale({ handoff: t.humanHandoff, prima: superata(t, lang) }, L, lang),
};

/**
 * Il corpo del messaggio Slack per la consegna di `t`. `esito` lo decide il chiamante; la
 * consegna parziale che questa sostituisce la decide il compositore.
 * @param {object} t turno.json del cliente
 * @param {{ esito: Esito, stato: string|null, attesi: number, link: string, modulo?: string|null }} consegna
 */
export function corpoSlack(t, consegna, { lang = config().language } = {}) {
  const componi = COMPOSITORI[consegna.esito];
  if (!componi) throw new Error(`esito Slack sconosciuto: ${consegna.esito}`);
  const L = (key, args) => msg(key, args, lang);
  const { risultato, sotto, passo, coda = [] } = componi(t, consegna, L, lang);
  return [`${pulisci(nomeCliente(t.cliente, L))}: ${risultato}`, ...sotto.map(pulisci), '', L('slack.startHere', passo), consegna.link,
    ...(consegna.modulo ? [L('slack.pdfForm'), consegna.modulo] : []), ...coda].join('\n');
}
