#!/usr/bin/env bash
set -euo pipefail

# Run only on the GitHub Actions image runner. No cloud/registry configuration.
image="$1"
dir=$(mktemp -d "$RUNNER_TEMP/public-demo.XXXXXX")
net=
app=
holder=
proxy_pid=
fail() { printf 'Public demo verification failed: %s\n' "$1" >&2; exit 1; }

# Only remove IDs acquired by this run. A collision on the restart target must
# never cause us to delete an unrelated container with the same name.
stop_exercise() {
  local failed=0 status=0
  if [[ -n "$proxy_pid" ]]; then
    kill "$proxy_pid" || failed=1
    wait "$proxy_pid" || status=$?
    [[ "$status" == 0 || "$status" == 143 ]] || failed=1
    proxy_pid=
  fi
  if [[ -n "$app" ]]; then
    docker rm -f "$app" >/dev/null || failed=1
    app=
  fi
  if [[ -n "$holder" ]]; then
    docker rm -f "$holder" >/dev/null || failed=1
    holder=
  fi
  return "$failed"
}
cleanup() {
  local status=$?
  stop_exercise || status=1
  if [[ -n "$net" ]]; then docker network rm "$net" >/dev/null || status=1; fi
  exit "$status"
}
trap cleanup EXIT

# Capture the actual kernel namespace and the host-side end of its veth pair.
network_identity() {
  local identity
  identity=$(docker exec "$1" sh -ec 'readlink /proc/self/ns/net; cat /sys/class/net/eth0/iflink') || return 1
  [[ "$identity" =~ ^net:\[[0-9]+\]$'\n'[1-9][0-9]*$ ]] || return 1
  printf '%s' "$identity"
}

# No docker inspect output (including environment values) goes to the log.
check_network() {
  local owner_identity app_identity
  endpoint=$(docker inspect "$holder" | jq -er --arg net "$net" '
    .[0] | select(.State.Running and (.State.StartedAt | length) > 0) | .State.StartedAt as $started |
    .NetworkSettings.Networks | select(length == 1) | .[] |
    select(.NetworkID == $net and (.EndpointID | length) == 64 and
           (.IPAddress | test("^[0-9]+(\\.[0-9]+){3}$"))) |
    [$started, .EndpointID, .IPAddress] | @tsv') || fail 'invalid holder endpoint.'
  owner_identity=$(network_identity "$holder") || fail 'missing holder network identity.'
  app_identity=$(network_identity "$app") || fail 'missing app network identity.'
  [[ "$app_identity" == "$owner_identity" ]] || fail 'app is not sharing the holder network.'
  started=$(docker inspect "$app" | jq -er '.[0] | select(.State.Running) | .State.StartedAt')
  [[ -n "$started" ]] || fail 'missing application start time.'
  snapshot="$endpoint:$owner_identity"
}

# Don't publish app logs until they've been checked for synthetic sensitive data.
safe_app_logs() {
  if ! docker logs "$app" > "$1" 2>&1; then
    fail 'could not collect container logs.'
  fi
  if grep -Fq PUBLIC_DEMO_UNEXPECTED_OUTBOUND "$1"; then
    fail 'the app attempted a server-side network connection (PUBLIC_DEMO_UNEXPECTED_OUTBOUND).'
  fi
  if grep -Fqf "$PUBLIC_DEMO_LOG_MARKERS" "$1"; then
    fail 'a synthetic request, answer, feedback or cookie marker leaked into app logs; output withheld.'
  fi
}

net=$(docker network create --internal echo-public-demo-ci)
[[ -n "$net" && $(docker network inspect -f '{{.Internal}}' "$net") == true ]] || fail 'expected internal network.'

# Temporary diagnostic for this PR: compare to an ordinary container restart.
holder=$(docker create --init --pull never --network "$net" --entrypoint /bin/sleep "$image" infinity)
docker start "$holder" >/dev/null
before=$(network_identity "$holder")
old_id=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.EndpointID}}{{end}}' "$holder")
docker restart "$holder" >/dev/null
after=$(network_identity "$holder")
new_id=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.EndpointID}}{{end}}' "$holder")
[[ ${#old_id} == 64 && ${#new_id} == 64 && "$old_id" != "$new_id" && "${before##*$'\n'}" != "${after##*$'\n'}" ]] || fail 'no endpoint or peer churn.'
echo 'Control restart changed both the endpoint and host peer.'
stop_exercise
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
  -keyout "$dir/key.pem" -out "$dir/cert.pem" 2>/dev/null
export PUBLIC_DEMO_LOG_MARKERS="$dir/markers"
printf '%s\n' DEMO_ANSWER_MARKER DEMO_REQUEST_BODY_MARKER SYNTHETIC_BYOK_HEADER_ONLY_MARKER \
  'This demo shows sample feedback. It does not assess whether your answer is correct.' > "$PUBLIC_DEMO_LOG_MARKERS"

# The baked demo image must not start without the explicit runtime selection.
rc=0
timeout 15s docker run --rm --network none "$image" > "$dir/invalid-config" 2>&1 || rc=$?
printf 'Invalid-config probe exit: %s (expected 1)\n' "$rc"
tail -n +1 "$dir/invalid-config"
test "$rc" -eq 1 || fail "invalid-config probe exited $rc instead of 1."
grep -Fq 'Public demo requires matching build and production runtime flags.' "$dir/invalid-config" ||
  fail 'invalid-config probe did not print the expected build/runtime mismatch message.'

exercise() {
  criterion="$1" label="$2"
  shift 2
  # Keep the endpoint alive while the suites restart the actual app container.
  holder=$(docker create --pull never --network "$net" --cap-drop ALL --entrypoint /bin/sleep "$image" infinity)
  docker start "$holder" >/dev/null
  app=$(docker create --pull never --name echo-public-demo --network "container:$holder" \
    -e HOSTNAME=0.0.0.0 -e AUTH_URL=https://127.0.0.1:8443 \
    -e ECHO_PUBLIC_DEMO=true -e USE_MOCK=true -e PRACTICE_AUTH_MODE=demo -e PRACTICE_STORAGE=memory \
    -e PRACTICE_TRANSCRIPTION_MODE=disabled -e ALLOW_LOCAL_TRANSCRIPTION=false -e ALLOW_LOCAL_GEMINI=false \
    -e NODE_OPTIONS=--import=/tmp/deny-egress.mjs \
    -v "$PWD/tests/public-demo/deny-egress.mjs:/tmp/deny-egress.mjs:ro" "$@" "$image")
  docker start "$app" >/dev/null
  check_network
  local original_snapshot="$snapshot" original_start="$started" ip="${endpoint##*$'\t'}"
  node tests/public-demo/tls-proxy.mjs "$ip" "$dir/key.pem" "$dir/cert.pem" &
  proxy_pid=$!
  readiness=0
  curl --fail --silent --show-error --insecure --retry 20 --retry-all-errors --retry-delay 1 --retry-max-time 40 \
    https://127.0.0.1:8443/ > /dev/null || readiness=$?
  if [[ "$readiness" -ne 0 ]]; then
    printf 'HTTPS readiness (%s) exited %s.\n' "$label" "$readiness" >&2
    safe_app_logs "$dir/app-$label"
    tail -n 30 "$dir/app-$label" >&2
    fail "HTTPS readiness ($label) did not pass."
  fi
  result=0
  npx --no-install playwright test --config tests/public-demo/playwright.config.ts "$criterion" 'retained cookie' || result=$?
  printf 'Public demo Playwright (%s) exit: %s\n' "$label" "$result"
  safe_app_logs "$dir/app-$label"
  if [[ "$result" -ne 0 ]]; then
    tail -n 30 "$dir/app-$label" >&2
    fail "Playwright ($label) exited $result."
  fi
  check_network
  [[ "$started" != "$original_start" ]] || fail 'expected a real application restart.'
  [[ "$snapshot" == "$original_snapshot" ]] || fail 'test network changed across app restarts.'
  stop_exercise || fail 'test teardown failed.'
  printf 'Stable internal network across app restarts (%s).\n' "$label"
}

exercise --grep-invert regenerated
exercise --grep retained -e DEMO_SESSION_SECRET=ci-only-fabricated-demo-secret
printf 'Public demo HTTPS browser checks passed; zero outbound socket attempts or log markers. Image %s.\n' "$image" | tee -a "$GITHUB_STEP_SUMMARY"
