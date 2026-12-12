#!/usr/bin/env node
// La barriera del cron per chi cambia codice o dati sotto il turno (merge dell'apprendista):
// la prende, aspetta che nessun worker e nessun cliente sia al lavoro, o la lascia e fallisce.
//
//   node scripts/turno-lock.mjs prendi --owner <id> --fase manutenzione-<nome> [--attesa <s>]
//   node scripts/turno-lock.mjs rilascia --owner <id>
//
// Exit 0 presa (o rilasciata), 20 occupato allo scadere dell'attesa, 1 errore.
import { config } from '../src/config.mjs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { BARRIERA, cronLock, prendiBarriera } from '../src/turno/locks.mjs';

const ROOT = config().workspace;
const { positionals: [comando], values } = parseArgs({ allowPositionals: true,
  options: { owner: { type: 'string' }, fase: { type: 'string' }, attesa: { type: 'string', default: '600' } } });
if (!/^[A-Za-z0-9._-]{1,160}$/.test(values.owner ?? '')) { console.error('serve --owner <id>'); process.exit(1); }
if (comando === 'prendi') {
  const attesa = Number(values.attesa);
  if (!Number.isInteger(attesa) || attesa < 0 || attesa > 3600) { console.error('--attesa in secondi, fra 0 e 3600'); process.exit(1); }
  const r = prendiBarriera(ROOT, values.owner, values.fase ?? '', { attesaMs: attesa * 1000 });
  console.log(r.esito);
  process.exit(r.preso ? 0 : r.code === 20 ? 20 : 1);
}
if (comando === 'rilascia') {
  const r = cronLock(ROOT, BARRIERA, values.owner, ['release']);
  console.log(r.out);
  process.exit(r.code === 0 ? 0 : 1);
}
console.error('uso: node scripts/turno-lock.mjs {prendi --owner <id> --fase manutenzione-<nome> [--attesa <s>]|rilascia --owner <id>}');
process.exit(1);
