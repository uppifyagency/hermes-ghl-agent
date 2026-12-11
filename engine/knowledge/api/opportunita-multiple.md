# Opportunita' multiple per contatto nella stessa pipeline

Richiesta di Camilla (20/10/2026): ogni account cliente deve permettere piu' opportunita' per
lo stesso contatto nella stessa pipeline. Lo fa la pipeline per ogni cliente nuovo; per gli
account gia' consegnati c'e' un comando.

Catturato il 20/10/2026 alle 09:19:20 UTC su test-location (`TESTLOC0000000000001`) con
`DISPLAY=:99 node bin/ghl.mjs opportunita-cattura --client test-location`, che blocca ogni mutazione
e la registra senza inviarla.

## Dove sta nella UI

Settings > Objects > **Opportunity** (`/v2/location/{loc}/settings/objects/{objectId}/details`),
riquadro **Allow multiple opportunities per contact**, casella "Allow more than one opportunity
per contact in the same pipeline", poi **Save changes**. Nel bundle `customObjects.*.js` il
salvataggio e' `updateLocationSettings(locationId, {allowDuplicateOpportunity})`.

Non sta piu' in Business Profile > General, dove la cercano le guide vecchie: la pagina non
mostra la casella. Il suo salvataggio pero' la rimanda ancora (vedi le trappole).

Anche la lista opportunita' la propone: creando un secondo deal per lo stesso contatto mostra
"Enable duplicate opportunities for this account". Non provato.

## Endpoint

| Cosa | Richiesta | Provato |
|---|---|---|
| leggere | `GET services.leadconnectorhq.com/locations/{loc}`, campo `location.settings.allowDuplicateOpportunity` | si', 200 con la sessione admin (`ghl()`) |
| scrivere | `PUT services.leadconnectorhq.com/locations/{loc}` con `{"allowDuplicateOpportunity":true}` (o `false`) | si', 20/10/2026 su test-location via `ghl()`. E' il corpo intero che manda la UI |

Il campo manca o vale `false` finche' nessuno lo attiva: il bundle legge `undefined` come spento.
La guardia riconosce gia' `locations/{id}` come target location (`tests/guard-target.test.mjs`).

## Comandi

    node bin/ghl.mjs opportunita --client <slug>                       # legge
    node bin/ghl.mjs opportunita --client <slug> --attiva              # dry-run: dice cosa scriverebbe
    node bin/ghl.mjs opportunita --client <slug> --attiva --apply      # attiva se spenta, rilegge, confronta
    node bin/ghl.mjs opportunita --client test-location --spegni --apply   # solo test-location, per le prove
    node bin/ghl.mjs opportunita --client <slug> --tutto               # stampa anche la location intera

`--attiva --apply` rilegge la location intera prima e dopo e la confronta campo per campo
(`confrontaLocation` in `src/setup/opportunita.mjs`). Un valore che c'era ed e' cambiato, o e'
sparito, rende l'esito `fallito` anche se la casella risulta attiva. Le chiavi nuove e i
`dateUpdated` non contano: sono i default che il server scrive a ogni salvataggio.

## Trappole

- **Il primo salvataggio della location scrive i default del modello GHL.** Su test-location il
  primo PUT ha aggiunto chiavi che la lettura prima non aveva: `permissions` da `{}` a ogni
  modulo `true`, `reseller.yext` e `yextDetails` con `locationEnabled: true, hlPrice: 30`,
  `wordpressDetails` con `hlPrice: 10`, `locationDeleteInfo.locationDeleteStatus: "aborted"`,
  `missedCallText`, `calendarSettings.startDayOfWeek` e altre. Nessun valore esistente e'
  cambiato. Il clic nella UI manda la stessa richiesta, quindi lo fa anche lui: e' un'inferenza,
  non e' provato, perche' su test-location i default ormai ci sono.
- **Ogni PUT ritimbra i `dateUpdated`**, anche quelli dentro `reseller` e nei dettagli yext e
  wordpress.
- **La lettura subito dopo un PUT puo' essere vecchia.** Il 20/10 una rilettura a meno di un
  secondo dava ancora `false`, e una lettura subito dopo uno spegnimento dava ancora `true`.
  `attivaOpportunitaMultiple` rilegge fino a tre volte, a 2 secondi l'una dall'altra.
- **Business Profile > General la rimanda.** Il suo salvataggio (`CompanySettingsPage-*.js`,
  `ke()`) manda `allowDuplicateContact`, `allowDuplicateOpportunity`, `allowFacebookNameMerge`,
  `disableContactTimezone` ed `emailSettings` col valore caricato dalla pagina. Una pagina
  aperta prima dell'attivazione e salvata dopo la rispegnerebbe. Dedotto dal bundle, non provato.
- **403 `Forbidden resource` su 15 location su 20** il 20/10/2026, in sola lettura, con la
  sessione condivisa (sotto). Su quelle il comando non puo' ne' leggere ne' scrivere.

## Prova del 20/10/2026 su test-location (orari UTC)

1. 09:19:20, cattura: la UI manda solo `PUT /locations/{loc}` con `{"allowDuplicateOpportunity":true}`,
   bloccato. Nessun'altra mutazione al Save.
2. 09:20:49, `--attiva --apply`: PUT 200, rilettura `true`. Location intera salvata prima e dopo
   in `artifacts/test-location/opportunita-prima.json` e `opportunita-dopo-1.json`: nessun valore
   modificato, i default del primo salvataggio aggiunti.
3. 09:21:47-09:22:39, quattro cicli `--spegni --apply` / `--attiva --apply`: l'ultimo
   `--attiva --apply` da' `prima:false, dopo:true, aggiunte:[]`, esito `attivo`; quello dopo
   da' `gia' attiva` senza scrivere.
4. 09:22:39, `--spegni --apply`, PUT 200. 09:22:57, rilettura `false`: test-location e' tornato al
   valore iniziale. Confronto con la lettura del passo 2: nessun valore modificato.

Ogni scrittura ha la sua coppia `write_attempt`/`write_result` in `artifacts/audit.log` del worktree.

## Stato degli account il 20/10/2026 (sola lettura)

| Valore | Clienti |
|---|---|
| `true` | aurora-academy, wave-academy, planet-systems, acme-dental |
| `false` | test-location (riportato al valore iniziale dopo la prova) |
| 403 | highcourt-events, rhythm-studio, cedar-tech, northwind-realty, pine-hill-studio, gradient-systems, maple-academy, bluebird-movers, clearview-studio, hydrangea-food-lab, slow-trails-travel, sunrise-energy, summit-print, northwind-tours, vortex-solutions |

Il 403 e' lo stesso anche per Bluebird-movers, che il 09/09 rispondeva 200 alla stessa sessione
(`knowledge/trappole/verdetti-sbagliati.md` §5). La causa probabile e' che l'utente di servizio
non e' piu' membro di quelle location: non e' verificato.

## Nel flusso

`implement --apply` attiva l'impostazione dopo la review e prima della consegna, solo per un
account nuovo (`clienteNuovo` in `src/setup/wallet.mjs`, lo stesso cancello del wallet). Su un
account gia' consegnato potrebbe cambiare cosa fanno i workflow pubblicati sui contatti veri,
per esempio un "crea opportunita'" che finora aggiornava il deal esistente: si attiva con il
comando, dopo aver guardato i workflow pubblicati. Non blocca mai: l'esito va in
`artifacts/<slug>/opportunita.run-<RUN>.json`, e un esito `fallito` diventa una riga «Da fare a
mano» della consegna (`rigaManualeOpportunita`).

## Non provato

- Il passo dentro `implement --apply` dal vivo: provata la stessa funzione via `bin/ghl.mjs opportunita`.
- Che un workflow pubblicato con "crea opportunita'" cambi comportamento quando l'impostazione si accende.
- Che `reseller.yext.locationEnabled: true` aggiunto dal primo salvataggio non attivi niente a pagamento.
