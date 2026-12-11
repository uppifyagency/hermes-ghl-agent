# Wallet della location e ricarica automatica

Richiesta dell operatore (14/10/2026): per ogni cliente nuovo, dopo i workflow e prima della
consegna, impostare la ricarica automatica del wallet a 50$ lasciando la soglia di default.

Catturato il 15/10/2026 su test-location (`TESTLOC0000000000001`) con
`DISPLAY=:99 node bin/ghl.mjs wallet-cattura --client test-location`, che blocca ogni mutazione
e la registra senza inviarla. Rilettura: `node bin/ghl.mjs wallet --client test-location`; scrittura:
`node bin/ghl.mjs wallet --client <slug> --ricarica 50 --apply` (senza `--apply` e' un dry-run).

## Dove sta nella UI

Settings > Billing > Wallet & Transactions > Wallet & Recharge
(`/v2/location/{loc}/settings/company-billing/billing?tab=wallet_transactions&sub_tab=wallet`).
Il riquadro "Auto-recharge" ha due menu: RECHARGE AMOUNT e LOW BALANCE LIMIT. Scegliere una
voce salva subito, senza un pulsante Save.

## Endpoint

| Cosa | Richiesta | Provato |
|---|---|---|
| leggere il wallet | `GET services.leadconnectorhq.com/saas_wallet_service/location-wallet/{locationId}` | si', 200 con la sessione admin (`ghl()`) |
| impostare la ricarica | `POST services.leadconnectorhq.com/saas_wallet_service/location-wallet/{locationId}` con `{"autoRechargeAmount":50,"rechargeThresholdBalance":0,"isAutoRechargeEnabled":true}` | si', 15/10 12:40: `200 {"ok":true}` via `ghl()`, rilettura `autoRechargeAmount: 50`, soglia invariata; poi riportata a 10 e riletta. Corpo identico a quello che manda la UI |
| carte della location | `GET services.leadconnectorhq.com/saas_service/location-payment-methods/{locationId}` | si', 200 |

Risposta della lettura (test-location, 15/10, prima di ogni modifica):

```json
{"currentBalance":"0.00","complimentaryCredits":"0.00","autoRechargeAmount":10,
 "rechargeThresholdBalance":0,"disableAutoRecharge":false,"disableManualRecharge":false,
 "complimentaryCreditInfo":{"rollover":false,"type":"monthly","addCreditsAfterTrialPeriod":false,"postTrialCreditAmount":0}}
```

Gli importi sono in dollari interi (`10` = $10), il saldo e' una stringa con due decimali.
Il default di GHL su questa location e' ricarica $10, soglia $0.

## Trappole

- **`saas_service/company-wallet/{companyId}` e' il wallet dell'agency**, non della location:
  risponde 200 anche alla sessione admin, con saldo e ricarica dell'agency
  (`autoRechargeAmount` 5000, `currentBalance` 306.31 il 15/10). Il bundle `location-billing`
  contiene ancora `updateAutoRecharge` verso quella rotta: **non va mai usato**.
- La stessa rotta con il location id risponde 401; `backend.` e `services.` senza prefisso
  rispondono 404.
- Senza carta (`location-payment-methods` = `[]`) la UI mostra "Payment Method Not Added" e
  non mostra il wallet. Aggiungere la carta addebita $1 di verifica 3DS, che compare nella
  Top-up history.
- Scegliere un importo e' una scrittura immediata: un'esplorazione della pagina che apre i
  menu deve bloccare le mutazioni, come fa `wallet-cattura`.

## Prova del 15/10/2026 su test-location

Saldo $0, soglia $0, una carta. `--ricarica 50 --apply`: POST 200, rilettura 50. Subito dopo
`--ricarica 10 --apply`: POST 200, rilettura 10. Saldo riletto dopo: $0.00, nessuna ricarica
partita. Due righe `write_attempt`/`write_result` per scrittura in `artifacts/audit.log` del
worktree. `src/ghl/guard.mjs` riconosce `location-wallet/{id}` come target location
(`tests/guard-target.test.mjs`, insieme al blocco di `company-wallet`).

Lo script rifiuta di scrivere senza carta e con saldo sotto la soglia (addebito immediato).

## Il 401 sui clienti: il claim `locations` (06/11/2026)

Dal 19/10 al 05/11 il passo e' fallito su 8 clienti su 8 con `lettura del wallet: HTTP 401`.
`saas_wallet_service` non controlla l'appartenenza del service user: controlla il claim
`locations` del `token-id`. Prova del 06/11, stesso token e stessa rotta: 200 su test-location,
planet-systems e accademia (nel claim), 401 su birch-consulting e redline-moto (fuori).

Il claim nasce al login e il refresh Firebase lo conserva: la sessione del bot aveva
`auth_time` 06/10 e 2 location su 13. L'app invece, a ogni apertura, riceve da GHL un
cookie `custom-firebase-token` con tutte le location del service user (11 il 06/11, letto
con `node bin/ghl.mjs sessione-claim --client test-location`). `signInWithCustomToken` su quel
token da' un `token-id` col claim aggiornato: con quello il wallet di danilo ha risposto 200.

`rinnovaClaim()` in `src/ghl/session.mjs` fa questo sul profilo di login vero, sotto il suo
lock (in una copia ruoterebbe i refresh token dei cookie solo nella copia). `impostaRicarica`
la chiama una sola volta quando la lettura risponde 401, poi rilegge. `node bin/ghl.mjs
session` la prova per prima. Il servizio `reporting` (dashboard) e quelli dei workflow
controllano invece l'appartenenza: non ne hanno bisogno.

## Non provato

- Chi paga la ricarica (carta del cliente o dell'agency) e cosa
  risponde il POST senza carta.
- Che la ricarica scatti davvero a $50 quando il saldo scende sotto la soglia: richiede
  consumo reale.

## Nel flusso

`implement --apply` imposta la ricarica a 50$ dopo la review e prima della consegna, solo per
un account nuovo (`clienteNuovo` in `src/setup/wallet.mjs`: nessuna AI-bis, nessuna consegna
di un'altra run, nessun `run-history`, nessuna ricevuta del passo per questa run: riscrivere
una run consegnata non richiama il wallet). Non blocca mai: l'esito va in
`artifacts/<slug>/wallet.run-<RUN>.json`, e un esito diverso da `impostata` diventa una riga
«Da fare a mano» della consegna per il revisore. Senza carta il passo si salta.
