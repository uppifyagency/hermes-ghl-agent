// Risoluzione del mittente per la pipeline di workflow.
//
// Un mittente reale è necessario per pubblicare. Nei draft, invece, l'azione email di
// GHL lo dichiara opzionale: se il dato manca si omette senza inventare un indirizzo e
// si porta la domanda nella delivery.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PLACEHOLDER_RE = /^(?:<|da scegliere|undefined|null|\[\[da confermare:)/i;

export function senderConfig({ fromName, fromEmail, client = 'questo cliente' } = {}) {
  const name = String(fromName ?? '').trim();
  const email = String(fromEmail ?? '').trim();
  const missing = [];
  if (!name || PLACEHOLDER_RE.test(name)) missing.push('GHL_FROM_NAME');
  if (!EMAIL_RE.test(email) || PLACEHOLDER_RE.test(email)) missing.push('GHL_FROM_EMAIL');

  return {
    fromName: missing.includes('GHL_FROM_NAME') ? undefined : name,
    fromEmail: missing.includes('GHL_FROM_EMAIL') ? undefined : email,
    missing,
    pendingConfiguration: missing.map((key) => ({ kind: 'sender', key,
      status: 'pending_human_configuration', blocksPublication: true,
      message: key + ' del mittente per ' + client + ': da fornire prima di pubblicare.' })),
    questions: missing.map((key) =>
      `${key} del mittente per ${client}: da fornire prima di pubblicare.`),
  };
}