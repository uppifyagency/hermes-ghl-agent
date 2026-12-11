const SECRET_KEY = /authorization|token|secret|password|cookie|session|code|state|ticket/i;
const FILE_URL_KEY = /^file[_-]?url$/i;
const CREDENTIAL_KEY = /authorization|token|secret|passw(?:or)?d|cookie|credential|api[_-]?key|private[_-]?key|client[_-]?secret/i;
const AUTH_KEY = /oauth|session|ticket|^(?:(?:auth(?:orization)?|verification)[_-]?)?code$|^state$/i;
const pseudonymousSession = (key, value) => /^(?:autoSaveSessionId|sessionId)$/i.test(key) && typeof value === 'string' && /^ID-[a-f0-9]{12}$/.test(value);
const authValue = (key, value) => AUTH_KEY.test(key) && !pseudonymousSession(key, value)
  && !(key.toLowerCase() === 'state' && value && typeof value === 'object');

export function redactBrowserUrl(value) {
  const raw = String(value ?? '');
  try {
    const parsed = new URL(raw.startsWith('//') ? `https:${raw}` : raw);
    parsed.username = ''; parsed.password = '';
    parsed.search = ''; parsed.hash = '';
    return raw.startsWith('//') ? parsed.toString().slice(6) : parsed.toString();
  } catch {
    // Invalid absolute URLs must not fall back to exporting opaque userinfo.
    if (/^(?:[a-z][\w+.-]*:)?\/\//i.test(raw)) return '[REDACTED URL]';
    return raw.split(/[?#]/, 1)[0];
  }
}
export function redactText(value) {
  return String(value ?? '')
    .replace(/(?<![\w+.-])(?:[a-z][\w+.-]*:)?\/\/[^\s"'<>\\]+/gi, url => redactBrowserUrl(url))
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(/(?<![\w-])(["']?)([\w-]*(?:authorization|token|secret|passw(?:or)?d|cookie|credential|api[_-]?key|private[_-]?key|oauth|session|ticket)[\w-]*|file[_-]?url|(?:(?:auth(?:orization)?|verification)[_-]?)?code|state)\1(\s*[:=]\s*)([\[{][\s\S]*|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|[^\r\n&,;<>}\]]+)/gi, (match, quote, key, separator, child) => {
      const quoted = /^["']/.test(child);
      const scalar = quoted ? child.slice(1, -1) : child;
      if (pseudonymousSession(key, scalar)) return match;
      return `${quote}${key}${quote}${separator}${quoted ? child[0] : ''}[REDACTED]${quoted ? child[0] : ''}`;
    })
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[EMAIL]');
}
// Shape-preserving export contract, shared by captures, golden and candidates.
export function redactValue(value) {
  return redactExportValue(value);
}
function redactExportValue(value, context = '') {
  if (typeof value === 'string') {
    // Embedded JSON strings still carry key semantics (e.g. integration attrs).
    try { const parsed = JSON.parse(value); if (parsed && typeof parsed === 'object') return JSON.stringify(redactValue(parsed)); } catch {}
    return redactText(value);
  }
  if (Array.isArray(value)) return value.map(child => redactExportValue(child, context));
  if (!value || typeof value !== 'object') return value;
  const credentialAttribute = [value.name, value.key].some(key => typeof key === 'string' && (CREDENTIAL_KEY.test(key) || AUTH_KEY.test(key)));
  const fileAttribute = context === 'fileSchema' || [value.name, value.key].some(key => typeof key === 'string' && FILE_URL_KEY.test(key));
  return Object.fromEntries(Object.entries(value).map(([key, child]) => {
    if (key === 'credentials' && child && typeof child === 'object' && !Array.isArray(child)) {
      return [key, Object.fromEntries(Object.keys(child).map(name => [redactText(name), '[REDACTED]']))];
    }
    // Only explicit schema properties are symbolic definitions, never runtime
    // fileUrl objects. Their secret-bearing defaults/examples still get scrubbed.
    const definition = context === 'properties' && child && typeof child === 'object' && !Array.isArray(child);
    const redacted = CREDENTIAL_KEY.test(key) || authValue(key, child) || (FILE_URL_KEY.test(key) && !definition)
      || (credentialAttribute && /^(?:value|default|defaultValue)$/i.test(key))
      || (fileAttribute && /^(?:value|default|defaultValue|const|enum|examples)$/i.test(key));
    const schema = context === 'schema' || context === 'fileSchema';
    const nextContext = definition ? (FILE_URL_KEY.test(key) ? 'fileSchema' : 'schema')
      : key === 'schema' ? 'schema'
      : schema && key === 'properties' ? 'properties'
      : schema && /^(?:items|allOf|anyOf|oneOf|not|if|then|else)$/.test(key) ? context : '';
    const url = /(?:url|uri|href|src)$/i.test(key) && typeof child === 'string';
    return [redactText(key), redacted ? '[REDACTED]' : url ? redactText(redactBrowserUrl(child)) : redactExportValue(child, nextContext)];
  }));
}
function redactStructured(value, keep, catalog = false) {
  if (typeof value === 'string') return redactValue(value);
  if (Array.isArray(value)) return value.map(child => redactStructured(child, keep, catalog));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => {
    const preserved = keep.has(key) && child && typeof child === 'object';
    const credentialContainer = key === 'credentials' && child && typeof child === 'object' && !Array.isArray(child);
    const sensitive = (CREDENTIAL_KEY.test(key) && !credentialContainer) || authValue(key, child)
      || (!catalog && !preserved && SECRET_KEY.test(key) && !pseudonymousSession(key, child));
    return [redactText(key), sensitive ? '[REDACTED]' : redactStructured(child, keep, catalog || preserved)];
  }));
}
// keep exempts catalog keys such as custom_code, never credentials below them.
export function redactBrowserBody(value, limit = 4000, { keep = [] } = {}) {
  const raw = String(value ?? '');
  try { return JSON.stringify(redactStructured(redactValue(JSON.parse(raw)), new Set(keep))).slice(0, limit); }
  catch { return redactText(raw).slice(0, limit); }
}
