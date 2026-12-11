# Salvataggio automatico dei workflow (impostazione della location)

Da non confondere con `PUT /workflow/{loc}/{id}/auto-save`, che e' il secondo passo del
salvataggio di **un** workflow (`knowledge/endpoint/salvataggio.md`). Questa e' un'impostazione
della location: decide se il builder salva da solo i draft.

## Perche' conta

La lane Ask AI salva il candidato generato solo se l'impostazione e' attiva: nel bundle
`use-ai-session-*.js` il saveMode e' autosave solo con `autoSaveSettings.isActive === true`.
Spenta, il candidato resta "Non salvato" sul canvas. Su Accademia (`LOC00000000000000005`,
`isActive:false`) quattro voci della riserva AI1R sono finite a 0 passi il 19/10/2026, perche'
anche il ripiego `saveCandidateUi` cercava solo il pulsante inglese `Save`. Dal 19/10 accetta
anche `Salva` e `Builder avanzato` (stringhe del bundle `it-*.js`: `"save":"Salva"`,
`"advancedBuilder":"Builder avanzato"`).

## Dove sta nella UI

Automazioni > tab **Global Workflow Settings** (`#tb_workflow-settings-top`) > riquadro
**Auto save**, un interruttore. Il clic salva subito, senza conferma. Agli admin di una location
che non ha mai scelto, il builder mostra anche un modale ("Abilita subito il salvataggio
automatico" / "Continua con il salvataggio manuale") che chiama la stessa rotta.

## Endpoint

| Cosa | Richiesta | Provato |
|---|---|---|
| leggere | `GET backend.leadconnectorhq.com/workflow/{loc}/auto-save/settings` | si', 200 con la sessione admin |
| scrivere | `PUT backend.leadconnectorhq.com/workflow/{loc}/auto-save/settings` con `{"isActive":true}` o `{"isActive":false}` | si', 19/10/2026 su test-location: dalla UI e via `ghl()`, ogni stato riletto con GET |

Risposta del PUT (stessa forma del GET), catturata dalla UI il 19/10/2026 alle 10:42:

```json
{"_id":"6a689ebc1de79f22e0b061dd","locationId":"TESTLOC0000000000001","__v":0,
 "createdAt":"2026-07-28T12:21:16.895Z","isActive":false,
 "updatedAt":"2026-10-19T10:42:22.294Z","updatedBy":"LOC00000000000000003"}
```

Il bundle `AutoSaveSettingsService-*.js` conferma rotta e corpo:
`t.put(`/${locationId}/auto-save/settings`, {isActive:n})`.

## Comandi

    DISPLAY=:99 node bin/ghl.mjs autosave-cattura --client test-location   # due clic dalla UI, rete registrata
    node bin/ghl.mjs autosave --client <slug>                          # legge
    node bin/ghl.mjs autosave --client <slug> --accendi --apply        # accende se spento, rilegge

`autosave-cattura` lascia passare solo la scrittura su questa rotta e blocca ogni altra
mutazione. Rete, HTML del riquadro e screenshot in `artifacts/test-location/autosave-settings/`
(fuori da git, come tutto `artifacts/`).

## Nel flusso

`implement --apply` accende l'impostazione dopo la scrittura dei workflow e prima della riserva
Ask AI, su ogni location, nuova o no (`src/setup/autosave.mjs`). Gia' attiva vuol dire nessuna
scrittura. Non blocca mai: l'esito va in `artifacts/<slug>/autosave.run-<RUN>.json`, e un esito
`fallito` diventa una riga «Da fare a mano» della consegna. `classificaScrittura` in
`src/ghl/guard.mjs` tratta il PUT su questa rotta come scrittura della location, non di un
workflow: passa da allowlist, conferma d'identita' e audit, senza il permesso di `muta()`.

## Prova del 19/10/2026 su test-location

1. UI: clic 1, `PUT {"isActive":false}` 200, GET `isActive:false`; clic 2, `PUT {"isActive":true}` 200, GET `isActive:true`.
2. `autosave --spegni --apply` (solo test-location), GET `false`; `autosave --accendi --apply`,
   `prima:false, dopo:true`, una coppia `write_attempt`/`write_result` per scrittura in `artifacts/audit.log`.
3. Seconda `--accendi --apply`: `gia' attivo`, nessuna riga nuova in audit.

## Non provato

- Che con l'impostazione accesa la riserva Ask AI di Accademia salvi davvero i candidati: la
  prova del 19/10 non ha lanciato generazioni.
- Che accenderla cambi qualcosa per la lane API (`run.mjs`): test-location l'ha sempre avuta accesa.
- Il passo dentro `implement --apply` dal vivo: provata la stessa funzione via `bin/ghl.mjs autosave`.
