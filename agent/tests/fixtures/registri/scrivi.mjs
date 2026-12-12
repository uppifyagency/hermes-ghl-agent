// Uno scrittore di registro: aspetta il via comune e scrive N voci sue.
import { scriviVoce } from '../../../src/turno/registri.mjs';

const [cartella, vecchio, chi, quante, via] = process.argv.slice(2);
while (Date.now() < Number(via)) { /* via comune */ }
for (let i = 0; i < Number(quante); i += 1) scriviVoce(cartella, `${chi}-${i}`, { cartella: `${chi}-${i}`, at: new Date().toISOString(), vecchio });
