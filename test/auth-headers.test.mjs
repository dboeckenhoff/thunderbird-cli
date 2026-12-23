#!/usr/bin/env node
/**
 * Unit tests for extension/src/auth-headers.js
 *
 * A reader of `tb read` decides whether a sender is who the From header claims by what the
 * receiving server wrote: its Authentication-Results header (dkim/dmarc pass), or, on an
 * Exchange server that writes none, its mark for mail of its own organization. A mark counts only
 * from a known server, so the name of the server that received the mail goes with it. The
 * extension passes these three on and nothing else from the message's headers.
 */

import { readFileSync } from "fs";
import { authHeaders } from "../extension/src/auth-headers.js";

let passed = 0, failed = 0;
function test(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { passed++; console.log(`  \x1b[32m✓\x1b[0m ${name}`); }
  else {
    failed++;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`    expected: ${JSON.stringify(expected)}`);
    console.log(`    actual:   ${JSON.stringify(actual)}`);
  }
}

const TOP = "mx.ipp.mpg.de; dkim=pass header.d=ipp.mpg.de; dmarc=pass header.from=ipp.mpg.de";
const LOWER = "evil.example; dmarc=pass header.from=ipp.mpg.de";

const EMPTY = { "authentication-results": [], "x-ms-exchange-organization-authas": [], "received-by": [] };
const RECEIVED = "from Mail-2.example.org (10.0.0.2) by Mail-1.Example.org (10.0.0.1) with Microsoft SMTP Server id 15; Tue";
const EARLIER = "from evil.example by relay.example with ESMTP id 1; Tue";

test("passes the Authentication-Results values through in their order",
  authHeaders({ headers: { "authentication-results": [TOP, LOWER], subject: ["Hi"] } }),
  { ...EMPTY, "authentication-results": [TOP, LOWER] });

test("passes Exchange's mark and the server that received the mail last",
  authHeaders({ headers: { "x-ms-exchange-organization-authas": ["Internal"], received: [RECEIVED, EARLIER] } }),
  { ...EMPTY, "x-ms-exchange-organization-authas": ["Internal"], "received-by": ["mail-1.example.org"] });

test("passes a mark that stands there twice as two marks",
  authHeaders({ headers: { "x-ms-exchange-organization-authas": ["Internal", "Anonymous"] } }),
  { ...EMPTY, "x-ms-exchange-organization-authas": ["Internal", "Anonymous"] });

test("names no server when the last Received header names none",
  authHeaders({ headers: { received: ["from somewhere; Tue", RECEIVED] } }),
  EMPTY);

test("takes the name after `by`, not a comment that looks like one",
  authHeaders({ headers: { received: ["from evil.example (HELO by mail-1.example.org) by mx.other.example with ESMTP; Tue"] } })["received-by"],
  ["mx.other.example"]);

test("passes no other header, and of Received only the server",
  authHeaders({ headers: { "authentication-results": [TOP], received: [RECEIVED], "x-mailer": ["x"] } }),
  { ...EMPTY, "authentication-results": [TOP], "received-by": ["mail-1.example.org"] });

test("a message without the headers yields empty lists",
  authHeaders({ headers: { subject: ["Hi"] } }), EMPTY);

test("a message part without headers yields empty lists", authHeaders({}), EMPTY);

test("a missing message part yields empty lists", authHeaders(null), EMPTY);

test("drops values that are not strings",
  authHeaders({ headers: { "authentication-results": [TOP, 7, null], received: [7], "x-ms-exchange-organization-authas": [null] } }),
  { ...EMPTY, "authentication-results": [TOP] });

console.log("\n\x1b[1mbackground.js carries the same code\x1b[0m");
const background = readFileSync(new URL("../extension/src/background.js", import.meta.url), "utf-8");
const module = readFileSync(new URL("../extension/src/auth-headers.js", import.meta.url), "utf-8");
function fnSource(src, name) {
  const start = src.search(new RegExp(`^(export )?function ${name}\\(`, "m"));
  if (start === -1) return null;
  const end = src.indexOf("\n}\n", start);
  return src.slice(start, end + 2).replace(/^export /, "");
}
const inModule = fnSource(module, "authHeaders");
test("authHeaders in background.js matches the module",
  inModule !== null && fnSource(background, "authHeaders") === inModule, true);

console.log(`\n\x1b[1m${"─".repeat(40)}\x1b[0m`);
console.log(`\x1b[1m${passed} passed, ${failed} failed, ${passed + failed} total\x1b[0m\n`);
process.exit(failed > 0 ? 1 : 0);
