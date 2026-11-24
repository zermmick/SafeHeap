FROM oven/bun:1 AS web-build
WORKDIR /build/web
COPY web/package.json web/bun.lock ./
RUN bun install --frozen-lockfile
COPY web/ ./
RUN bun run build

FROM rust:1.100-slim-bookworm AS api-build
WORKDIR /build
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
