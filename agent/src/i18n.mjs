// Messages people read (Slack delivery, review notes, operator alerts): English by default,
// Italian with `language: it` in config. Internal state values in turno.json stay as they are.
import { config } from './config.mjs';

const MESSAGES = {
  en: {
    'alert.tickFailed': ({ slug, errore }) => `# Worker: tick failed${slug ? ` on \`${slug}\`` : ''}\n\n${errore}\n\nState and real blocker: \`node agent/scripts/turno.mjs stato\`.\n`,
    'alert.loginStuck': ({ file, at, pid }) => `# Worker stopped: autonomous login failed\n\nThe autonomous login failed at ${at} (pid ${pid}). Session \`${file}\` is not renewed and the worker does not try another login: every tick that uses GoHighLevel stops.\n\nOn the host: \`npm --prefix engine run ghl -- session\`.\n`,

    'slack.client': 'Client',
    'slack.and': 'and',
    'slack.startHere': passo => `Start here (2 minutes): ${passo}`,
    'slack.pdfForm': 'PDF form to fill in:',
    'slack.supersedes': ({ data, scritte, totale }) => `Replaces the partial delivery${data ? ` of ${data}` : ''} (${scritte} of ${totale} written to the CRM). That review stays in the folder.`,
    'slack.clean.one': 'the automation is ready, still off.',
    'slack.clean.many': n => `all ${n} automations are ready, still off.`,
    'slack.openReview': 'open the review.',
    'slack.check.result': 'the delivery needs checking.',
    'slack.check.unverified': 'Status not verified',
    'slack.check.step': 'open the review and read the status at the top.',
    'slack.partial.ofWhich': n => n === 0 ? '' : n === 1 ? ', and 1 of them must be completed by hand' : `, and ${n} of them must be completed by hand`,
    'slack.partial.result': ({ scritte, totale, diCui }) => scritte === 1 ? `1 automation of ${totale} is written to the CRM, still off${diCui}.` : `${scritte} automations of ${totale} are written to the CRM, still off${diCui}.`,
    'slack.partial.read': leggi => `open the review and read "${leggi}".`,
    'slack.partial.alsoInReview': ({ anche, elenco }) => `In the review you ${anche ? 'also ' : ''}find ${elenco}.`,
    'slack.callsBlocked': 'it waits for another automation that is missing.',
    'slack.group.mancano': n => n === 1 ? 'This one is missing:' : `These ${n} are missing:`,
    'slack.group.mancanoAlControllo': n => n === 1 ? 'This one is missing, stopped at the check against the document:' : `These ${n} are missing, stopped at the check against the document:`,
    'slack.group.daCompletare': n => n === 1 ? 'To complete by hand, the draft is already in the CRM:' : `These ${n} to complete by hand, the drafts are already in the CRM:`,
    'slack.group.nonFatte': n => n === 1 ? 'Request from the document not done:' : 'Requests from the document not done:',
    'slack.group.aMano': () => 'To do by hand:',
    'slack.count.mancano': { uno: 'missing automation', tanti: 'missing automations', altra: 'other', altre: 'other' },
    'slack.count.daCompletare': { uno: 'written automation to complete by hand', tanti: 'written automations to complete by hand', altra: 'other', altre: 'other' },
    'slack.count.nonFatte': { uno: 'request from the document not done', tanti: 'requests from the document not done', altra: 'other', altre: 'other' },
    'slack.count.aMano': { uno: 'piece to do by hand', tanti: 'pieces to do by hand', altra: 'other', altre: 'other' },

    'review.noRecipient': 'Recipient not stated unambiguously: the document needs a technical reviewer or a strategic consultant. Review notified to the delivery channel only.',
    'review.unresolved': ({ name, motivo }) => `Reviewer "${name}" not resolved. ${motivo}. Review notified to the reviewers channel only.`,
    'review.noDm': ({ nome, id }) => `Reviewer ${nome} (${id}) identified. Direct message not available or outside the allowlist. The reviewers channel gets the notification with a mention.`,
    'review.resolved': ({ role, nome, id }) => `${role}: ${nome} (${id}). Notified in the delivery channel and by direct message.`,
    'review.channelOnly': 'Reviewer not stated. Notification to the reviewers channel only.',
    'role.tecnico': 'technical reviewer',
    'role.consulente strategico': 'strategic consultant',
  },
  it: {
    'alert.tickFailed': ({ slug, errore }) => `# Turno: giro fallito${slug ? ` su \`${slug}\`` : ''}\n\n${errore}\n\nStato e blocco reale: \`node agent/scripts/turno.mjs stato\`.\n`,
    'alert.loginStuck': ({ file, at, pid }) => `# Turno fermo: login autonomo fallito\n\nIl login autonomo e' fallito alle ${at} (pid ${pid}). La sessione \`${file}\` non si rinnova e il turno non tenta un altro login: ogni giro che usa GHL si ferma.\n\nSull'host: \`npm --prefix engine run ghl -- session\`.\n`,

    'slack.client': 'Cliente',
    'slack.and': 'e',
    'slack.startHere': passo => `Inizia da qui (2 minuti): ${passo}`,
    'slack.pdfForm': 'Modulo PDF da compilare:',
    'slack.supersedes': ({ data, scritte, totale }) => `Sostituisce la consegna parziale${data ? ` del ${data}` : ''} (${scritte} su ${totale} scritte nel CRM). Quella review resta nella cartella.`,
    'slack.clean.one': 'l\'automazione è pronta, ancora spenta.',
    'slack.clean.many': n => `tutte le ${n} automazioni sono pronte, ancora spente.`,
    'slack.openReview': 'apri la review.',
    'slack.check.result': 'la consegna è da controllare.',
    'slack.check.unverified': 'Stato non verificato',
    'slack.check.step': 'apri la review e leggi lo stato in cima.',
    'slack.partial.ofWhich': n => n === 0 ? '' : n === 1 ? ', e 1 di queste è da completare a mano' : `, e ${n} di queste sono da completare a mano`,
    'slack.partial.result': ({ scritte, totale, diCui }) => scritte === 1 ? `1 automazione su ${totale} è scritta nel CRM, ancora spenta${diCui}.` : `${scritte} automazioni su ${totale} sono scritte nel CRM, ancora spente${diCui}.`,
    'slack.partial.read': leggi => `apri la review e leggi "${leggi}".`,
    'slack.partial.alsoInReview': ({ anche, elenco }) => `Nella review trovi ${anche ? 'anche ' : ''}${elenco}.`,
    'slack.callsBlocked': 'aspetta un\'altra automazione che manca.',
    'slack.group.mancano': n => n === 1 ? 'Manca questa:' : `Mancano queste ${n}:`,
    'slack.group.mancanoAlControllo': n => n === 1 ? 'Manca questa, fermata al controllo sul documento:' : `Mancano queste ${n}, fermate al controllo sul documento:`,
    'slack.group.daCompletare': n => n === 1 ? 'Da completare a mano, la bozza è già nel CRM:' : `Da completare a mano queste ${n}, le bozze sono già nel CRM:`,
    'slack.group.nonFatte': n => n === 1 ? 'Richiesta del documento non fatta:' : 'Richieste del documento non fatte:',
    'slack.group.aMano': () => 'Da fare a mano:',
    'slack.count.mancano': { uno: 'automazione che manca', tanti: 'automazioni che mancano', altra: 'altra', altre: 'altre' },
    'slack.count.daCompletare': { uno: 'automazione scritta da completare a mano', tanti: 'automazioni scritte da completare a mano', altra: 'altra', altre: 'altre' },
    'slack.count.nonFatte': { uno: 'richiesta del documento non fatta', tanti: 'richieste del documento non fatte', altra: 'altra', altre: 'altre' },
    'slack.count.aMano': { uno: 'pezzo da fare a mano', tanti: 'pezzi da fare a mano', altra: 'altro', altre: 'altri' },

    'review.noRecipient': 'Destinatario non indicato in modo univoco: serve il tecnico o il consulente strategico. Review notificata soltanto al canale delivery.',
    'review.unresolved': ({ name, motivo }) => `Tecnico "${name}" non risolto. ${motivo}. Review notificata soltanto al canale dei revisori.`,
    'review.noDm': ({ nome, id }) => `Tecnico ${nome} (${id}) identificato. DM non disponibile o fuori allowlist. Il canale dei revisori riceve la notifica con menzione.`,
    'review.resolved': ({ role, nome, id }) => `${role}: ${nome} (${id}). Notifica nel canale delivery e nel DM autorizzato.`,
    'review.channelOnly': 'Tecnico non indicato. Notifica soltanto al canale dei revisori.',
    'role.tecnico': 'tecnico',
    'role.consulente strategico': 'consulente strategico',
  },
};

export const LANGUAGES = Object.keys(MESSAGES);

/** The message `key` in `lang` (default: config). A function message is called with `args`. */
export function msg(key, args, lang = config().language) {
  const value = MESSAGES[lang]?.[key];
  if (value === undefined) throw new Error(`message ${key} missing for language ${lang}`);
  return typeof value === 'function' ? value(args) : value;
}

/** Message keys per language: a test checks both languages have the same set. */
export const messageKeys = lang => Object.keys(MESSAGES[lang]).sort();

/** A date for people, in the configured time zone. */
export function formatDate(at, { lang = config().language, timeZone = config().timezone } = {}) {
  return at ? new Date(at).toLocaleDateString(lang === 'it' ? 'it-IT' : 'en-GB', { timeZone }) : null;
}
