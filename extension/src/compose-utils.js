/**
 * How the compose routes finish a compose window, and `send-draft`.
 * Extracted from background.js so they can be unit-tested outside Thunderbird
 * against a fake `messenger` (same pattern as attachment-utils.js). The MV2
 * background script cannot import ES modules, so background.js inlines the same
 * functions; test/compose-utils.test.mjs fails when the two copies differ.
 */

/**
 * Finish the compose window `tabId` that a route opened: run `prepare`
 * (attachments, Cc), then send it ("send"), leave it open ("open"), or save it
 * as a draft and close it ("draft"). When any step fails, the window is closed
 * before the error propagates, so a failed call never leaves a compose window
 * behind that the user has to close by hand (dotagents#933). Thunderbird
 * closes the window itself after a successful send.
 */
async function finishCompose(m, tabId, { mode, prepare = null }) {
  let result;
  try {
    if (prepare) await prepare();
    if (mode === "send") {
      const sent = await m.compose.sendMessage(tabId, { mode: "sendNow" });
      return { success: true, action: "sent", headerMessageId: sent?.headerMessageId };
    }
    if (mode === "open") return { success: true, action: "draft_opened", tabId };
    if (mode !== "draft") throw new Error(`unknown compose mode: ${mode}`);
    await m.compose.saveMessage(tabId, { mode: "draft" });
    result = { success: true, action: "draft_saved" };
  } catch (err) {
    await closeAfterFailure(m, tabId);
    throw err;
  }
  await m.tabs.remove(tabId);
  return result;
}

// Close a compose window after a failed step. The step's error is the one the
// caller needs, so a failure to close is logged instead of replacing it.
async function closeAfterFailure(m, tabId) {
  try {
    await m.tabs.remove(tabId);
  } catch (closeErr) {
    console.log("[tb-ai] could not close compose window", tabId, closeErr.message);
  }
}

function isDraftsFolder(folder) {
  if (!folder) return false;
  return folder.type === "drafts" ||
    (Array.isArray(folder.specialUse) && folder.specialUse.includes("drafts"));
}

// The bare, lower-cased address of "Name <addr>" or "addr".
function emailOf(address) {
  if (typeof address !== "string") return "";
  const m = address.match(/<([^>]+)>/);
  return (m ? m[1] : address).trim().toLowerCase();
}

/**
 * Send the saved draft `messageId` now. The compose API has no call that opens
 * a draft as itself: compose.beginNew(draftId) opens it as a new message with
 * the draft's recipients, subject, body and attachments (Thunderbird's
 * EditAsNew), so sending does not remove the draft as the Send button in the
 * draft's own window would. The draft is therefore moved to Trash here, and
 * only after the send succeeded. Returns subject and recipients, never a body.
 */
async function sendDraft(m, messageId) {
  if (!Number.isInteger(messageId)) {
    throw new Error(`send-draft needs an integer messageId, got ${JSON.stringify(messageId)}`);
  }
  const msg = await m.messages.get(messageId);
  if (!msg) throw new Error(`message ${messageId} not found`);
  if (!isDraftsFolder(msg.folder)) {
    throw new Error(`message ${messageId} is not in a Drafts folder (it is in ${msg.folder?.path ?? "no folder"}); refusing to send it`);
  }
  const tab = await m.compose.beginNew(messageId);
  const sent = await finishCompose(m, tab.id, {
    mode: "send",
    // beginNew picks the sending identity itself; send only from the draft's own address.
    prepare: async () => {
      const details = await m.compose.getComposeDetails(tab.id);
      const want = emailOf(msg.author), got = emailOf(details.from);
      if (want !== got) {
        throw new Error(`draft ${messageId} is from ${want}, but its compose window would send from ${got}; refusing to send it`);
      }
    },
  });
  const result = {
    ...sent, messageId, subject: msg.subject, author: msg.author,
    recipients: msg.recipients, ccList: msg.ccList, bccList: msg.bccList,
    draftRemoved: true,
  };
  try {
    await m.messages.delete([messageId]);
  } catch (err) {
    result.draftRemoved = false;
    result.draftRemoveError = err.message;
  }
  return result;
}

export { finishCompose, closeAfterFailure, isDraftsFolder, emailOf, sendDraft };
