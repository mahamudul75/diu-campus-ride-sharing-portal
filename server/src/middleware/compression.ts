import zlib from 'zlib';
import type { Request, Response, NextFunction } from 'express';

const COMPRESSIBLE_CONTENT_TYPE_RE =
  /^(?:text\/|application\/(?:json|javascript|ecmascript|xml|xhtml\+xml|rss\+xml|atom\+xml|wasm)|image\/svg\+xml)/i;

export function gzipCompressionMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'HEAD') {
    next();
    return;
  }

  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!/\bgzip\b/i.test(acceptEncoding)) {
    next();
    return;
  }

  let decided = false;
  let shouldCompress = false;
  let gzipStream: zlib.Gzip | null = null;
  let endedCalled = false;
  let endCallback: (() => void) | undefined;
  let waitingForSocketDrain = false;
  let waitingForGzipDrain = false;
  let isEmittingUpstreamDrain = false;
  let cleanedUp = false;

  const origWrite = res.write.bind(res) as (...args: any[]) => boolean;
  const origEnd = res.end.bind(res) as (...args: any[]) => Response;
  const origWriteHead = res.writeHead.bind(res) as (...args: any[]) => Response;

  const emitUpstreamDrain = () => {
    if (res.writableEnded || res.destroyed) return;
    isEmittingUpstreamDrain = true;
    try {
      res.emit('drain');
    } finally {
      isEmittingUpstreamDrain = false;
    }
  };

  let onGzipData: ((compressed: Buffer) => void) | null = null;
  let onGzipDrain: (() => void) | null = null;
  let onGzipEnd: (() => void) | null = null;
  let onGzipError: ((err: Error) => void) | null = null;

  const onResDrain = () => {
    if (isEmittingUpstreamDrain) return;
    if (!waitingForSocketDrain) return;
    waitingForSocketDrain = false;
    if (gzipStream && !gzipStream.destroyed) {
      gzipStream.resume();
    }
  };

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    res.off('drain', onResDrain);
    res.off('finish', cleanup);
    res.off('close', onResClose);
    if (gzipStream) {
      if (onGzipData) gzipStream.off('data', onGzipData);
      if (onGzipDrain) gzipStream.off('drain', onGzipDrain);
      if (onGzipEnd) gzipStream.off('end', onGzipEnd);
      if (onGzipError) gzipStream.off('error', onGzipError);
    }
  };

  const onResClose = () => {
    const stream = gzipStream;
    cleanup();
    if (stream && !res.writableFinished && !stream.destroyed) {
      stream.destroy();
    }
  };

  const decide = (firstChunkSize?: number) => {
    if (decided) return;
    decided = true;

    const statusCode = res.statusCode;
    const existingEncoding = res.getHeader('Content-Encoding');
    const contentType = String(res.getHeader('Content-Type') || '');
    const cacheControl = String(res.getHeader('Cache-Control') || '');

    if (
      statusCode === 204 ||
      statusCode === 304 ||
      existingEncoding ||
      !COMPRESSIBLE_CONTENT_TYPE_RE.test(contentType) ||
      /\bno-transform\b/i.test(cacheControl) ||
      /text\/event-stream/i.test(contentType)
    ) {
      shouldCompress = false;
      return;
    }

    const rawContentLength = res.getHeader('Content-Length');
    if (rawContentLength !== undefined) {
      const parsedLen = Number(rawContentLength);
      if (Number.isFinite(parsedLen) && parsedLen < 1024) {
        shouldCompress = false;
        return;
      }
    } else if (firstChunkSize !== undefined && firstChunkSize < 1024) {
      shouldCompress = false;
      return;
    }

    shouldCompress = true;
    res.vary('Accept-Encoding');
    res.setHeader('Content-Encoding', 'gzip');
    res.removeHeader('Content-Length');

    const etag = res.getHeader('ETag');
    if (typeof etag === 'string' && !etag.startsWith('W/')) {
      res.setHeader('ETag', `W/${etag}`);
    }

    gzipStream = zlib.createGzip({ level: zlib.constants.Z_DEFAULT_COMPRESSION });

    onGzipData = (compressed: Buffer) => {
      if (res.writableEnded || res.destroyed) return;
      const downstreamOk = origWrite(compressed);
      if (!downstreamOk && gzipStream && !gzipStream.destroyed) {
        waitingForSocketDrain = true;
        gzipStream.pause();
      }
    };

    onGzipDrain = () => {
      const wasWaiting = waitingForGzipDrain;
      waitingForGzipDrain = false;
      if (wasWaiting && !waitingForSocketDrain) {
        emitUpstreamDrain();
      }
    };

    onGzipEnd = () => {
      cleanup();
      if (!res.writableEnded) {
        if (endCallback) {
          origEnd(endCallback);
        } else {
          origEnd();
        }
      } else if (endCallback) {
        endCallback();
      }
    };

    onGzipError = (err: Error) => {
      console.error('gzip compression stream error:', err);
      const stream = gzipStream;
      cleanup();
      if (stream && !stream.destroyed) {
        stream.destroy();
      }
      if (!res.writableEnded) {
        origEnd();
      }
    };

    gzipStream.on('data', onGzipData);
    gzipStream.on('drain', onGzipDrain);
    gzipStream.on('end', onGzipEnd);
    gzipStream.on('error', onGzipError);

    res.on('drain', onResDrain);
    res.on('finish', cleanup);
    res.on('close', onResClose);
  };

  res.writeHead = function (statusCode: number, reasonOrHeaders?: any, maybeHeaders?: any): Response {
    res.statusCode = statusCode;
    const headersObj =
      typeof reasonOrHeaders === 'object' && reasonOrHeaders !== null
        ? reasonOrHeaders
        : typeof maybeHeaders === 'object' && maybeHeaders !== null
        ? maybeHeaders
        : null;
    if (headersObj) {
      for (const [k, v] of Object.entries(headersObj)) {
        if (v !== undefined) res.setHeader(k, v as any);
      }
    }
    decide();
    if (typeof reasonOrHeaders === 'string') {
      return origWriteHead(statusCode, reasonOrHeaders);
    }
    return origWriteHead(statusCode);
  } as any;

  res.write = function (chunk: any, encodingOrCb?: any, cb?: any): boolean {
    const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
    const encoding = typeof encodingOrCb === 'string' ? (encodingOrCb as BufferEncoding) : undefined;
    decide();
    if (!shouldCompress || !gzipStream) {
      return origWrite(chunk, encodingOrCb, cb);
    }
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
    const ok = gzipStream.write(buf, callback);
    if (!ok) {
      waitingForGzipDrain = true;
    }
    return ok && !waitingForSocketDrain;
  } as any;

  res.end = function (chunkOrCb?: any, encodingOrCb?: any, cb?: any): Response {
    if (endedCalled) return res;
    endedCalled = true;

    const hasBody =
      chunkOrCb !== undefined && chunkOrCb !== null && typeof chunkOrCb !== 'function';
    const callback =
      typeof chunkOrCb === 'function'
        ? chunkOrCb
        : typeof encodingOrCb === 'function'
        ? encodingOrCb
        : cb;
    const encoding =
      hasBody && typeof encodingOrCb === 'string' ? (encodingOrCb as BufferEncoding) : undefined;

    if (!hasBody && !decided) {
      decided = true;
      shouldCompress = false;
      return origEnd(chunkOrCb, encodingOrCb, cb);
    }

    const bodyLen = hasBody
      ? Buffer.isBuffer(chunkOrCb) || ArrayBuffer.isView(chunkOrCb)
        ? chunkOrCb.byteLength
        : Buffer.byteLength(String(chunkOrCb), encoding)
      : undefined;

    decide(bodyLen);

    if (!shouldCompress || !gzipStream) {
      return origEnd(chunkOrCb, encodingOrCb, cb);
    }

    endCallback = callback;
    if (hasBody) {
      const buf = Buffer.isBuffer(chunkOrCb)
        ? chunkOrCb
        : ArrayBuffer.isView(chunkOrCb)
        ? Buffer.from(chunkOrCb.buffer, chunkOrCb.byteOffset, chunkOrCb.byteLength)
        : Buffer.from(String(chunkOrCb), encoding);
      gzipStream.end(buf);
    } else {
      gzipStream.end();
    }
    return res;
  } as any;

  next();
}
