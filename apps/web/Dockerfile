ARG NGINX_IMAGE=nginx:alpine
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
RUN pnpm --filter @arcadeforge/web run build

FROM ${NGINX_IMAGE}
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=workspace /srv/arcadeforge/apps/web/dist /usr/share/nginx/html
EXPOSE 3000
