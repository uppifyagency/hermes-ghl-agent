// Testi del turno ricavati dalla consegna, senza riassumere: referto, BLOCCATO.md. Slack sta in messaggio-slack.mjs.
// Pura, cosi' i test la provano su una consegna vera senza rete.

export function sezione(md, titolo) {
  const righe = md.split('\n');
  const i = righe.findIndex((r) => r === `## ${titolo}` || r.startsWith(`## ${titolo} (`));
  if (i < 0) return null;
  const fine = righe.findIndex((r, j) => j > i && r.startsWith('## '));
  return righe.slice(i, fine < 0 ? undefined : fine).join('\n').trim();
}

export function rigaStato(md) {
  return md.split('\n').find((r) => r.startsWith('## Stato')) ?? null;
}

/** Pulita solo nella forma `N/N conformi al piano e validi per GHL`, con N = attesi. */
export function statoPulito(riga, attesi) {
  const m = /^## Stato: (\d+)\/(\d+) conformi al piano e validi per GHL$/.exec(riga ?? '');
  return Boolean(m && m[1] === m[2] && Number(m[1]) === attesi);
}

/** «Consulente strategico: <Nome>» / «Strategic consultant: <Name>» on the cover, cleaned of Word field residue. An open question (`see [Q1]`) is not a name. */
export function consulente(documento) {
  const riga = documento.split('\n').find((r) => /consulente strategico|strategic consultant/i.test(r));
  if (!riga) return null;
  const dopo = riga.replace(/^.*?(?:consulente strategico|strategic consultant)\s*[:：]?/i, '');
  const nome = dopo
    .replace(/DOCPROPERTY\s+"?[^"\s]*"?/gi, '')
    .replace(/[*_`"“”\\]/g, '')
    .replace(/MERGEFORMAT/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return nome && nome.length <= 80 && !/\[Q\d+\]/.test(nome) ? nome : null;
}

export const normPersona = (s) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[’'`]/g, '').replace(/\s+/g, ' ').trim();

export function tecnico(documento) {
  const names = [];
  for (const line of documento.split('\n')) {
    const plain = line.replace(/[*_`]/g, '').trim();
    const match = /^(?:tecnico(?: incaricato| assegnato| responsabile)?|responsabile tecnico|referente tecnico|technical reviewer|technical owner)\s*[:：]\s*(.+)$/i.exec(plain);
    if (!match) continue;
    const name = match[1].replace(/DOCPROPERTY\s+"?[^"\s]*"?/gi, '').replace(/MERGEFORMAT|["“”\\]/gi, '').replace(/\s+/g, ' ').trim();
    if (name && name.length <= 100) names.push(name);
  }
  const unique = [...new Set(names.map(normPersona))];
  return unique.length === 1 ? names[0] : null;
}

export function destinatarioReview(documento) {
  const explicit = tecnico(documento);
  if (explicit) return { name: explicit, role: 'tecnico' };
  if (/^\s*(?:tecnico(?: incaricato| assegnato| responsabile)?|responsabile tecnico|referente tecnico|technical reviewer|technical owner)\s*[:：]/im.test(documento.replace(/[*_`]/g, ''))) return null;
  const names = documento.split('\n').map(line => consulente(line)).filter(Boolean);
  return new Set(names.map(normPersona)).size === 1 ? { name: names[0], role: 'consulente strategico' } : null;
}

export function notaDestinatarioReview(delivery, note) {
  const title = '## Destinatario della review';
  const lines = delivery.split('\n');
  const start = lines.indexOf(title);
  if (start >= 0) {
    const next = lines.findIndex((line, i) => i > start && line.startsWith('## '));
    lines.splice(start, next < 0 ? lines.length - start : next - start);
  }
  return `${lines.join('\n').trimEnd()}\n\n${title}\n\n${note}\n`;
}

export function testoReferto({ cliente, slug, stato, attesi, cartella, delivery, note = [] }) {
  const parti = [
    `Cliente: ${cliente} (${slug}) · ${stato ?? 'consegna assente'} · ${attesi} workflow attesi in draft`,
    `Cartella Drive: ${cartella}`,
  ];
  for (const titolo of ['Workflow', 'Da fare a mano', 'Persone che il CRM non conosce', 'Come leggere questa consegna']) {
    const s = delivery && sezione(delivery, titolo);
    if (s) parti.push(s);
  }
  if (note.length) parti.push(['## Note del turno', ...note.map((n) => `- ${n}`)].join('\n'));
  return parti.join('\n\n') + '\n';
}

export function testoBloccato({ titolo, causa, cosaFare, dettagli = [], cliente = null, ritenta = null, istruzioneRientro = null }) {
  return [
    `# BLOCCATO: ${titolo}`,
    '',
    causa,
    '',
    '## Cosa fare',
    '',
    cosaFare,
    ...(dettagli.length ? ['', '## Dettagli', '', ...dettagli.map((d) => `- ${d}`)] : []),
    '',
    ...(ritenta ? [`Blocco transitorio: il turno ritenta da solo dopo ${ritenta}, con attesa crescente per 24 ore dal primo blocco.`, ''] : []),
    istruzioneRientro ?? `Il turno riparte da solo quando cambia un file o il nome della cartella${cliente ? `, \`clients/${cliente.slug}.env\` o la voce \`${cliente.locationId}\` di \`locations.allow.json\`` : ''}. Senza cambiarla: \`node agent/scripts/turno.mjs riprova --cartella "<nome della cartella>"\`.`,
    '',
  ].join('\n');
}
