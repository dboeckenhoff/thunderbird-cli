#!/usr/bin/env node
/**
 * Unit tests for extension/src/auth-headers.js
 *
 * A reader of `tb read` decides whether a sender is who the From header claims by the
 * receiving server's Authentication-Results header (dkim/dmarc pass). The extension passes
 * that header through, top-most first, and nothing else from the message's headers.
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

test("passes the Authentication-Results values through in their order",
  authHeaders({ headers: { "authentication-results": [TOP, LOWER], subject: ["Hi"] } }),
  { "authentication-results": [TOP, LOWER] });

test("passes no other header",
  Object.keys(authHeaders({ headers: { "authentication-results": [TOP], received: ["x"] } })),
  ["authentication-results"]);

test("a message without the header yields an empty list",
  authHeaders({ headers: { subject: ["Hi"] } }),
  { "authentication-results": [] });

test("a message part without headers yields an empty list",
  authHeaders({}),
  { "authentication-results": [] });

test("a missing message part yields an empty list",
  authHeaders(null),
  { "authentication-results": [] });

test("drops values that are not strings",
  authHeaders({ headers: { "authentication-results": [TOP, 7, null] } }),
  { "authentication-results": [TOP] });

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
