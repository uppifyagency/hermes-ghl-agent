import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decidiRicarica, clienteNuovo, impostaRicarica, rigaManualeWallet } from '../src/setup/wallet.mjs';

const wallet = (extra = {}) => ({ currentBalance: '0.00', autoRechargeAmount: 10, rechargeThresholdBalance: 0, disableAutoRecharge: false, ...extra });

test('decidiRicarica: scrive 50 lasciando la soglia letta', () => {
  assert.deepEqual(decidiRicarica(wallet({ rechargeThresholdBalance: 5, currentBalance: '20.00' }), 1),
    { azione: 'scrivi', body: { autoRechargeAmount: 50, rechargeThresholdBalance: 5, isAutoRechargeEnabled: true } });
});

test('decidiRicarica: senza carta o con saldo sotto soglia salta, gia impostata non scrive', () => {
  assert.equal(decidiRicarica(wallet(), 0).azione, 'salta');
  assert.match(decidiRicarica(wallet({ rechargeThresholdBalance: 10, currentBalance: '3.00' }), 1).motivo, /addebiterebbe/);
  assert.equal(decidiRicarica(wallet({ autoRechargeAmount: 50 }), 1).azione, 'nessuna');
});

test('clienteNuovo: prima consegna si, AI-bis o consegne precedenti no', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallet-'));
  assert.equal(clienteNuovo(join(dir, 'assente'), 'AI1'), true);
  writeFileSync(join(dir, 'delivery.run-AI1.md'), 'x');
  assert.equal(clienteNuovo(dir, 'AI1'), true);
  assert.equal(clienteNuovo(dir, 'AI2'), false);
  assert.equal(clienteNuovo(dir, 'AI-bis'), false);
  const altro = mkdtempSync(join(tmpdir(), 'wallet-'));
  mkdirSync(join(altro, 'run-history'));
  assert.equal(clienteNuovo(altro, 'AI1'), false);
});

test('clienteNuovo: un apply fermato prima del wallet resta nuovo, la ricevuta del passo lo chiude', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallet-'));
  writeFileSync(join(dir, 'applied.run-AI1.json'), '[]');
  assert.equal(clienteNuovo(dir, 'AI1'), true);
  writeFileSync(join(dir, 'wallet.run-AI1.json'), '{}');
  assert.equal(clienteNuovo(dir, 'AI1'), false);
  const soloOpportunita = mkdtempSync(join(tmpdir(), 'wallet-'));
  writeFileSync(join(soloOpportunita, 'opportunita.run-AI1.json'), '{}');
  assert.equal(clienteNuovo(soloOpportunita, 'AI1'), false);
});

const finto = (stato) => async (method, url, { body } = {}) => {
  if (method === 'GET' && url.includes('location-payment-methods')) return { ok: true, status: 200, data: stato.carte };
  if (method === 'GET') return { ok: true, status: 200, data: stato.wallet };
  stato.scritture.push({ url, body });
  if (!stato.ignora) stato.wallet = { ...stato.wallet, autoRechargeAmount: body.autoRechargeAmount };
  return { ok: true, status: 200, data: { ok: true } };
};

test('impostaRicarica: scrive sulla rotta della location e conta solo la rilettura', async () => {
  const stato = { wallet: wallet(), carte: [{}], scritture: [] };
  const fatto = await impostaRicarica({ ghl: finto(stato), location: 'LOC', apply: true });
  assert.equal(fatto.esito, 'impostata');
  assert.equal(stato.scritture[0].url, 'https://services.leadconnectorhq.com/saas_wallet_service/location-wallet/LOC');
  assert.equal(rigaManualeWallet(fatto), null);

  const sordo = { wallet: wallet(), carte: [{}], scritture: [], ignora: true };
  const fallito = await impostaRicarica({ ghl: finto(sordo), location: 'LOC', apply: true });
  assert.equal(fallito.esito, 'fallita');
  assert.match(rigaManualeWallet(fallito), /impostare a mano la ricarica automatica a 50\$/);
});

test('impostaRicarica: un errore di rete diventa una riga per il revisore, non un crash', async () => {
  const esito = await impostaRicarica({ ghl: async () => { throw new Error('ECONNRESET'); }, location: 'LOC', apply: true });
  assert.equal(esito.esito, 'fallita');
  assert.match(rigaManualeWallet(esito), /ECONNRESET/);
});

const fuoriClaim = (stato) => async (method, url, opzioni = {}) => {
  if (url.includes('location-wallet') && !stato.claim) return { ok: false, status: 401, data: 'Unauthorized' };
  return finto(stato)(method, url, opzioni);
};

test('impostaRicarica: un 401 del wallet rinnova il claim una volta e imposta 50', async () => {
  const stato = { wallet: wallet({ currentBalance: '0.00' }), carte: [{}], scritture: [], claim: false };
  let rinnovi = 0;
  const esito = await impostaRicarica({ ghl: fuoriClaim(stato), location: 'L', apply: true,
    rinnovaClaim: async () => { rinnovi++; stato.claim = true; } });
  assert.equal(rinnovi, 1);
  assert.equal(esito.esito, 'impostata');
  assert.equal(esito.dopo.ricarica, 50);
});

test('impostaRicarica: senza rinnovo, o se il rinnovo non basta, il 401 resta un esito fallita', async () => {
  const senza = await impostaRicarica({ ghl: fuoriClaim({ wallet: wallet(), carte: [{}], scritture: [] }), location: 'L', apply: true });
  assert.equal(senza.esito, 'fallita');
  assert.match(senza.motivo, /HTTP 401$/);
  let rinnovi = 0;
  const inutile = await impostaRicarica({ ghl: fuoriClaim({ wallet: wallet(), carte: [{}], scritture: [] }), location: 'L', apply: true,
    rinnovaClaim: async () => { rinnovi++; } });
  assert.equal(rinnovi, 1);
  assert.match(inutile.motivo, /HTTP 401 anche dopo il rinnovo/);
});
