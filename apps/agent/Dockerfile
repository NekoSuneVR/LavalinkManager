# Build from the main folder of the repository:
#   docker build -f apps/agent/Dockerfile -t lavalink-manager-agent:local .

# The result is plain JavaScript, so it can be built once for every architecture.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /src
RUN npm install --global pnpm@10.28.2
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages packages
COPY apps/agent apps/agent
RUN pnpm install --frozen-lockfile --filter "@lavalink-manager/agent..." \
  && pnpm --filter @lavalink-manager/agent run build

FROM node:24-alpine
ENV NODE_ENV=production LM_AGENT_DATA=/data
COPY --from=build /src/apps/agent/dist/agent.mjs /app/agent.mjs
VOLUME /data
# Runs as root, because the Docker socket normally belongs to root. Access to that socket means
# control of the host in any case, so another user would not add protection.
ENTRYPOINT ["node", "/app/agent.mjs"]
