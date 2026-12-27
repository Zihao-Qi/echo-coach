#!/usr/bin/env bash
# Rehearse promotion to loopback only. There is deliberately no registry input.
set -euo pipefail
out="$RUNNER_TEMP/candidate"
python3 scripts/release/candidate.py verify "$out"
manifest=$(jq -er .manifest "$out/receipt.json")
repo=127.0.0.1:5500/echo-public
registry=registry@sha256:46faa9a1ae6813194b53921a370f2f4f8c5e1aae228a89bceafef5847a6a3278
docker run -d --name rehearsal-registry -p 127.0.0.1:5500:5000 "$registry"
trap 'docker rm -fv rehearsal-registry >/dev/null' EXIT
curl --fail --silent --retry 10 --retry-connrefused http://127.0.0.1:5500/v2/ >/dev/null
test "$(dpkg-query -W -f='${Status} ${Version}' skopeo)" = 'install ok installed 1.13.3+ds1-2ubuntu0.24.04.3'
skopeo copy --preserve-digests --dest-tls-verify=false "oci-archive:$out/image.tar:public" "docker://$repo:candidate"
# Pull by manifest digest, not tag; hash the fetched manifest and each referenced blob.
back=$(mktemp -d)
skopeo copy --preserve-digests --src-tls-verify=false "docker://$repo@$manifest" "dir:$back"
check() { printf '%s  %s\n' "${1#sha256:}" "$2" | sha256sum --check --status; }
check "$manifest" "$back/manifest.json"
while read -r digest; do check "$digest" "$back/${digest#sha256:}"; done < <(jq -r '.config, .layers[]' "$out/receipt.json")
printf 'Local registry digest verified: `%s` (linux/amd64); commit `%s`, run %s attempt %s. No remote registry write.\n' "$manifest" "$GITHUB_SHA" "$GITHUB_RUN_ID" "$GITHUB_RUN_ATTEMPT" >> "$GITHUB_STEP_SUMMARY"
