# A person's cloud computer: our worker and the unmodified Claude Code, which its person signs in to.
# Nothing else that answers: OpenAI does not allow its program in hosted services, and
# tests/computers.test.ts keeps it out. See docs/cloud-computer.md.
#
#   docker build -f deploy/computer/Dockerfile -t agentycs-computer .
#
# Every version here is fixed, and at least 7 days old when it is changed.

FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/protocol packages/protocol
COPY packages/client packages/client
COPY packages/toolkit packages/toolkit
RUN corepack pnpm install --frozen-lockfile --filter "@ycs/client..." --filter "@ycs/toolkit"
RUN npm install --global --prefix /opt/claude --no-fund --no-audit @anthropic-ai/claude-code@2.1.351

FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
RUN apt-get update -q \
  && apt-get install -y -q --no-install-recommends bubblewrap ca-certificates git procps socat \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /opt/claude /opt/claude
COPY --from=build /app /app
# A system user for each computer, so that a program finds who it is. The server hands the numbers out
# (UIDS in packages/backend/src/computers/service.ts). Anybody may write in /home/person: it is the
# computer's own disk, and only its one user is ever there.
RUN ln -s /opt/claude/bin/claude /usr/local/bin/claude \
  && for i in $(seq 20000 20999); do \
       echo "person$i:x:$i:$i::/home/person/me:/bin/sh" >> /etc/passwd; \
       echo "person$i:x:$i:" >> /etc/group; \
     done \
  && mkdir -m 1777 /home/person \
  && mkdir /mnt/agentycs
ENV HOME=/home/person/me LANG=C.UTF-8 DISABLE_AUTOUPDATER=1
WORKDIR /app/packages/client
VOLUME /home/person
ENTRYPOINT ["node", "--import", "tsx", "src/computer.ts"]
