#!/usr/bin/env node
/**
 * Unit tests for extension/src/compose-utils.js, against a fake `messenger`.
 *
 * finishCompose: a compose route opens a window, then sends it, keeps it open,
 * or saves it as a draft and closes it. A step that fails must not leave the
 * window behind (dotagents#933).
 *
 * sendDraft: `tb send-draft <id>` sends a saved draft. It refuses anything not
 * in a Drafts folder, refuses when the window would send from another address
 * than the draft's, and moves the draft to Trash only after the send succeeded.
 *
 * The last block checks that background.js carries the same code (MV2
 * background scripts cannot import modules, so the code is inlined there).
 */

import { readFileSync } from "fs";
import { finishCompose, sendDraft, isDraftsFolder, emailOf } from "../extension/src/compose-utils.js";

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
async function rejection(promise) {
  try { await promise; return null; } catch (e) { return e.message; }
}

// A fake messenger that records calls; `fail` names the call that throws.
function fakeMessenger({ fail = null, message = null, from = "Test Sender <sender@example.com>" } = {}) {
  const calls = [];
  const step = (name, value) => async (...args) => {
    calls.push([name, ...args]);
    if (fail === name) throw new Error(`${name} failed`);
    return typeof value === "function" ? value(...args) : value;
  };
  return {
    calls,
    compose: {
      beginNew: step("beginNew", { id: 42 }),
      sendMessage: step("sendMessage", { mode: "sendNow", headerMessageId: "abc@example.com" }),
      saveMessage: step("saveMessage", { mode: "draft", messages: [{ id: 9 }] }),
      getComposeDetails: step("getComposeDetails", { from }),
    },
    tabs: { remove: step("tabs.remove", undefined) },
    messages: {
      get: step("messages.get", message),
      delete: step("messages.delete", undefined),
    },
  };
}
const names = (m) => m.calls.map((c) => c[0]);

console.log("\n\x1b[1mfinishCompose\x1b[0m");
{
  const m = fakeMessenger();
  const r = await finishCompose(m, 42, { mode: "draft" });
  test("draft: saves, then closes the window", names(m), ["saveMessage", "tabs.remove"]);
  test("draft: reports draft_saved", r, { success: true, action: "draft_saved" });
}
{
  const m = fakeMessenger();
  const r = await finishCompose(m, 42, { mode: "send" });
  test("send: sends now and does not close the window itself", names(m), ["sendMessage"]);
  test("send: passes sendNow", m.calls[0][2], { mode: "sendNow" });
  test("send: reports sent with the header message id", r,
    { success: true, action: "sent", headerMessageId: "abc@example.com" });
}
{
  const m = fakeMessenger();
  const r = await finishCompose(m, 42, { mode: "open" });
  test("open: leaves the window open", names(m), []);
  test("open: reports the tab", r, { success: true, action: "draft_opened", tabId: 42 });
}
{
  const m = fakeMessenger();
  const err = await rejection(finishCompose(m, 42, {
    mode: "draft", prepare: async () => { throw new Error("bad attachment"); },
  }));
  test("a failing preparation step propagates its error", err, "bad attachment");
  test("a failing preparation step closes the window and saves nothing", names(m), ["tabs.remove"]);
}
{
  const m = fakeMessenger({ fail: "saveMessage" });
  const err = await rejection(finishCompose(m, 42, { mode: "draft" }));
  test("a failing save propagates its error", err, "saveMessage failed");
  test("a failing save closes the window", names(m), ["saveMessage", "tabs.remove"]);
}
{
  const m = fakeMessenger({ fail: "sendMessage" });
  const err = await rejection(finishCompose(m, 42, { mode: "send" }));
  test("a failing send propagates its error", err, "sendMessage failed");
  test("a failing send closes the window", names(m), ["sendMessage", "tabs.remove"]);
}
{
  const m = fakeMessenger({ fail: "tabs.remove" });
  const err = await rejection(finishCompose(m, 42, {
    mode: "draft", prepare: async () => { throw new Error("bad attachment"); },
  }));
  test("a close that fails after a failed step keeps the step's error", err, "bad attachment");
}
{
  const m = fakeMessenger();
  const err = await rejection(finishCompose(m, 42, { mode: "sideways" }));
  test("an unknown mode is refused and closes the window", [err, names(m)],
    ["unknown compose mode: sideways", ["tabs.remove"]]);
}

console.log("\n\x1b[1misDraftsFolder / emailOf\x1b[0m");
test("type drafts is a Drafts folder", isDraftsFolder({ type: "drafts" }), true);
test("specialUse drafts is a Drafts folder", isDraftsFolder({ specialUse: ["drafts"] }), true);
test("an inbox is not", isDraftsFolder({ type: "inbox", specialUse: ["inbox"] }), false);
test("a missing folder is not", isDraftsFolder(null), false);
test("emailOf takes the address in angle brackets", emailOf("Test Sender <Sender@Example.com>"), "sender@example.com");
test("emailOf takes a bare address", emailOf(" sender@example.com "), "sender@example.com");
test("emailOf of nothing is empty", emailOf(undefined), "");

console.log("\n\x1b[1msendDraft\x1b[0m");
const draft = {
  id: 7, subject: "Hello", author: "Test Sender <sender@example.com>",
  recipients: ["r@example.org"], ccList: [], bccList: [],
  folder: { accountId: "account1", path: "/Drafts", type: "drafts", specialUse: ["drafts"] },
};
{
  const m = fakeMessenger({ message: draft });
  const r = await sendDraft(m, 7);
  test("opens the draft, checks the sender, sends, then moves the draft to Trash",
    names(m), ["messages.get", "beginNew", "getComposeDetails", "sendMessage", "messages.delete"]);
  test("opens the draft by its id", m.calls[1].slice(1), [7]);
  test("deletes exactly the draft, to Trash (no permanent flag)", m.calls[4].slice(1), [[7]]);
  test("reports what was sent, never a body", r, {
    success: true, action: "sent", headerMessageId: "abc@example.com",
    messageId: 7, subject: "Hello", author: "Test Sender <sender@example.com>",
    recipients: ["r@example.org"], ccList: [], bccList: [], draftRemoved: true,
  });
}
{
  const m = fakeMessenger({ message: { ...draft, folder: { path: "/Inbox", type: "inbox", specialUse: ["inbox"] } } });
  const err = await rejection(sendDraft(m, 7));
  test("a message outside Drafts is refused before any window opens",
    [err, names(m)],
    ["message 7 is not in a Drafts folder (it is in /Inbox); refusing to send it", ["messages.get"]]);
}
{
  const m = fakeMessenger({ message: draft, from: "Other <other@example.com>" });
  const err = await rejection(sendDraft(m, 7));
  test("a window that would send from another address is refused and closed",
    [err, names(m)],
    ["draft 7 is from sender@example.com, but its compose window would send from other@example.com; refusing to send it",
     ["messages.get", "beginNew", "getComposeDetails", "tabs.remove"]]);
}
{
  const m = fakeMessenger({ message: draft, fail: "sendMessage" });
  const err = await rejection(sendDraft(m, 7));
  test("a failed send keeps the draft and closes the window",
    [err, names(m)],
    ["sendMessage failed", ["messages.get", "beginNew", "getComposeDetails", "sendMessage", "tabs.remove"]]);
}
{
  const m = fakeMessenger({ message: draft, fail: "messages.delete" });
  const r = await sendDraft(m, 7);
  test("a draft that cannot be removed after the send is reported, not hidden",
    [r.action, r.draftRemoved, r.draftRemoveError], ["sent", false, "messages.delete failed"]);
}
{
  const m = fakeMessenger({ message: draft });
  const err = await rejection(sendDraft(m, "7"));
  test("a non-integer id is refused", [err, names(m)], ["send-draft needs an integer messageId, got \"7\"", []]);
}

console.log("\n\x1b[1mbackground.js carries the same code\x1b[0m");
const background = readFileSync(new URL("../extension/src/background.js", import.meta.url), "utf-8");
const module = readFileSync(new URL("../extension/src/compose-utils.js", import.meta.url), "utf-8");
function fnSource(src, name) {
  const start = src.search(new RegExp(`^(export )?(async )?function ${name}\\(`, "m"));
  if (start === -1) return null;
  const end = src.indexOf("\n}\n", start);
  return src.slice(start, end + 2).replace(/^export /, "");
}
for (const name of ["finishCompose", "closeAfterFailure", "sendDraft", "isDraftsFolder", "emailOf"]) {
  const inModule = fnSource(module, name);
  test(`${name} in background.js matches the module`, inModule !== null && fnSource(background, name) === inModule, true);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
