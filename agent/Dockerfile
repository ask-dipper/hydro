# Build from the repository's root. See compose.yaml.
FROM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod ./
COPY cmd cmd
COPY internal internal
RUN CGO_ENABLED=0 go build -o /out/ ./cmd/hydro ./cmd/practice-store

# Hydro with an invented store. The folders copied here set who can open each volume.
FROM busybox:1.37 AS practice
RUN adduser -D -u 1000 owner && mkdir -p /records /agents/stock-bot /owner \
    && echo '{"version": 1, "store": {"socket": "/records/owner.sock"}}' >/owner/hydro.json \
    && chown -R 1000:1000 /records && chmod 700 /records \
    && chown 1000:1000 /agents && chown 1000:2000 /agents/stock-bot && chmod 2750 /agents/stock-bot
ARG AGENTS=agents.json
COPY --chown=1000:1000 agent/$AGENTS /records/agents.json
COPY --from=build /out/ /usr/local/bin/
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY agent/practice.sh /
USER 1000:1000
CMD ["sh", "/practice.sh"]

FROM node:24-alpine AS agent
WORKDIR /agent
COPY agent/package.json agent/package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev && mkdir /state && chown 1500:2000 /state
COPY agent/*.mjs ./
COPY --from=build /out/hydro /usr/local/bin/
COPY examples/hide-sold-out /workspace
RUN echo '{"version": 1, "store": {"socket": "/hydro/hydro.sock"}}' >/workspace/hydro.json
USER 1500:2000
WORKDIR /workspace
ENTRYPOINT ["node", "/agent/main.mjs"]

FROM node:24-alpine AS gateway
COPY agent/gateway.mjs /
USER 1600:1600
CMD ["node", "/gateway.mjs"]
