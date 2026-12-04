FROM node:22-alpine

ENV NODE_ENV=production

WORKDIR /app

# npm ci installs exactly what package-lock.json pins, so builds are reproducible.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js ./

USER node

EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://localhost:5000/healthz || exit 1

# Exec form keeps node as PID 1 so it receives SIGTERM directly.
CMD ["node", "server.js"]
