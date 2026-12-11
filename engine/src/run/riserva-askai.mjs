import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadWorkflowLayout, layoutEntry } from './workflow-layout.mjs';
import { recordedAccessDecision } from './access-block.mjs';
import { causaFermo, causaVoce } from './askai-fermo.mjs';

const leggi = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null);

/** Access attempts alone do not prove a generation; the runner classifies submission evidence. */
function riservaTentata(esito) {
  return Boolean(esito) && esito.attempted !== false
    && (esito.attempted === true || Boolean(esito.id) || Number(esito.tentativi || 0) > 0);
}

/**
 * Il draft di una voce non chiusa esiste sul CRM: Ask AI l'ha salvato con passi e la lane non
 * l'ha cancellato (`guscioCancellato`, scripts/askai-run.mjs). Solo allora la consegna lo linka
 * e Slack lo conta fra le scritte.
 */
export const draftSulCrm = (esito) => Boolean(esito?.id && Number(esito.steps) > 0 && !esito.guscioCancellato && esito.status === 'draft');

/**
 * Una configurazione da scegliere in review (destinatario, campo da UI) va in checklist come per
 * i compilati, e la voce resta chiusa. Ogni altra disposizione e' logica della fonte che Ask AI
 * non ha costruito: la voce non e' chiusa e segue il percorso di una voce fallita.
 */
export const daConfigurare = (pendenza) => pendenza?.disposizione === 'setup_required';

const descriviPendenza = (p) => `${p.motivo}${p.testo ? ` Fonte: «${p.testo}»` : ''}`;

const motivoNonCostruite = (nonCostruite, daScegliere) => `Ask AI ha salvato il workflow ma non ha costruito ${nonCostruite.length} requisiti della fonte: `
  + nonCostruite.map((p) => `(${p.disposizione}) ${descriviPendenza(p)}`).join('; ')
  + (daScegliere.length ? `; in piu' ${daScegliere.length} configurazioni da scegliere in review (Da fare a mano)` : '');

const motivoRiserva = (value) => /^non tentato\s*:/i.test(String(value || ''))
  ? String(value)
  : String(value || 'riserva Ask AI non eseguita');

/**
 * La riserva non entra nel piano del compilatore. Questi esiti la portano nella
 * stessa struttura della delivery, senza trasformare una voce non inviata in un
 * lavoro manuale.
 */
export function esitiRiserva(reserve, referto) {
  const workflows = Array.isArray(referto?.workflows) ? referto.workflows : [];
  const fermo = fermoDelReferto(referto);
  const perNome = new Map(workflows.map((w) => [w.nomeRichiesto, w.causa ? { ...w, causa: causaVoce(w.causa, fermo) } : w]));
  const fallback = reserve?.reason || 'riserva Ask AI non eseguita';
  return (reserve?.items || []).map((item) => {
    const esito = perNome.get(item.name) || null;
    const tentata = riservaTentata(esito);
    const salvata = tentata && Boolean(esito?.ok && esito.id && Number(esito.steps || 0) > 0);
    const residue = salvata && Array.isArray(esito?.pendenze) ? esito.pendenze : [];
    const nonCostruite = residue.filter((p) => !daConfigurare(p));
    const daScegliere = residue.filter(daConfigurare);
    const chiusa = salvata && !nonCostruite.length;
    const motivo = nonCostruite.length ? motivoNonCostruite(nonCostruite, daScegliere) : motivoRiserva(esito?.errore || esito?.causa || (tentata
      ? 'Ask AI ha tentato la voce ma non ha chiuso un workflow riletto con passi.'
      : fallback));
    return {
      name: item.name,
      source_section: item.source_section,
      reason: item.reason,
      prompt: item,
      esito,
      tentata,
      chiusa,
      // Configurazioni da scegliere in review, verbatim dalla finalizzazione di Ask AI: restano
      // alla persona anche quando la voce non e' chiusa per logica non costruita.
      pendenze: daScegliere,
      nonTentata: !tentata,
      motivo,
    };
  });
}

/** Lo stop dell'ultima esecuzione della lane, nella forma nuova di `causaFermo`. */
export const fermoDelReferto = (referto) => causaFermo(referto?.ultimaEsecuzione?.fermato ?? referto?.fermato ?? null);

/**
 * La riserva Ask AI della run con l'esito di ogni voce, il referto della lane e il suo stop
 * normalizzato (`fermo`). Lancia se riserva o referto sono di un'altra consegna.
 */
export function leggiRiserva({ artifactsDir, client, locationId, run, specSha256, spec }) {
  const reserve = leggi(join(artifactsDir, `askai-reserve.run-${run}.json`));
  if (!reserve) {
    // Un arresto dopo apply ma prima di prepareReserve non cancella i requisiti della fonte.
    // Questa e' solo una vista dei pendenti: nessuna ricevuta o generazione viene creata.
    if (!spec?.askai_reserve?.length) return { reserve: null, esiti: [] };
    const layout = loadWorkflowLayout({ ...spec, run }, { artifactsDir });
    const items = spec.askai_reserve.map(item => ({ ...item, name: layoutEntry(layout, item.name, 'reserve').finalName }));
    const access = recordedAccessDecision(artifactsDir, { client, locationId, surface: 'ui' });
    const reason = access.state === 'blocked' ? 'non tentato: riserva Ask AI non preparata; vincolo di accesso UI/Ask AI registrato in recovery-access.json, nessuna generazione provata'
      : 'non tentato: riserva Ask AI non preparata dopo apply; nessuna generazione provata';
    return { reserve: null, referto: null, fermo: 'nessuno', esiti: esitiRiserva({ items, reason }, null) };
  }
  if (reserve.specSha256 !== specSha256 || reserve.client !== client || reserve.locationId !== locationId || reserve.run !== run) throw new Error('riserva non legata alla consegna attuale');
  const candidate = leggi(join(artifactsDir, `applied.run-${reserve.reserveRun}.json`));
  const referto = candidate?.client === client && candidate?.run === reserve.reserveRun && candidate?.generatore === 'ask-ai' ? candidate : null;
  const access = recordedAccessDecision(artifactsDir, { client, locationId, surface: 'ui' });
  const view = reserve.status !== 'deferred-access' ? reserve
    : access.state === 'clear'
        ? { ...reserve, reason: 'non tentato: rinvio storico; nessun diniego UI provato dal record attuale. Riserva ancora pendente, nessuna generazione provata.' }
        : reserve;
  return { reserve, referto, fermo: fermoDelReferto(referto), esiti: esitiRiserva(view, referto) };
}

export function conteggioWorkflowConsegna(spec, esiti = []) {
  return (spec?.workflows?.length ?? 0) + esiti.filter((esito) => esito.chiusa).length;
}
