export const isAiResponse = url => /\/ai\/(?:message|build-workflow)(?:[?#]|$)/.test(url);

export function captureRawAi(page, { request, requestBody, response, complete, failure, pending }) {
  const sessions = new Map();
  const attaching = new Map();
  const targets = new Map();
  let disposed = false;

  async function attach(target) {
    if (disposed) throw new Error('cattura CDP chiusa');
    let session;
    try { session = await page.context().newCDPSession(target); }
    catch (error) {
      if (target !== page && /does not have a separate CDP session|not an out-of-process iframe/i.test(error.message)) return;
      throw error;
    }
    if (disposed) { await session.detach(); return; }
    const streams = new Map();
    const orfani = new Map();
    sessions.set(session, { streams, orfani });
    targets.set(target, session);
    const fail = (stream, error) => {
      if (stream.settled) return;
      stream.settled = true;
      failure(stream.record, error);
      stream.resolve?.();
      streams.delete(stream.id);
    };
    const finish = stream => {
      if (stream.settled || !stream.loaded || !stream.bytes || !stream.requestReady || !stream.responseReady) return;
      stream.settled = true;
      complete(stream.record, Buffer.concat([stream.bytes, ...stream.chunks]));
      stream.resolve();
      streams.delete(stream.id);
    };
    session.on('Network.requestWillBeSent', event => {
      if (!isAiResponse(event.request.url)) return;
      const previous = streams.get(event.requestId);
      if (previous) fail(previous, 'richiesta AI reindirizzata prima della fine');
      const record = request(event.request, event.type);
      const stream = { id: event.requestId, record, chunks: [], loaded: false, settled: false, bytes: null, requestReady: !event.request.hasPostData || event.request.postData !== undefined };
      const done = new Promise(resolve => { stream.resolve = resolve; });
      pending.add(done); done.finally(() => pending.delete(done));
      streams.set(event.requestId, stream);
      const orfano = orfani.get(event.requestId);
      if (orfano) {
        orfani.delete(event.requestId);
        if (orfano.error) fail(stream, orfano.error);
        else stream.bytes = orfano.bytes;
      }
      if (!stream.settled && !stream.requestReady) session.send('Network.getRequestPostData', { requestId: event.requestId }).then(result => {
        if (stream.settled) return;
        requestBody(record, result.postData);
        stream.requestReady = true;
        finish(stream);
      }, error => fail(stream, error.message));
    });
    session.on('Network.responseReceived', event => {
      const stream = streams.get(event.requestId);
      if (!stream) return;
      response(stream.record, event.response);
      stream.responseReady = true;
      finish(stream);
    });
    // Arm raw bytes while the response is paused; responseReceived can arrive after a fast body finishes,
    // and under load requestPaused itself can arrive before the requestWillBeSent that creates the stream.
    // Fetch.enable pauses every /ai/ path, not only the two responses we capture, so the URL decides here too:
    // an unrelated pause would otherwise buffer its whole body and sit in `orfani` for the rest of the run.
    session.on('Fetch.requestPaused', async event => {
      let stream = streams.get(event.networkId);
      try {
        if (stream?.settled || !isAiResponse(event.request.url)) return;
        const result = await session.send('Network.streamResourceContent', { requestId: event.networkId });
        const bytes = Buffer.from(result.bufferedData, 'base64');
        stream ??= streams.get(event.networkId);
        if (!stream) { orfani.set(event.networkId, { bytes }); return; }
        if (stream.settled) return;
        stream.bytes = bytes;
        finish(stream);
      } catch (error) {
        stream ??= streams.get(event.networkId);
        if (stream) fail(stream, error.message);
        else orfani.set(event.networkId, { error: error.message });
      } finally {
        try { await session.send('Fetch.continueResponse', { requestId: event.requestId }); }
        catch (error) { if (stream) fail(stream, error.message); }
      }
    });
    session.on('Network.dataReceived', event => {
      const stream = streams.get(event.requestId);
      if (stream && event.data) stream.chunks.push(Buffer.from(event.data, 'base64'));
    });
    session.on('Network.loadingFinished', event => {
      const stream = streams.get(event.requestId);
      if (!stream || stream.settled) return;
      stream.loaded = true;
      finish(stream);
    });
    session.on('Network.loadingFailed', event => {
      const stream = streams.get(event.requestId);
      if (stream) fail(stream, event.errorText);
    });
    const close = () => { for (const stream of streams.values()) fail(stream, 'sessione CDP interrotta'); orfani.clear(); sessions.delete(session); targets.delete(target); attaching.delete(target); };
    session.on('close', close);
    session.on('Disconnected', close);
    try {
      await session.send('Network.enable', { maxPostDataSize: 16 * 1024 * 1024 });
      await session.send('Fetch.enable', { patterns: [
        { urlPattern: '*/workflow/*/v3/ai/*', requestStage: 'Response' },
        { urlPattern: '*/workflow/*/v2/ai/*', requestStage: 'Response' },
      ] });
    }
    catch (error) { close(); await session.detach().catch(() => {}); throw error; }
  }
  function ensure(target) {
    if (!attaching.has(target)) {
      const task = attach(target);
      attaching.set(target, task);
      task.catch(() => attaching.delete(target));
    }
    return attaching.get(target);
  }
  const initial = ensure(page);
  initial.catch(() => {});
  const attached = frame => { if (frame !== page.mainFrame?.()) ensure(frame).catch(() => {}); };
  const navigated = frame => { if (!targets.has(frame)) attaching.delete(frame); attached(frame); };
  const closed = () => {
    for (const { streams } of sessions.values()) for (const stream of streams.values()) {
      if (!stream.settled) { stream.settled = true; failure(stream.record, 'pagina CDP chiusa'); stream.resolve?.(); }
    }
  };
  page.on('frameattached', attached);
  page.on('framenavigated', navigated);
  page.on('close', closed);
  return {
    async ready(frame) {
      await initial;
      if (frame && frame !== page.mainFrame?.()) await ensure(frame);
      else await Promise.all((page.frames?.() ?? []).filter(child => child !== page.mainFrame()).map(ensure));
    },
    async dispose() {
      disposed = true;
      page.off('frameattached', attached); page.off('framenavigated', navigated); page.off('close', closed);
      closed();
      await Promise.allSettled([...attaching.values()]);
      await Promise.allSettled([...sessions.keys()].map(async session => {
        try { await session.send('Fetch.disable'); } finally { await session.detach(); }
      }));
      for (const { orfani } of sessions.values()) orfani.clear();
      sessions.clear();
    },
  };
}
