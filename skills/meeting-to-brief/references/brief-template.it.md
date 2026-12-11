# Modello di documento strategico (italiano)

Copia il blocco qui sotto. Le parole fra `<parentesi angolari>` sono spazi da riempire con
quello che il cliente ha detto nella riunione, oppure togli la riga e aggiungi una voce in
Da confermare. Un documento che contiene ancora `<...>` non passa il controllo. I titoli sono
esatti: il controllo e chi scrive lo spec li cercano parola per parola.

Ordine delle sezioni: intestazione, Introduzione, Materiali per l'account (facoltativa), un H1
per pipeline, un H1 per automazione standalone, Varie (facoltativa), Da confermare (sempre
ultima).

```markdown
<Nome del cliente>

Documento strategico

Ultima revisione: <data della riunione, AAAA-MM-GG>

Consulente strategico: <nome, oppure "vedi [Q1]">

Fonte: <tipo e data della riunione, per esempio "Call Google Meet sui requisiti, 2026-12-01">

# Introduzione

<Da due a quattro frasi: cosa fa il cliente e cosa deve gestire il CRM, con le sue parole.>
[@<mm:ss>]

## Materiali per l'account

- <Materiale che il cliente fornisce o che l'agenzia predispone, solo se detto> [@<mm:ss>]

# <Nome della pipeline, come l'ha detto il cliente>

<Una frase su cosa traccia la pipeline.> [@<mm:ss>]

## Scopo

<Perché il cliente vuole questo processo, come l'ha detto.> [@<mm:ss>]

## Referente del processo

<Nome (ruolo)> [@<mm:ss>]

## Passaggi chiave

### 1. <Nome della fase>

<Una frase: chi sta in questa fase e come ci arriva.> [@<mm:ss>]

Azioni:

- <Un fatto per punto: ingresso, messaggio, attesa, task, spostamento, chiusura.> [@<mm:ss>]
- <Un punto a cui manca un fatto porta il codice della domanda.> [Q2] [@<mm:ss>]

Note tecniche:

- <Solo fatti tecnici detti in riunione: modulo, integrazione, campi da salvare.> [@<mm:ss>]

### 2. <Nome della fase>

Azioni:

- <...> [@<mm:ss>]

# <Automazione standalone: Recensione / Recupero Lead / Stagionali / Compleanno / ...>

## Scopo

<...> [@<mm:ss>]

## Referente del processo

<Nome (ruolo)> [@<mm:ss>]

## Passaggi chiave

### 1. <Nome del passaggio>

Azioni:

- <...> [@<mm:ss>]

# Varie

## Calendari

- <Nome del calendario>: <durata, chi lo segue, promemoria, solo se detto> [@<mm:ss>]

## Anagrafica opportunità

- <Nome del campo> (<tipo e opzioni, solo se detti>) [@<mm:ss>]

## Anagrafica contatto

- <Nome del campo> (<tipo>) [@<mm:ss>]

## Tag

- <Testo esatto del tag, solo se detto> [@<mm:ss>]

# Da confermare

- [Q1] <Domanda da fare al cliente, a cui si risponde in una riga.> Serve per: <sezione / fase>.
- [Q2] <...> Serve per: <...>.
```

## Regole che il modello contiene

- **Riferimenti alla fonte.** Ogni punto di Azioni finisce con `[@mm:ss]`, `[@hh:mm:ss]` o
  `[@Ln]`. Anche le frasi in prosa che affermano un fatto ne portano uno.
- **Codici delle domande.** Ogni `[Qn]` nel testo deve esistere in Da confermare. Numerali
  nell'ordine in cui compaiono la prima volta. Il prefisso resta `Q` anche in italiano: è un
  codice, il controllo lo legge uguale nelle due lingue.
- **Da confermare vuoto.** Scrivi `Nessuna.` sotto il titolo, nient'altro.
- **Nessun fatto inventato.** Vedi `SKILL.md`, "Required facts" e "Never invent".
