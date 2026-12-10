import { EventEmitter } from 'node:events';

const PUBLIC_SSE_EVENTS = new Set(['providers.checked', 'sms.providers_checked']);

export class HubEvents extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(200);
    this.clients = new Set();
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients) {
        try {
          if (!client.res.writableEnded) {
            client.res.write(': keepalive\n\n');
          } else {
            this.clients.delete(client);
          }
        } catch {
          this.clients.delete(client);
        }
      }
    }, 25_000);
    this.heartbeatTimer.unref();
  }

  publish(type, payload = {}, meta = {}) {
    const event = {
      type,
      payload,
      ts: Date.now(),
    };
    this.emit(type, payload);
    this.emit('*', event);

    const isPublic = PUBLIC_SSE_EVENTS.has(type) || meta?.broadcast === true;
    const targetSessionId = meta?.sessionId ?? payload?.sessionId ?? null;
    if (!isPublic && !targetSessionId) {
      return;
    }

    const frame = `event: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of this.clients) {
      if (!isPublic && client.sessionId !== targetSessionId) {
        continue;
      }
      try {
        if (!client.res.writableEnded) {
          client.res.write(frame);
        } else {
          this.clients.delete(client);
        }
      } catch {
        this.clients.delete(client);
      }
    }
  }

  getClientCountByIp(ip) {
    if (!ip) return 0;
    let count = 0;
    for (const client of this.clients) {
      if (client.ip === ip) count += 1;
    }
    return count;
  }

  attachSseClient(req, res, initialSnapshot = {}, meta = {}) {
    const sessionId = meta?.sessionId ?? initialSnapshot?.sessionId ?? null;
    const ip = meta?.ip ?? null;

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.flushHeaders?.();

    const connectFrame = `event: connected\ndata: ${JSON.stringify({
      type: 'connected',
      payload: { ...initialSnapshot, sessionId },
      ts: Date.now(),
    })}\n\n`;
    res.write(connectFrame);

    const client = { res, sessionId, ip, connectedAt: Date.now() };
    this.clients.add(client);

    const cleanup = () => {
      this.clients.delete(client);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  closeAll() {
    clearInterval(this.heartbeatTimer);
    for (const client of this.clients) {
      try {
        if (!client.res.writableEnded) client.res.end();
      } catch {
        // ignore close errors
      }
    }
    this.clients.clear();
  }
}
