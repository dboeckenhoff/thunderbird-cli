/**
 * What the receiving server says about a message's sender, for `tb read`.
 * Extracted from background.js so it can be unit-tested outside Thunderbird.
 *
 * A From header can be forged; a reader that trusts some senders needs the receiving server's own
 * word. Passed through, and no other header:
 * - Authentication-Results (dkim=pass, dmarc=pass);
 * - X-MS-Exchange-Organization-AuthAs: an Exchange server that writes no Authentication-Results
 *   marks mail of its own organization `Internal`, and removes this header from mail that comes in
 *   from outside (Exchange's header firewall). Any other server passes a forged one on, so the
 *   reader must also know which server received the mail:
 * - received-by: not a header of the message, the server named in the first Received header.
 *
 * Assumption (not documented by Thunderbird): MessagePart.headers lists a repeated header's
 * values in the order they appear in the message, so the receiving server's own header, which
 * sits above everything the sender wrote, comes first.
 */
export function authHeaders(full) {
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
