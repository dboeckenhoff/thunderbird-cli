# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added (extension 2.0.8)
- `headers` of `tb read` and `tb read --full` also carries `x-ms-exchange-organization-authas` (Exchange's mark for mail of its own organization, for servers that write no Authentication-Results) and `received-by` (the server named in the first Received header). A mark is worth something only with a server you know: Exchange removes the header from outside mail, other servers pass a forged one on.

### Added (extension 2.0.7)
- `tb read` and `tb read --full` return `headers: {"authentication-results": [...]}`, the receiving servers' Authentication-Results values, top-most first. A reader can now tell whether a sender passed DKIM or DMARC; before, no header left the extension, so every sender looked unauthenticated (dotagents#1129). Only the extension changes; the bridge, CLI and MCP server pass the field through unchanged.

### Security (1.0.6) — update bridge, CLI and MCP server together
- **Security relevant.** Before 1.0.6 the bridge had no authentication: any local process, and any page open in a browser on the same machine, could call it on `127.0.0.1:7700` and read, compose and send mail through Thunderbird, and any WebSocket client on `7701` was taken as the extension. Bridge 1.0.6 checks who connects (SPEC.md, "Bridge trust model"):
  - Every HTTP route except `GET /bridge/status` needs `Authorization: Bearer <token>`. The bridge creates the token at start (256 random bits), writes it to `$XDG_RUNTIME_DIR/thunderbird-cli/bridge-<port>.token` (mode `0600`, directory `0700`; fallback `$XDG_STATE_HOME` or `~/.local/state`), removes it on exit and never prints it. A missing or wrong token gets `401` with the new error code `UNAUTHORIZED`, naming the file.
  - No `Access-Control-*` headers any more. `OPTIONS`, any request with an `Origin` header, and any `Host` other than `127.0.0.1:<port>`/`localhost:<port>` get `403` with the new error code `FORBIDDEN`.
  - `GET /bridge/status` now answers only `{bridge, extension}` (no ports, no timeout).
  - The WebSocket accepts only a `moz-extension://` origin, refuses a second connection while the extension is connected (`409`) instead of replacing it, and on Linux refuses a process of another user.
- `tb` and `tb-mcp` 1.0.6 read the token file before every request and send it. `TB_AUTH_TOKEN` still overrides it.
- **Install together:** bridge 1.0.6 refuses `tb`/`tb-mcp` 1.0.5 and older (they send no token, `401`); `tb`/`tb-mcp` 1.0.6 work against an old bridge (it ignores the header). Update the CLI and MCP server first, then the bridge. The extension is unchanged (2.0.6) and needs no update.
- Docker: `TB_BRIDGE_HOST=host.docker.internal` is now refused by the `Host` check; a container needs the host network, the token directory mounted and the bridge's uid (docs/SETUP.md).
- Versions: bridge, CLI and MCP 1.0.6 (the bridge jumps from 1.0.2 so that the matching pair is easy to see), extension unchanged at 2.0.6.

### Added (1.0.5)
- `tb send-draft <messageId>` — sends a saved draft now, then moves it to Trash. Refuses a message that is not in a Drafts folder, and refuses when the compose window would send from another address than the draft's. Prints subject and recipients, never the body. The extension route is `POST /drafts/send {messageId}`; it opens the draft with `messenger.compose.beginNew(draftId)` (the compose API has no call that opens a draft as itself, so the draft is removed explicitly after a successful send) and sends it with `sendMessage(tab, {mode: "sendNow"})`. Needs the 2.0.6 extension build. Not exposed as an MCP tool. Versions: CLI and MCP 1.0.5, extension 2.0.6, bridge unchanged at 1.0.2.
- `npm run build:xpi -- --ws-port <port>` builds an extension that connects to a bridge on another WebSocket port (`dist/thunderbird-cli-<version>-ws<port>.xpi`), so a second Thunderbird with a test profile can run next to the everyday one. The default build still uses 7701.

### Fixed (1.0.5)
- A compose, reply or forward whose step after opening the compose window fails (an attachment, the added Cc, the save or the send) now closes that window before it returns the error. Before, the window stayed open and a retry opened a second one.
- `tb compose/reply/forward --send` results now carry the sent message's `headerMessageId`.

### Added (1.0.4)
- `tb reply --cc <addresses>` — adds Cc recipients to the reply Thunderbird builds (appended to the Cc a reply-all already carries), so the reply keeps its `In-Reply-To`/`References` threading. Needs the 2.0.5 extension build. Versions: CLI and MCP 1.0.4, extension 2.0.5.

### Known limitation
- A threaded reply cannot be built as `tb compose --header "In-Reply-To:…"`: Thunderbird's compose API accepts only `X-`/`List-` custom headers and rejects the call (`Invalid custom header: In-Reply-To`). Use `tb reply`.

### Added (1.0.3)
- `tb compose --attach <file>` (repeatable) and `email_compose` `attachments: [paths]` — outbound attachments. Files are base64-transported through the bridge and added in Thunderbird via `messenger.compose.addAttachment` (needs the 2.0.4 extension build). Max 20 MiB per file; larger files should be shared as a link.

### Fixed
- `tb compose --header` is now repeatable and the extension actually applies it — before, `--header` kept only the last value in the CLI and the extension dropped the field entirely, so custom headers (e.g. `In-Reply-To`/`References` for threaded replies) were silently lost.
- `extension` version 2.0.3 → 2.0.4 to force a reload of the repacked XPI.
- Versions stay off upstream's numbers: CLI and MCP 1.0.3, bridge unchanged at 1.0.2, extension 2.0.4. Upstream 1.1.0/2.1.0 changed the bridge protocol and lacks `--attach`; reusing its numbers would mix the two.

### Changed
- `test`: `npm test` now also runs `test/attachment-utils.test.mjs` (pure base64-decode unit tests for the extension helper).

## [1.0.2] — 2026-04-18

### Added
- `server.json` at repo root, enabling submission to the Official MCP Registry (`io.github.vitalio-sh/thunderbird-cli`).
- `mcpName` field in `mcp/package.json` — required by the MCP Registry to match an npm package to a server entry.

### Changed
- npm `keywords` expanded from 6–7 per package to the full 18-item discovery set per DISTRIBUTION-PLAN §2.2 (adds `mcp-server`, `anthropic`, `email-client`, `smtp`, `ai-agent`, `ai-tools`, `agentic`, `automation`, `localhost`, `privacy`).

### No runtime changes
Metadata-only release. No code changes since 1.0.1.

## [1.0.1] — 2026-04-08

### Fixed
- **Bridge timeout was hardcoded at 30s**, causing SMTP send operations to fail silently when delivery took longer (typical for Migadu, Protonmail, and other providers with strict outbound checks).
- Bridge now defaults to **120 seconds** and is fully configurable.

### Added
- `TB_BRIDGE_TIMEOUT` environment variable on the bridge daemon (default: 120000 ms)
- `X-TB-Timeout` HTTP header for per-request override
- CLI and MCP HTTP clients now propagate their `--timeout` value to the bridge via the new header
- `defaultTimeoutMs` field in `/bridge/status` response (so clients can introspect)
- Automated GitHub Release workflow (attaches signed XPI to version tags) — added in 1.0.0 dev cycle
- `npm run build:xpi` build script for cross-platform XPI packaging — added in 1.0.0 dev cycle
- Demo GIF recording instructions in `assets/README.md` — added in 1.0.0 dev cycle

## [1.0.0] — 2026-04-08

Initial public release. First stable version after live-testing against 22 real Thunderbird accounts with 249,000+ messages.

### Added

**Thunderbird WebExtension**
- Pure WebExtension 2.0, no Experiment APIs
- Compatible with Thunderbird 128+ (ESR through latest)
- 43 route handlers using `messenger.*` APIs
- Auto-reconnect WebSocket client (3s retry)
- Signed and approved on addons.thunderbird.net for self-distribution

**Bridge daemon (`bridge/`)**
- Stateless HTTP↔WebSocket proxy
- HTTP server on `127.0.0.1:7700`
- WebSocket server on `127.0.0.1:7701`
- Request/response correlation via UUIDs
- 30-second default timeout, configurable

**CLI (`cli/`) — 38 commands**
- **Connection:** `health`, `bridge-status`
- **Accounts:** `accounts`, `account`, `identities`
- **Folders:** `folders` (with `--all`), `folder-info`, `folder-create`, `folder-rename`, `folder-delete`
- **Stats:** `stats` (with `--folders`)
- **Search:** `search` with 15 filter options (`--from`, `--to`, `--subject`, `--unread`, `--flagged`, `--tag`, `--since`/`--until` with relative dates, `--has-attachment`, `--size-min`/`--size-max`, `--include-junk`)
- **List:** `list` with `--sort`, `--sort-order`, `--offset`, `--unread`, `--flagged`
- **Read:** `read` with 5 modes (default, `--headers`, `--full`, `--raw`, `--body-only`, `--check-download`), `read-batch`, `thread`
- **Recent:** `recent` with `--hours`, `--account`, `--unread`
- **Actions:** `move`, `copy`, `delete` (with `--permanent --confirm`), `archive`, `mark` (batch)
- **Tags:** `tags`, `tag` (add/remove), `tag-create`
- **Compose:** `compose`, `reply`, `forward` — all with `--draft`/`--open`/`--send` modes, `--body-file`, `--html`, `--from`, `--priority`
- **Attachments:** `attachments` (list), `attachment-download` (single + `--all`)
- **Fetch/sync:** `fetch`, `download-status`, `sync`, `sync-status`
- **Contacts:** `contacts`, `contacts-search`, `contact`
- **Bulk:** `mark-read`, `move`, `delete`, `tag`, `fetch` — all with filters (`--older-than`, `--from`, `--subject`)

**Output system**
- Standard JSON envelope: `{ok: true, data: ...}` / `{ok: false, error: ..., code: ...}`
- Global `--fields <csv>` for field selection (token optimization)
- Global `--compact` to strip null values
- Global `--max-body <chars>` for body truncation
- Global `--timeout <ms>` for request timeout
- Formats: `json` (default, pretty), `compact`, `table`

**MCP server (`mcp/`) — 12 tools for Claude Desktop**
- `email_stats`, `email_search`, `email_list`, `email_read`, `email_thread`
- `email_compose`, `email_reply`, `email_forward` (all default to draft)
- `email_mark`, `email_archive`, `email_attachments`, `email_folders`
- Stdio transport via `@modelcontextprotocol/sdk`
- Safe defaults — destructive operations gated behind explicit flags
- Reuses CLI HTTP client, no code duplication

**Security**
- All traffic localhost-only (`127.0.0.1`)
- No credentials leave the machine — Thunderbird handles all IMAP/SMTP
- `--confirm` required for permanent delete, folder delete, bulk delete
- Search excludes junk by default
- Prompt injection defenses documented in `SECURITY.md`

**Testing**
- 46 CLI/bridge integration tests (mock bridge + extension, in-process)
- 34 MCP server integration tests (spawns server, sends JSON-RPC over stdio)
- 80 total tests, all passing
- Live-tested against 22 accounts, 249,203 messages, 86,825 unread
- GitHub Actions CI on Node 20 and 22

**Documentation**
- `README.md` — project overview, quick start, full command reference
- `docs/SETUP.md` — installation guide (signed XPI + temporary add-on paths)
- `docs/CLAUDE.md` — AI agent usage guide with security rules
- `mcp/README.md` — Claude Desktop integration guide
- `SPEC.md` — full technical specification
- `SECURITY.md` — threat model, 8 CLI defenses, 7 agent patterns
- `CONTRIBUTING.md` — dev guide, code style, PR process
- `ROADMAP.md` — release roadmap and decision log *(in `/workspace/docs/`)*
- Issue templates (bug report, feature request)
