FROM node:22-slim

WORKDIR /app

# Zero npm dependencies: only package metadata, ESM source, and static assets are needed
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public

# Writable SQLite directory for non-root node user (WAL mode creates .sqlite, -wal, -shm)
RUN mkdir -p /app/data && chown -R node:node /app/data

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3847 \
    DB_PATH=/app/data/otp-hub.sqlite \
    TRUST_PROXY=true \
    PROXY_MODE=xff \
    TRUST_PROXY_HOPS=1

USER node

EXPOSE 3847

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + ((process.env.PORT || '').trim() || 3847) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "--no-warnings=ExperimentalWarning", "src/index.js"]
