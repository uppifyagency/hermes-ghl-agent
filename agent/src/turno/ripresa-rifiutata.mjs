/** Un comando che non lavora questa run: esce con 2 e il messaggio dice perche'. */
export class RipresaRifiutata extends Error {
  constructor(message) { super(message); this.name = 'RipresaRifiutata'; }
}
