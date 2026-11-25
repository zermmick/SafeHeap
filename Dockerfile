FROM oven/bun:1 AS web-build
WORKDIR /build
COPY web/package.json web/bun.lock ./web/
RUN cd web && bun install --frozen-lockfile
# The web build imports ../../shared/thresholds.json, so the shared bands must
# sit beside web/ in the image exactly as they do in the repository.
COPY shared/ ./shared/
COPY web/ ./web/
RUN cd web && bun run build

FROM rust:1.100-slim-bookworm AS api-build
WORKDIR /build
COPY shared/ ./shared/
COPY server/ ./server/
RUN cargo build --release --locked --manifest-path server/Cargo.toml

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app/server
COPY --from=api-build /build/server/target/release/safeheap-api /usr/local/bin/safeheap-api
COPY --from=web-build /build/web/dist /app/web/dist
ENV WEB_DIST=/app/web/dist
ENV SAFEHEAP_HOST=0.0.0.0
EXPOSE 8080
CMD ["safeheap-api"]
