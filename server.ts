import 'dotenv/config';
import http from 'http';
import express from 'express';
import type { ErrorRequestHandler, Request, Response, NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import path from 'path';
import { fileURLToPath } from 'url';
import apiRouter from './server/src/routes/index.ts';
import { getDbPool, closeDbPool } from './server/src/config/db.ts';
import { initWebSocketServer, closeWebSocketServer } from './server/src/realtime/wsServer.ts';
import { gzipCompressionMiddleware } from './server/src/middleware/compression.ts';

export { gzipCompressionMiddleware };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;
const isProduction = process.env.NODE_ENV === 'production';

// Configure reverse proxy trust: trust 1st upstream reverse proxy
app.set('trust proxy', 1);

const isAiStudioPreview =
  !isProduction &&
  Boolean(
    process.env.APP_URL &&
      /^https:\/\/ais-(?:dev|pre)-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i.test(process.env.APP_URL)
  );

// Security headers with Helmet
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    frameguard: isAiStudioPreview ? false : true,
    referrerPolicy: {
      policy: 'strict-origin-when-cross-origin'
    }
  })
);

app.use(gzipCompressionMiddleware);

function normalizeOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

// Build strict, explicit trusted origin allowlist (never fail open)
const trustedOrigins = new Set<string>();

if (process.env.CORS_ORIGINS) {
  for (const entry of process.env.CORS_ORIGINS.split(',')) {
    const normalized = normalizeOrigin(entry);
    if (normalized) {
      trustedOrigins.add(normalized);
    } else if (entry.trim()) {
      console.warn(`Ignoring invalid CORS_ORIGINS entry: "${entry.trim()}"`);
    }
  }
}

if (process.env.APP_URL) {
  const normalizedAppUrl = normalizeOrigin(process.env.APP_URL);
  if (normalizedAppUrl) {
    trustedOrigins.add(normalizedAppUrl);
  } else {
    console.warn(`Ignoring invalid APP_URL value: "${process.env.APP_URL}"`);
  }
}

if (process.env.RENDER_EXTERNAL_URL) {
  const normalizedRenderUrl = normalizeOrigin(process.env.RENDER_EXTERNAL_URL);
  if (normalizedRenderUrl) {
    trustedOrigins.add(normalizedRenderUrl);
  } else {
    console.warn(`Ignoring invalid RENDER_EXTERNAL_URL value: "${process.env.RENDER_EXTERNAL_URL}"`);
  }
}

if (!isProduction) {
  for (const devOrigin of [
    `http://localhost:${PORT}`,
    `http://127.0.0.1:${PORT}`,
    'http://localhost:3000',
    'http://127.0.0.1:3000'
  ]) {
    const normalized = normalizeOrigin(devOrigin);
    if (normalized) trustedOrigins.add(normalized);
  }
}

export function isTrustedOrigin(rawOrigin: unknown): boolean {
  const normalized = normalizeOrigin(rawOrigin);
  return normalized !== null && trustedOrigins.has(normalized);
}

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, false);
      if (isTrustedOrigin(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
  })
);

// Explicitly reject untrusted or malformed CORS preflight requests
app.use((req: Request, res: Response, next: NextFunction) => {
  if (req.method === 'OPTIONS' && req.headers.origin !== undefined && !isTrustedOrigin(req.headers.origin)) {
    res.status(403).json({
      success: false,
      message: 'Access denied: Untrusted CORS preflight origin.'
    });
    return;
  }
  next();
});

// Dedicated 1MB JSON parser strictly for validated profile avatar uploads (max 512KB image binary)
app.use('/api/users/avatar', express.json({ limit: '1mb' }));

// Global 100kb JSON & URL-encoded payload limit everywhere else (DoS protection)
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb', parameterLimit: 1000 }));
app.use(cookieParser());

// Backend Cross-Origin State-Changing Request Security Middleware (Defense-in-depth against CSRF)
app.use((req: Request, res: Response, next: NextFunction) => {
  const unsafeMethods = ['POST', 'PUT', 'PATCH', 'DELETE'];
  if (unsafeMethods.includes(req.method)) {
    const hasOrigin = req.headers.origin !== undefined;
    const hasReferer = req.headers.referer !== undefined;

    if (!hasOrigin && !hasReferer) {
      res.status(403).json({
        success: false,
        message: 'Access denied: Missing Origin or Referer header on state-changing request.'
      });
      return;
    }

    if (hasOrigin && !isTrustedOrigin(req.headers.origin)) {
      res.status(403).json({
        success: false,
        message: 'Access denied: Untrusted or malformed origin header rejected by backend security policy.'
      });
      return;
    }

    if (hasReferer && !isTrustedOrigin(req.headers.referer)) {
      res.status(403).json({
        success: false,
        message: 'Access denied: Untrusted or malformed referer header rejected by backend security policy.'
      });
      return;
    }
  }
  next();
});

// Initialize Database connection / in-memory store
getDbPool().catch((err) => {
  console.error('Failed to initialize database pool:', err);
});

// Mount Backend REST API under /api
app.use('/api', apiRouter);

// Serve frontend: Vite middleware in development, static build in production
async function setupFrontend() {
  if (!isProduction) {
    const { createServer } = await import('vite');
    const isHmrDisabled = process.env.DISABLE_HMR === 'true' || isAiStudioPreview;
    const vite = await createServer({
      server: {
        middlewareMode: true,
        hmr: !isHmrDisabled,
        watch: isHmrDisabled ? null : {}
      },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distPath, {
        etag: true,
        lastModified: true,
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (path.basename(filePath) === 'index.html') {
            res.setHeader('Cache-Control', 'no-cache');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=3600');
          }
        }
      })
    );
    app.get('*', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }
}

// Global error handling middleware
const errorHandler: ErrorRequestHandler = (err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  const rawStatus =
    typeof err === 'object' && err !== null
      ? (err as { status?: unknown; statusCode?: unknown }).status ??
        (err as { status?: unknown; statusCode?: unknown }).statusCode
      : undefined;

  const statusCode =
    typeof rawStatus === 'number' && Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599
      ? rawStatus
      : 500;

  if (statusCode >= 500) {
    console.error('Server Unhandled Error:', err);
  }

  res.status(statusCode).json({
    success: false,
    message:
      statusCode === 413
        ? 'Request entity too large. Payload exceeds allowed size limit.'
        : statusCode === 400
        ? 'Bad request or malformed JSON payload.'
        : 'Internal server error occurred.'
  });
};

app.use(errorHandler);

const httpServer = http.createServer(app);
initWebSocketServer(httpServer, isTrustedOrigin);

httpServer.on('error', (err) => {
  console.error('HTTP server failed to start:', err);
  process.exit(1);
});

setupFrontend()
  .then(() => {
    httpServer.listen(PORT, () => {
      console.log(`=======================================================`);
      console.log(` DIU CAMPUS RIDE SHARING PORTAL`);
      console.log(` Server active on http://0.0.0.0:${PORT}`);
      console.log(` REST API Base: http://0.0.0.0:${PORT}/api`);
      console.log(` WebSocket Endpoint: ws://0.0.0.0:${PORT}/ws`);
      console.log(` Environment: ${process.env.NODE_ENV || 'development'}`);
      console.log(`=======================================================`);
    });
  })
  .catch((err) => {
    console.error('Failed to initialize frontend middleware:', err);
    process.exit(1);
  });

let isShuttingDown = false;

function handleGracefulShutdown(signal: string) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\nReceived ${signal}. Starting graceful shutdown...`);

  const shutdownTimer = setTimeout(() => {
    console.error('Forced shutdown due to timeout.');
    process.exit(1);
  }, 10000);
  shutdownTimer.unref();

  httpServer.close(async () => {
    console.log('HTTP server closed.');
    try {
      closeWebSocketServer();
      console.log('WebSocket server closed.');
    } catch (err) {
      console.error('Error closing WebSocket server:', err);
    }
    try {
      await closeDbPool();
      console.log('Database connection pool closed.');
    } catch (err) {
      console.error('Error closing database pool:', err);
    }
    clearTimeout(shutdownTimer);
    console.log('Graceful shutdown completed successfully.');
    process.exit(0);
  });
}

process.on('SIGTERM', () => handleGracefulShutdown('SIGTERM'));
process.on('SIGINT', () => handleGracefulShutdown('SIGINT'));

export default app;
