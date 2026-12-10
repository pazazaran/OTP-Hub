import zlib from 'node:zlib';

const MIN_GZIP_BYTES = 1024;

export function writeCompressedResponse(req, res, status, headers, payload) {
  if (res.writableEnded || res.headersSent) return;
  const rawBuf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const acceptEnc = String(req?.headers?.['accept-encoding'] || '');
  const canGzip = rawBuf.length >= MIN_GZIP_BYTES && /\bgzip\b/i.test(acceptEnc);

  const existingVary = res.getHeader('vary');
  const varyParts = new Set(
    String(existingVary || '')
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
  );
  varyParts.add('Accept-Encoding');

  const outHeaders = { ...headers, vary: Array.from(varyParts).join(', ') };
  let outBuf = rawBuf;

  if (canGzip) {
    outBuf = zlib.gzipSync(rawBuf);
    outHeaders['content-encoding'] = 'gzip';
  }
  outHeaders['content-length'] = String(outBuf.length);

  res.writeHead(status, outHeaders);
  res.end(req?.method === 'HEAD' ? undefined : outBuf);
}
