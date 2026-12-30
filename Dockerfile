FROM node:22-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
ARG LX_NPM_REGISTRY=https://registry.npmjs.org
RUN npm ci --registry="$LX_NPM_REGISTRY" --no-audit --no-fund
COPY . .
RUN npm run check:build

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
