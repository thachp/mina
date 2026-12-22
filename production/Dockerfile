# syntax=docker/dockerfile:1
FROM rust:1.92-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY src ./src
COPY migrations ./migrations
RUN cargo build --release --locked

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/target/release/mina-production-core /usr/local/bin/mina-mcp
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/mina-mcp"]
