/**
 * Pure utility functions for reply recipients.
 * Extracted from background.js so they can be unit-tested outside Thunderbird
 * (same pattern as thread-utils.js). The MV2 background script cannot import
 * ES modules, so background.js inlines the same logic — keep the two in sync.
 */

/**
 * Append added recipients to the Cc list Thunderbird built for a reply.
 *
 * Both arguments are a ComposeRecipientList: a string, an array of strings or
 * contact objects, or absent. A string is kept as one entry rather than split
 * on commas, because display names contain commas ("Hirsch, Matthias <m@x>")
 * and Thunderbird parses each entry's addresses itself.
 */
export function appendRecipients(existing, added) {
  const asList = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
  return [...asList(existing), ...asList(added)];
}
