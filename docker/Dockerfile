# syntax=docker/dockerfile:1
# The Vault image. The release workflow builds it for linux/amd64 and
# linux/arm64 with the repository root as the context. DOPBASE_SOURCE picks
# where the binary comes from:
#
#   release  the GitHub release archive, checked against checksums.txt
#   bundle   verified-release artifact directory from this workflow run
#   source   this checkout, compiled for the target platform
#
# All run on the build machine's own platform, so nothing compiles under
# emulation. Only the small final stage runs once per target platform, and it
# keeps nothing from them except the static binary.

ARG DOPBASE_SOURCE=source
ARG ALPINE_VERSION=3.24
ARG RUST_VERSION=1.98.0
ARG BUN_VERSION=1.4.0
ARG XX_VERSION=1.6.1

FROM --platform=$BUILDPLATFORM tonistiigi/xx:${XX_VERSION} AS xx

# The release binary for the target platform.
FROM --platform=$BUILDPLATFORM alpine:${ALPINE_VERSION} AS binary-release
RUN apk add --no-cache curl
ARG DOPBASE_VERSION
ARG TARGETARCH
WORKDIR /release
RUN <<EOF
set -eu
test -n "$DOPBASE_VERSION"
base="https://github.com/adwiteeymauriya/vault/releases/download/${DOPBASE_VERSION}"
archive="dopbase_${DOPBASE_VERSION}_linux_${TARGETARCH}.tar.gz"
curl -fsSL --retry 3 --connect-timeout 10 -o checksums.txt "$base/checksums.txt"
curl -fsSL --retry 3 --connect-timeout 10 -o "$archive" "$base/$archive"
line=$(grep "  ${archive}\$" checksums.txt || true)
if [ -z "$line" ]; then
  echo "checksums.txt has no entry for $archive." >&2
  exit 1
fi
echo "$line" | sha256sum -c -
tar -xzf "$archive" dopbase
mv dopbase /dopbase
EOF

# The Actions bundle includes both architectures. Use only the matching
# archive and require its exact checksum before extracting the executable.
FROM --platform=$BUILDPLATFORM alpine:${ALPINE_VERSION} AS binary-bundle
ARG DOPBASE_VERSION
ARG TARGETARCH
WORKDIR /bundle
COPY checksums.txt dopbase_${DOPBASE_VERSION}_linux_${TARGETARCH}.tar.gz ./
RUN <<EOF
set -eu
archive="dopbase_${DOPBASE_VERSION}_linux_${TARGETARCH}.tar.gz"
expected=$(awk -v name="$archive" '$2==name {print $1}' checksums.txt)
actual=$(sha256sum "$archive")
test "$expected" = "${actual%% *}"
tar -xzf "$archive" dopbase
test -f dopbase && test ! -L dopbase || exit 1
mv dopbase /dopbase
EOF

# The Admin UI is the same on every platform, so it builds once.
FROM --platform=$BUILDPLATFORM oven/bun:${BUN_VERSION}-alpine AS ui
WORKDIR /src
# A workspace install needs every member's package.json, but only the UI's
# dependencies are installed.
COPY package.json bun.lock ./
COPY ui/package.json ./ui/
COPY docs/package.json ./docs/
COPY e2e/package.json ./e2e/
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --filter ./ui
COPY config ./config
COPY ui ./ui
RUN bun run build:ui

# This checkout, cross-compiled to a static musl binary with clang and lld.
# The target folder is a cache mount, so later builds only recompile what
# changed.
FROM --platform=$BUILDPLATFORM rust:${RUST_VERSION}-alpine${ALPINE_VERSION} AS binary-source
COPY --from=xx / /
# utoipa-swagger-ui's build script downloads Swagger UI with curl.
RUN apk add --no-cache clang lld curl musl-dev
ARG TARGETPLATFORM
RUN xx-apk add --no-cache musl-dev gcc && xx-cargo --setup-target-triple
WORKDIR /src
COPY app ./app
COPY --from=ui /src/ui/dist ./ui/dist
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/src/app/target,sharing=locked \
    xx-cargo build --manifest-path app/Cargo.toml --locked --release --bin vault \
    && cp "app/target/$(xx-cargo --print-target-triple)/release/vault" /dopbase \
    && xx-verify --static /dopbase

FROM binary-${DOPBASE_SOURCE} AS binary

# Alpine's base already carries the CA bundle that rustls reads, so nothing is
# installed here.
FROM alpine:${ALPINE_VERSION}

ARG DOPBASE_VERSION

COPY --from=binary /dopbase /usr/local/bin/vault

RUN <<EOF
set -eu
ln -s vault /usr/local/bin/dopbase
reported=$(vault --version)
if [ "$reported" != "v$DOPBASE_VERSION" ]; then
  echo "Expected v$DOPBASE_VERSION, but the binary reported $reported." >&2
  exit 1
fi
adduser -D -u 10001 dopbase
install -d -o dopbase -g dopbase /data
EOF

LABEL org.opencontainers.image.title="Vault" \
      org.opencontainers.image.description="Self-hosted, open-source secrets manager for developers and AI coding agents." \
      org.opencontainers.image.url="https://github.com/adwiteeymauriya/vault" \
      org.opencontainers.image.documentation="https://github.com/adwiteeymauriya/vault/tree/main/docs" \
      org.opencontainers.image.source="https://github.com/adwiteeymauriya/vault" \
      org.opencontainers.image.vendor="adwiteeymauriya" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.version="${DOPBASE_VERSION}"

ENV DOPBASE_HOST=0.0.0.0
ENV DOPBASE_DATA_DIR=/data

USER dopbase
WORKDIR /data

EXPOSE 8840

ENTRYPOINT ["vault"]
CMD ["server", "start"]
