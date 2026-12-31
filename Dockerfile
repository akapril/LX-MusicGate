# The bundles and production dependencies are JS and Wasm. Keep native
# build tools (including esbuild) on the host architecture and out of runtime.
FROM --platform=$BUILDPLATFORM node:22-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
ARG LX_NPM_REGISTRY=https://registry.npmjs.org
RUN npm ci --registry="$LX_NPM_REGISTRY" --no-audit --no-fund
COPY src ./src
COPY assets/sample.mp3 ./assets/sample.mp3
COPY scripts/check-build.mjs ./scripts/check-build.mjs
RUN npm run build && npm prune --omit=dev --ignore-scripts --offline --no-audit --no-fund \
  && node scripts/check-build.mjs

# Cover extraction needs FFmpeg's seekable fd: input and attached-picture selection.
FROM node:22-trixie-slim
WORKDIR /app
ARG DEBIAN_MIRROR=deb.debian.org
RUN sed -i "s|http://deb.debian.org/|http://${DEBIAN_MIRROR}/|" /etc/apt/sources.list.d/debian.sources \
  && apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY --from=builder /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY scripts/data-backup.mjs ./scripts/data-backup.mjs
COPY LICENSE ./
RUN install -d -m 0700 -o node -g node /app/data
USER node
RUN test -w /app/data && node --check scripts/data-backup.mjs \
  && node -e "require('node:sqlite');require('quickjs-emscripten')" && ffprobe -version >/dev/null

ENV NODE_ENV=production \
    LX_HOST=0.0.0.0 \
    PORT=18726 \
    LX_CONTAINER=1 \
    LX_TAILSCALE_SERVE=0 \
    LX_OGG_TRANSCODE=1 \
    LX_CHART_REFRESH_MS=1800000

EXPOSE 18726
VOLUME ["/app/data"]
HEALTHCHECK --interval=60s --timeout=5s --start-period=15s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/settings',{method:'HEAD'}).then(r=>process.exit(r.ok?0:1))"]
CMD ["node", "dist/private.mjs"]
