# Server and pages of a team, one service. Build from the root of the repository:
#   docker build -f deploy/server/Dockerfile -t agentycs-server .
# The version of deploy/computer/Dockerfile.
FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
ENV CI=1 NEXT_TELEMETRY_DISABLED=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile --filter '!@ycs/desktop'
# The pages ask the server at the address they came from.
# Search engines are told where they are.
ARG PUBLIC_URL
ARG RAILWAY_PUBLIC_DOMAIN
RUN NEXT_PUBLIC_YCS_SITE="${PUBLIC_URL:-${RAILWAY_PUBLIC_DOMAIN:+https://$RAILWAY_PUBLIC_DOMAIN}}" \
  NEXT_PUBLIC_YCS_API_URL=/v1 pnpm -C apps/dashboard build && rm -rf apps/dashboard/.next/cache
ENV NODE_ENV=production DATA_DIR=/data
EXPOSE 8080
# It ends its parts itself, so it must get the host's signal.
CMD ["node", "deploy/server/start.mjs"]
