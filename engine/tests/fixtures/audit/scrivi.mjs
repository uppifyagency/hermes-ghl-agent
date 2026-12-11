// Uno scrittore di audit: aspetta il via comune e scrive N righe nella radice data.
import { audit } from '../../../src/ghl/guard.mjs';

const [root, chi, quante, via] = process.argv.slice(2);
while (Date.now() < Number(via)) { /* via comune, senza timer per non perdere il millisecondo */ }
const imbottitura = 'x'.repeat(300);
for (let i = 0; i < Number(quante); i += 1) audit(root, { event: 'prova', chi, i, imbottitura });
