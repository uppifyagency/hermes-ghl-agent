# Runtime and test image of hermes-ghl-agent.
#
#   docker build -t hermes-ghl-agent .
#   docker run --rm --network none hermes-ghl-agent            # full offline suite (npm test)
#
# NODE_VERSION must equal engine/.node-version (install/tests/dockerfile.test.mjs checks it).
# System packages come from install/system-deps.txt, the same list `hermes-ghl-agent init` installs.
ARG NODE_VERSION=26.7.0
FROM node:${NODE_VERSION}-bookworm-slim

# tini is PID 1: the worker starts detached children, and a PID 1 that never reaps leaves them as
# zombies. On a host, systemd does this job, so tini is not in system-deps.txt.
COPY install/system-deps.txt /tmp/system-deps.txt
RUN apt-get update \
 && apt-get install -y --no-install-recommends $(awk '!/^#/ && NF {print $1}' /tmp/system-deps.txt) tini \
 && rm -rf /var/lib/apt/lists/* /tmp/system-deps.txt \
 && install -d -o node -g node /app

# Dependencies first, so a source change does not reinstall them. No browser download: the
# Chromium that `ghl session` uses is installed by `hermes-ghl-agent init`, not needed by tests.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /app
USER node
COPY --chown=node:node engine/package.json engine/package-lock.json engine/
COPY --chown=node:node agent/package.json agent/package-lock.json agent/
RUN cd engine && npm ci --no-audit --no-fund && cd ../agent && npm ci --no-audit --no-fund

COPY --chown=node:node . .
# Some tests ask git whether lock files are ignored: they need a repository, not history.
RUN git init -q && git config user.email build@localhost && git config user.name build

ENTRYPOINT ["tini", "--"]
CMD ["sh", "scripts/test.sh"]
