// Ricarica automatica del wallet della location (Billing > Wallet & Transactions > Wallet & Recharge).
//
// Richiesta Acme Agency del 14-15/10/2026: ogni account nuovo esce dalla pipeline con la ricarica a
// 50$, soglia di default di GHL invariata. Gli account gia' consegnati li sistemano a mano.
// Rotte, corpo e prova in knowledge/api/wallet-ricarica.md. `saas_service/company-wallet` e' il
// wallet dell'agency: non si usa, e la guardia lo blocca.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const RICARICA_WALLET = 50;
const S = 'https://services.leadconnectorhq.com';
export const rottaWallet = (location) => `${S}/saas_wallet_service/location-wallet/${location}`;

/**
 * Cosa fare dato il wallet letto. Pura: `prima` e' la risposta di GET location-wallet,
 * `carte` il numero di metodi di pagamento.
 */
export function decidiRicarica(prima, carte, importo = RICARICA_WALLET) {
  if (!carte) return { azione: 'salta', motivo: 'nessuna carta collegata alla location: GHL non mostra il wallet' };
  const soglia = Number(prima.rechargeThresholdBalance);
  if (Number(prima.currentBalance) < soglia)
    return { azione: 'salta', motivo: `saldo ${prima.currentBalance} sotto la soglia ${soglia}: attivarla addebiterebbe subito la carta` };
  if (prima.autoRechargeAmount === importo && !prima.disableAutoRecharge) return { azione: 'nessuna', motivo: `gia' impostata a ${importo}$` };
  return { azione: 'scrivi', body: { autoRechargeAmount: importo, rechargeThresholdBalance: soglia, isAutoRechargeEnabled: true } };
}

/**
 * Un cliente e' nuovo se questa e' la sua prima consegna: nessuna AI-bis, nessuna consegna
 * di un'altra run, nessuna run archiviata. Il wallet degli account esistenti e' di Acme Agency.
 * Il passo si fa una volta per run: la sua ricevuta (`wallet.run-*`, `opportunita.run-*`) lo
 * chiude, cosi' riscrivere una run consegnata non tocca il wallet. Un tentativo fermato prima
 * del passo non lascia ricevuta, e il ritentativo lo esegue.
 */
export function clienteNuovo(artifactsDir, run) {
  if (/^AI-bis/.test(run)) return false;
  if ([`wallet.run-${run}.json`, `opportunita.run-${run}.json`].some((f) => existsSync(join(artifactsDir, f)))) return false;
  if (existsSync(join(artifactsDir, 'run-history'))) return false;
  if (!existsSync(artifactsDir)) return true;
  return !readdirSync(artifactsDir).some((f) => /^delivery\.run-.+\.md$/.test(f) && f !== `delivery.run-${run}.md`);
}

/**
 * Legge, decide, scrive e rilegge. Non lancia: l'esito va nella consegna.
 * `saas_wallet_service` guarda il claim `locations` del token, non l'appartenenza: un 401 vuol
 * dire una sessione nata prima che il service user entrasse nella location. `rinnovaClaim`
 * (src/ghl/session.mjs) la rinnova una volta, poi si rilegge.
 */
export async function impostaRicarica({ ghl, location, importo = RICARICA_WALLET, apply = false, rinnovaClaim = null }) {
  try {
    let rinnovata = false;
    const leggi = async () => {
      const r = await ghl('GET', rottaWallet(location), { raw: true });
      if (r.status === 401 && rinnovaClaim && !rinnovata) {
        rinnovata = true;
        await rinnovaClaim();
        return leggi();
      }
      if (!r.ok) throw new Error(`lettura del wallet: HTTP ${r.status}${rinnovata ? ' anche dopo il rinnovo del claim locations' : ''}`);
      return r.data;
    };
    const prima = await leggi();
    const metodi = await ghl('GET', `${S}/saas_service/location-payment-methods/${location}`, { raw: true });
    if (!metodi.ok) throw new Error(`lettura delle carte: HTTP ${metodi.status}`);
    const decisione = decidiRicarica(prima, metodi.data.length, importo);
    const base = { importo, prima: { ricarica: prima.autoRechargeAmount, soglia: prima.rechargeThresholdBalance, saldo: prima.currentBalance } };
    if (decisione.azione === 'salta') return { ...base, esito: 'saltata', motivo: decisione.motivo };
    if (decisione.azione === 'nessuna') return { ...base, esito: 'impostata', motivo: decisione.motivo };
    if (!apply) return { ...base, esito: 'dry-run', body: decisione.body };
    const scritto = await ghl('POST', rottaWallet(location), { body: decisione.body, raw: true });
    if (!scritto.ok) return { ...base, esito: 'fallita', motivo: `POST HTTP ${scritto.status}` };
    const dopo = await leggi();
    const conforme = dopo.autoRechargeAmount === importo && Number(dopo.rechargeThresholdBalance) === decisione.body.rechargeThresholdBalance;
    return {
      ...base,
      esito: conforme ? 'impostata' : 'fallita',
      motivo: conforme ? `riletta dal server a ${importo}$` : `rilettura ricarica ${dopo.autoRechargeAmount}, soglia ${dopo.rechargeThresholdBalance}`,
      dopo: { ricarica: dopo.autoRechargeAmount, soglia: dopo.rechargeThresholdBalance, saldo: dopo.currentBalance },
    };
  } catch (error) {
    return { importo, esito: 'fallita', motivo: error.message };
  }
}

/** La riga per il revisore quando il passo non ha impostato la ricarica. */
export function rigaManualeWallet(esito) {
  if (!esito || esito.esito === 'impostata' || esito.esito === 'dry-run') return null;
  return `Wallet: impostare a mano la ricarica automatica a ${esito.importo}$ (Settings > Billing > Wallet & Transactions > Wallet & Recharge). Il bot non l'ha fatto: ${esito.motivo}.`;
}
