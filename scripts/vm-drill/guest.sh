#!/usr/bin/env bash
# The Linux VM drill, run inside a clean Debian or Ubuntu guest by scripts/vm-drill/run.sh:
#
#   ~/drill/guest.sh before-reboot     install, service, lingering, crash, backup, restore
#   ~/drill/guest.sh after-reboot      reboot checks, the restored copy, upgrade, rollback, uninstall
#
# It runs as an ordinary user with passwordless sudo, uses script-only tasks (no model) and a
# local release server, and saves what it sees under ~/drill/evidence. Each check prints PASS or
# FAIL, and the script exits non-zero after the first failure.
set -uo pipefail

DRILL="$HOME/drill"
EVIDENCE="$DRILL/evidence"
BIN="$HOME/.local/bin/skishes"
COPY_HOME="$HOME/.skishes-copy"
RELEASE_PORT=8765
mkdir -p "$EVIDENCE"
export PATH="$HOME/.local/bin:$PATH"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"

step() { printf '\n== %s\n' "$*" | tee -a "$EVIDENCE/steps.log"; }
pass() { printf 'PASS %s\n' "$*" | tee -a "$EVIDENCE/steps.log"; }
RELEASE_PID=""
stop_release_server() { [ -z "$RELEASE_PID" ] || kill "$RELEASE_PID" 2>/dev/null || true; }
trap stop_release_server EXIT
fail() {
  printf 'FAIL %s\n' "$*" | tee -a "$EVIDENCE/steps.log"
  save_logs
  exit 1
}
check() { local what="$1"; shift; if "$@" >>"$EVIDENCE/commands.log" 2>&1; then pass "$what"; else fail "$what"; fi; }
save_logs() {
  systemctl --user status skishes skishes-copy >"$EVIDENCE/systemctl-status.txt" 2>&1 || true
  journalctl --user -u skishes -u skishes-copy --no-pager >"$EVIDENCE/journal.txt" 2>&1 || true
  cp "$HOME/.skishes/logs/host.jsonl" "$EVIDENCE/host.jsonl" 2>/dev/null || true
  cp "$HOME/.skishes/logs/skishes.log" "$EVIDENCE/skishes.log" 2>/dev/null || true
  cp "$COPY_HOME/logs/host.jsonl" "$EVIDENCE/copy-host.jsonl" 2>/dev/null || true
}
health() { curl -fsS "http://127.0.0.1:${1:-4280}/api/health"; }
wait_health() {
  local port="${1:-4280}"
  for _ in $(seq 1 150); do health "$port" >/dev/null 2>&1 && return 0; sleep 0.2; done
  return 1
}
api() { curl -fsS -H 'content-type: application/json' -H 'x-skishes-client: drill' "$@"; }
main_pid() { systemctl --user show "$1" -p MainPID --value; }
runs() { sqlite3 "$1/skishes.db" "SELECT count(*) FROM scheduled_runs"; }

before_reboot() {
  step "V1 fresh install"
  sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq >>"$EVIDENCE/commands.log" 2>&1
  check "install bubblewrap, sqlite3, curl, and python3" sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq bubblewrap sqlite3 curl python3
  mkdir -p "$HOME/.local/bin"
  install -m 755 "$DRILL/bin/skishes-dev1" "$BIN"
  "$BIN" --version | tee "$EVIDENCE/version-1.txt"
  check "the binary runs" "$BIN" --version
  ! command -v bun >/dev/null || fail "the guest is not clean: bun is installed"

  step "V2 service install"
  # The service passes only its own settings, so the fake provider is not available there. The
  # drill's tasks are scripts, which need no model, so no provider has to be signed in.
  SKISHES_UPDATE_BASE="http://127.0.0.1:$RELEASE_PORT" "$BIN" service install | tee "$EVIDENCE/service-install.txt"
  check "the host answers" wait_health
  cp "$HOME/.config/systemd/user/skishes.service" "$EVIDENCE/skishes.service"
  "$BIN" doctor | tee "$EVIDENCE/doctor-1.txt"
  check "doctor reports the bubblewrap sandbox" grep -q "bubblewrap sandbox passed" "$EVIDENCE/doctor-1.txt"

  step "V3 lingering"
  check "turn lingering on" sudo loginctl enable-linger "$USER"
  "$BIN" service status | tee "$EVIDENCE/service-status-1.txt"
  check "status reports lingering" grep -q "Lingering: on" "$EVIDENCE/service-status-1.txt"

  step "Seed a household"
  api -X POST http://127.0.0.1:4280/api/agents \
    -d '{"name":"Skish","harness":"chatgpt","model":null,"effort":null,"fast":false,"instructions":"# Skish\n"}' >"$EVIDENCE/agent.json"
  AGENT="$(sed -n 's/.*"id":"\([^"]*\)".*/\1/p' "$EVIDENCE/agent.json" | head -1)"
  [ -n "$AGENT" ] || fail "create an agent"
  for name in Every5 Due; do
    api -X POST "http://127.0.0.1:4280/api/agents/$AGENT/tasks" \
      -d "{\"name\":\"$name\",\"script\":\"date >> ran-$name.txt\",\"schedule\":{\"type\":\"interval\",\"everyMinutes\":5}}" >>"$EVIDENCE/tasks.json"
  done
  check "two scheduled tasks" test "$(sqlite3 "$HOME/.skishes/skishes.db" 'SELECT count(*) FROM scheduled_tasks')" = 2

  step "V4 crash"
  local before; before="$(main_pid skishes)"
  kill -9 "$before"
  sleep 7
  check "systemd started a new process" test "$(main_pid skishes)" != "$before" -a "$(main_pid skishes)" != 0
  check "the host answers after the crash" wait_health

  step "Backup of a stopped host"
  if "$BIN" backup create --out "$DRILL/live.tar" >"$EVIDENCE/backup-live.txt" 2>&1; then fail "a backup of a running host is refused"; fi
  check "the refusal names the running host" grep -q "Stop it first" "$EVIDENCE/backup-live.txt"
  check "stop the service" "$BIN" service stop
  "$BIN" backup create --out "$DRILL/house.tar" | tee "$EVIDENCE/backup-create.txt"
  check "the archive exists with mode 0600" test "$(stat -c %a "$DRILL/house.tar")" = 600
  check "start the service again" "$BIN" service start
  check "the host answers after the backup" wait_health
  "$BIN" backup verify "$DRILL/house.tar" | tee "$EVIDENCE/backup-verify.txt"
  check "the archive verifies" "$BIN" backup verify "$DRILL/house.tar"
  python3 - "$DRILL/house.tar" "$DRILL/altered.tar" <<'EOF'
import sys
data = bytearray(open(sys.argv[1], "rb").read())
data[data.index(b"# Skish") + 2] ^= 1
open(sys.argv[2], "wb").write(data)
EOF
  if "$BIN" backup restore "$DRILL/altered.tar" --home "$HOME/.skishes-altered" >"$EVIDENCE/restore-altered.txt" 2>&1; then
    fail "an altered archive is refused"
  fi
  check "the altered archive left nothing behind" test ! -e "$HOME/.skishes-altered"

  step "Restore into a new folder, as a second service"
  "$BIN" backup restore "$DRILL/house.tar" --home "$COPY_HOME" | tee "$EVIDENCE/restore.txt"
  check "the copy is marked as restored" test -f "$COPY_HOME/restored.json"
  local now; now="$(($(date +%s) * 1000))"
  sqlite3 "$COPY_HOME/skishes.db" "UPDATE scheduled_tasks SET next_run_at = $((now - 65 * 60000)) WHERE name = 'Every5';
    UPDATE scheduled_tasks SET next_run_at = $((now + 60000)) WHERE name = 'Due';"
  SKISHES_HOME="$COPY_HOME" SKISHES_PORT=4281 SKISHES_SERVICE_LABEL=skishes-copy SKISHES_DISABLE_UPDATES=1 \
    "$BIN" service install | tee "$EVIDENCE/copy-service-install.txt"
  check "the copy answers" wait_health 4281
  api http://127.0.0.1:4281/api/host | tee "$EVIDENCE/copy-host-1.json"; echo
  check "the copy says that it is inactive" grep -q '"restoredCopy":{' "$EVIDENCE/copy-host-1.json"
  sleep 35
  check "the copy ran nothing before the reboot" test "$(runs "$COPY_HOME")" = 0
  save_logs
}

after_reboot() {
  step "V6 reboot"
  check "the host answers after the reboot" wait_health
  check "the copy answers after the reboot" wait_health 4281
  local session_start service_start
  session_start="$(loginctl show-session "${XDG_SESSION_ID:-}" -p TimestampMonotonic --value 2>/dev/null || echo 0)"
  service_start="$(systemctl --user show skishes -p ActiveEnterTimestampMonotonic --value)"
  printf 'session %s, service %s\n' "$session_start" "$service_start" | tee "$EVIDENCE/boot-order.txt"
  check "the service started before this SSH login (lingering)" test "$service_start" -lt "$session_start"

  step "The restored copy stays inactive across the reboot"
  api http://127.0.0.1:4281/api/host | tee "$EVIDENCE/copy-host-2.json"; echo
  check "the copy is still inactive" grep -q '"restoredCopy":{' "$EVIDENCE/copy-host-2.json"
  sleep 35
  check "the copy ran nothing while inactive" test "$(runs "$COPY_HOME")" = 0
  check "the copy's scripts never ran" test -z "$(find "$COPY_HOME/people" -name 'ran-*.txt')"
  SKISHES_HOME="$COPY_HOME" SKISHES_URL=http://127.0.0.1:4281 "$BIN" backup activate | tee "$EVIDENCE/activate.txt"
  sleep 3
  sqlite3 "$COPY_HOME/skishes.db" "SELECT t.name, r.status, r.missed_count FROM scheduled_runs r JOIN scheduled_tasks t ON t.id = r.task_id" \
    | tee "$EVIDENCE/copy-runs.txt"
  check "the overdue task has one missed entry" test "$(grep -c '^Every5|missed|' "$EVIDENCE/copy-runs.txt")" = 1
  check "the copy is active" grep -q '"restoredCopy":null' <(api http://127.0.0.1:4281/api/host)
  SKISHES_SERVICE_LABEL=skishes-copy "$BIN" service uninstall | tee -a "$EVIDENCE/commands.log"

  step "V7 upgrade"
  # Without its own stdin and stdout, the server would keep the SSH session open.
  python3 -m http.server --bind 127.0.0.1 --directory "$DRILL/release" "$RELEASE_PORT" \
    </dev/null >"$EVIDENCE/release-server.log" 2>&1 &
  RELEASE_PID=$!
  sleep 1
  "$BIN" update check --channel dev | tee "$EVIDENCE/update-check.txt"
  "$BIN" update apply | tee "$EVIDENCE/update-apply.txt"
  check "the host runs dev 2" grep -q -- "-dev.2+" <(health)
  check "the database was backed up before the update" test -n "$(find "$HOME/.skishes/backups" -name skishes.db)"
  check "the old binary is kept" test -x "$BIN.previous"

  step "V8 rollback"
  "$BIN" update rollback | tee "$EVIDENCE/rollback.txt"
  check "the host answers after the rollback" wait_health
  sleep 3
  check "the host runs dev 1 again" grep -q -- "-dev.1+" <(health)

  step "V11 uninstall"
  "$BIN" service uninstall | tee "$EVIDENCE/uninstall.txt"
  check "the unit file is gone" test ! -e "$HOME/.config/systemd/user/skishes.service"
  if health >/dev/null 2>&1; then fail "nothing listens on the port"; else pass "nothing listens on the port"; fi
  check "the data folder is kept" test -f "$HOME/.skishes/skishes.db"
  save_logs
  printf '\nAll drill steps passed.\n' | tee -a "$EVIDENCE/steps.log"
}

case "${1:-}" in
  before-reboot) before_reboot ;;
  after-reboot) after_reboot ;;
  *) echo "usage: guest.sh before-reboot|after-reboot" >&2; exit 2 ;;
esac
