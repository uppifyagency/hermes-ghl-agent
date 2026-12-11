/**
 * Le regole dell'operatore per Ask AI, in un posto solo: le leggono la coda del prompt di riserva
 * e il rispondente del dialogo, quindi non possono divergere.
 */
export const REGOLE = Object.freeze([
  { id: 'whatsapp-sms', testo: 'Dove la fonte dice WhatsApp usa un passo SMS: e\' la regola, non una sostituzione arbitraria.' },
  { id: 'tag-mancanti', testo: 'Se un tag citato non esiste ancora, usalo comunque con il nome della fonte nei passi che lo aggiungono.' },
  { id: 'testi-mancanti', testo: 'Un testo o un dato che la fonte non da\' diventa [[DA CONFERMARE: cosa manca]] dentro il passo, non un passo tolto.' },
  { id: 'persone-mancanti', testo: 'Una persona che non e\' fra gli utenti della location va {servizio}, con [[DA CONFERMARE: nome della persona]] nel testo.' },
  { id: 'solo-draft', testo: 'Solo draft: non pubblicare e non modificare altri workflow.' },
]);

/**
 * Le sole frasi con cui un messaggio al builder nomina pubblicazione o altri workflow. Il rispondente
 * le riceve, `parseMossa` le accetta come frase a se' e rifiuta ogni altra forma.
 */
export const FRASI_DRAFT = Object.freeze(['non pubblicare', 'non modificare altri workflow']);

/** La versione del testo del prompt di riserva: 1 e' la coda storica, 2 queste regole. */
export const PROMPT_VERSIONE = 2;
const CODA_V1 = 'Non inventare asset mancanti o sostituire canali. Le configurazioni umane pendenti devono restare esplicite.';

export function testoRegole({ servizio = null } = {}) {
  const chi = servizio ? `all'utente di servizio "${servizio}"` : 'all\'utente di servizio della location';
  return REGOLE.map(r => `- ${r.testo.replace('{servizio}', chi)}`).join('\n');
}

/** Il testo di una voce di riserva. La v1 riproduce byte per byte le ricevute gia' scritte. */
export function testoVoceRiserva({ nome, voce, versione = PROMPT_VERSIONE, servizio = null }) {
  const testa = `Crea un workflow chiamato "${nome}".\nSolo draft, nessuna pubblicazione o modifica ai workflow esistenti.\nFonte: ${voce.source_section}\nVoce non governata dal compilatore: ${voce.reason}\n${voce.prompt}\n`;
  if (versione === 1) return testa + CODA_V1;
  if (versione === 2) return `${testa}Regole:\n${testoRegole({ servizio })}`;
  throw new Error(`versione del prompt di riserva sconosciuta: ${versione}`);
}

/** Il nome visibile dell'utente di servizio, dall'inventario della location. */
export function nomeServizio({ inventory, userId }) {
  const user = (inventory?.users ?? []).find(u => u.id === userId);
  const nome = user?.name ?? [user?.firstName, user?.lastName].filter(Boolean).join(' ');
  return nome?.trim() || null;
}
