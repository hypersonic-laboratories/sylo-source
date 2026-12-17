#!/usr/bin/env bash
# The server image built from this tree, then tried in Docker with every trial that needs no secret (src/trials.ts); nothing is stored or pushed.
# The public repository's image workflow runs it before it stores an image, and this repository's test build runs it in a written public copy:
#
#   apps/selfhost/check-image.sh <image tag> <release> [<the trials' prefix>]
#
# From the tree's root, after an install the trials can load (the terminal client and the crypto core's sources). The trials' client takes the
# crypto core's module this tree has, or, where none is built, the one the image carries. What the trials make is removed; the image stays.
set -euo pipefail

if (($# < 2 || $# > 3)); then
  echo "usage: apps/selfhost/check-image.sh <image tag> <release> [<the trials' prefix>]" >&2
  exit 2
fi
tag="$1"
release="$2"
prefix="${3:-sylo-selfhost-image}"
# The release as the image takes it (src/workerd-config.ts, RELEASE): its banner, its proofs and the backend's start line state it.
if [[ ! $release =~ ^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$ ]]; then
  echo "the release is 1 to 64 letters, digits and . _ + -, starting with a letter or a digit" >&2
  exit 2
fi

df -h /
docker build --file apps/selfhost/Dockerfile --tag "${tag}" --build-arg "SYLO_RELEASE=${release}" .

module=crypto/wasm/dist/wasm/sylo_crypto.wasm
if [[ ! -f ${module} ]]; then
  # A container made and never started, only to copy the file out of the image.
  holder="$(docker create "${tag}")"
  trap 'docker rm --force "${holder}" >/dev/null 2>&1 || true' EXIT
  mkdir -p -- "$(dirname -- "${module}")"
  docker cp "${holder}:/app/${module}" "${module}"
  echo "the trials' client takes the crypto core's module the image carries"
fi

node --conditions=@sylo/source apps/selfhost/src/trials.ts --image "${tag}" --prefix "${prefix}"
df -h /
