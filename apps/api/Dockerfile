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
COPY --chown=node:node . .
RUN pnpm run build:packages
RUN pnpm --filter @arcadeforge/api run build
USER node
EXPOSE 8080 4100
CMD ["node", "apps/api/dist/index.js"]
