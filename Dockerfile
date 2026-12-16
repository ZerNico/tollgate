FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production XDG_CACHE_HOME=/opt/cache HOST=0.0.0.0 PORT=8000 RUNS_DIR=/data/runs
RUN npm install -g pnpm@11.20.0
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts
# The system libraries Firefox (and so Camoucat) needs.
RUN pnpm exec playwright-core install-deps firefox && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /opt/cache /data && chown -R node:node /opt/cache /data
COPY LICENSE ./
COPY src ./src
COPY scripts ./scripts
USER node
RUN node scripts/fetch-browser.ts
VOLUME ["/data"]
EXPOSE 8000
CMD ["node", "src/main.ts"]
