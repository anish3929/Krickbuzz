FROM node:24-bookworm-slim AS web
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
ARG VITE_SENTRY_DSN
RUN npm run build

FROM node:24-bookworm-slim AS dependencies
WORKDIR /app/backend
RUN apt-get update && apt-get install -y --no-install-recommends python3 g++ make \
    && rm -rf /var/lib/apt/lists/*
COPY backend/package*.json ./
RUN npm ci --omit=dev

FROM node:24-bookworm-slim
WORKDIR /app/backend
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DB_PATH=/data/krikbuzz.db BACKUP_DIR=/backups
COPY --from=dependencies /app/backend/node_modules ./node_modules
COPY backend/ ./
COPY --from=web /app/frontend/dist /app/frontend/dist
RUN mkdir -p /data /backups && chown node:node /data /backups
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--require", "./container-user.js", "index.js"]
