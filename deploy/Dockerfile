# Noctis as an always-on node: a VPS (Hostinger or any) that takes plan parts from your Noctis.
# Build from the repo root:  docker compose -f deploy/compose.yml up -d --build
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates curl python3 python3-venv ffmpeg \
 && rm -rf /var/lib/apt/lists/*

# Coding agents to install. Each one signs in with your own account or key after start-up.
# Drop the ones you do not use, e.g. --build-arg AGENTS="claude opencode". The published image is built
# with none: start.sh installs the ones in KAIZEN_AGENTS on the first start.
ARG AGENTS="claude codex opencode"
RUN set -e; for a in $AGENTS; do case "$a" in \
      claude) npm install -g @anthropic-ai/claude-code ;; \
      codex) npm install -g @openai/codex ;; \
      opencode) npm install -g opencode-ai ;; \
      *) echo "unknown agent $a" >&2; exit 1 ;; \
    esac; done; npm cache clean --force

WORKDIR /opt/kaizen
COPY package.json package-lock.json tsconfig.json README.md ./
COPY src ./src
COPY test ./test
COPY skills ./skills
COPY mods ./mods
COPY scripts/path-hint.cjs ./scripts/path-hint.cjs
COPY ui ./ui
COPY assets ./assets
RUN npm ci && npm run build && npm prune --omit=dev && npm link

COPY --chmod=755 deploy/start.sh /usr/local/bin/noctis-start

# Agents and their logins live in the node user's home (a volume), work in /work (a volume).
RUN mkdir -p /work && chown -R node:node /work
USER node
ENV HOME=/home/node NPM_CONFIG_PREFIX=/home/node/.npm-global PATH=/home/node/.npm-global/bin:$PATH
WORKDIR /work
EXPOSE 4317
# Behind Caddy on the compose network: bind all interfaces inside the container only.
CMD ["noctis-start"]
