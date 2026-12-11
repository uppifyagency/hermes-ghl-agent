# Dashboard personalizzate della location

Richiesta dell operatore (06/11/2026): creare a comando le custom dashboard per i clienti.

Catturato il 06/11/2026 su test-location (`TESTLOC0000000000001`) con
`DISPLAY=:99 node bin/ghl.mjs dashboard-cattura --client test-location --clic "New" --clic "Select" --scrivi "(eg) Opportunity overview|_probe dashboard" --clic "Confirm"`,
che blocca ogni mutazione e la registra con il corpo. Lettura: `node bin/ghl.mjs dashboard --client <slug>`;
creazione: `node bin/ghl.mjs dashboard --client <slug> --crea "Titolo" --apply` (senza `--apply` e' un dry-run,
con un titolo gia' presente non scrive).

## Dove sta nella UI

Dashboard > New > Create a blank dashboard > Select, poi nome e Confirm
(`/v2/location/{loc}/dashboard/create`). Le altre due sorgenti sono «From template library» e
«Clone existing dashboard», non ancora catturate.

## Endpoint

| Cosa | Richiesta | Provato |
|---|---|---|
| elencare | `GET backend.leadconnectorhq.com/reporting/dashboards?locationId={loc}` | si', 200 su test-location, birch-consulting e redline-moto il 06/11 |
| creare | `POST backend.leadconnectorhq.com/reporting/dashboards` con `{"locationId","title","isPrivate":true,"permissionAccess":[{"role":"account_admin","permission":"no-access"},{"role":"account_user","permission":"no-access"}]}` | si', 06/11 su test-location via `ghl()`: risposta con `_id`, rilettura per titolo la trova. Corpo identico a quello della UI |
| una dashboard | `GET .../reporting/dashboards/{id}?locationId={loc}`, `.../permissions`, `.../sticky-notes`, `.../user/quick-filters` | visti nella cattura, 200 |
| catalogo dei widget | `GET .../reporting/dashboards/widgets-definitions?locationId={loc}` | visto nella cattura, 200 |

## Autorizzazione

Il servizio `reporting` controlla l'appartenenza del service user alla location, non il claim
`locations` del token: la lettura risponde 200 anche su location assenti dal claim. Il wallet
invece guarda il claim (`knowledge/api/wallet-ricarica.md`).

## Non provato

- Aggiungere widget a una dashboard: la dashboard creata e' vuota.
- La creazione su una location cliente: la lettura passa, la scrittura non e' stata fatta.
- Cancellare una dashboard. La prova `_probe dashboard bot` (`6aedc2e1aed6598a96c4ddc6`) resta su test-location.
