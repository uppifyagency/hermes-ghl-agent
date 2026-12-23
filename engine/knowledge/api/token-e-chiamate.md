# Token di agenzia, token di location e dati delle chiamate

Trappole dell'API pubblica viste leggendo dati veri, solo in lettura.

## Token di agenzia e token di location

Prove del 02/09/2026, solo `GET`, su API pubblica v2. Dipendono anche dagli scope dati a quei due token.

- Il token di **agenzia** leggeva azienda, location, utenti e snapshot. Contatti, opportunita', campi, tag, pagamenti e fatture rispondevano 401 `The token is not authorized for this scope`.
- Il token di **location** leggeva i dati del CRM della sua location, e non l'azienda.
- Un 401 ha due cause diverse: `not authorized for this scope` e' uno scope non concesso, `Token's user type mismatch` e' un endpoint riservato all'altro tipo di token.
- Un 403 `The token does not have access to this location` e' la location sbagliata.

## Chiamate e opportunita': trappole viste sui dati veri

Viste il 10/12/2026 su un account reale.

1. Stato e durata di una chiamata sono in `meta.call.status` e `meta.call.duration`, non dove li mette la documentazione.
2. `completed` non vuol dire che ha risposto una persona: comprende segreterie e centralini automatici.
3. `GET /conversations/messages/export?channel=Call` ripete righe: togli i doppioni per `id`. Non filtra per operatore.
4. Le chiamate di LC Phone (`TYPE_CALL`) hanno operatore, durata e registrazione; quelle di un sistema esterno (`TYPE_CUSTOM_CALL`) possono non averli.
5. `GET /opportunities/search` con `page` restituiva sempre le stesse righe. Dal 13/11 e' anche deprecato (`../novita-ghl.md` §5).
6. La fase letta e' quella di oggi, non quella del giorno della chiamata, e la chiamata e' legata al contatto, non all'opportunita'.
