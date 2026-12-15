# Build from the main folder of the repository:
#   docker build -f apps/api/Dockerfile -t lavalink-manager-backend:local .

# Runs on the target architecture, because the SQLite driver is native code.
FROM node:24-alpine AS build
WORKDIR /src
RUN npm install --global pnpm@10.28.2
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages packages
COPY apps/api apps/api
RUN pnpm install --frozen-lockfile --filter "@lavalink-manager/api..." \
  && pnpm --filter "@lavalink-manager/api..." run build \
  && pnpm --filter @lavalink-manager/api deploy --legacy --prod /out

FROM node:24-alpine
ENV NODE_ENV=production \
  LM_HOST=0.0.0.0 \
  LM_DATABASE_URL=/data/manager.db \
  LM_ARTIFACT_FOLDER=/data/artifacts \
  LM_MASTER_KEY_FILE=/keys/master.key
WORKDIR /app
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
# New volumes take over the owner of these folders.
RUN mkdir -p /data /keys /enrolment && chown node:node /data /keys /enrolment && chmod 700 /data /keys
USER node
VOLUME ["/data", "/keys"]
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=1s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.LM_PORT||4000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
