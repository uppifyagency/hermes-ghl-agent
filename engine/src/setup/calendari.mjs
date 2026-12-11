import { createHash } from 'node:crypto';

export const slugValido = value => typeof value === 'string'
  && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 64;

export function slugCalendario(calendar, location) {
  if (calendar.customUrl !== undefined) throw new Error('customUrl non supportato: usare slug, non un URL completo');
  if (calendar.slug !== undefined && calendar.widgetSlug !== undefined && calendar.slug !== calendar.widgetSlug) {
    throw new Error(`calendario "${calendar.name}": slug e widgetSlug discordanti`);
  }
  const explicit = calendar.slug ?? calendar.widgetSlug;
  if (calendar.slug !== undefined || calendar.widgetSlug !== undefined) {
    if (!slugValido(explicit)) throw new Error(`calendario "${calendar.name}": slug non valido, usare 1-64 caratteri a-z, 0-9 e trattini interni`);
    return explicit;
  }
  const normalized = String(calendar.name ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const suffix = createHash('sha256').update(`${location}\n${normalized}`).digest('hex').slice(0, 12);
  return `${(normalized || 'calendario').slice(0, 45).replace(/-$/, '')}-${suffix}`;
}

// Su un calendario senza teamMembers GHL non salva `slug` e tiene solo `widgetSlug`
// (test-location 19/10, run CS20261019NU contro CS20261019U): il link pubblico risolve
// `widgetSlug`, quindi lo slug assente li' non e' una differenza.
export function differenzeSlug(body, calendar) {
  const slugNonSalvato = !calendar?.teamMembers?.length && calendar?.slug == null;
  return ['slug', 'widgetSlug'].filter(key => calendar?.[key] !== body[key] && !(key === 'slug' && slugNonSalvato))
    .map(key => `${key}=${JSON.stringify(calendar?.[key] ?? null)}, atteso ${JSON.stringify(body[key])}`);
}

export function assertSlugLiberi(wanted, existing, location) {
  const seen = new Map();
  for (const calendar of wanted) {
    const slug = slugCalendario(calendar, location);
    const other = seen.get(slug);
    if (other) throw new Error(`collisione slug "${slug}" fra "${other}" e "${calendar.name}"`);
    seen.set(slug, calendar.name);
    const hit = existing.find(row => row.slug === slug || row.widgetSlug === slug);
    if (hit) throw new Error(`collisione slug "${slug}" con calendario esistente "${hit.name}" (${hit.id}), nessun retry automatico`);
  }
}

export function pianificaCalendari(wanted, existing) {
  const key = name => String(name ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  const missing = [];
  const reused = [];
  for (const calendar of wanted) {
    const matches = existing.filter(row => key(row.name) === key(calendar.name));
    if (matches.length > 1) throw new Error(`calendario "${calendar.name}" ambiguo: ${matches.map(row => row.id).join(', ')}`);
    if (matches.length) reused.push({ wanted: calendar.name, existing: matches[0].name, id: matches[0].id });
    else missing.push(calendar);
  }
  return { missing, reused };
}

export function diagnosticaSlugRiusato(wanted, calendar, location) {
  const issues = [];
  if (!slugValido(calendar?.widgetSlug)) issues.push('widgetSlug assente o non valido: booking link non verificabile');
  if (wanted.slug !== undefined || wanted.widgetSlug !== undefined) {
    const slug = slugCalendario(wanted, location);
    issues.push(...differenzeSlug({ slug, widgetSlug: slug }, calendar));
  }
  return issues.map(issue => `calendario riusato "${wanted.name}" (${calendar?.id || 'id assente'}): ${issue}. Il setup non corregge questo valore su un calendario preesistente.`);
}
