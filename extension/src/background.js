/**
 * Thunderbird AI Bridge — Background Script (v2)
 *
 * Pure WebExtension — no Experiment APIs.
 * Connects to local Node.js bridge via WebSocket.
 * Handles requests using messenger.* APIs.
 */

const WS_URL = "ws://127.0.0.1:7701";
const RECONNECT_DELAY = 3000;

let ws = null;
let reconnectTimer = null;

// ─── WebSocket Connection ───────────────────────────────────────────

function connect() {
  if (ws && ws.readyState === WebSocket.OPEN) return;

  try {
    ws = new WebSocket(WS_URL);
  } catch (err) {
    console.log("[tb-ai] WebSocket create failed:", err.message);
    scheduleReconnect();
    return;
  }

  ws.onopen = () => {
    console.log("[tb-ai] Connected to bridge");
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  ws.onmessage = async (event) => {
    let request;
    try {
      request = JSON.parse(event.data);
    } catch (e) {
      return;
    }

    try {
      const result = await handleRequest(request);
      ws.send(JSON.stringify({ id: request.id, result }));
    } catch (err) {
      ws.send(JSON.stringify({
        id: request.id,
        error: { message: err.message, stack: err.stack },
      }));
    }
  };

  ws.onclose = () => {
    console.log("[tb-ai] Disconnected from bridge");
    ws = null;
    scheduleReconnect();
  };

  ws.onerror = (err) => {
    console.log("[tb-ai] WebSocket error, will reconnect");
    ws = null;
    scheduleReconnect();
  };
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, RECONNECT_DELAY);
}

// Start connection
connect();

// ─── Request Router ─────────────────────────────────────────────────

async function handleRequest({ method, path, body }) {
  // Health
  if (path === "/health") {
    return { status: "ok", version: "2.0.0", thunderbird: true };
  }

  // ─── Accounts ───────────────────────────────────────────────────

  if (path === "/accounts" && method === "GET") {
    const accounts = await messenger.accounts.list(true);
    return accounts.map((a) => ({
      id: a.id,
      name: a.name,
      type: a.type,
      identities: a.identities?.map((id) => ({
        email: id.email, name: id.name, id: id.id,
      })),
      rootFolder: a.rootFolder
        ? { id: a.rootFolder.id, name: a.rootFolder.name }
        : null,
    }));
  }

  // Account by ID
  const acctMatch = path.match(/^\/accounts\/([^/]+)$/);
  if (acctMatch && method === "GET") {
    const account = await messenger.accounts.get(acctMatch[1], true);
    if (!account) return { error: "Account not found" };
    return account;
  }

  // Account folders
  const foldersMatch = path.match(/^\/accounts\/([^/]+)\/folders$/);
  if (foldersMatch && method === "GET") {
    const account = await messenger.accounts.get(foldersMatch[1], true);
    if (!account) return { error: "Account not found" };
    return await flattenFolders(account.rootFolder);
  }

  // ─── Identities ────────────────────────────────────────────────

  if (path === "/identities" && method === "GET") {
    const accounts = await messenger.accounts.list(true);
    const identities = [];
    for (const acct of accounts) {
      for (const id of (acct.identities || [])) {
        identities.push({ id: id.id, email: id.email, name: id.name, accountId: acct.id });
      }
    }
    return identities;
  }

  // ─── Folders ────────────────────────────────────────────────────

  if (path === "/folders/info" && method === "POST") {
    const { folderId } = body || {};
    const folder = await messenger.folders.get(folderId, false);
    if (!folder) return { error: "Folder not found" };
    let info = {};
    try { info = await messenger.folders.getFolderInfo(folder); } catch {}
    return {
      id: folder.id, name: folder.name, path: folder.path, type: folder.type,
      unreadMessageCount: info.unreadMessageCount || 0,
      totalMessageCount: info.totalMessageCount || 0,
      newMessageCount: info.newMessageCount || 0,
      accountId: folder.accountId,
    };
  }

  if (path === "/folders/create" && method === "POST") {
    const { parentFolderId, name } = body || {};
    const parent = await messenger.folders.get(parentFolderId, false);
    const newFolder = await messenger.folders.create(parent, name);
    return { success: true, folder: { id: newFolder.id, name: newFolder.name, path: newFolder.path } };
  }

  if (path === "/folders/rename" && method === "POST") {
    const { folderId, newName } = body || {};
    const folder = await messenger.folders.get(folderId, false);
    const renamed = await messenger.folders.rename(folder, newName);
    return { success: true, folder: { id: renamed.id, name: renamed.name, path: renamed.path } };
  }

  if (path === "/folders/delete" && method === "POST") {
    const { folderId } = body || {};
    const folder = await messenger.folders.get(folderId, false);
    await messenger.folders.delete(folder);
    return { success: true };
  }

  // ─── Search ─────────────────────────────────────────────────────

  if (path === "/messages/search" && method === "POST") {
    const { query, accountId, fromAddress, toAddress, subject,
            unreadOnly, flagged, limit = 25, fromDate, toDate,
            folderId, tag, hasAttachment, sizeMin, sizeMax,
            includeJunk, headerMessageId } = body || {};
    const q = {};
    if (query) q.body = query;
    if (accountId) q.accountId = accountId;
    if (fromAddress) q.author = fromAddress;
    if (toAddress) q.recipients = toAddress;
    if (subject) q.subject = subject;
    if (headerMessageId) q.headerMessageId = headerMessageId;
    if (unreadOnly) q.unread = true;
    if (flagged !== undefined) q.flagged = flagged;
    if (fromDate) q.fromDate = new Date(fromDate);
    if (toDate) q.toDate = new Date(toDate);
    if (folderId) q.folderId = folderId;
    if (hasAttachment) q.attachment = true;
    if (!includeJunk) q.junk = false;

    const result = await collectMessages(
      () => messenger.messages.query(q), limit
    );

    // Client-side filtering for tag, sizeMin, sizeMax
    if (tag || sizeMin || sizeMax) {
      result.messages = result.messages.filter((msg) => {
        if (tag && !(msg.tags || []).includes(tag)) return false;
        if (sizeMin && (msg.size || 0) < sizeMin) return false;
        if (sizeMax && (msg.size || 0) > sizeMax) return false;
        return true;
      });
      result.total = result.messages.length;
    }

    return result;
  }

  // ─── List messages in folder ────────────────────────────────────

  if (path === "/messages/list" && method === "POST") {
    const { folderId, limit = 25, unreadOnly = false,
            offset = 0, sort, sortOrder = "desc", flagged } = body || {};
    const folder = await messenger.folders.get(folderId, false);
    if (!folder) return { error: "Folder not found" };
    const result = await collectMessages(
      () => messenger.messages.list(folder), limit,
      { unreadOnly, flaggedOnly: flagged || false, offset }
    );

    // Sort results if requested
    if (sort) {
      const dir = sortOrder === "asc" ? 1 : -1;
      result.messages.sort((a, b) => {
        if (sort === "date") return dir * (new Date(a.date) - new Date(b.date));
        if (sort === "from") return dir * (a.author || "").localeCompare(b.author || "");
        if (sort === "subject") return dir * (a.subject || "").localeCompare(b.subject || "");
        if (sort === "size") return dir * ((a.size || 0) - (b.size || 0));
        return 0;
      });
    }

    return result;
  }

  // ─── Read batch ─────────────────────────────────────────────────

  if (path === "/messages/read-batch" && method === "POST") {
    const { messageIds } = body || {};
    const results = [];
    for (const id of messageIds) {
      try {
        const msg = await messenger.messages.get(id);
        const full = await messenger.messages.getFull(id);
        results.push({ ...formatMessage(msg), parts: extractParts(full) });
      } catch (e) {
        results.push({ id, error: e.message });
      }
    }
    return results;
  }

  // ─── Fetch (force download) ─────────────────────────────────────

  if (path === "/messages/fetch" && method === "POST") {
    if (body.messageId) {
      const raw = await messenger.messages.getRaw(body.messageId);
      return { downloaded: true, size: typeof raw === "string" ? raw.length : 0 };
    }
    if (body.folderId) {
      const folder = await messenger.folders.get(body.folderId, false);
      const result = await collectMessages(() => messenger.messages.list(folder), body.limit || 100);
      let fetched = 0;
      for (const msg of result.messages) {
        try { await messenger.messages.getRaw(msg.id); fetched++; } catch {}
      }
      return { fetched, total: result.messages.length };
    }
    return { error: "Provide messageId or folderId" };
  }

  // ─── Archive ────────────────────────────────────────────────────

  if (path === "/messages/archive" && method === "POST") {
    const { messageIds } = body || {};
    await messenger.messages.archive(messageIds);
    return { success: true, archived: messageIds.length };
  }

  // ─── Move ───────────────────────────────────────────────────────

  if (path === "/messages/move" && method === "POST") {
    const { messageIds, destinationFolderId } = body;
    const folder = await messenger.folders.get(destinationFolderId, false);
    await messenger.messages.move(messageIds, folder);
    return { success: true, moved: messageIds.length };
  }

  // ─── Copy ───────────────────────────────────────────────────────

  if (path === "/messages/copy" && method === "POST") {
    const { messageIds, destinationFolderId } = body;
    const folder = await messenger.folders.get(destinationFolderId, false);
    await messenger.messages.copy(messageIds, folder);
    return { success: true, copied: messageIds.length };
  }

  // ─── Delete ─────────────────────────────────────────────────────

  if (path === "/messages/delete" && method === "POST") {
    const { messageIds, permanent = false } = body;
    await messenger.messages.delete(messageIds, permanent);
    return { success: true, deleted: messageIds.length };
  }

  // ─── Update (mark read/flagged/junk/tags) ───────────────────────

  if (path === "/messages/update" && method === "POST") {
    const { messageId, read, flagged, junk, tags } = body;
    const props = {};
    if (read !== undefined) props.read = read;
    if (flagged !== undefined) props.flagged = flagged;
    if (junk !== undefined) props.junk = junk;
    if (tags !== undefined) props.tags = tags;
    await messenger.messages.update(messageId, props);
    return { success: true };
  }

  // ─── Message sub-routes (order matters: specific before generic) ─

  // Raw message
  const rawMatch = path.match(/^\/messages\/(\d+)\/raw$/);
  if (rawMatch && method === "GET") {
    const raw = await messenger.messages.getRaw(parseInt(rawMatch[1]));
    return { raw };
  }

  // Headers only
  const headersMatch = path.match(/^\/messages\/(\d+)\/headers$/);
  if (headersMatch && method === "GET") {
    const msgId = parseInt(headersMatch[1]);
    const msg = await messenger.messages.get(msgId);
    return formatMessage(msg);
  }

  // Full read including HTML
  const fullMatch = path.match(/^\/messages\/(\d+)\/full$/);
  if (fullMatch && method === "GET") {
    const msgId = parseInt(fullMatch[1]);
    const msg = await messenger.messages.get(msgId);
    const full = await messenger.messages.getFull(msgId);
    const parts = extractParts(full);
    return { ...formatMessage(msg), headers: authHeaders(full), parts };
  }

  // Check download state
  const checkDlMatch = path.match(/^\/messages\/(\d+)\/check-download$/);
  if (checkDlMatch && method === "GET") {
    const msgId = parseInt(checkDlMatch[1]);
    const msg = await messenger.messages.get(msgId);
    let downloadState = "unknown";
    try {
      const full = await messenger.messages.getFull(msgId);
      const parts = extractParts(full);
      downloadState = (parts.text || parts.html) ? "full" : "headers_only";
    } catch {
      downloadState = "headers_only";
    }
    return {
      id: msg.id, downloadState, size: msg.size,
      hasBody: downloadState === "full",
      hasAttachments: false,
    };
  }

  // Download status
  const dlStatusMatch = path.match(/^\/messages\/(\d+)\/download-status$/);
  if (dlStatusMatch && method === "GET") {
    const msgId = parseInt(dlStatusMatch[1]);
    const msg = await messenger.messages.get(msgId);
    let state = "headers_only";
    try {
      const full = await messenger.messages.getFull(msgId);
      const parts = extractParts(full);
      if (parts.text || parts.html) state = "full";
    } catch { /* headers_only */ }
    return { state, size: msg.size };
  }

  // Attachments list
  const attachmentsMatch = path.match(/^\/messages\/(\d+)\/attachments$/);
  if (attachmentsMatch && method === "GET") {
    const msgId = parseInt(attachmentsMatch[1]);
    const full = await messenger.messages.getFull(msgId);
    const parts = extractParts(full);
    return parts.attachments;
  }

  // Download specific attachment
  const attachmentMatch = path.match(/^\/messages\/(\d+)\/attachment$/);
  if (attachmentMatch && method === "POST") {
    const msgId = parseInt(attachmentMatch[1]);
    const { partName } = body || {};
    const file = await messenger.messages.getAttachmentFile(msgId, partName);
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    const base64 = btoa(binary);
    return { name: file.name, size: file.size, contentType: file.type, data: base64 };
  }

  // Thread
  const threadMatch = path.match(/^\/messages\/(\d+)\/thread$/);
  if (threadMatch && method === "GET") {
    const msgId = parseInt(threadMatch[1]);

    // getFull() doesn't reliably expose RFC 2822 headers; use getRaw() instead
    let refs = [], inReply = "", msgHdrId = "", subject = "";
    try {
      const msg = await messenger.messages.get(msgId);
      subject = msg?.subject || "";
      const raw = await messenger.messages.getRaw(msgId);
      if (typeof raw === "string") {
        const headerSection = raw.split(/\r?\n\r?\n/)[0];
        const unfolded = headerSection.replace(/\r?\n[ \t]+/g, " ");
        const getHdr = (name) => { const m = unfolded.match(new RegExp(`^${name}:[ \\t]*(.+)`, "im")); return m ? m[1].trim() : ""; };
        const stripBrackets = (s) => s.trim().replace(/^<|>$/g, "").trim();
        refs = (getHdr("References").match(/<[^>]+>/g) || []).map(stripBrackets);
        inReply = stripBrackets(getHdr("In-Reply-To"));
        msgHdrId = stripBrackets(getHdr("Message-ID"));
      }
    } catch (e) {}

    // Fallback to getFull() headers if getRaw didn't yield a Message-ID
    if (!msgHdrId) {
      try {
        const full = await messenger.messages.getFull(msgId);
        refs = (full.headers?.["references"]?.[0] || "").split(/\s+/).filter(Boolean);
        inReply = full.headers?.["in-reply-to"]?.[0] || "";
        msgHdrId = full.headers?.["message-id"]?.[0] || "";
      } catch (e) {}
    }

    const seenIds = new Set();
    const thread = [];
    const addMsg = (m) => { if (!seenIds.has(m.id)) { seenIds.add(m.id); thread.push(formatMessage(m)); } };

    // Upstream: look up each message in the References chain
    const ids = new Set([...refs, inReply, msgHdrId].filter(Boolean));
    for (const hdrId of ids) {
      try {
        const r = await messenger.messages.query({ headerMessageId: hdrId });
        if (r?.messages) r.messages.forEach(addMsg);
      } catch (e) {}
    }

    // Downstream: subject search catches replies not yet in our References
    if (subject) {
      const norm = subject.replace(/^((Re|WG|AW|Fwd?|FW|Sv|Vs|Ref):\s*|\[[^\]]*\]\s*)*/gi, "").trim();
      if (norm) {
        try {
          const r = await messenger.messages.query({ subject: norm });
          if (r?.messages) r.messages.forEach(addMsg);
        } catch (e) {}
      }
    }

    thread.sort((a, b) => new Date(a.date) - new Date(b.date));
    return { thread, count: thread.length };
  }

  // Read message (default — must be AFTER all /messages/:id/* sub-routes)
  const msgMatch = path.match(/^\/messages\/(\d+)$/);
  if (msgMatch && method === "GET") {
    const msgId = parseInt(msgMatch[1]);
    const msg = await messenger.messages.get(msgId);
    if (!msg) return { error: "Message not found" };
    const full = await messenger.messages.getFull(msgId);
    return { ...formatMessage(msg), headers: authHeaders(full), parts: extractParts(full) };
  }

  // ─── Tags ───────────────────────────────────────────────────────

  if (path === "/tags" && method === "GET") {
    return await messenger.messages.listTags();
  }

  if (path === "/tags/create" && method === "POST") {
    const { key, tag, color } = body || {};
    await messenger.messages.createTag(key, tag, color);
    return { success: true, key, tag, color };
  }

  // ─── Compose ────────────────────────────────────────────────────

  if (path === "/compose" && method === "POST") {
    const { to, cc, bcc, subject, body: msgBody, isHTML = false,
            identityId, send = false, draft = false, open = false,
            priority, header, attachments } = body;
    const details = {};
    if (to) details.to = Array.isArray(to) ? to : [to];
    if (cc) details.cc = Array.isArray(cc) ? cc : [cc];
    if (bcc) details.bcc = Array.isArray(bcc) ? bcc : [bcc];
    if (subject) details.subject = subject;
    if (isHTML) { details.isPlainText = false; details.body = msgBody; }
    else { details.isPlainText = true; details.plainTextBody = msgBody; }
    if (identityId) details.identityId = identityId;
    const customHeaders = [];
    for (const h of Array.isArray(header) ? header : [header]) {
      const parsed = parseCustomHeader(h);
      if (parsed) customHeaders.push(parsed);
    }
    if (priority) customHeaders.push({ name: "X-Priority", value: priorityToValue(priority) });
    if (customHeaders.length) details.customHeaders = customHeaders;
    const tab = await messenger.compose.beginNew(null, details);
    return finishCompose(messenger, tab.id, {
      mode: composeMode({ send, open }),
      prepare: async () => {
        for (const att of Array.isArray(attachments) ? attachments : []) {
          await addComposeAttachment(tab.id, att);
        }
      },
    });
  }

  // ─── Reply ──────────────────────────────────────────────────────

  if (path === "/reply" && method === "POST") {
    const { messageId, body: replyBody, replyAll = false, cc,
            send = false, draft = false, open = false } = body;
    const type = replyAll ? "replyToAll" : "replyToSender";
    const tab = await messenger.compose.beginReply(messageId, type, {
      isPlainText: true, plainTextBody: replyBody,
    });
    return finishCompose(messenger, tab.id, {
      mode: composeMode({ send, open }),
      // Added Cc goes onto the reply Thunderbird built, so it keeps its threading
      // headers; a custom In-Reply-To header on a new message is rejected by the
      // compose API (only X-/List- headers are allowed).
      prepare: async () => {
        if (!cc) return;
        const details = await messenger.compose.getComposeDetails(tab.id);
        await messenger.compose.setComposeDetails(tab.id, {
          cc: appendRecipients(details.cc, cc),
        });
      },
    });
  }

  // ─── Forward ────────────────────────────────────────────────────

  if (path === "/forward" && method === "POST") {
    const { messageId, to, body: fwdBody,
            send = false, draft = false, open = false } = body;
    const tab = await messenger.compose.beginForward(
      messageId, "forwardAsAttachment",
      { to: Array.isArray(to) ? to : [to], isPlainText: true, plainTextBody: fwdBody || "" }
    );
    return finishCompose(messenger, tab.id, { mode: composeMode({ send, open }) });
  }

  // ─── Send a saved draft ─────────────────────────────────────────

  if (path === "/drafts/send" && method === "POST") {
    return sendDraft(messenger, body.messageId);
  }

  // ─── Stats (GET — legacy) ──────────────────────────────────────

  if (path === "/stats" && method === "GET") {
    const accounts = await messenger.accounts.list(true);
    const stats = [];
    for (const account of accounts) {
      const s = { id: account.id, name: account.name, type: account.type,
        email: account.identities?.[0]?.email || "unknown",
        folders: 0, unreadTotal: 0, messageTotal: 0 };
      if (account.rootFolder) await countFolder(account.rootFolder, s);
      stats.push(s);
    }
    return {
      totalAccounts: stats.length,
      totalUnread: stats.reduce((s, a) => s + a.unreadTotal, 0),
      totalMessages: stats.reduce((s, a) => s + a.messageTotal, 0),
      accounts: stats,
    };
  }

  // ─── Stats (POST — enhanced) ───────────────────────────────────

  if (path === "/stats" && method === "POST") {
    const accounts = await messenger.accounts.list(true);
    let accts = accounts;
    if (body && body.accountId) accts = accounts.filter((a) => a.id === body.accountId);
    const stats = [];
    for (const account of accts) {
      const s = { id: account.id, name: account.name, type: account.type,
        email: account.identities?.[0]?.email || "unknown",
        folders: 0, unreadTotal: 0, messageTotal: 0 };
      if (body && body.folders && account.rootFolder) {
        s.folderDetails = await flattenFolders(account.rootFolder);
      }
      if (account.rootFolder) await countFolder(account.rootFolder, s);
      stats.push(s);
    }
    return {
      totalAccounts: stats.length,
      totalUnread: stats.reduce((s, a) => s + a.unreadTotal, 0),
      totalMessages: stats.reduce((s, a) => s + a.messageTotal, 0),
      accounts: stats,
    };
  }

  // ─── Recent ─────────────────────────────────────────────────────

  if (path === "/recent" && method === "POST") {
    const { hours = 24, limit = 50, accountId } = body || {};
    const since = new Date(Date.now() - hours * 60 * 60 * 1000);
    const result = await collectMessages(
      () => messenger.messages.query({ fromDate: since }), limit,
      { accountId: accountId || null }
    );
    result.messages.sort((a, b) => new Date(b.date) - new Date(a.date));
    result.since = since.toISOString();
    return result;
  }

  // ─── Contacts search (must be before /contacts/:id) ─────────────

  if (path === "/contacts/search" && method === "POST") {
    const { query, book, limit: contactLimit } = body || {};
    const books = await messenger.addressBooks.list();
    const all = [];
    for (const b of books) {
      if (book && b.id !== book && b.name !== book) continue;
      const contacts = await messenger.contacts.list(b.id);
      for (const c of contacts) {
        const name = c.properties?.DisplayName || "";
        const email = c.properties?.PrimaryEmail || "";
        if (query) {
          const q = query.toLowerCase();
          if (!name.toLowerCase().includes(q) && !email.toLowerCase().includes(q)) continue;
        }
        all.push({ id: c.id, name, email, book: b.name });
        if (contactLimit && all.length >= contactLimit) break;
      }
      if (contactLimit && all.length >= contactLimit) break;
    }
    return all;
  }

  // ─── Contacts list ──────────────────────────────────────────────

  if (path === "/contacts" && method === "GET") {
    const books = await messenger.addressBooks.list();
    const all = [];
    for (const book of books) {
      const contacts = await messenger.contacts.list(book.id);
      for (const c of contacts) {
        all.push({
          id: c.id, name: c.properties?.DisplayName || "",
          email: c.properties?.PrimaryEmail || "", book: book.name,
        });
      }
    }
    return all;
  }

  // ─── Contact by ID ─────────────────────────────────────────────

  const contactMatch = path.match(/^\/contacts\/([^/]+)$/);
  if (contactMatch && method === "GET") {
    const contactId = contactMatch[1];
    const contact = await messenger.contacts.get(contactId);
    return { id: contact.id, properties: contact.properties };
  }

  // ─── Sync ───────────────────────────────────────────────────────

  if (path === "/sync" && method === "POST") {
    if (body && body.all) {
      const accounts = await messenger.accounts.list(true);
      for (const acct of accounts) {
        if (acct.rootFolder) await messenger.folders.getSubFolders(acct.rootFolder, false);
      }
      return { success: true, synced: "all" };
    }
    if (body && body.folderId) {
      const folder = await messenger.folders.get(body.folderId, false);
      await messenger.folders.getSubFolders(folder, false);
      return { success: true, synced: body.folderId };
    }
    return { error: "Provide folderId or all: true" };
  }

  if (path === "/sync/status" && method === "POST") {
    const folder = await messenger.folders.get(body.folderId, false);
    return {
      folderId: folder.id, totalMessages: folder.totalMessageCount,
      unread: folder.unreadMessageCount, type: folder.type, name: folder.name,
    };
  }

  // ─── Bulk operations ───────────────────────────────────────────

  if (path === "/bulk/delete" && method === "POST") {
    const folder = await messenger.folders.get(body.folderId, false);
    const result = await collectMessages(() => messenger.messages.list(folder), body.limit || 100);
    const filtered = filterBulkMessages(result.messages, body);
    if (filtered.length > 0) {
      await messenger.messages.delete(filtered.map((m) => m.id), false);
    }
    return { success: true, deleted: filtered.length };
  }

  if (path === "/bulk/tag" && method === "POST") {
    const folder = await messenger.folders.get(body.folderId, false);
    const result = await collectMessages(() => messenger.messages.list(folder), body.limit || 100);
    const filtered = filterBulkMessages(result.messages, body);
    let tagged = 0;
    for (const msg of filtered) {
      const tags = [...(msg.tags || [])];
      if (!tags.includes(body.tagKey)) {
        tags.push(body.tagKey);
        await messenger.messages.update(msg.id, { tags });
        tagged++;
      }
    }
    return { success: true, tagged };
  }

  if (path === "/bulk/fetch" && method === "POST") {
    const folder = await messenger.folders.get(body.folderId, false);
    const result = await collectMessages(() => messenger.messages.list(folder), body.limit || 100);
    let fetched = 0;
    for (const msg of result.messages) {
      try { await messenger.messages.getRaw(msg.id); fetched++; } catch {}
    }
    return { success: true, fetched, total: result.messages.length };
  }

  // ─── Not found ─────────────────────────────────────────────────

  return { error: `Not found: ${method} ${path}` };
}

// ─── Helpers ────────────────────────────────────────────────────────

function formatMessage(msg) {
  return {
    id: msg.id,
    date: msg.date?.toISOString(),
    author: msg.author,
    subject: msg.subject,
    read: msg.read,
    flagged: msg.flagged,
    junk: msg.junk,
    size: msg.size,
    tags: msg.tags || [],
    folder: msg.folder
      ? { accountId: msg.folder.accountId, path: msg.folder.path, name: msg.folder.name }
      : null,
    recipients: msg.recipients,
    ccList: msg.ccList,
    bccList: msg.bccList,
    headerMessageId: msg.headerMessageId,
  };
}

function extractParts(part, result = { text: "", html: "", attachments: [] }) {
  if (!part) return result;
  const ct = (part.contentType || "").toLowerCase();
  if (ct === "text/plain" && part.body) result.text += part.body;
  else if (ct === "text/html" && part.body) result.html += part.body;
  else if (part.name || (ct && !ct.startsWith("multipart/"))) {
    if (part.partName && ct !== "text/plain" && ct !== "text/html") {
      result.attachments.push({
        name: part.name || "unnamed", contentType: ct,
        partName: part.partName, size: part.size,
      });
    }
  }
  if (part.parts) for (const sub of part.parts) extractParts(sub, result);
  return result;
}

async function flattenFolders(folder, depth = 0) {
  let info = {};
  try { info = await messenger.folders.getFolderInfo(folder); } catch {}
  const result = [{
    id: folder.id, name: folder.name, path: folder.path,
    type: folder.type,
    unreadMessageCount: info.unreadMessageCount || 0,
    totalMessageCount: info.totalMessageCount || 0,
    depth,
  }];
  if (folder.subFolders) {
    for (const sub of folder.subFolders) {
      result.push(...await flattenFolders(sub, depth + 1));
    }
  }
  return result;
}

async function countFolder(folder, stats) {
  stats.folders++;
  let info = {};
  try { info = await messenger.folders.getFolderInfo(folder); } catch {}
  stats.unreadTotal += info.unreadMessageCount || 0;
  stats.messageTotal += info.totalMessageCount || 0;
  if (folder.subFolders) {
    for (const sub of folder.subFolders) await countFolder(sub, stats);
  }
}

async function collectMessages(queryFn, limit, { unreadOnly = false, flaggedOnly = false, offset = 0, accountId = null } = {}) {
  let page = await queryFn();
  const messages = [];
  let skipped = 0;
  while (page && messages.length < limit) {
    for (const msg of page.messages) {
      if (unreadOnly && msg.read) continue;
      if (flaggedOnly && !msg.flagged) continue;
      if (accountId && msg.folder?.accountId !== accountId) continue;
      if (skipped < offset) { skipped++; continue; }
      messages.push(formatMessage(msg));
      if (messages.length >= limit) break;
    }
    if (page.id && messages.length < limit) {
      page = await messenger.messages.continueList(page.id);
    } else break;
  }
  return { messages, total: messages.length, offset, hasMore: !!page?.id };
}

function filterBulkMessages(messages, filters) {
  let result = messages;
  if (filters.olderThan) {
    const cutoff = new Date(Date.now() - parseInt(filters.olderThan) * 86400000);
    result = result.filter((m) => new Date(m.date) < cutoff);
  }
  if (filters.from) {
    const from = filters.from.toLowerCase();
    result = result.filter((m) => (m.author || "").toLowerCase().includes(from));
  }
  if (filters.subject) {
    const subj = filters.subject.toLowerCase();
    result = result.filter((m) => (m.subject || "").toLowerCase().includes(subj));
  }
  return result;
}

// Parse "Key: value" from the CLI's --header form; null when not a valid pair.
// Splits on the FIRST colon, so values may contain colons (References: <a@b> <c@d>).
function parseCustomHeader(header) {
  if (typeof header !== "string") return null;
  const i = header.indexOf(":");
  if (i <= 0) return null;
  return { name: header.slice(0, i).trim(), value: header.slice(i + 1).trim() };
}

// Inlined from extension/src/attachment-utils.js (unit-tested there): MV2
// background scripts cannot import ES modules, so the tested copy lives in the
// module and this one must stay in sync with it.
function base64ToUint8Array(b64) {
  if (typeof b64 !== "string") {
    throw new Error("base64ToUint8Array: expected a string, got " + typeof b64);
  }
  const s = b64.replace(/\s+/g, "");
  if (s.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) {
    throw new Error("base64ToUint8Array: input is not valid base64");
  }
  const binary = atob(s);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

// Inlined from extension/src/auth-headers.js (unit-tested there, and the test
// fails when this copy differs); keep in sync.
function authHeaders(full) {
  const values = (name) => {
    const found = full?.headers?.[name];
    return Array.isArray(found) ? found.filter((value) => typeof value === "string") : [];
  };
  // The first Received header is the last server's own. Its comments go first: they repeat what the
  // sending side called itself, which could read `by <a trusted server>`.
  let received = values("received").slice(0, 1).join("");
  for (let before = ""; before !== received;) {
    before = received;
    received = received.replace(/\([^()]*\)/g, " ");
  }
  const server = /^\s*(?:from\s+\S+\s+)?by\s+([A-Za-z0-9.-]+)/i.exec(received);
  return {
    "authentication-results": values("authentication-results"),
    "x-ms-exchange-organization-authas": values("x-ms-exchange-organization-authas"),
    "received-by": server ? [server[1].toLowerCase()] : [],
  };
}

// Inlined from extension/src/recipient-utils.js (unit-tested there); keep in sync.
function appendRecipients(existing, added) {
  const asList = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
  return [...asList(existing), ...asList(added)];
}

// Add one base64 payload attachment to a compose tab. The messenger.compose
// API takes a File object; WebExtension background scripts have no file access,
// so the bytes travel CLI -> bridge -> extension as base64 and are turned into
// a File here (messenger.compose.addAttachment, available since TB 128).
async function addComposeAttachment(tabId, att) {
  if (!att || typeof att !== "object" || typeof att.data !== "string") {
    throw new Error("each attachment needs a base64 `data` field");
  }
  const name = typeof att.name === "string" && att.name ? att.name : "attachment";
  const bytes = base64ToUint8Array(att.data); // throws loudly on invalid base64
  const fileOpts = att.contentType ? { type: att.contentType } : {};
  const file = new File([bytes], name, fileOpts);
  await messenger.compose.addAttachment(tabId, { file, name });
}

// Inlined from extension/src/compose-utils.js (unit-tested there, and the test
// fails when this copy differs); keep in sync.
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

// The routes' send/open flags as a finishCompose mode; saving a draft is the default.
function composeMode({ send, open }) {
  if (send) return "send";
  if (open) return "open";
  return "draft";
}

function priorityToValue(priority) {
  const map = { highest: "1", high: "2", normal: "3", low: "4", lowest: "5" };
  return map[priority] || "3";
}
