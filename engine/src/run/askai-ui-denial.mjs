// Only a current, location-scoped top-page observation is terminal UI proof.
export function terminalUiDenial(observation, { locationId, origin }) {
  if (!locationId || !origin) return null;
  let url;
  try { url = new URL(observation?.url); } catch { return null; }
  if (url.origin !== new URL(origin).origin || url.pathname !== `/v2/location/${locationId}/suspended`
      || !/\bThis account has been paused\b/i.test(String(observation.body ?? ''))) return null;
  return { motivo: 'ui-denied', causa: 'ui-denied', at: observation.at ?? new Date().toISOString(),
    evidence: { url: url.origin + url.pathname, body: String(observation.body).slice(0, 2000), locationId } };
}

export async function observeTerminalUiDenial(page, binding) {
  const url = page.url();
  if (!url.includes('/suspended')) return null;
  let body;
  try { body = await page.locator('body').innerText({ timeout: 2000 }); } catch { return null; }
  // Do not combine text from one navigation with the URL of another.
  if (page.url() !== url) return null;
  return terminalUiDenial({ url, body }, binding);
}

export function reserveInterruption(signal) {
  return { signal: signal ?? null, source: signal ? 'process-signal' : 'unknown', at: new Date().toISOString() };
}
