// Il pezzo di otp-mail.mjs che si puo' provare senza una casella: il parsing.
//
// La rete non entra qui di proposito. Cio' che rompe un lettore di OTP non e' la
// socket — e' scegliere il numero sbagliato dentro un'email piena di numeri, o
// rileggere il codice del login precedente.
import { strict as assert } from 'node:assert';
import test from 'node:test';
import { dataImap, decodificaCorpo, estraiCodice, uidDaRicerca, messaggiRecenti } from '../src/ghl/otp-mail.mjs';

test('estraiCodice: prende il codice vicino alla parola che lo annuncia, non gli altri numeri', () => {
  const email = [
    'Acme Agency 2026 - Tutti i diritti riservati',
    'Your security code is 483920',
    'Reference 10057734 - Ticket 442119',
  ].join('\n');
  assert.equal(estraiCodice(email), '483920');
});

test('estraiCodice: regge la forma "<codice> is your ..." e l\'italiano', () => {
  assert.equal(estraiCodice('772014 is your verification code'), '772014');
  assert.equal(estraiCodice('Il codice di verifica e\': 553311'), '553311');
});

test('estraiCodice: ignora il markup HTML intorno al numero', () => {
  const html = '<table><tr><td><b>Security code</b></td></tr><tr><td>&nbsp;918273&nbsp;</td></tr></table>';
  assert.equal(estraiCodice(html), '918273');
});

test('estraiCodice: senza parola guida accetta un solo gruppo isolato di sei cifre', () => {
  assert.equal(estraiCodice('Ciao,\n\n204815\n\nGrazie'), '204815');
});

test('estraiCodice: due gruppi ambigui e nessuna parola guida restituiscono null', () => {
  // Indovinare qui produce un login fallito che da' la colpa alla password.
  assert.equal(estraiCodice('vedi 204815 oppure 993311'), null);
});

test('estraiCodice: l\'email vera di GHL, con il link di tracciamento in mezzo', () => {
  // Copiata da un messaggio reale del 14/09/2026. Il link sta FRA la parola "code" e il
  // numero, ed e' un base64 pieno di cifre: e' il caso che faceva restituire null.
  const vera = 'Hi Automation,\r\n\r\nYour one time login code for logging into app.gohighlevel.com '
    + '[https://email.noreply.example.co/c/eJxskc1u2zAQBp9GPBo0SdPWgQerjeSkjZugSezkItDkKiIscWmKluI'
    + '-fZH-AA3Q8wcMZndM7aw6Xfvvl4HvNwsEvN6wUjSOWGUb4LIhoObLVc7lksqcQK9dV6dLABX1RMCPLqLvwScVItqz'
    + 'SQ49aRVw0-SaU1g1ki-p1KtmpZmU-YpLdgBGnGKUSZrPBZVMsHzWcAELtgAJQsJiucwE9RghdJeZhQ6inhkknWpTC'
    + 'kPG1xkrM1bqEP6uDklnao_JNc7od43a-QTR6049snKw1dNxP8_t_WWI5_W33dV6O2WsKDJWJHnYFzfjyzDQclcV6'
    + '-l5K1ibseLxYV-J7cMgqyuuP527rkn89uvb_DDlx3Habcofa_xy9fLUfj4hDjen-zeRdo6Nd9uJp7t4HLW87dmz3'
    + 'vRzWgXSQ2rRKh0c-eA54DkaUNZFMOnj9OvTmAIJEUdnIaoOtDXoPZiEkUT1-3wTe_0KPmWCvr4nmhnsyR_uv0CSlM'
    + 'G-_m_xUbGfAQAA___YOLQn] is 101995.\r\nYou are signing in from Rivoli, IT on Linux, Chrome.';
  assert.equal(estraiCodice(vera), '101995');
});

test('estraiCodice: un URL non bracketato non inquina il risultato', () => {
  assert.equal(
    estraiCodice('Security code: visita https://x.io/a/99887766554433 e usa 246813'),
    '246813'
  );
});

test('estraiCodice: nessun numero utile restituisce null', () => {
  assert.equal(estraiCodice('Nessun codice qui, solo testo.'), null);
});

test('estraiCodice: non scambia una data o un importo per un codice', () => {
  assert.equal(estraiCodice('Fattura del 12/09/2026 per 129.900 euro'), null);
});

test('decodificaCorpo: base64', () => {
  const corpo = Buffer.from('Your security code is 314159').toString('base64');
  const grezzo = `Content-Transfer-Encoding: base64\r\n\r\n${corpo}`;
  assert.equal(estraiCodice(decodificaCorpo(grezzo)), '314159');
});

test('decodificaCorpo: quoted-printable, soft break compreso', () => {
  const grezzo = 'Content-Transfer-Encoding: quoted-printable\r\n\r\nYour security co=\r\nde is 271828 =E2=82=AC';
  const testo = decodificaCorpo(grezzo);
  assert.match(testo, /security code is 271828/);
  assert.equal(estraiCodice(testo), '271828');
});

test('decodificaCorpo: senza codifica dichiarata restituisce il testo intatto', () => {
  const grezzo = 'Subject: prova\r\n\r\ncodice 123456';
  assert.equal(decodificaCorpo(grezzo), grezzo);
});

test('uidDaRicerca: legge gli uid, e una ricerca vuota non e\' un errore', () => {
  assert.deepEqual(uidDaRicerca('* SEARCH 12 40 41\r\na3 OK SEARCH completed'), [12, 40, 41]);
  assert.deepEqual(uidDaRicerca('* SEARCH\r\na3 OK SEARCH completed'), []);
  assert.deepEqual(uidDaRicerca('a3 OK SEARCH completed'), []);
});

test('dataImap: formato dd-Mon-yyyy in UTC', () => {
  assert.equal(dataImap(new Date('2026-09-14T23:30:00Z')), '14-Sep-2026');
  assert.equal(dataImap(new Date('2026-01-05T00:00:00Z')), '05-Jan-2026');
});

test('OTP trasporto: seleziona solo oggetto esatto, data recente e non futura', () => {
  const dopo = new Date('2026-10-02T10:00:00Z');
  const adesso = new Date('2026-10-02T10:05:00Z');
  const msg = (dataIso, oggetto = 'Login security code') => ({ dataIso, oggetto, testo: 'Security code 123456' });
  const rows = messaggiRecenti([
    msg('2026-10-02T09:59:00Z'), msg('not-a-date'), msg('2026-10-02T10:08:00Z'),
    msg('2026-10-02T10:01:00Z', 'Invoice'), msg('2026-10-02T10:02:00Z'),
    msg('2026-10-02T10:03:00Z'),
  ], { dopo, adesso, oggetto: 'Login security code' });
  assert.deepEqual(rows.map((row) => row.dataIso), ['2026-10-02T10:03:00Z', '2026-10-02T10:02:00Z']);
});
