#!/usr/bin/env node
/**
 * The CLI and the MCP server read the bridge's token file and send it as
 * `Authorization: Bearer <token>` on every request. The file is read per
 * request, so a long-running MCP server follows a bridge restart.
 *
 * XDG_RUNTIME_DIR points at a temp dir before the clients are imported, so the
 * test never reads the user's real token file.
 */

import { createServer } from "http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const PORT = 19910;
const runtimeDir = mkdtempSync(join(tmpdir(), "tb-client-token-"));
process.env.XDG_RUNTIME_DIR = runtimeDir;
process.env.TB_BRIDGE_HOST = "127.0.0.1";
process.env.TB_BRIDGE_PORT = String(PORT);
delete process.env.TB_AUTH_TOKEN;
const tokenDir = join(runtimeDir, "thunderbird-cli");
const tokenPath = join(tokenDir, `bridge-${PORT}.token`);

const cli = await import("../cli/src/client.js");
const mcp = await import("../mcp/src/client.js");

let passed = 0, failed = 0;
function test(name, ok, detail = "") {
  if (ok) { passed++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else { failed++; console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? `\n    ${detail}` : ""}`); }
}

const seen = [];
const server = createServer((req, res) => {
  seen.push(req.headers);
  res.setHeader("Content-Type", "application/json");
  if (req.headers.authorization !== "Bearer good-token-1" && req.headers.authorization !== "Bearer good-token-2") {
    res.writeHead(401);
    res.end(JSON.stringify({ error: `Missing or wrong bridge token (see ${tokenPath})`, code: "UNAUTHORIZED" }));
    return;
  }
  res.writeHead(200);
  res.end(JSON.stringify({ ok: true }));
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

try {
  for (const [name, client] of [["CLI", cli], ["MCP", mcp]]) {
    console.log(`\n\x1b[1m${name} client\x1b[0m`);
    rmSync(tokenDir, { recursive: true, force: true });

    let err = null;
    try { await client.api("GET", "/health"); } catch (e) { err = e; }
    test("without a token file the bridge's 401 surfaces as UNAUTHORIZED", err?.code === "UNAUTHORIZED", String(err?.code));
    test("the error names the token file", err?.message.includes(tokenPath), err?.message);

    mkdirSync(tokenDir, { recursive: true, mode: 0o700 });
    writeFileSync(tokenPath, "good-token-1", { mode: 0o600 });
    seen.length = 0;
    await client.api("GET", "/health");
    test("it sends the token from the file as a Bearer header", seen[0]?.authorization === "Bearer good-token-1");
    test("it sends no Origin header", seen[0]?.origin === undefined);
    test("it sends Host 127.0.0.1:<port>", seen[0]?.host === `127.0.0.1:${PORT}`, seen[0]?.host);

    writeFileSync(tokenPath, "good-token-2\n", { mode: 0o600 });
    seen.length = 0;
    await client.api("GET", "/health");
    test("it rereads the file per request (bridge restart), trailing newline ignored",
      seen[0]?.authorization === "Bearer good-token-2", seen[0]?.authorization);

    process.env.TB_AUTH_TOKEN = "good-token-1";
    seen.length = 0;
    await client.api("GET", "/health");
    test("TB_AUTH_TOKEN overrides the file", seen[0]?.authorization === "Bearer good-token-1");
    delete process.env.TB_AUTH_TOKEN;
  }
} finally {
  server.close();
  rmSync(runtimeDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
