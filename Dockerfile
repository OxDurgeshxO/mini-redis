FROM node:24-alpine AS builder
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
# Listens beyond the container. Set REDIS_PASSWORD if others can reach the port.
ENV HOST=0.0.0.0
ENV REDIS_AOF_PATH=/data/appendonly.aof
ENV REDIS_RDB_PATH=/data/dump.rdb

# The server never runs npm, so leave it out of the image.
RUN apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
  && mkdir -p /data && chown node:node /data

COPY package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist

USER node
VOLUME /data
EXPOSE 6379 9121

HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:9121/healthz || exit 1

CMD ["node", "dist/index.js"]
