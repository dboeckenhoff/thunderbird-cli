#!/usr/bin/env node
/**
 * Unit tests for scripts/ws-port.mjs
 *
 * `npm run build:xpi -- --ws-port <n>` builds an extension that connects to a
 * bridge on another WebSocket port, so a second Thunderbird can be tested next
 * to a running one. The default build must keep connecting to 7701.
 */

import { readFileSync } from "fs";
import { withWsPort, parseWsPortArg, DEFAULT_WS_PORT } from "../scripts/ws-port.mjs";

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
function testThrows(name, fn) {
  try {
    fn();
    failed++;
    console.log(`  \x1b[31m✗\x1b[0m ${name} (did not throw)`);
  } catch {
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  }
}

const background = readFileSync(new URL("../extension/src/background.js", import.meta.url), "utf-8");

console.log("\n\x1b[1mwithWsPort\x1b[0m");
test("the shipped background script connects to the default port",
  background.includes(`const WS_URL = "ws://127.0.0.1:${DEFAULT_WS_PORT}";`), true);
test("the default port is 7701", DEFAULT_WS_PORT, 7701);
test("another port replaces the URL constant",
  withWsPort(background, 7711).includes('const WS_URL = "ws://127.0.0.1:7711";'), true);
test("another port leaves no reference to the default port",
  withWsPort(background, 7711).includes("127.0.0.1:7701"), false);
test("the default port returns the source unchanged",
  withWsPort(background, 7701) === background, true);
testThrows("a source without the URL constant is refused",
  () => withWsPort("const X = 1;", 7711));
testThrows("a port out of range is refused", () => withWsPort(background, 70000));
testThrows("a non-integer port is refused", () => withWsPort(background, 77.5));

console.log("\n\x1b[1mparseWsPortArg\x1b[0m");
test("no flag gives the default port", parseWsPortArg(["node", "build"]), DEFAULT_WS_PORT);
test("--ws-port <n> gives n", parseWsPortArg(["node", "build", "--ws-port", "7711"]), 7711);
testThrows("--ws-port without a number is refused",
  () => parseWsPortArg(["node", "build", "--ws-port"]));
testThrows("--ws-port with text is refused",
  () => parseWsPortArg(["node", "build", "--ws-port", "abc"]));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
