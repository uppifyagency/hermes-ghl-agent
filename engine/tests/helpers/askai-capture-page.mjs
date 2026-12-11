import { EventEmitter } from 'node:events';
import { isAiResponse } from '../../src/askai/raw-stream.mjs';

const sessions = new WeakMap();

export function captureContext(handlers) {
  const session = new EventEmitter();
  const bodies = new Map();
  session.send = async (method, { requestId } = {}) => {
    if (method === 'Network.streamResourceContent') return { bufferedData: Buffer.from(await bodies.get(requestId)).toString('base64') };
    if (method === 'Fetch.continueResponse') {
      const networkId = requestId.replace('fetch-', '');
      session.emit('Network.loadingFinished', { requestId: networkId });
    }
    return {};
  };
  session.detach = async () => session.emit('close');
  sessions.set(handlers, { session, bodies, ids: new WeakMap(), next: 0 });
  return () => ({ newCDPSession: async () => session });
}

export function capturePage() {
  const handlers = new Map();
  return { on: captureHandlers(handlers), off: event => handlers.delete(event), context: captureContext(handlers), frames: () => [], emit: (event, value) => handlers.get(event)?.(value) };
}

export function captureHandlers(handlers) {
  const requests = new Map();
  return (event, callback) => {
    if (event === 'request') handlers.set(event, request => {
      request.headers ??= () => ({});
      request.resourceType ??= () => 'fetch';
      request.frame ??= () => ({ url: () => 'client-app-automation-workflows' });
      requests.set(`${request.method()} ${request.url()}`, request);
      const cdp = sessions.get(handlers);
      if (cdp && isAiResponse(request.url())) {
        const requestId = String(++cdp.next); cdp.ids.set(request, requestId);
        cdp.session.emit('Network.requestWillBeSent', { requestId, type: request.resourceType(), request: { url: request.url(), method: request.method(), postData: request.postData(), headers: request.headers() } });
      }
      callback(request);
    });
    else if (event === 'response') handlers.set(event, response => {
      const original = response.request();
      const url = original.url?.() ?? response.url();
      const key = `${original.method()} ${url}`;
      let request = requests.get(key);
      if (!request) {
        request = { ...original, url: () => url, postData: original.postData ?? (() => '{}') };
        handlers.get('request')(request);
      }
      response.request = () => request;
      response.headers ??= () => ({});
      const cdp = sessions.get(handlers);
      if (cdp && isAiResponse(url)) {
        const requestId = cdp.ids.get(request);
        const body = response.text(); cdp.bodies.set(requestId, body);
        cdp.session.emit('Fetch.requestPaused', { requestId: `fetch-${requestId}`, networkId: requestId, request: { url } });
        cdp.session.emit('Network.responseReceived', { requestId, response: { status: response.status(), headers: response.headers(), mimeType: 'text/event-stream' } });
        body.catch(error => cdp.session.emit('Network.loadingFailed', { requestId, errorText: error.message }));
      }
      callback(response);
    });
    else handlers.set(event, callback);
  };
}
