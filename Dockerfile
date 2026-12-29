FROM node:22-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN node_modules/.bin/esbuild private.mjs \
  --bundle --platform=node --format=esm \
  --loader:.mp3=binary --external:quickjs-emscripten \
  --outfile=dist/private.mjs

FROM node:22-slim
WORKDIR /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/lx-runtime.mjs ./lx-runtime.mjs
RUN mkdir -p /app/data/users && chmod 700 /app/data /app/data/users

ENV NODE_ENV=production \
    LX_HOST=0.0.0.0 \
    PORT=18726 \
    LX_TAILSCALE_SERVE=0 \
    LX_OGG_TRANSCODE=1 \
    LX_CHART_REFRESH_MS=1800000

EXPOSE 18726
VOLUME ["/app/data"]
CMD ["node", "dist/private.mjs"]
