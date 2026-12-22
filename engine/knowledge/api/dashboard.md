# Dashboard Vendite e acquisizione

Il comando `implement --apply` prepara i campi UTM e la dashboard anche quando il documento strategico non li richiede. La simulazione mostra il piano e lascia invariata la location. Una nuova esecuzione controlla la dashboard omonima senza sovrascriverla. La pagina iniziale degli utenti resta invariata.

## Campi UTM

Il setup crea cinque campi di testo sul contatto e altri cinque sull'opportunità, con gli stessi nomi: UTM Source, UTM Medium, UTM Campaign, UTM Term e UTM Content. Riusa i campi compatibili che trova già nella location. In un testo, `[[CAMPO: UTM Source]]` indica quello del contatto. Quello dell'opportunità si cita per id.

La creazione dei campi lascia ai moduli e alle integrazioni il compito di popolarli. Prima del rilascio, verifica con un lead di prova sia i campi personalizzati sia l'attribuzione nativa di HighLevel.

## Metriche

- Il grafico dei contatti mostra il primo canale di arrivo nella location.
- Il grafico delle opportunità e la tabella UTM usano la prima attribuzione nativa di HighLevel. La tabella usa la colonna UTM Keyword per la parola chiave.
- I conteggi per fase mostrano la posizione attuale delle opportunità create nel periodo scelto. Un'opportunità passata dalla fase di preventivo alla firma compare nella fase di firma. Per contare gli invii storici serve un registro degli eventi.
- Il valore dei contratti firmati somma gli importi delle opportunità nella fase di firma. Quando manca una fase esplicita, il report distingue le opportunità vinte dalle firme.

Il motore cerca una pipeline commerciale univoca fra quelle dello spec o, se assenti, nell'inventario della location. In caso di ambiguità mostra una vista aggregata e lo segnala in consegna. Per le fasi riconosce le diciture italiane elencate in [dashboard.mjs](../../src/setup/dashboard.mjs). Le fasi mancanti restano nella checklist.

## Accesso e verifica

Il motore concede agli amministratori della location la lettura della nuova dashboard. Mantiene i permessi delle dashboard precedenti. Il file `dashboard.run-<RUN>.json` registra i widget attesi, quelli verificati e le anomalie. La consegna usa la ricevuta della stessa esecuzione e dello stesso spec.

Il client usa gli header `version: 2021-04-15` e `x-reporting-api-version: 3` per il servizio dashboard. Il secondo header evita il conflitto di versione osservato nell'ambiente di prova. Il motore legge il catalogo dei widget prima della creazione. Dopo il salvataggio e il commit della versione, rilegge dalla location widget, collegamenti, filtri, colonne e permessi. La verifica riguarda la configurazione. Il valore degli importi dipende dai dati che il cliente registra nel CRM.

## KPI di vendita

La dashboard non calcola rapporti fra due conteggi. Le percentuali sono campi numerici che
valgono 0 o 100, letti con la media (`avg`, anche raggruppata). Un campo vuoto non entra nella
media, quindi 0 si scrive. `src/setup/kpi.mjs` crea campi e workflow in draft, uno
omonimo si controlla e resta com'e'. Ricevuta: `kpi.run-<RUN>.json`.

| Campo | Modello | Chi lo scrive |
|---|---|---|
| KPI Fonte, KPI Mezzo, KPI Campagna | opportunità | `[KPI] Opportunità creata`: dopo cinque minuti copia gli UTM dell'opportunità se ce n'e' almeno uno, altrimenti quelli del contatto, "senza UTM" se mancano |
| KPI Vinta % | opportunità | `[KPI] Valori iniziali` dopo due minuti, poi 100 con `[KPI] Vinta` e 0 con `[KPI] Non più vinta` (open, lost) |
| KPI Non risposto % | opportunità | `[KPI] Valori iniziali` dopo due minuti, poi 100 all'ingresso in una fase di mancata risposta. Non torna a 0: misura chi non ha risposto almeno una volta |
| KPI Senza UTM % | opportunità | `[KPI] Opportunità creata`, 100 se manca la fonte, nella stessa scrittura |

- Ogni workflow scrive sulla scheda una volta sola: due azioni di fila possono annullarsi
  (`knowledge/trappole/api-scrittura.md`).
- I passaggi scrivono solo sul valore di partenza. Una scheda nata prima della pubblicazione non
  ha valore e resta fuori dalla media, altrimenti la prima vinta da sola darebbe il 100%.
- Pipeline e fasi si riconoscono dal nome (`src/setup/vendite.mjs`). Con piu' candidate non si
  scrive niente e la consegna lo dice. Senza fase di mancata risposta spariscono i suoi widget.
- I workflow restano in draft: finche' una persona non li pubblica i grafici sono vuoti, e
  contano solo i lead arrivati dopo.
- ⚠ Ogni scrittura dei KPI fa scattare `opportunity_changed`: due volte dopo la creazione, una a ogni
  passaggio. La consegna elenca i workflow del cliente su quel trigger, da controllare prima di pubblicare.
- Se `implement` muore fra il `POST` e il `PUT` del nome resta un workflow senza nome, che ferma
  inventario e Ask AI. Si cancella a mano dalla lista.
- Il periodo della dashboard filtra per data di creazione, anche vinte e valore vinto. «Nuovi lead»
  e «Lead senza UTM %» contano le opportunità.
- Gli UTM si leggono una volta sola: se arrivano sulla scheda dopo i cinque minuti il KPI resta com'era.
- Un widget senza filtri manda `null` e il report risponde 422 "Invalid filters format".
- Nel catalogo i campi personalizzati sono una voce sola, `custom_fields`, con gli operatori divisi
  per tipo. L'aggregazione e' `custom_fields.<id>`, il gruppo di un testo `custom_fields.<id>.raw`.
- `pipeline_stage_id` ammette `in` con piu' fasi. `dateRangeOverride: till_date` ignora il periodo.
- Si cancella con `DELETE /reporting/dashboards/{id}` e corpo `{locationId, version: __v}`.

Provato il 22/12 su test-location con i workflow pubblicati e poi riportati in draft: dieci schede finte
(nate aperte, vinte o senza risposta, spostate prima e dopo le attese, una nata prima dei KPI) con tutti
i valori attesi, report dell'interfaccia senza errori. Non provati:
UTM in arrivo da un form o da Meta, stato "abandoned", una location cliente.

Provato lo stesso giorno, con i workflow pubblicati e poi riportati in draft, il ripiego degli UTM:
quattro schede (UTM solo sul contatto, solo sull'opportunità scritti 5 secondi dopo la nascita, su
entrambi con valori diversi, su nessuno), fonte, mezzo, campagna e «senza UTM» come attesi.
