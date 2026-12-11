# Lo spec di setup, senza leggere il codice

Serve a `node bin/ghl.mjs setup --client <slug> --spec specs/<slug>-setup.run-AI1.json`.
La forma viene da `src/setup/setup.mjs`; l'esempio sotto e' la fixture
`tests/fixtures/spec-setup/esempio.json`, provata da `tests/spec-setup.test.mjs`.

## I nomi: la trappola che costa di piu'

- **L'esempio NON si copia.** Tutti i nomi sono fittizi: si copia la forma.
- Un oggetto che la location ha gia' si scrive come in
  `artifacts/<slug>/discovery/inventory.json`, alla lettera, suffisso fra parentesi
  compreso. Il documento serve a riconoscerlo, mai a nominarlo: il 22/09 «X» contro
  «X (due calendari)» ha creato una fase doppia.
- Solo cio' che manca prende il nome dal documento.
- Se lo spec chiede una pipeline quasi omonima di una esistente, `setup --apply` si
  ferma: correggi lo spec, non la location.

## Campi

- In testa: `client` (il nome del cliente come in `specClients` dell'allowlist), `run`
  (`AI1`), `source_doc`; con `--apply` anche `source_sha256`, il `sha256sum` del documento.
- `workflows`: almeno uno, ognuno con `name` e almeno un passo. `setup` non li scrive:
  basta un `wait` segnaposto per workflow, coi nomi del documento.
- `setup.pipelines`: `name` e `stages`, lista di nomi nell'ordine della pipeline.
- `setup.tags` e `setup.lost_reasons`: liste di stringhe. Un tag entra nello spec, in
  `setup.tags` o letto da un trigger o da una condizione, solo se la fonte lo nomina o se
  un passo dello stesso spec lo scrive. Un tag dell'inventario che la fonte non nomina
  non si riusa per inventare un trigger.
- `setup.custom_fields`: `name`, `dataType` (`TEXT`, `LARGE_TEXT`, `NUMERICAL`, `DATE`,
  `CHECKBOX`, `SINGLE_OPTIONS`, `MULTIPLE_OPTIONS`, `PHONE`, `MONETORY`), `model`
  (`contact` di default, oppure `opportunity`). `SINGLE_OPTIONS`, `MULTIPLE_OPTIONS` e
  `CHECKBOX` vogliono `options` non vuoto, altrimenti il server rifiuta.
- `setup.calendars`: `name`; `duration_minutes` intero fra 5 e 480; `type` `round_robin`
  (il default: con `event` il server scarta gli utenti); `users`, nomi e cognomi come in
  inventario (o chiavi di `setup.user_map`); `hours` con `days` (1 = lunedi'), `from`, `to`.
  `auto_confirm` (booleano, default `true`): il calendario conferma da solo le prenotazioni, che
  nascono `confirmed` (prova dal widget su test-location, 09/12/2026). Con il default, un trigger
  `appointment` con `status: "new"` su quel calendario e' un errore: o `"status": "confirmed"`, o
  `"auto_confirm": false` se la fonte vuole che la conferma la dia una persona.
  `slug` e' opzionale. Accetta 1-64 caratteri ASCII minuscoli, numeri e trattini interni singoli.
  Il payload invia lo stesso valore in `slug` e `widgetSlug`. `widgetSlug` e' anche un alias
  dello spec, ma due valori discordanti bloccano il preflight. `customUrl` non e' supportato
  e viene rifiutato, non ignorato. Senza un valore esplicito, il setup genera uno slug dal
  nome normalizzato e da 12 cifre SHA-256 di location e nome. Lo slug resta stabile fra run.
  Le collisioni fra nuovi calendari o con entrambi i campi di un calendario live bloccano
  prima delle scritture. Non vengono scelti suffissi alternativi dopo un errore API.
  Lo stesso controllo vale per lo slug che il riempimento manda a un calendario riusato
  senza assegnatari; il `widgetSlug` del calendario stesso non conta come collisione.
  La rilettura deve restituire entrambi i campi identici al payload.
  Un calendario riusato senza `widgetSlug` valido compare in `manual`: il setup non
  corregge `slug` e `widgetSlug` gia' salvati.
  Un calendario riusato **senza assegnatari** riceve gli `users` dello spec quando ora sono
  tutti utenti della location (PUT con `slug`, riletto). Una squadra non vuota non si tocca.
  Gli utenti mancanti si creano a comando con `node bin/ghl.mjs utenti --client <slug> --crea`.
  Un valore esplicito diverso da quello riusato compare nella stessa diagnostica.
  Il booking link per slug usa `/widget/bookings/{widgetSlug}`, non `/widget/bookings/{slug}`
  se i valori sono diversi. Vedi `docs/calendar-slug.md` per prova e comando live.
- `setup.forms`: `name`, e `fields` con `tag` fra `first_name`, `last_name`, `phone`,
  `email`, `terms_and_conditions`, piu' `label` e `required`. Senza `fields` il form nasce
  vuoto. Il bottone di invio lo mette `setup`.
- Nessun nome duplicato nella stessa lista.

## Esempio

```json
{
  "client": "Cliente Esempio",
  "run": "AI1",
  "source_doc": "client-docs/cliente-esempio/documento-operativo.md",
  "setup": {
    "pipelines": [
      { "name": "Pipeline Esempio", "stages": ["Nuovo lead", "Appuntamento fissato", "Contratto firmato"] }
    ],
    "tags": ["esempio-lead-caldo"],
    "custom_fields": [
      { "name": "Note esempio", "dataType": "TEXT", "model": "contact" },
      { "name": "Origine esempio", "dataType": "SINGLE_OPTIONS", "model": "contact", "options": ["sito", "passaparola"] }
    ],
    "lost_reasons": ["Esempio: non interessato"],
    "calendars": [
      { "name": "Calendario Esempio", "duration_minutes": 30, "type": "round_robin", "users": ["Utente Esempio"],
        "buffer_minutes": 0, "booking_window_days": 30,
        "hours": { "days": [1, 2, 3, 4, 5], "from": "09:00", "to": "18:00" } }
    ],
    "forms": [
      { "name": "Form Esempio", "fields": [
        { "tag": "first_name", "label": "Nome", "required": true },
        { "tag": "email", "label": "Email", "required": true },
        { "tag": "phone", "label": "Telefono" } ] }
    ]
  },
  "workflows": [
    { "name": "01. Nuovo lead (Pipeline Esempio)", "steps": [{ "type": "wait", "name": "segnaposto", "value": 1, "unit": "days" }] }
  ]
}
```

## Cosa resta sul CRM dopo un reset, e come si toglie

`node bin/ghl.mjs reset-owned --client <slug> --run <RUN>` (dry-run) e poi `--apply` (vedi
il commento in testa a `scripts/reset-owned.mjs`) leggono `setup.run-<RUN>.json` e
`applied.run-<RUN>.json` per sapere cosa QUESTA run ha creato, e lo cancellano solo se non
porta dati reali: pipeline e fasi vuote di opportunita', form senza submission, calendari
senza appuntamenti, campi e tag senza un contatto che li usa. Un asset con dati si ferma
("BLOCCATO"), non si cancella mai in silenzio.

- **Pipeline create ex novo** (`setup.pipelines`): si cancellano intere con una `DELETE`,
  solo se NESSUNA fase ha opportunita' (si controlla la pipeline, non fase per fase).
- **Fasi aggiunte a una pipeline che esisteva gia'** (`setup.stages`): si tolgono con un
  `PUT` che rimanda le altre fasi col loro id, solo se la fase e' vuota. La pipeline
  resta.
- **Tag** (`setup.tags`): si cancellano solo se nessun contatto li porta ancora. Il
  controllo scorre i contatti una volta sola insieme ai campi custom (`setup.fields`),
  perche' nessun endpoint conta i portatori di un tag o i valori di un campo.
- Calendari, form, campi, custom value: come da sempre, zero appuntamenti/submission/
  valori/nome invariato. Un calendario che la run ha solo riempito (`assegnatariAggiunti`
  nel registro) non e' suo: `reset-owned` lo lascia e lo elenca come `BLOCCATO`.

**Una run che ha fatto solo `setup` (mai arrivata ad `apply`, o fermata prima)** non ha
`applied.run-<RUN>.json`: dal 23/09/2026 questo non e' piu' un errore. `reset-owned` la
riconosce lo stesso da `setup.run-<RUN>.json`, e riporta zero workflow da togliere (non ce
n'e' nessuno). Fermano il reset solo l'assenza di ENTRAMBI i file — quella run non ha
lasciato niente da riconoscere — o un `applied`/`setup` di un cliente o location diversi.
