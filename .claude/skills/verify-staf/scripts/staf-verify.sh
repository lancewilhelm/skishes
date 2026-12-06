#!/usr/bin/env bash
# Starts, checks, drives, and stops a disposable Staf host for verification.
# Every run lives in its own folder, so runs never share data, ports, or browsers.
#
#   staf-verify.sh up [run-id]          start a host on the fake harness; prints STAF_VERIFY_RUN
#   staf-verify.sh up --real [run-id]   start a host on the real harnesses, with sign-ins kept in
#                                       $STAF_VERIFY_REAL_HOME/harness and /auth (default ~/.staf-verify)
#   staf-verify.sh up --empty [run-id]  start with no agents, so the web app shows the first-run walkthrough.
#                                       Without it, the host owner gets the agent "Staf" with the ID "default".
#   staf-verify.sh login codex          sign the real-mode Codex home in to ChatGPT (once)
#   staf-verify.sh doctor               read-only health check of this run's host
#   staf-verify.sh restart [NAME=VALUE ...]
#                                       restart the host on the same data and port, with optional settings
#   staf-verify.sh cli <staf args...>   run the staf CLI against this run's host, saving a transcript
#   staf-verify.sh browser <cmd ...>    drive this run's headless Chrome (see cdp.ts)
#   staf-verify.sh google start|calls   start a fake Google for this run and restart the host on it,
#                                       or print the Google API calls that the fake received
#   staf-verify.sh messaging start      start a fake Discord and a fake Slack for this run and restart
#                                       the host on them
#   staf-verify.sh messaging <dm|command|press|wait|state> ...
#                                       act as the person in the fake Discord or Slack (see fake-messaging.ts)
#   staf-verify.sh updates start        replace the host with an old compiled build that runs as a
#                                       disposable service, and serve a newer signed build from a
#                                       fake GitHub Releases
#   staf-verify.sh updates <publish|cli|wait-version|requests> ...
#                                       publish another build, run the installed binary, wait for a version
#   staf-verify.sh down                 stop what this run started and remove its data, keeping evidence
#
# Every command except `up` needs STAF_VERIFY_RUN set to the folder that `up` printed.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$SCRIPT_DIR/../../../.." && pwd)"
ROOT="${STAF_VERIFY_ROOT:-${TMPDIR:-/tmp}}"
ROOT="${ROOT%/}/staf-verify"
[ -n "${STAF_VERIFY_ROOT:-}" ] && ROOT="${STAF_VERIFY_ROOT%/}"
# Real mode keeps harness sign-ins here between runs. It is never the person's own ~/.staf.
REAL_HOME="${STAF_VERIFY_REAL_HOME:-$HOME/.staf-verify}"
REAL_HOME="${REAL_HOME%/}"

die() { printf 'staf-verify: %s\n' "$*" >&2; exit 1; }

need_run() {
  [ -n "${STAF_VERIFY_RUN:-}" ] || die "set STAF_VERIFY_RUN to the folder that 'up' printed"
  [ -f "$STAF_VERIFY_RUN/state.env" ] || die "no run at $STAF_VERIFY_RUN (state.env is missing)"
  # shellcheck disable=SC1091
  . "$STAF_VERIFY_RUN/state.env"
}

current_rev() { printf '%s%s' "$(git -C "$REPO" rev-parse --short HEAD)" "$(git -C "$REPO" diff --quiet HEAD -- || echo -dirty)"; }

# Starts a command with a clean environment, as if from a new terminal. A host started inside an
# agent session would otherwise pass that session's variables (such as CLAUDECODE) to the
# harnesses that it runs.
# Call it as `env -i "${CLEAN_ENV[@]}" ...`, not through a function, so `$!` is the real PID.
CLEAN_ENV=()
for _name in HOME USER LOGNAME PATH SHELL TMPDIR LANG LC_ALL TERM CLAUDE_CONFIG_DIR; do
  [ -n "${!_name:-}" ] && CLEAN_ENV+=("$_name=${!_name}")
done

free_port() { bun -e 'const s=Bun.listen({hostname:"127.0.0.1",port:0,socket:{data(){}}});console.log(s.port);s.stop(true)'; }

# Starts this run's host in the background from the current source and writes its PID to
# <run>/server.pid. Arguments after the mode are extra NAME=VALUE settings for the host.
start_host() {
  local run="$1" port="$2" mode="$3"; shift 3
  local harness_env=(STAF_HARNESS=fake)
  [ "$mode" = real ] && harness_env=()
  # After `google start`, every host start talks to the run's fake Google.
  [ -n "${GOOGLE_API_BASE:-}" ] && harness_env+=(STAF_GOOGLE_API_BASE="$GOOGLE_API_BASE")
  # After `messaging start`, every host start talks to the run's fake Discord and fake Slack.
  [ -n "${DISCORD_API_BASE:-}" ] && harness_env+=(STAF_DISCORD_API_BASE="$DISCORD_API_BASE" STAF_SLACK_API_BASE="$SLACK_API_BASE")
  (
    cd "$REPO"
    env -i "${CLEAN_ENV[@]}" STAF_HOME="$run/home" STAF_PORT="$port" STAF_HOST=127.0.0.1 ${harness_env[@]+"${harness_env[@]}"} "$@" \
      nohup bun apps/server/src/main.ts serve >>"$run/logs/server.log" 2>&1 &
    echo $! >"$run/server.pid"
  )
}

# Ready means usable: the API answers, the harness list answers (and names the fake harness in
# fake mode), and the web app's HTML is served. Real harnesses report their own readiness in
# doctor. The harness list needs sign-in, which is off on a fresh host.
wait_ready() {
  local run="$1" port="$2" mode="$3" pid="$4"
  local url="http://127.0.0.1:$port" want='"id":'
  [ "$mode" = fake ] && want='"id":"fake"'
  for _ in $(seq 1 150); do
    kill -0 "$pid" 2>/dev/null || { cat "$run/logs/server.log" >&2; die "the host exited during startup"; }
    if curl -fsS "$url/api/health" 2>/dev/null | grep -q '"version"' \
      && curl -fsS "$url/api/harnesses" 2>/dev/null | grep -q "$want" \
      && curl -fsS "$url/api/agents" >/dev/null 2>&1 \
      && curl -fsS "$url/" 2>/dev/null | grep -qi '<div id="root"'; then
      return 0
    fi
    sleep 0.2
  done
  die "the host did not become ready in 30 seconds; see $run/logs/server.log"
}

# Stops this run's host with SIGTERM, so it shuts down as it would for a person, and waits
# up to 5 seconds before it uses SIGKILL.
stop_host() {
  if kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID"
    for _ in $(seq 1 50); do kill -0 "$SERVER_PID" 2>/dev/null || break; sleep 0.1; done
    kill -0 "$SERVER_PID" 2>/dev/null && kill -9 "$SERVER_PID"
  fi
  return 0
}

# Gives the host owner the agent "Staf" with the ID "default", which the recipes use. Staf makes
# no first agent by itself, and the API names a new agent after its name, so this writes the
# agent's folder before the host starts.
seed_agent() {
  local run="$1" mode="$2" dir="$1/home/people/default/agents/default"
  mkdir -p "$dir"
  chmod 700 "$run/home/people" "$run/home/people/default" "$run/home/people/default/agents" "$dir"
  # Real mode uses ChatGPT (Staf) once it is signed in, and Codex before that.
  local harness=fake
  if [ "$mode" = real ]; then
    harness=codex
    [ -f "$REAL_HOME/auth/chatgpt.json" ] && harness=chatgpt
  fi
  printf '{\n  "name": "Staf",\n  "harness": "%s"\n}\n' "$harness" >"$dir/agent.json"
  printf '# Staf\n\nYou are Staf, a personal assistant for a household.\n' >"$dir/AGENTS.md"
}

cmd_up() {
  local mode=fake empty=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --real) mode=real; shift ;;
      --empty) empty=1; shift ;;
      *) break ;;
    esac
  done
  local id="${1:-$(date +%Y%m%d-%H%M%S)-$$}"
  local run="$ROOT/$id"
  [ -e "$run" ] && die "run folder $run already exists; pick another run id"
  mkdir -p "$run/home" "$run/evidence" "$run/logs"
  chmod 700 "$run/home"
  [ "$empty" = 1 ] || seed_agent "$run" "$mode"
  if [ "$mode" = real ]; then
    # Link, never copy, the persistent harness homes and Staf's own sign-ins. `down` removes
    # only the links.
    mkdir -p "$REAL_HOME/harness" "$REAL_HOME/auth"
    chmod 700 "$REAL_HOME" "$REAL_HOME/harness" "$REAL_HOME/auth"
    ln -s "$REAL_HOME/harness" "$run/home/harness"
    ln -s "$REAL_HOME/auth" "$run/home/auth"
  fi
  local port; port="$(free_port)"
  start_host "$run" "$port" "$mode"
  local pid; pid="$(cat "$run/server.pid")"
  cat >"$run/state.env" <<EOF
RUN_DIR='$run'
STAF_HOME_DIR='$run/home'
STAF_PORT_NUM='$port'
STAF_BASE_URL='http://127.0.0.1:$port'
SERVER_PID='$pid'
EVIDENCE_DIR='$run/evidence'
GIT_REV='$(current_rev)'
MODE='$mode'
EOF
  wait_ready "$run" "$port" "$mode" "$pid"
  # The recipes read the agent's open threads in the sidebar, which is off by default. An empty
  # run keeps every default, as a new household member sees it.
  if [ "$empty" = 0 ]; then
    curl -fsS -X PATCH -H 'content-type: application/json' -H 'x-staf-client: 1' \
      -d '{"sidebarThreads":true}' "http://127.0.0.1:$port/api/preferences" >/dev/null \
      || die "could not turn on the sidebar's open threads"
  fi
  printf 'Staf is ready at http://127.0.0.1:%s\nexport STAF_VERIFY_RUN=%s\n' "$port" "$run"
}

# Restarts the host on the same data folder and port, from the current source. Each argument is a
# NAME=VALUE setting for the new host only, such as STAF_FAKE_FAIL="The model is unavailable."
cmd_restart() {
  need_run
  local arg
  for arg in "$@"; do
    [[ "$arg" =~ ^[A-Z][A-Z0-9_]*= ]] || die "restart takes only NAME=VALUE settings, not '$arg'"
  done
  stop_host
  start_host "$RUN_DIR" "$STAF_PORT_NUM" "${MODE:-fake}" "$@"
  local pid; pid="$(cat "$RUN_DIR/server.pid")"
  {
    grep -v -e '^SERVER_PID=' -e '^GIT_REV=' "$RUN_DIR/state.env"
    printf "SERVER_PID='%s'\nGIT_REV='%s'\n" "$pid" "$(current_rev)"
  } >"$RUN_DIR/state.env.next"
  mv "$RUN_DIR/state.env.next" "$RUN_DIR/state.env"
  wait_ready "$RUN_DIR" "$STAF_PORT_NUM" "${MODE:-fake}" "$pid"
  printf 'Staf restarted at %s (pid %s)%s\n' "$STAF_BASE_URL" "$pid" "${*:+ with $*}"
}

cmd_doctor() {
  need_run
  if [ -n "${INSTALLED_BIN:-}" ]; then
    # After `updates start`, the host is a compiled build under a service, not the source host.
    printf 'info  the host runs as the service %s from %s\n' "$SERVICE_LABEL" "$INSTALLED_BIN"
    curl -fsS "$STAF_BASE_URL/api/health" && printf '\n' || die "the host does not answer at $STAF_BASE_URL"
    installed_cli service status
    return
  fi
  local ok=1
  check() { if eval "$2"; then printf 'ok    %s\n' "$1"; else printf 'FAIL  %s\n' "$1"; ok=0; fi; }
  check "host process $SERVER_PID is running" "kill -0 $SERVER_PID 2>/dev/null"
  check "port $STAF_PORT_NUM is held by this run's host" \
    "lsof -nP -iTCP:$STAF_PORT_NUM -sTCP:LISTEN -t 2>/dev/null | grep -qx $SERVER_PID"
  local health; health="$(curl -fsS "$STAF_BASE_URL/api/health" 2>/dev/null || true)"
  HEALTH="$health"
  check "/api/health answers" '[ -n "$HEALTH" ]'
  HARNESSES="$(curl -fsS "$STAF_BASE_URL/api/harnesses" 2>/dev/null || true)"
  check "/api/harnesses answers" '[ -n "$HARNESSES" ]'
  if [ "${MODE:-fake}" = fake ]; then
    check "the fake harness is ready" \
      'printf "%s" "$HARNESSES" | jq -e ".[] | select(.id == \"fake\") | .ready" >/dev/null'
  else
    check "harness homes link to $REAL_HOME/harness" '[ "$(readlink "$STAF_HOME_DIR/harness")" = "$REAL_HOME/harness" ]'
    # The real check covers Codex and Claude Code. Antigravity is out of scope.
    local h
    for h in codex claude; do
      check "the $h harness is ready" \
        "printf '%s' \"\$HARNESSES\" | jq -e '.[] | select(.id == \"$h\") | .ready' >/dev/null"
    done
    printf '%s' "$HARNESSES" | jq -r '.[] | select(.ready | not) | "info  \(.id) is not ready: \(.detail // "no detail")"' 2>/dev/null
  fi
  if [ -n "${GOOGLE_API_BASE:-}" ]; then
    check "the fake Google answers at $GOOGLE_API_BASE" "curl -fsS $GOOGLE_API_BASE/_calls >/dev/null"
  fi
  if [ -n "${DISCORD_CONTROL:-}" ]; then
    check "the fake Discord answers at $DISCORD_CONTROL" "curl -fsS $DISCORD_CONTROL/_control/state >/dev/null"
    check "the fake Slack answers at $SLACK_CONTROL" "curl -fsS $SLACK_CONTROL/_control/state >/dev/null"
  fi
  check "the repo has not changed since launch ($GIT_REV)" '[ "$(current_rev)" = "$GIT_REV" ]'
  check "sign-in is off (loopback, no password)" \
    "curl -fsS $STAF_BASE_URL/api/auth/status | jq -e '.authRequired==false' >/dev/null"
  check "STAF_HOME is this run's folder ($STAF_HOME_DIR)" "[ -f '$STAF_HOME_DIR/staf.db' ]"
  printf 'info  mode %s, version %s, repo %s, url %s\n' "${MODE:-fake}" "$(printf '%s' "$health" | jq -r .version 2>/dev/null)" "$GIT_REV" "$STAF_BASE_URL"
  [ "$ok" = 1 ] || exit 1
}

cmd_cli() {
  need_run
  local name; name="cli-$(date +%H%M%S)-$RANDOM"
  local out="$EVIDENCE_DIR/$name"
  local code=0
  (cd "$REPO" && env -i "${CLEAN_ENV[@]}" STAF_URL="$STAF_BASE_URL" STAF_HOME="$STAF_HOME_DIR" bun apps/server/src/main.ts "$@") \
    >"$out.stdout" 2>"$out.stderr" </dev/null || code=$?
  # Keep passwords out of the saved command line.
  local shown=() hide=0 arg
  for arg in "$@"; do
    if [ "$hide" = 1 ]; then shown+=("<redacted>"); hide=0; else shown+=("$arg"); fi
    [ "$arg" = "--password" ] && hide=1
  done
  printf '%s\n' "staf ${shown[*]}" >"$out.cmd"
  printf '%s\n' "$code" >"$out.exit"
  cat "$out.stdout"
  cat "$out.stderr" >&2
  printf '[exit %s; transcript %s.{cmd,stdout,stderr,exit}]\n' "$code" "$out" >&2
  return "$code"
}

cmd_browser() {
  need_run
  RUN_DIR="$RUN_DIR" STAF_BASE_URL="$STAF_BASE_URL" bun "$SCRIPT_DIR/cdp.ts" "$@"
}

# Starts this run's fake Google (scripts/fake-google.ts) and restarts the host so that every Google
# call goes to it. `google calls` prints and saves the API requests that the fake received.
cmd_google() {
  need_run
  case "${1:-}" in
    start)
      [ -z "${GOOGLE_API_BASE:-}" ] || die "the fake Google already runs at $GOOGLE_API_BASE"
      local port; port="$(free_port)"
      env -i "${CLEAN_ENV[@]}" nohup bun "$SCRIPT_DIR/fake-google.ts" --port "$port" >>"$RUN_DIR/logs/fake-google.log" 2>&1 &
      echo $! >"$RUN_DIR/google.pid"
      local url="http://127.0.0.1:$port"
      for _ in $(seq 1 50); do curl -fsS "$url/_calls" >/dev/null 2>&1 && break; sleep 0.1; done
      curl -fsS "$url/_calls" >/dev/null 2>&1 || die "the fake Google did not start; see $RUN_DIR/logs/fake-google.log"
      printf "GOOGLE_API_BASE='%s'\n" "$url" >>"$RUN_DIR/state.env"
      GOOGLE_API_BASE="$url"
      printf 'Fake Google is ready at %s\n' "$url"
      cmd_restart
      ;;
    calls)
      [ -n "${GOOGLE_API_BASE:-}" ] || die "no fake Google in this run; run 'google start' first"
      local out; out="$EVIDENCE_DIR/google-calls-$(date +%H%M%S).json"
      curl -fsS "$GOOGLE_API_BASE/_calls" | jq . | tee "$out"
      printf '[saved %s]\n' "$out" >&2
      ;;
    *) die "usage: staf-verify.sh google start|calls" ;;
  esac
}

# Starts this run's fake Discord and fake Slack (scripts/fake-messaging.ts) and restarts the host so
# that every bot connection talks to them. Other subcommands act as the person on the other side.
cmd_messaging() {
  need_run
  case "${1:-}" in
    start)
      [ -z "${DISCORD_CONTROL:-}" ] || die "the fake Discord and Slack already run at $DISCORD_CONTROL and $SLACK_CONTROL"
      local dport sport; dport="$(free_port)"; sport="$(free_port)"
      [ "$dport" != "$sport" ] || sport="$(free_port)"
      (
        cd "$REPO"
        env -i "${CLEAN_ENV[@]}" nohup bun "$SCRIPT_DIR/fake-messaging.ts" serve --discord-port "$dport" --slack-port "$sport" \
          >>"$RUN_DIR/logs/fake-messaging.log" 2>&1 &
        echo $! >"$RUN_DIR/messaging.pid"
      )
      local d="http://127.0.0.1:$dport" s="http://127.0.0.1:$sport"
      for _ in $(seq 1 50); do
        curl -fsS "$d/_control/state" >/dev/null 2>&1 && curl -fsS "$s/_control/state" >/dev/null 2>&1 && break
        sleep 0.1
      done
      curl -fsS "$d/_control/state" >/dev/null 2>&1 || die "the fakes did not start; see $RUN_DIR/logs/fake-messaging.log"
      printf "DISCORD_API_BASE='%s/api/v10'\nSLACK_API_BASE='%s/api'\nDISCORD_CONTROL='%s'\nSLACK_CONTROL='%s'\n" "$d" "$s" "$d" "$s" >>"$RUN_DIR/state.env"
      DISCORD_API_BASE="$d/api/v10"; SLACK_API_BASE="$s/api"; DISCORD_CONTROL="$d"; SLACK_CONTROL="$s"
      printf 'Fake Discord is ready at %s (bot token verify-discord-token)\n' "$d"
      printf 'Fake Slack is ready at %s (bot token xoxb-verify-bot, app-level token xapp-verify-app)\n' "$s"
      cmd_restart
      ;;
    dm|command|press|wait|state)
      [ -n "${DISCORD_CONTROL:-}" ] || die "no fake Discord or Slack in this run; run 'messaging start' first"
      local out; out="$EVIDENCE_DIR/messaging-$1-$(date +%H%M%S)-$RANDOM.json"
      DISCORD_CONTROL="$DISCORD_CONTROL" SLACK_CONTROL="$SLACK_CONTROL" bun "$SCRIPT_DIR/fake-messaging.ts" "$@" | tee "$out"
      local code="${PIPESTATUS[0]}"
      printf '[saved %s]\n' "$out" >&2
      return "$code"
      ;;
    *) die "usage: staf-verify.sh messaging start|dm|command|press|wait|state" ;;
  esac
}

# The settings that this run's installed service and installed CLI share. The label and service
# folder keep the person's own launchd or systemd entries untouched.
service_env() {
  SERVICE_ENV=(
    STAF_HOME="$STAF_HOME_DIR" STAF_PORT="$STAF_PORT_NUM" STAF_HOST=127.0.0.1 STAF_URL="$STAF_BASE_URL"
    STAF_UPDATE_BASE="$RELEASE_BASE" STAF_SERVICE_LABEL="$SERVICE_LABEL"
    STAF_LAUNCH_AGENTS_DIR="$RUN_DIR/service" STAF_SYSTEMD_USER_DIR="$RUN_DIR/service"
  )
}

# Builds Staf for this machine with a baked version and this run's test release key.
build_release() {
  local out="$1" channel="$2" value="$3"
  local identity=(STAF_CHANNEL="$channel" STAF_COMMIT="$(git -C "$REPO" rev-parse HEAD)"
    STAF_RELEASE_PUBLIC_KEY="$(cat "$RUN_DIR/release-key/public.pem")")
  if [ "$channel" = dev ]; then identity+=(STAF_BUILD_NUMBER="$value"); else identity+=(STAF_VERSION="$value"); fi
  (cd "$REPO" && env -i "${CLEAN_ENV[@]}" "${identity[@]}" bun scripts/build.ts --outfile "$out") \
    >>"$RUN_DIR/logs/build.log" 2>&1 || die "the build failed; see $RUN_DIR/logs/build.log"
}

# Builds a release for this machine, signs its manifest with the CI script, and serves it.
publish_release() {
  local channel="$1" value="$2" tag
  case "$channel" in
    dev) [[ "$value" =~ ^[0-9]+$ ]] || die "usage: updates publish dev <build number>"; tag=dev ;;
    stable) [[ "$value" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "usage: updates publish stable <x.y.z>"; tag="v$value" ;;
    *) die "usage: updates publish dev <build number> | stable <x.y.z>" ;;
  esac
  local dir="$RUN_DIR/release/$tag" target
  target="$(bun -e 'console.log(`${process.platform}-${process.arch}`)')"
  rm -rf "$dir"
  mkdir -p "$dir"
  build_release "$dir/staf-$target" "$channel" "$value"
  (cd "$REPO" && env -i "${CLEAN_ENV[@]}" STAF_RELEASE_SIGNING_KEY="$(cat "$RUN_DIR/release-key/private.pem")" \
    STAF_RELEASE_PUBLIC_KEY="$(cat "$RUN_DIR/release-key/public.pem")" bun scripts/release-manifest.ts "$dir") \
    || die "signing the manifest failed"
  [ "$channel" = stable ] && printf '%s\n' "$tag" >"$RUN_DIR/release/latest"
  jq -c '{version, channel, schemaVersion}' "$dir/manifest.json"
}

# Waits until the host answers with the given version.
wait_version() {
  local want="$1" got=""
  for _ in $(seq 1 300); do
    got="$(curl -fsS "$STAF_BASE_URL/api/health" 2>/dev/null | jq -r .version 2>/dev/null || true)"
    [ "$got" = "$want" ] && return 0
    sleep 0.2
  done
  die "the host did not answer on $want within 60 seconds (last answer: ${got:-none}); see $STAF_HOME_DIR/logs/staf.log"
}

# Runs this run's installed binary (not the source) with the service's settings, saving a transcript.
installed_cli() {
  service_env
  local out; out="$EVIDENCE_DIR/installed-$(date +%H%M%S)-$RANDOM"
  local code=0
  env -i "${CLEAN_ENV[@]}" "${SERVICE_ENV[@]}" "$INSTALLED_BIN" "$@" >"$out.stdout" 2>"$out.stderr" </dev/null || code=$?
  printf '%s\n' "$INSTALLED_BIN $*" >"$out.cmd"
  printf '%s\n' "$code" >"$out.exit"
  cat "$out.stdout"
  cat "$out.stderr" >&2
  printf '[exit %s; transcript %s.{cmd,stdout,stderr,exit}]\n' "$code" "$out" >&2
  return "$code"
}

# Replaces the source host with an old compiled build that runs as a disposable service, and
# serves a newer signed build from a fake GitHub Releases.
cmd_updates() {
  need_run
  case "${1:-}" in
    start)
      [ -z "${INSTALLED_BIN:-}" ] || die "this run already runs an installed build at $INSTALLED_BIN"
      mkdir -p "$RUN_DIR/release" "$RUN_DIR/release-key" "$RUN_DIR/install/bin" "$RUN_DIR/service"
      chmod 700 "$RUN_DIR/release-key"
      STAF_KEY_DIR="$RUN_DIR/release-key" bun -e '
        const { generateKeyPairSync } = require("node:crypto");
        const { writeFileSync } = require("node:fs");
        const pair = generateKeyPairSync("ed25519");
        const dir = process.env.STAF_KEY_DIR;
        writeFileSync(`${dir}/private.pem`, pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
        writeFileSync(`${dir}/public.pem`, pair.publicKey.export({ type: "spki", format: "pem" }));'
      local port; port="$(free_port)"
      env -i "${CLEAN_ENV[@]}" nohup bun "$SCRIPT_DIR/fake-release.ts" --root "$RUN_DIR/release" --port "$port" \
        >>"$RUN_DIR/logs/fake-release.log" 2>&1 &
      echo $! >"$RUN_DIR/release.pid"
      RELEASE_BASE="http://127.0.0.1:$port"
      for _ in $(seq 1 50); do curl -fsS "$RELEASE_BASE/_requests" >/dev/null 2>&1 && break; sleep 0.1; done
      local id; id="$(basename "$RUN_DIR" | tr -c 'A-Za-z0-9.\n-' '-')"
      if [ "$(uname -s)" = Darwin ]; then SERVICE_LABEL="dev.staf.verify-$id"; else SERVICE_LABEL="staf-verify-$id"; fi
      INSTALLED_BIN="$RUN_DIR/install/bin/staf"
      printf "RELEASE_BASE='%s'\nSERVICE_LABEL='%s'\nINSTALLED_BIN='%s'\n" "$RELEASE_BASE" "$SERVICE_LABEL" "$INSTALLED_BIN" >>"$RUN_DIR/state.env"

      printf 'Building the installed build (dev 1) and the release (dev 2)…\n'
      build_release "$INSTALLED_BIN" dev 1
      publish_release dev 2
      stop_host
      installed_cli service install
      wait_version "$(env -i "${CLEAN_ENV[@]}" "$INSTALLED_BIN" version --json | jq -r .version)"
      printf 'Staf %s runs as the service %s at %s, with releases at %s\n' \
        "$(curl -fsS "$STAF_BASE_URL/api/health" | jq -r .version)" "$SERVICE_LABEL" "$STAF_BASE_URL" "$RELEASE_BASE"
      ;;
    publish)
      [ -n "${INSTALLED_BIN:-}" ] || die "run 'updates start' first"
      publish_release "${2:-}" "${3:-}"
      ;;
    cli)
      [ -n "${INSTALLED_BIN:-}" ] || die "run 'updates start' first"
      shift
      installed_cli "$@"
      ;;
    wait-version)
      [ -n "${2:-}" ] || die "usage: updates wait-version <version>"
      wait_version "$2"
      printf 'The host answers on %s\n' "$2"
      ;;
    requests)
      [ -n "${RELEASE_BASE:-}" ] || die "run 'updates start' first"
      local out; out="$EVIDENCE_DIR/release-requests-$(date +%H%M%S).json"
      curl -fsS "$RELEASE_BASE/_requests" | jq . | tee "$out"
      printf '[saved %s]\n' "$out" >&2
      ;;
    *) die "usage: staf-verify.sh updates start|publish|cli|wait-version|requests" ;;
  esac
}

cmd_login() {
  case "${1:-}" in
    codex | chatgpt) ;;
    *) die "usage: staf-verify.sh login codex|chatgpt (Claude Code uses this machine's own sign-in)" ;;
  esac
  mkdir -p "$REAL_HOME/harness" "$REAL_HOME/auth"
  chmod 700 "$REAL_HOME" "$REAL_HOME/harness" "$REAL_HOME/auth"
  cd "$REPO" && env -i "${CLEAN_ENV[@]}" STAF_HOME="$REAL_HOME" bun apps/server/src/main.ts login "$1"
}

cmd_down() {
  need_run
  if [ "${MODE:-fake}" = real ] && [ -f "$STAF_HOME_DIR/staf.db" ]; then
    local left; left="$(sqlite3 "$STAF_HOME_DIR/staf.db" 'select count(*) from threads' 2>/dev/null || echo '?')"
    [ "$left" = 0 ] || printf 'warning: %s thread(s) remain. Harness sessions for them stay in the harness homes, such as ~/.claude/projects. Delete threads before down to remove them.\n' "$left" >&2
  fi
  # An installed service would start the host again, so remove it first.
  if [ -n "${INSTALLED_BIN:-}" ] && [ -x "$INSTALLED_BIN" ]; then
    installed_cli service uninstall || true
  fi
  local pidfile
  for pidfile in "$RUN_DIR/chrome.pid" "$RUN_DIR/google.pid" "$RUN_DIR/messaging.pid" "$RUN_DIR/release.pid"; do
    [ -f "$pidfile" ] || continue
    kill "$(cat "$pidfile")" 2>/dev/null || true
    rm -f "$pidfile"
  done
  stop_host
  sleep 0.3
  # rm -rf removes the harness and auth links themselves, never the folders that they point to.
  rm -rf "$RUN_DIR/home" "$RUN_DIR/chrome-profile"
  printf 'stopped run %s; evidence kept in %s\n' "$RUN_DIR" "$EVIDENCE_DIR"
}

case "${1:-}" in
  up) shift; cmd_up "$@" ;;
  login) shift; cmd_login "$@" ;;
  doctor) cmd_doctor ;;
  restart) shift; cmd_restart "$@" ;;
  cli) shift; cmd_cli "$@" ;;
  browser) shift; cmd_browser "$@" ;;
  google) shift; cmd_google "$@" ;;
  messaging) shift; cmd_messaging "$@" ;;
  updates) shift; cmd_updates "$@" ;;
  down) cmd_down ;;
  *) sed -n '2,27p' "$0"; exit 2 ;;
esac
