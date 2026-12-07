ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_IMAGE} AS workspace
WORKDIR /srv/arcadeforge
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/verifier/package.json apps/verifier/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/
COPY packages/runtime/package.json packages/runtime/
COPY packages/storage/package.json packages/storage/
RUN pnpm install --frozen-lockfile
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
RUN pnpm --filter @arcadeforge/verifier exec playwright install --with-deps --only-shell chromium \
    && apt-get update && apt-get install -y --no-install-recommends fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/* \
    && chmod -R a+rX /opt/playwright
COPY --chown=node:node . .
RUN pnpm run build:packages
RUN pnpm --filter @arcadeforge/verifier run build
USER node
EXPOSE 4200
CMD ["node", "apps/verifier/dist/index.js"]
