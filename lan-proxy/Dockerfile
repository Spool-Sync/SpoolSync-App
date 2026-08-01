# SpoolSync LAN proxy — small, non-root image.
FROM node:22-alpine

# Tini for correct signal handling (clean shutdown of long-lived WS connections).
RUN apk add --no-cache tini

WORKDIR /app

# Install production deps only, using the lockfile for reproducibility.
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY server.js ./

# Run as the built-in unprivileged "node" user.
USER node

ENV LISTEN_ADDR=0.0.0.0 \
    LISTEN_PORT=80 \
    UPSTREAM_HOST=spoolsync.honex.life \
    UPSTREAM_PORT=443

EXPOSE 80

# Health check hits the local /healthz endpoint (does NOT proxy upstream).
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "require('http').get({host:'127.0.0.1',port:process.env.LISTEN_PORT||80,path:'/healthz'},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server.js"]
