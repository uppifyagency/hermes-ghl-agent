# Golden Ask AI

Forme vere scritte da Ask AI e rilette dal server. Le copia chi aggiunge una voce al compilatore
(knowledge/compilatore-famiglie.md); il banco `tests/banco-voci.test.mjs` le confronta con cio'
che il compilatore produce. I file `era-*` li rigenera `node scripts/golden-askai-estrai.mjs`.
I file `par-*` li scrive la lane askai della fase 2 di parita' (test-location).

- `era-email.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `02-02-1-colloquio-qualifica-acquisizione`; validate 400 ASSET_CALENDAR_NOT_FOUND (sul workflow intero, non sulla sola voce).
- `era-sms.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `02-02-1-colloquio-qualifica-acquisizione`; validate 400 ASSET_CALENDAR_NOT_FOUND (sul workflow intero, non sulla sola voce).
- `era-find_opportunity.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `02-02-1-colloquio-qualifica-acquisizione`; validate 400 ASSET_CALENDAR_NOT_FOUND (sul workflow intero, non sulla sola voce).
- `era-transition.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `02-02-1-colloquio-qualifica-acquisizione`; validate 400 ASSET_CALENDAR_NOT_FOUND (sul workflow intero, non sulla sola voce).
- `era-internal_create_opportunity.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `02-02-1-colloquio-qualifica-acquisizione`; validate 400 ASSET_CALENDAR_NOT_FOUND (sul workflow intero, non sulla sola voce).
- `era-internal_update_opportunity.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `02-02-1-colloquio-qualifica-acquisizione`; validate 400 ASSET_CALENDAR_NOT_FOUND (sul workflow intero, non sulla sola voce).
- `era-event_start_date.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `02-02-1-colloquio-qualifica-acquisizione`; validate 400 ASSET_CALENDAR_NOT_FOUND (sul workflow intero, non sulla sola voce).
- `era-create_opportunity.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `01-01-nuovo-lead-acquisizione`; validate 400 ASSET_FORM_NOT_FOUND (sul workflow intero, non sulla sola voce).
- `era-internal_notification.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `01-01-nuovo-lead-acquisizione`; validate 400 ASSET_FORM_NOT_FOUND (sul workflow intero, non sulla sola voce).
- `era-if_else.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `03-02-1-colloquio-qualifica-sollecito-acquisizione`; validate 400 ASSET_PIPELINE_NOT_FOUND (sul workflow intero, non sulla sola voce).
- `era-if_else-in-ramo.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `04-03-2-colloquio-roi-acquisizione`; validate 400 ASSET_CALENDAR_NOT_FOUND (sul workflow intero, non sulla sola voce).
- `era-wait.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `03-02-1-colloquio-qualifica-sollecito-acquisizione`; validate 400 ASSET_PIPELINE_NOT_FOUND (sul workflow intero, non sulla sola voce).
- `era-wait-appointment.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `04-03-2-colloquio-roi-acquisizione`; validate 400 ASSET_CALENDAR_NOT_FOUND (sul workflow intero, non sulla sola voce).
- `era-trigger-appointment.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `02-02-1-colloquio-qualifica-acquisizione`; validate 400 ASSET_CALENDAR_NOT_FOUND (sul workflow intero, non sulla sola voce).
- `era-trigger-pipeline_stage_updated.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `03-02-1-colloquio-qualifica-sollecito-acquisizione`; validate 400 ASSET_PIPELINE_NOT_FOUND (sul workflow intero, non sulla sola voce).
- `era-trigger-form_submission.json`: Northwind Realty, Ask AI run AI1 del 2026-09-23, workflow `01-01-nuovo-lead-acquisizione`; validate 400 ASSET_FORM_NOT_FOUND (sul workflow intero, non sulla sola voce).
