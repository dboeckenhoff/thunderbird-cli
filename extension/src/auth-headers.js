/**
 * The receiving server's verdict on a message's sender, for `tb read`.
 * Extracted from background.js so it can be unit-tested outside Thunderbird.
 *
 * A From header can be forged; the Authentication-Results header the receiving server adds
 * (dkim=pass, dmarc=pass) says whether it was. A reader that trusts some senders needs it,
 * so it is passed through, and no other header: the rest stays behind the same API it was.
 *
 * Assumption (not documented by Thunderbird): MessagePart.headers lists a repeated header's
 * values in the order they appear in the message, so the receiving server's own header, which
 * sits above everything the sender wrote, comes first.
 */
export function authHeaders(full) {
  const values = full?.headers?.["authentication-results"];
  return {
    "authentication-results": Array.isArray(values)
      ? values.filter((value) => typeof value === "string")
      : [],
  };
}
