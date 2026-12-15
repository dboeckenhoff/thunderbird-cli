/**
 * The WebSocket port the extension connects to is fixed in background.js
 * (WS_URL). A build for another port rewrites that one constant in the packaged
 * copy, so a second Thunderbird with a test profile can talk to a test bridge
 * (`node bridge/bridge.js --port 7710 --ws-port 7711`) while the everyday
 * extension keeps using 7701. A build-time value needs no new permission, which
 * a runtime setting (storage) would.
 */

export const DEFAULT_WS_PORT = 7701;

const WS_URL_LINE = /^const WS_URL = "ws:\/\/127\.0\.0\.1:(\d+)";$/m;

function checkPort(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`ws port must be an integer from 1 to 65535, got ${port}`);
  }
}

export function withWsPort(source, port) {
  checkPort(port);
  const matches = source.match(new RegExp(WS_URL_LINE.source, "gm")) || [];
  if (matches.length !== 1) {
    throw new Error(`expected exactly one WS_URL constant in background.js, found ${matches.length}`);
  }
  return source.replace(WS_URL_LINE, `const WS_URL = "ws://127.0.0.1:${port}";`);
}

export function parseWsPortArg(argv) {
  const i = argv.indexOf("--ws-port");
  if (i === -1) return DEFAULT_WS_PORT;
  const raw = argv[i + 1];
  if (raw === undefined || !/^\d+$/.test(raw)) {
    throw new Error(`--ws-port needs a port number, got ${raw}`);
  }
  const port = Number(raw);
  checkPort(port);
  return port;
}
