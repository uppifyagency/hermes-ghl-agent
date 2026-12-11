// Only the transport that received an HTTP response may mint this provenance.
// No headers, credentials, request/response objects or additional body are retained.
const responses = new WeakMap();

export class HttpResponseError extends Error {
  constructor(message, { status, method, path, transitorio = false }) {
    super(message);
    this.name = 'HttpResponseError';
    if (!Number.isInteger(status) || status < 100 || status > 599
      || typeof method !== 'string' || !/^[A-Z]+$/.test(method)
      || typeof path !== 'string' || !path.startsWith('/')) {
      throw new TypeError('HTTP response provenance requires status, method and path');
    }
    const response = Object.freeze({ status, method, path });
    Object.defineProperty(this, 'httpResponse', { value: response, enumerable: true });
    responses.set(this, response);
    this.transitorio = transitorio;
  }
}

// Private brand as well as exact method/path: text or hand-set fields are not proof.
export function isHttpResponseError(error, { status, method, path }) {
  const response = responses.get(error);
  return Boolean(response && response.status === status && response.method === method && response.path === path);
}
