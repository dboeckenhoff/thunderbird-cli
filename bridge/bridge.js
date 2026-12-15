#!/usr/bin/env node

/**
 * Thunderbird AI Bridge Server
 *
 * HTTP server (port 7700) for CLI requests.
 * WebSocket server (port 7701) for Thunderbird extension.
 * Forwards: CLI HTTP → WebSocket → Extension → response.
 *
 * Usage: node bridge.js [--port 7700] [--ws-port 7701]
 *
 * Environment variables:
 *   TB_BRIDGE_TIMEOUT  default per-request timeout in ms (default: 120000)
 *
 * Per-request override: HTTP clients can pass `X-TB-Timeout: <ms>` header.
 *
 * Trust model (see SPEC.md "Bridge trust model"):
 *   HTTP: every route except /bridge/status needs `Authorization: Bearer <token>`.
 *     The token is created at start and written to a file only the user can
 *     read: $XDG_RUNTIME_DIR/thunderbird-cli/bridge-<port>.token (fallback
 *     $XDG_STATE_HOME or ~/.local/state). Requests with an Origin header,
 *     OPTIONS requests and Host headers other than 127.0.0.1/localhost:<port>
 *     are refused.
 *   WebSocket: only a moz-extension:// origin, one connection at a time, and on
 *     Linux only a peer owned by the same user.
 */

import { createServer } from "http";
import { WebSocketServer } from "ws";
import { randomBytes, randomUUID } from "crypto";
import { readFileSync } from "fs";
import { endianness, homedir } from "os";
import {
  hostAllowed, isExtensionOrigin, loopbackPeerUid, removeTokenFile, tokenFilePath,
  tokenMatches, writeTokenFile,
} from "./auth.js";

const HTTP_PORT = parseInt(process.argv.find((_, i, a) => a[i - 1] === "--port") || "7700");
const WS_PORT = parseInt(process.argv.find((_, i, a) => a[i - 1] === "--ws-port") || "7701");
const DEFAULT_TIMEOUT = parseInt(process.env.TB_BRIDGE_TIMEOUT || "120000");

const TOKEN = randomBytes(32).toString("base64url");
const TOKEN_FILE = tokenFilePath({ env: process.env, port: HTTP_PORT, home: homedir() });

let extensionSocket = null;
const pending = new Map(); // id → { resolve, reject, timer }

// ─── WebSocket Server (for extension) ───────────────────────────────

/**
 * Linux only: the uid owning the client end of the connection. Another user's
 * process could otherwise pose as the extension by sending a moz-extension
 * Origin header, which only browsers are prevented from forging.
 * Returns undefined where /proc/net/tcp does not exist (other OSes).
 */
function peerUid(socket) {
  let table;
  try {
    table = readFileSync("/proc/net/tcp", "utf-8");
  } catch {
    return undefined;
  }
  return loopbackPeerUid(table, {
    peerAddress: socket.remoteAddress.replace(/^::ffff:/, ""),
    peerPort: socket.remotePort,
    localPort: WS_PORT,
    endianness: endianness(),
  });
}

function refuseExtension(info) {
  if (!hostAllowed(info.req.headers.host, WS_PORT)) return [403, "Host not allowed"];
  if (!isExtensionOrigin(info.origin)) return [403, "Origin not allowed"];
  if (extensionSocket) return [409, "An extension is already connected"];
  const uid = peerUid(info.req.socket);
  if (uid !== undefined && process.getuid && uid !== process.getuid()) {
    return [403, "Peer belongs to another user"];
  }
  return null;
}

const wss = new WebSocketServer({
  host: "127.0.0.1",
  port: WS_PORT,
  verifyClient: (info, done) => {
    const refusal = refuseExtension(info);
    if (refusal) {
      console.log(`[bridge] Refused WebSocket client: ${refusal[1]} (origin ${JSON.stringify(info.origin ?? null)})`);
      done(false, refusal[0], refusal[1]);
    } else {
      done(true);
    }
  },
});

wss.on("connection", (ws) => {
  if (extensionSocket) {
    // Two handshakes passed verifyClient before either connected.
    ws.close(1008, "An extension is already connected");
    return;
  }
  console.log("[bridge] Extension connected");
  extensionSocket = ws;

  ws.on("message", (data) => {
    try {
      const msg = JSON.parse(data.toString());
      const p = pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) {
          p.reject(msg.error);
        } else {
          p.resolve(msg.result);
        }
      }
    } catch (e) {
      console.error("[bridge] Bad message from extension:", e.message);
    }
  });

  ws.on("close", () => {
    console.log("[bridge] Extension disconnected");
    if (extensionSocket === ws) extensionSocket = null;
  });
});

// ─── Forward request to extension ───────────────────────────────────

function forwardToExtension(method, path, body, timeoutMs = DEFAULT_TIMEOUT) {
  return new Promise((resolve, reject) => {
    if (!extensionSocket || extensionSocket.readyState !== 1) {
      reject({ message: "Thunderbird extension not connected. Is Thunderbird running?" });
      return;
    }
    const id = randomUUID();
    const timer = setTimeout(() => {
      pending.delete(id);
      reject({ message: `Request timed out (${Math.round(timeoutMs / 1000)}s)` });
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    extensionSocket.send(JSON.stringify({ id, method, path, body }));
  });
}

// ─── HTTP Server (for CLI) ──────────────────────────────────────────

function reply(res, status, payload) {
  res.writeHead(status);
  res.end(JSON.stringify(payload));
}

const httpServer = createServer(async (req, res) => {
  // No Access-Control-* headers: browsers must not read any answer.
  res.setHeader("Content-Type", "application/json");

  // DNS rebinding: a page on a name that resolves to 127.0.0.1 sends that name.
  if (!hostAllowed(req.headers.host, HTTP_PORT)) {
    reply(res, 403, { error: "Host not allowed", code: "FORBIDDEN" });
    return;
  }
  // Browsers send Origin on cross-origin requests; the CLI and MCP server never do.
  if (req.headers.origin !== undefined || req.method === "OPTIONS") {
    reply(res, 403, { error: "Browser requests are not allowed", code: "FORBIDDEN" });
    return;
  }

  // Bridge status endpoint (doesn't need extension or token)
  if (req.url === "/bridge/status") {
    reply(res, 200, {
      bridge: "running",
      extension: extensionSocket ? "connected" : "disconnected",
    });
    return;
  }

  if (!tokenMatches(req.headers.authorization, TOKEN)) {
    reply(res, 401, {
      error: `Missing or wrong bridge token. The bridge writes it to ${TOKEN_FILE} at start; ` +
        "tb and tb-mcp read it from there (same user, same XDG_RUNTIME_DIR, same --port).",
      code: "UNAUTHORIZED",
    });
    return;
  }

  // Read body
  let body = "";
  for await (const chunk of req) body += chunk;

  let parsedBody = null;
  if (body.trim()) {
    try {
      parsedBody = JSON.parse(body);
    } catch (e) {
      reply(res, 400, { error: "Invalid JSON body" });
      return;
    }
  }

  // Per-request timeout override via X-TB-Timeout header
  let timeoutMs = DEFAULT_TIMEOUT;
  const headerTimeout = req.headers["x-tb-timeout"];
  if (headerTimeout) {
    const parsed = parseInt(headerTimeout);
    if (parsed > 0) timeoutMs = parsed;
  }

  // Forward to extension
  try {
    const result = await forwardToExtension(req.method, req.url, parsedBody, timeoutMs);
    reply(res, 200, result);
  } catch (err) {
    const status = err.message?.includes("not connected") ? 503 : 500;
    reply(res, status, { error: err.message || "Unknown error" });
  }
});

// ─── Start: listen on both ports, then publish the token ────────────

function listening(server, ...args) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    if (args.length) server.listen(...args, resolve);
    else server.once("listening", resolve);
  });
}

try {
  await Promise.all([listening(wss), listening(httpServer, HTTP_PORT, "127.0.0.1")]);
} catch (err) {
  // Another bridge holds the ports: leave its token file alone.
  console.error(`[bridge] Cannot listen: ${err.message}`);
  process.exit(1);
}

writeTokenFile(TOKEN_FILE, TOKEN);
process.on("exit", () => removeTokenFile(TOKEN_FILE, TOKEN));
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(0));

console.log(`[bridge] HTTP server on http://127.0.0.1:${HTTP_PORT}`);
console.log(`[bridge] WebSocket server on ws://127.0.0.1:${WS_PORT}`);
console.log(`[bridge] Token file: ${TOKEN_FILE} (read by tb and tb-mcp; never printed)`);
console.log(`[bridge] Default timeout: ${DEFAULT_TIMEOUT}ms (override via TB_BRIDGE_TIMEOUT env or X-TB-Timeout header)`);
console.log(`[bridge] Waiting for Thunderbird extension to connect...`);
