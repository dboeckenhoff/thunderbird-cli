# Minimal Dockerfile for the thunderbird-cli MCP server (tb-mcp).
#
# This image only runs the MCP server over stdio. It does NOT bundle Thunderbird,
# the bridge daemon, or the WebExtension — those run on the host, which is also
# where the user's email accounts live. The bridge (1.0.6+) accepts only
# Host 127.0.0.1/localhost and needs its token file, so the container uses the
# host network, mounts the token directory and runs as the bridge's uid
# (SPEC.md, "Bridge trust model"). host.docker.internal is refused.
#
# Usage (Claude Desktop config, Linux; replace 1000 with your uid):
#   {
#     "mcpServers": {
#       "thunderbird": {
#         "command": "docker",
#         "args": ["run", "--rm", "-i", "--network", "host", "--user", "1000",
#                  "-v", "/run/user/1000/thunderbird-cli:/run/tb/thunderbird-cli:ro",
#                  "-e", "XDG_RUNTIME_DIR=/run/tb",
#                  "ghcr.io/vitalio-sh/thunderbird-cli-mcp:latest"]
#       }
#     }
#   }

FROM node:22-alpine

WORKDIR /app

# Install the published MCP server from npm. Pinned at image-build time;
# users can re-pull for updates.
RUN npm install -g thunderbird-cli-mcp@latest

# Defaults — overridable at runtime.
ENV TB_BRIDGE_HOST=127.0.0.1
ENV TB_BRIDGE_PORT=7700

# No-network listen, pure stdio transport.
ENTRYPOINT ["tb-mcp"]
