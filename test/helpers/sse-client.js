function parseSseBlock(block) {
  const lines = block.split(/\r?\n/);
  let event = 'message';
  const dataLines = [];
  let id = null;

  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'event') event = value;
    else if (field === 'data') dataLines.push(value);
    else if (field === 'id') id = value;
  }

  if (dataLines.length === 0) return null;
  const rawData = dataLines.join('\n');
  let parsed = null;
  try {
    parsed = JSON.parse(rawData);
  } catch {
    parsed = null;
  }
  return { event, id, rawData, parsed, ts: Date.now() };
}

export async function openSseStream(url, options = {}) {
  const controller = new AbortController();
  const headers = {
    accept: 'text/event-stream',
    ...(options.headers || {}),
  };

  const res = await fetch(url, {
    method: 'GET',
    headers,
    signal: controller.signal,
  });

  const events = [];
  const waiters = [];
  let closed = false;
  let reader = null;
  let loopError = null;

  const notifyWaiters = () => {
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const w = waiters[i];
      let match = null;
      let predicateErr;
      let threw = false;
      try {
        match = events.slice(w.startIndex).find((evt) => w.predicate(evt));
      } catch (err) {
        threw = true;
        predicateErr = err;
      }
      if (threw) {
        waiters.splice(i, 1);
        clearTimeout(w.timer);
        w.reject(predicateErr);
      } else if (match) {
        waiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve(match);
      }
    }
  };

  if (res.ok && res.body) {
    reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    (async () => {
      try {
        while (!closed) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

          let boundary = buffer.indexOf('\n\n');
          while (boundary !== -1) {
            const rawBlock = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const parsedEvt = parseSseBlock(rawBlock);
            if (parsedEvt) {
              events.push(parsedEvt);
              notifyWaiters();
            }
            boundary = buffer.indexOf('\n\n');
          }
        }
      } catch (err) {
        if (!closed && err?.name !== 'AbortError') {
          loopError = err;
        }
      }
    })();
  }

  function readUntil(predicate, timeoutMs = 5000, { fromStart = true } = {}) {
    const startIdx = fromStart ? 0 : events.length;
    let immediate;
    try {
      immediate = events.slice(startIdx).find((evt) => predicate(evt));
    } catch (err) {
      return Promise.reject(err);
    }
    if (immediate) return Promise.resolve(immediate);

    return new Promise((resolve, reject) => {
      const entry = {
        predicate,
        startIndex: startIdx,
        resolve,
        reject,
        timer: setTimeout(() => {
          const idx = waiters.indexOf(entry);
          if (idx !== -1) waiters.splice(idx, 1);
          const seen = events.map((e) => e.event).join(', ') || '(none)';
          reject(
            new Error(
              `Timed out after ${timeoutMs}ms waiting for SSE event. Seen events: [${seen}]${loopError ? `; stream error: ${loopError.message}` : ''}`
            )
          );
        }, timeoutMs),
      };
      waiters.push(entry);
    });
  }

  function waitForEvent(eventName, extraPredicate = null, timeoutMs = 5000) {
    return readUntil(
      (evt) => evt.event === eventName && (!extraPredicate || extraPredicate(evt)),
      timeoutMs,
      { fromStart: true }
    );
  }

  async function close() {
    if (closed) return;
    closed = true;
    for (const w of waiters.splice(0, waiters.length)) {
      clearTimeout(w.timer);
    }
    try {
      controller.abort();
    } catch {
      // ignore
    }
    if (reader) {
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
    }
  }

  return {
    status: res.status,
    ok: res.ok,
    headers: res.headers,
    events,
    readUntil,
    waitForEvent,
    close,
  };
}
