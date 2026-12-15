/**
 * Where the bridge keeps its per-start secret, and how a client finds it.
 *
 * Copy of the path logic in bridge/auth.js (kept in sync with cli/src/token.js;
 * test/bridge-auth.test.mjs checks that all three agree).
 */

import { readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";

export function tokenFilePath({ env, port, home }) {
  const base = env.XDG_RUNTIME_DIR || env.XDG_STATE_HOME || join(home, ".local", "state");
  return join(base, "thunderbird-cli", `bridge-${port}.token`);
}

/**
 * The token to send: TB_AUTH_TOKEN, else the bridge's token file (read per
 * call, so a long-running client follows a bridge restart), else the config
 * file's authToken; null when none is set.
 */
export function resolveToken({ port, configToken = null, env = process.env, home = homedir() }) {
  if (env.TB_AUTH_TOKEN) return env.TB_AUTH_TOKEN;
  try {
    const fromFile = readFileSync(tokenFilePath({ env, port, home }), "utf-8").trim();
    if (fromFile) return fromFile;
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  return configToken;
}
