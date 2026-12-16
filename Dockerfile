# The Firefox libraries Camoucat needs (Playwright's Debian 12 list), without libavcodec: that
# system FFmpeg (about 100 MB) only adds H.264 encoding, which hCaptcha doesn't look at. Shared by
# the browser download and the final image.
FROM public.ecr.aws/docker/library/node:24-bookworm-slim AS runtime-base
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates libasound2 libatk1.0-0 libcairo-gobject2 libcairo2 libdbus-1-3 libdbus-glib-1-2 \
      libfontconfig1 libfreetype6 libgdk-pixbuf-2.0-0 libglib2.0-0 libgtk-3-0 libharfbuzz0b \
      libpango-1.0-0 libpangocairo-1.0-0 libx11-6 libx11-xcb1 libxcb-shm0 libxcb1 libxcomposite1 \
      libxcursor1 libxdamage1 libxext6 libxfixes3 libxi6 libxrandr2 libxrender1 libxtst6 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM public.ecr.aws/docker/library/node:24-bookworm-slim AS pnpm
WORKDIR /app
RUN npm install -g pnpm@11.20.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Bundle the server (Effect and the rest are inlined into dist/main.js).
FROM pnpm AS build
RUN --mount=type=cache,id=tollgate-pnpm,target=/pnpm/store \
    pnpm install --store-dir=/pnpm/store --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN pnpm build

# Only the runtime dependencies (camoucore, playwright-core), in a clean install.
FROM pnpm AS deps
RUN --mount=type=cache,id=tollgate-pnpm,target=/pnpm/store \
    pnpm install --store-dir=/pnpm/store --frozen-lockfile --prod --ignore-scripts

# Download Camoucat and its fingerprint data, and drop the fonts the fingerprint OS never reads.
# Camoucat looks up its releases on the GitHub API, which rate-limits anonymous calls. A
# `github_token` build secret (optional) is used for that and never lands in a layer.
FROM runtime-base AS browser
ARG BROWSER_OS=windows
ENV XDG_CACHE_HOME=/opt/cache
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY scripts/fetch-browser.ts scripts/prune-fonts.ts ./scripts/
RUN --mount=type=secret,id=github_token,env=GITHUB_TOKEN \
    node scripts/fetch-browser.ts && node scripts/prune-fonts.ts "$BROWSER_OS" \
    && rm -rf /opt/cache/fontconfig /opt/cache/camoucat/fontconfig

FROM runtime-base
ARG BROWSER_OS=windows
ENV NODE_ENV=production XDG_CACHE_HOME=/opt/cache HOST=0.0.0.0 PORT=8000 RUNS_DIR=/data/runs \
    BROWSER_OS=$BROWSER_OS
RUN mkdir -p /data && chown node:node /data
COPY LICENSE package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=browser --chown=node:node /opt/cache /opt/cache
USER node
VOLUME ["/data"]
EXPOSE 8000
CMD ["node", "--no-warnings", "dist/main.js"]
