FROM node:22-bookworm-slim AS build

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    python3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npm run build -- --rootDir . && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
    age \
    util-linux \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production
ENV ALH_DB=/app/data/asset-lakehouse.db
ENV ALH_RAW_DIR=/app/raw
ENV ALH_EXPORT_DIR=/app/exports
ENV ALH_LOCK_FILE=/app/state/sync.lock
ENV ALH_BACKUP_TMP_DIR=/app/backup-tmp

COPY --from=build --chown=node:node /app/package*.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/src/connectors/fixture-securities/fixtures \
    ./dist/src/connectors/fixture-securities/fixtures
COPY docker/alh-entrypoint.sh /usr/local/bin/alh-entrypoint

RUN mkdir -p /app/data /app/raw /app/exports /app/state \
    && chmod 0555 /usr/local/bin/alh-entrypoint \
    && chown -R node:node /app/data /app/raw /app/exports /app/state

USER node
ENTRYPOINT ["/usr/local/bin/alh-entrypoint"]
CMD ["--help"]
