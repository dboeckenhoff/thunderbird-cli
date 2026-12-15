/**
 * Trust checks for the bridge: who may call the HTTP side, who may connect as
 * the extension, and where the per-start secret lives.
 *
 * The path logic is copied in cli/src/token.js and mcp/src/token.js (the three
 * packages are published separately); test/bridge-auth.test.mjs checks that
 * all three agree.
 */

import { createHash, timingSafeEqual } from "crypto";
import {
  chmodSync, closeSync, fchmodSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync,
} from "fs";
import { dirname, join } from "path";

export function tokenFilePath({ env, port, home }) {
  // XDG_RUNTIME_DIR is per-user, mode 0700 and cleared at logout (XDG Base
  // Directory spec). Without it, fall back to the user's state directory.
  const base = env.XDG_RUNTIME_DIR || env.XDG_STATE_HOME || join(home, ".local", "state");
  return join(base, "thunderbird-cli", `bridge-${port}.token`);
}

export function hostAllowed(host, port) {
  if (typeof host !== "string") return false;
  const h = host.toLowerCase();
  return h === `127.0.0.1:${port}` || h === `localhost:${port}`;
}

// The uuid in moz-extension://<uuid> is "randomly generated for every browser
// instance" (MDN, manifest.json/web_accessible_resources), so it cannot be pinned.
const EXTENSION_ORIGIN = /^moz-extension:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isExtensionOrigin(origin) {
  return typeof origin === "string" && EXTENSION_ORIGIN.test(origin);
}

export function tokenMatches(authorization, token) {
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return false;
  // Hash both sides so the comparison is constant-time regardless of length.
  const a = createHash("sha256").update(authorization.slice("Bearer ".length)).digest();
  const b = createHash("sha256").update(token).digest();
  return timingSafeEqual(a, b);
}

function hexIPv4(address, endianness) {
  const bytes = address.split(".").map((n) => Number(n));
  if (endianness === "LE") bytes.reverse();
  return bytes.map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function hexPort(port) {
  return port.toString(16).padStart(4, "0").toUpperCase();
}

/**
 * uid of the process owning the client end of a loopback TCP connection, from
 * the text of Linux /proc/net/tcp; null when the connection is not listed.
 * Columns: sl local_address rem_address st tx_queue:rx_queue tr:tm->when retrnsmt uid ...
 */
export function loopbackPeerUid(procNetTcp, { peerAddress, peerPort, localPort, endianness }) {
  const local = `${hexIPv4(peerAddress, endianness)}:${hexPort(peerPort)}`;
  const remote = `${hexIPv4("127.0.0.1", endianness)}:${hexPort(localPort)}`;
  for (const line of procNetTcp.split("\n").slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols[1] === local && cols[2] === remote) return Number(cols[7]);
  }
  return null;
}

/**
 * Write the token to a file only the user can read. The directory is created
 * 0700; an existing one must be a real directory owned by the user.
 */
export function writeTokenFile(path, token) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory()) throw new Error(`${dir} is not a directory`);
  if (process.getuid && st.uid !== process.getuid()) throw new Error(`${dir} is not owned by this user`);
  chmodSync(dir, 0o700);
  try { unlinkSync(path); } catch (e) { if (e.code !== "ENOENT") throw e; }
  const fd = openSync(path, "wx", 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, token);
  } finally {
    closeSync(fd);
  }
}

/** Remove the token file if it still holds this bridge's token. */
export function removeTokenFile(path, token) {
  try {
    if (readFileSync(path, "utf-8") === token) unlinkSync(path);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}
