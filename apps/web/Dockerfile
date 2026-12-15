# Build from the main folder of the repository:
#   docker build -f apps/web/Dockerfile -t lavalink-manager-dashboard:local .

# The result is plain JavaScript, so it can be built once for every architecture.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /src
RUN npm install --global pnpm@10.28.2
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages packages
COPY apps/web apps/web
# Next.js stores the address of the API in its build. `backend` is its name in deploy/compose.yml.
ARG LM_API_URL=http://backend:4000
ENV LM_API_URL=$LM_API_URL LM_STANDALONE=true NEXT_TELEMETRY_DISABLED=1
RUN pnpm install --frozen-lockfile --filter "@lavalink-manager/web..." \
  && pnpm --filter "@lavalink-manager/web..." run build

FROM node:24-alpine
# Docker sets HOSTNAME to the name of the container, and Next.js would listen on that only.
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build /src/apps/web/.next/standalone ./
COPY --from=build /src/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=1s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/login').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]
