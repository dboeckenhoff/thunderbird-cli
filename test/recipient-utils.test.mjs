#!/usr/bin/env node
/**
 * Unit tests for extension/src/recipient-utils.js
 *
 * `tb reply --cc` adds recipients to the reply Thunderbird builds. The extension
 * appends them to whatever Cc the reply already carries (reply-all fills it), so
 * neither list may be lost. These tests pin the copy inlined in background.js.
 */

import { appendRecipients } from "../extension/src/recipient-utils.js";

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

console.log("\n\x1b[1mappendRecipients\x1b[0m");
test("empty reply Cc takes the added string",
  appendRecipients([], "a@x, b@y"), ["a@x, b@y"]);
test("undefined reply Cc takes the added string",
  appendRecipients(undefined, "a@x"), ["a@x"]);
test("reply-all Cc keeps its entries and gains the added ones",
  appendRecipients(["\"Hirsch, Matthias\" <m@x>"], "c@z"),
  ["\"Hirsch, Matthias\" <m@x>", "c@z"]);
test("a string reply Cc is kept as one entry",
  appendRecipients("m@x", ["c@z"]), ["m@x", "c@z"]);
test("an added array is appended element by element",
  appendRecipients(["m@x"], ["c@z", "d@w"]), ["m@x", "c@z", "d@w"]);
test("contact objects in the reply Cc are kept as they are",
  appendRecipients([{ id: "k1", type: "contact" }], "c@z"),
  [{ id: "k1", type: "contact" }, "c@z"]);
test("nothing added leaves the reply Cc unchanged",
  appendRecipients(["m@x"], undefined), ["m@x"]);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
