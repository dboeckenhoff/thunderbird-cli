#!/usr/bin/env node
/**
 * Trust-model tests for bridge/bridge.js — runs the real bridge on test ports.
 *
 * The HTTP side needs the per-start secret from the token file on every route
 * except /bridge/status, refuses browser requests (Origin header, OPTIONS) and
 * foreign Host headers. The WebSocket side accepts only a moz-extension://
 * origin and only one extension at a time.
 *
 * XDG_RUNTIME_DIR points at a temp dir, so the test never touches the user's
 * real runtime dir or a running bridge.
 */

import { spawn } from "child_process";
import { mkdtempSync, readFileSync, statSync, existsSync, rmSync } from "fs";
import { request } from "http";
import { tmpdir } from "os";
import { join } from "path";
import { fileURLToPath } from "url";
import { WebSocket } from "ws";
import {
  tokenFilePath, hostAllowed, isExtensionOrigin, tokenMatches, loopbackPeerUid,
} from "../bridge/auth.js";
import { tokenFilePath as cliTokenFilePath } from "../cli/src/token.js";
import { tokenFilePath as mcpTokenFilePath } from "../mcp/src/token.js";

const BRIDGE = fileURLToPath(new URL("../bridge/bridge.js", import.meta.url));
const PORT = 19900;
const WS_PORT = 19901;
const EXT_ORIGIN = "moz-extension://2c127fa4-62c7-7e4f-90e5-472b45eecfdc";

let passed = 0, failed = 0;
function test(name, ok, detail = "") {
  if (ok) { passed++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { failed++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? `\n    ${detail}` : ""}`); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startBridge(runtimeDir, port = PORT, wsPort = WS_PORT) {
  const env = { ...process.env, XDG_RUNTIME_DIR: runtimeDir };
  const proc = spawn("node", [BRIDGE, "--port", String(port), "--ws-port", String(wsPort)], { env });
  proc.log = "";
  proc.stdout.on("data", (d) => { proc.log += d; });
  proc.stderr.on("data", (d) => { proc.log += d; });
  proc.exited = new Promise((r) => proc.on("exit", (code) => r(code)));
  return proc;
}

async function waitFor(pred, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await pred()) return true; await sleep(50); }
  return false;
}

function http(method, path, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: PORT, method, path, headers }, (res) => {
      let data = "";
      res.on("data", (c) => { data += c; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function connectWs(origin) {
  return new Promise((resolve) => {
    const opts = origin === undefined ? {} : { origin };
    const ws = new WebSocket(`ws://127.0.0.1:${WS_PORT}`, opts);
    ws.on("open", () => resolve({ ws, open: true }));
    ws.on("unexpected-response", (_req, res) => resolve({ ws, open: false, status: res.statusCode }));
    ws.on("error", () => resolve({ ws, open: false }));
  });
}

function mockExtension(ws) {
  ws.on("message", (d) => {
    const r = JSON.parse(d.toString());
    ws.send(JSON.stringify({ id: r.id, result: { path: r.path, method: r.method } }));
  });
}

// ─── Unit: token file location ─────────────────────────────────────

console.log("\n\x1b[1mtoken file location\x1b[0m");
const home = "/home/u";
test("XDG_RUNTIME_DIR wins",
  tokenFilePath({ env: { XDG_RUNTIME_DIR: "/run/user/1" }, port: 7700, home }) ===
  "/run/user/1/thunderbird-cli/bridge-7700.token");
test("without XDG_RUNTIME_DIR the state dir is used",
  tokenFilePath({ env: {}, port: 7700, home }) === "/home/u/.local/state/thunderbird-cli/bridge-7700.token");
test("XDG_STATE_HOME is honoured",
  tokenFilePath({ env: { XDG_STATE_HOME: "/s" }, port: 7700, home }) === "/s/thunderbird-cli/bridge-7700.token");
test("the file name carries the port, so two bridges never share one file",
  tokenFilePath({ env: {}, port: 17700, home }).endsWith("bridge-17700.token"));
for (const env of [{ XDG_RUNTIME_DIR: "/r" }, {}, { XDG_STATE_HOME: "/s" }]) {
  const args = { env, port: 7700, home };
  test(`bridge, CLI and MCP agree on the path for ${JSON.stringify(env)}`,
    tokenFilePath(args) === cliTokenFilePath(args) && tokenFilePath(args) === mcpTokenFilePath(args));
}

// ─── Unit: request checks ──────────────────────────────────────────

console.log("\n\x1b[1mrequest checks\x1b[0m");
test("127.0.0.1:<port> is an allowed Host", hostAllowed("127.0.0.1:7700", 7700));
test("localhost:<port> is an allowed Host", hostAllowed("localhost:7700", 7700));
test("LOCALHOST:<port> is an allowed Host", hostAllowed("LOCALHOST:7700", 7700));
test("another port is refused", !hostAllowed("127.0.0.1:7701", 7700));
test("a DNS name is refused", !hostAllowed("evil.example:7700", 7700));
test("a missing Host is refused", !hostAllowed(undefined, 7700));
test("a moz-extension origin is the extension", isExtensionOrigin(EXT_ORIGIN));
test("a web origin is not", !isExtensionOrigin("https://evil.example"));
test("a lookalike is not", !isExtensionOrigin("moz-extension://x.evil.example"));
test("a missing origin is not", !isExtensionOrigin(undefined));
test("the null origin is not", !isExtensionOrigin("null"));
test("Bearer <token> matches", tokenMatches("Bearer abc", "abc"));
test("a wrong token does not", !tokenMatches("Bearer abd", "abc"));
test("a prefix does not", !tokenMatches("Bearer ab", "abc"));
test("a missing header does not", !tokenMatches(undefined, "abc"));
test("the bare token without the scheme does not", !tokenMatches("abc", "abc"));

console.log("\n\x1b[1mloopback peer uid (Linux /proc/net/tcp)\x1b[0m");
const PROC_NET_TCP = [
  "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
  "   0: 0100007F:4DAD 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 11 1 0 100 0 0 10 0",
  "   1: 0100007F:4DAD 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 12 1 0 20 4 30 10 -1",
  "   2: 0100007F:C350 0100007F:4DAD 01 00000000:00000000 00:00000000 00000000  2001        0 13 1 0 20 4 30 10 -1",
].join("\n");
test("the client side of the connection gives the peer's uid",
  loopbackPeerUid(PROC_NET_TCP, { peerAddress: "127.0.0.1", peerPort: 0xC350, localPort: 0x4DAD, endianness: "LE" }) === 2001);
test("an unknown connection gives null",
  loopbackPeerUid(PROC_NET_TCP, { peerAddress: "127.0.0.1", peerPort: 0xC351, localPort: 0x4DAD, endianness: "LE" }) === null);

// ─── Live: the real bridge on test ports ───────────────────────────

const runtimeDir = mkdtempSync(join(tmpdir(), "tb-bridge-auth-"));
const tokenPath = join(runtimeDir, "thunderbird-cli", `bridge-${PORT}.token`);
const bridge = startBridge(runtimeDir);
let ext;
try {
  console.log("\n\x1b[1mtoken file\x1b[0m");
  test("the bridge writes the token file", await waitFor(() => existsSync(tokenPath)), bridge.log);
  const token = readFileSync(tokenPath, "utf-8");
  test("the token has 256 bits from a CSPRNG (43 base64url chars)", /^[A-Za-z0-9_-]{43}$/.test(token));
  test("the file is readable by the user only (0600)", (statSync(tokenPath).mode & 0o777) === 0o600);
  test("its directory is private (0700)", (statSync(join(runtimeDir, "thunderbird-cli")).mode & 0o777) === 0o700);

  console.log("\n\x1b[1mHTTP\x1b[0m");
  const status = await http("GET", "/bridge/status");
  test("/bridge/status answers without the secret", status.status === 200, status.body);
  test("/bridge/status reveals only running/connected",
    JSON.stringify(Object.keys(JSON.parse(status.body)).sort()) === '["bridge","extension"]', status.body);

  const noAuth = await http("GET", "/health");
  test("a request without the secret gets 401", noAuth.status === 401, noAuth.body);
  test("the 401 names the token file", noAuth.body.includes(tokenPath), noAuth.body);
  test("the 401 never carries the token", !noAuth.body.includes(token));
  test("the 401 has code UNAUTHORIZED", JSON.parse(noAuth.body).code === "UNAUTHORIZED");
  const wrong = await http("GET", "/health", { Authorization: "Bearer " + "x".repeat(43) });
  test("a wrong secret gets 401", wrong.status === 401);

  const opts = await http("OPTIONS", "/health", { Authorization: `Bearer ${token}` });
  test("OPTIONS gets 403", opts.status === 403, `status ${opts.status}`);
  const all = [status, noAuth, wrong, opts];
  test("no response carries an Access-Control-* header",
    all.every((r) => !Object.keys(r.headers).some((h) => h.startsWith("access-control-"))));

  const withOrigin = await http("GET", "/health", { Authorization: `Bearer ${token}`, Origin: "https://evil.example" });
  test("a request with an Origin header gets 403, even with the secret", withOrigin.status === 403, withOrigin.body);
  const nullOrigin = await http("GET", "/bridge/status", { Origin: "null" });
  test("a status request with an Origin header gets 403", nullOrigin.status === 403);
  const rebound = await http("GET", "/health", { Authorization: `Bearer ${token}`, Host: `evil.example:${PORT}` });
  test("a foreign Host header gets 403", rebound.status === 403, rebound.body);
  const reboundStatus = await http("GET", "/bridge/status", { Host: `evil.example:${PORT}` });
  test("a foreign Host header on /bridge/status gets 403", reboundStatus.status === 403);

  console.log("\n\x1b[1mWebSocket\x1b[0m");
  const none = await connectWs(undefined);
  test("a client without an Origin is refused", !none.open, `status ${none.status}`);
  const web = await connectWs("https://evil.example");
  test("a web-page origin is refused", !web.open, `status ${web.status}`);
  ext = await connectWs(EXT_ORIGIN);
  test("a moz-extension origin is accepted", ext.open, bridge.log);
  if (ext.open) mockExtension(ext.ws);
  const second = await connectWs("moz-extension://00000000-0000-0000-0000-000000000000");
  test("a second extension is refused while one is connected", !second.open, `status ${second.status}`);
  const stillThere = await http("GET", "/health", { Authorization: `Bearer ${token}` });
  test("the first extension still serves requests", stillThere.status === 200 &&
    JSON.parse(stillThere.body).path === "/health", stillThere.body);
  const conn = JSON.parse((await http("GET", "/bridge/status")).body);
  test("/bridge/status reports the extension connected", conn.extension === "connected");

  ext.ws.close();
  await waitFor(async () => JSON.parse((await http("GET", "/bridge/status")).body).extension === "disconnected");
  const again = await connectWs(EXT_ORIGIN);
  test("after it disconnects, an extension can connect again", again.open);
  again.ws.close();

  console.log("\n\x1b[1mlifecycle\x1b[0m");
  const dup = startBridge(runtimeDir);
  const dupCode = await Promise.race([dup.exited, sleep(5000).then(() => "still running")]);
  if (dupCode === "still running") dup.kill();
  test("a second bridge on the same ports exits", dupCode !== "still running" && dupCode !== 0, `exit ${dupCode}`);
  test("and leaves the first bridge's token file alone",
    existsSync(tokenPath) && readFileSync(tokenPath, "utf-8") === token);
  test("the bridge never prints the token", !bridge.log.includes(token) && !dup.log.includes(token));
  test("the bridge logs where the token file is", bridge.log.includes(tokenPath), bridge.log);

  bridge.kill("SIGTERM");
  await bridge.exited;
  test("SIGTERM removes the token file", !existsSync(tokenPath));
} finally {
  if (bridge.exitCode === null) bridge.kill("SIGKILL");
  rmSync(runtimeDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
