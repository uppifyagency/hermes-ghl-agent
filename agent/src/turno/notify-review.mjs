import { createHash } from 'node:crypto';
import { msg } from '../i18n.mjs';
import { destinatarioReview } from './testi.mjs';

const digest = (s) => createHash('sha256').update(s).digest('hex');

export async function resolveReviewRecipient({ slack, documento, note = '', lang }) {
  const L = (key, args) => msg(key, args, lang);
  const target = destinatarioReview(`${note}\n${documento}`);
  if (!target) return { persona: null, note: L('review.noRecipient') };
  const { name, role } = target;
  const result = await slack.trovaPersona(name);
  if (!result.persona) return { ...result, note: L('review.unresolved', { name, motivo: result.motivo }) };
  const p = result.persona;
  if (!p.dmChannelId || !slack.canWrite(p.dmChannelId)) return { ...result, note: L('review.noDm', { nome: p.nome, id: p.id }) };
  return { ...result, role, note: L('review.resolved', { role: L(`role.${role}`), nome: p.nome, id: p.id }) };
}

/** `corpo` viene da corpoSlack (src/turno/messaggio-slack.mjs): qui si aggiungono solo la menzione e il marker. */
export async function notifyReview({ slack, state, save, corpo, recipient, key, canale = slack.channel, now = () => new Date().toISOString(), lang }) {
  if (!key || !corpo?.trim() || typeof save !== 'function') throw new Error('key, corpo e save obbligatori per la notifica');
  if (state.key && state.key !== key) throw new Error('checkpoint Slack appartiene a una consegna diversa');
  state.schemaVersion = 1; state.key = key; state.messages ??= {};
  const prior = state.recipient;
  const selected = recipient?.persona;
  if (prior?.id && prior.id !== selected?.id && state.messages.dm) {
    if (['sending', 'uncertain'].includes(state.messages.dm.status)) throw new Error('DM precedente incerto: riconciliare prima di cambiare destinatario');
    state.recipientHistory ??= [];
    state.recipientHistory.push({ recipient: prior, message: state.messages.dm });
    delete state.messages.dm;
  }
  state.recipient = recipient?.persona ?? null;
  state.note = recipient?.note ?? msg('review.channelOnly', undefined, lang);
  save(state);
  const sendOnce = async (kind, channel, mention) => {
    const marker = state.messages[kind]?.marker ?? `[review:${digest(`${key}:${kind}${kind === 'dm' ? ':' + selected?.id : ''}`).slice(0, 24)}]`;
    const text = `${mention ? `<@${mention}> ` : ''}${corpo}\n${marker}`;
    let message = state.messages[kind];
    // Il destinatario può sparire e tornare anche dopo il riavvio del worker.
    if (kind === 'dm' && !message && state.recipientHistory) {
      const index = state.recipientHistory.findLastIndex(entry => entry.recipient.id === selected.id
        && entry.message.status === 'sent' && entry.message.channel === channel && entry.message.marker === marker);
      if (index >= 0) {
        const [archiviata] = state.recipientHistory.splice(index, 1);
        message = state.messages.dm = archiviata.message;
      }
    }
    if (message && message.channel !== channel) throw new Error('destinatario cambiato dopo il checkpoint Slack');
    if (message?.status === 'sent') return true;
    // Un invio a meta' si chiude col marker salvato, qualunque testo abbia: un deploy fra invio e
    // rilettura cambia il testo di oggi, non quello che e' su Slack.
    if (message && ['sending', 'uncertain'].includes(message.status)) {
      try {
        const proof = await slack.riconcilia(channel, marker);
        if (proof) { Object.assign(message, { status: 'sent', ts: proof.ts, sentAt: now(), reconciled: true }); save(state); return true; }
        message.status = 'uncertain'; message.error = 'nessuna prova univoca nella cronologia, nessun reinvio automatico';
      } catch { message.status = 'uncertain'; message.error = 'rilettura Slack non riuscita, nessun reinvio automatico'; }
      save(state); return false;
    }
    if (message && message.textSha256 !== digest(text)) throw new Error('contenuto cambiato prima di un reinvio Slack');
    message ??= state.messages[kind] = { channel, textSha256: digest(text), marker };
    if (!slack.canWrite(channel)) { Object.assign(message, { status: 'failed', error: 'destinazione fuori allowlist' }); save(state); return false; }
    Object.assign(message, { status: 'sending', startedAt: now() }); delete message.error; save(state);
    try {
      const ts = await slack.scrivi(channel, text);
      Object.assign(message, { status: 'sent', ts, sentAt: now() }); save(state); return true;
    } catch {
      Object.assign(message, { status: 'uncertain', error: 'invio senza conferma, richiede rilettura' }); save(state); return false;
    }
  };
  const channelSent = await sendOnce('channel', canale, recipient?.persona?.id);
  let dmSent = false;
  const p = recipient?.persona;
  if (channelSent && p?.dmChannelId) dmSent = await sendOnce('dm', p.dmChannelId);
  const uncertain = Object.values(state.messages).some((m) => m.status === 'uncertain');
  state.status = uncertain ? 'uncertain' : channelSent && dmSent ? 'sent' : 'partial';
  state.updatedAt = now(); save(state);
  return { status: state.status, ts: state.messages.channel?.ts ?? null, dm: state.messages.dm?.status ?? 'not_requested', note: state.note };
}
