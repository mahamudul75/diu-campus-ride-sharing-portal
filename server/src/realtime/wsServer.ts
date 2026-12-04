import type http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { verifyToken } from '../utils/jwt.ts';
import { db } from '../config/db.ts';
import { isTruthyDbFlag } from '../utils/validators.ts';

interface AuthenticatedWebSocket extends WebSocket {
  userId?: number;
  isAlive?: boolean;
}

const MAX_WS_PAYLOAD_BYTES = 16 * 1024;
const MAX_SOCKETS_PER_USER = 8;

const userSockets = new Map<number, Set<AuthenticatedWebSocket>>();
let wssInstance: WebSocketServer | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

function removeUserSocket(userId: number, ws: AuthenticatedWebSocket): void {
  const set = userSockets.get(userId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) {
    userSockets.delete(userId);
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function initWebSocketServer(
  server: http.Server,
  isTrustedOrigin: (rawOrigin: unknown) => boolean
): WebSocketServer {
  if (wssInstance) return wssInstance;

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES
  });
  wssInstance = wss;

  wss.on('error', (err) => {
    console.error('WebSocket server error:', err?.message || err);
  });

  server.on('upgrade', async (request, socket, head) => {
    try {
      const requestUrl = new URL(request.url || '/', 'http://localhost');
      if (requestUrl.pathname !== '/ws') {
        return;
      }

      const origin = request.headers.origin;
      if (origin !== undefined && !isTrustedOrigin(origin)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      const cookies = parseCookies(request.headers.cookie);
      const token = cookies.token;
      if (!token) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      const decoded = verifyToken(token);
      if (!decoded) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      const [rows] = await db.query('SELECT id, is_blocked FROM users WHERE id = ?', [decoded.id]);
      const user = Array.isArray(rows) && rows.length > 0 ? (rows[0] as any) : null;
      if (!user || isTruthyDbFlag(user.is_blocked)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(request, socket, head, (ws) => {
        const client = ws as AuthenticatedWebSocket;
        client.userId = user.id;
        client.isAlive = true;
        wss.emit('connection', client, request);
      });
    } catch (err: any) {
      if (err?.isDatabaseUnavailable || err?.status === 503) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
      } else {
        socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
      }
      socket.destroy();
    }
  });

  wss.on('connection', (ws: AuthenticatedWebSocket) => {
    const userId = ws.userId;
    if (!userId) {
      ws.close();
      return;
    }

    let sockets = userSockets.get(userId);
    if (!sockets) {
      sockets = new Set();
      userSockets.set(userId, sockets);
    }

    // Prune closed sockets and cap per-user concurrency to prevent zombie tab accumulation
    for (const existing of sockets) {
      if (existing.readyState === WebSocket.CLOSING || existing.readyState === WebSocket.CLOSED) {
        sockets.delete(existing);
      }
    }
    while (sockets.size >= MAX_SOCKETS_PER_USER) {
      const oldest = sockets.values().next().value;
      if (!oldest) break;
      sockets.delete(oldest);
      try {
        oldest.terminate();
      } catch {}
    }

    sockets.add(ws);

    try {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ event: 'ws:connected', userId }));
      }
    } catch {}

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw) => {
      try {
        const data = JSON.parse(raw.toString());
        if (data?.type === 'ping' && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ event: 'pong', ts: Date.now() }));
        }
      } catch {
        // Ignore malformed non-JSON frames safely
      }
    });

    ws.on('error', () => {
      removeUserSocket(userId, ws);
      try {
        ws.terminate();
      } catch {}
    });

    ws.on('close', () => {
      removeUserSocket(userId, ws);
    });
  });

  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    for (const [uid, sockets] of userSockets.entries()) {
      for (const client of sockets) {
        if (
          client.isAlive === false ||
          client.readyState === WebSocket.CLOSING ||
          client.readyState === WebSocket.CLOSED
        ) {
          removeUserSocket(uid, client);
          try {
            client.terminate();
          } catch {}
          continue;
        }
        client.isAlive = false;
        try {
          client.ping();
        } catch {
          removeUserSocket(uid, client);
          try {
            client.terminate();
          } catch {}
        }
      }
    }
  }, 30000);
  heartbeatTimer.unref();

  return wss;
}

export function closeWebSocketServer(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  for (const [, sockets] of userSockets.entries()) {
    for (const client of sockets) {
      try {
        client.terminate();
      } catch {}
    }
  }
  userSockets.clear();
  if (wssInstance) {
    try {
      wssInstance.close();
    } catch {}
    wssInstance = null;
  }
}

export function pushToUser(userId: number, payload: Record<string, any>): void {
  const sockets = userSockets.get(userId);
  if (!sockets || sockets.size === 0) return;

  const serialized = JSON.stringify(payload);
  for (const client of sockets) {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(serialized);
      } catch {
        removeUserSocket(userId, client);
      }
    } else if (client.readyState === WebSocket.CLOSING || client.readyState === WebSocket.CLOSED) {
      removeUserSocket(userId, client);
    }
  }
}

export function pushToUsers(userIds: number[], payload: Record<string, any>): void {
  const unique = new Set(userIds);
  for (const uid of unique) {
    pushToUser(uid, payload);
  }
}
