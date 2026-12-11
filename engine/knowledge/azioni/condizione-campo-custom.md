# Condizione su un campo custom (rami del router)

Catturata dalla UI su test-location il 02/12/2026 (`node bin/ghl.mjs ui --client test-location`, workflow di scarto
`fcd08b44-71fb-46d6-8507-bc1ac95339dd`, poi `node bin/ghl.mjs workflow-leggi --client test-location --condizioni`).
Nel menu della condizione la UI offre sia «Contact details > Custom Fields» sia
«Opportunities > Custom Fields», e salva l'**id nudo** del campo:

| campo | conditionType | conditionSubType | operatore |
|---|---|---|---|
| contatto «Prodotto per riacquisto» | `contact_detail` | `FkpmPMcyXw6axtKN97Nt` | `has_value` («Is not empty») |
| opportunità «Prodotto richiesto» | `opportunities` | `FkppWEAtU3YsK7jUMjk6` | `has_no_value` («Is empty») |

Un campo **a scelta singola** offre «Is», «Is not», «Is not empty», «Is empty», e la UI
salva il valore come stringa (stessa cattura, workflow `86565e4c-…`):

| campo | conditionType | conditionSubType | operatore | valore |
|---|---|---|---|---|
| opportunità «Mezzo» (SINGLE_OPTIONS) | `opportunities` | `FkvHvRcQKrVPCXAdB969` | `==` («Is») | `"Partner"` |
| contatto «PF Scopo» (SINGLE_OPTIONS) | `contact_detail` | `Fk32EVZmCGRXKPwy9BTw` | `!=` («Is not») | `"investire"` |

Il compilatore scriveva `selected`/`not_selected` come `index-of-true`/`index-of-false` con
una lista anche sui campi a scelta singola: ora scrive `==`/`!=` con la stringa, e un
`selected` con piu' valori su un campo a scelta singola e' un errore (una condizione per
valore). Sui campi a scelta multipla (CHECKBOX, MULTIPLE_OPTIONS) resta `index-of-*`, non
catturato dalla UI.

Ask AI scrive la stessa forma (id nudo, anche con `==` e `index-of-true`, in redline-moto,
oak-street-bakery e demo-location).

Fino al 02/12/2026 il compilatore scriveva `custom_fields.<id>`: il server lo salva e lo
rilegge, ma la UI non lo riconosce e mostra l'id grezzo al posto del nome del campo, anche
dopo che il resto del canvas (la fase del trigger) ha caricato i nomi. Una condizione scritta
cosi' non e' quella che la UI costruisce.

## Dentro un'attesa (`wait_condition`)

Catturata dalla UI su test-location il 02/12/2026: workflow di scarto
`1861798c-e84b-4ace-a5ea-944ecbb68c23`, condizioni aggiunte nell'editor dell'attesa, poi
`workflow-leggi`. La singola condizione e' quella del router con `isWait: true`:

| campo | conditionType | conditionSubType | operatore | valore |
|---|---|---|---|---|
| contatto «Prodotto per riacquisto» | `contact_detail` | `FkpmPMcyXw6axtKN97Nt` | `has_value` | — |
| contatto «PF Scopo» (SINGLE_OPTIONS) | `contact_detail` | `Fk32EVZmCGRXKPwy9BTw` | `!=` («Is not») | `"investire"` |

Cambia il contenitore. La UI salva `condition.branches[0].segments[].conditions[]`, con
`if: true`, `conditionName`, `version: 1` e `noneBranchName`. Il compilatore scriveva
`condition.segments` al primo livello, la forma di Ask AI (golden `par-wait.condition`).
Il server la salva e la rilegge, ma la UI segna **ogni** attesa cosi', anche quella su
un tag, con «At least one condition branch is required» nel pannello errori. Dal
02/12/2026 `src/compile/azioni/tempo.mjs` scrive il contenitore della UI e la condizione
di `compilaCondizione` (la stessa del router). Riscritte cosi', l'attesa sul campo e
quella sul tag hanno 0 errori e il campo mostra il nome (workflow `ba301b92-…` e
`8c8f9e78-…`).

Il menu dei campi dell'attesa offre **solo «Contact details»**, anche con un trigger di
opportunità. Un'attesa su `opportunities/<id>` si salva, non da' errore, ma l'editor mostra
l'id grezzo: la UI non la costruisce, e che il server la valuti non e' provato. Decisione
dell operatore del 02/12/2026: il compilatore continua a scriverla (id nudo, contenitore della
UI) e mette in checklist manuale una riga «NON VERIFICATO» per ogni attesa cosi'.

Il filtro di un aggiornamento opportunità (`filterField: custom_fields.<id>`) e' un'altra
cosa e resta com'e': e' la forma che Ask AI scrive per quel passo.
