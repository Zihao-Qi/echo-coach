#!/usr/bin/env bash
# Manual GitHub-hosted rehearsal only; no cloud credentials or remote writes.
set -euo pipefail
out="$RUNNER_TEMP/candidate"
ctx=$(mktemp -d "$RUNNER_TEMP/candidate-context.XXXXXX")
trap 'rm -rf "$ctx"' EXIT
mkdir "$out"
python3 scripts/release/candidate.py guard
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
inputs=scripts/release/public-inputs.txt
git ls-tree -r --name-only "$GITHUB_SHA" -- .dockerignore Dockerfile package.json package-lock.json next.config.ts postcss.config.mjs tsconfig.json src public > "$ctx.list"
cmp "$inputs" "$ctx.list"
mapfile -t paths < "$inputs"
# Only regular tracked blobs, never a symlink/submodule, generated file or worktree secret.
git --literal-pathspecs ls-tree -r "$GITHUB_SHA" -- "${paths[@]}" | awk '$1!="100644" || $2!="blob" {exit 1}'
git --literal-pathspecs archive "$GITHUB_SHA" -- "${paths[@]}" | tar -x -C "$ctx"
base=$(python3 scripts/release/candidate.py base)
[[ $(grep -c '^FROM ' "$ctx/Dockerfile") = 3 && $(grep -c '^FROM node:22-bookworm-slim AS ' "$ctx/Dockerfile") = 3 ]]
sed -i "s|^FROM node:22-bookworm-slim AS |FROM $base AS |" "$ctx/Dockerfile"
docker build --no-cache --platform linux/amd64 --build-arg NEXT_PUBLIC_ECHO_PUBLIC_DEMO=true -t echo-public:export "$ctx"
# Convert to OCI *before* testing. Never assume conversion preserved a Docker manifest.
test "$(dpkg-query -W -f='${Status} ${Version}' skopeo)" = 'install ok installed 1.13.3+ds1-2ubuntu0.24.04.3'
skopeo copy --format oci docker-daemon:echo-public:export "oci-archive:$out/image.tar:public"
python3 scripts/release/candidate.py record "$out"
skopeo copy "oci-archive:$out/image.tar:public" docker-daemon:echo-public:under-test
image=$(jq -er .config "$out/receipt.json")
docker image inspect echo-public:under-test | jq -e --slurpfile r "$out/receipt.json" '.[0] | .Id == $r[0].config and .RootFS.Layers == $r[0].diff_ids and .Os == "linux" and .Architecture == "amd64"' >/dev/null
bash tests/public-demo/run-image.sh "$image"
printf 'receipt_hash=sha256:%s\n' "$(sha256sum "$out/receipt.json" | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"
