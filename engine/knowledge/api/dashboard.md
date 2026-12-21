# Dashboard Vendite e acquisizione

Il comando `implement --apply` prepara i campi UTM e la dashboard anche quando il documento strategico non li richiede. La simulazione mostra il piano e lascia invariata la location. Una nuova esecuzione controlla la dashboard omonima senza sovrascriverla. La pagina iniziale degli utenti resta invariata.

## Campi del contatto

Il setup crea cinque campi di testo sul contatto, UTM Source, UTM Medium, UTM Campaign, UTM Term e UTM Content. Riusa i campi compatibili che trova già nella location. Un campo dell'opportunità con lo stesso nome rimane separato.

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
