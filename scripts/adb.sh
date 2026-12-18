#!/usr/bin/env bash
set -euo pipefail
TASK_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT_ROOT="$(dirname -- "$TASK_ROOT")"
ADB_ROOT="$TASK_ROOT/.cache/tools/android-tools"
ADB_STATE="$TASK_ROOT/.cache/android"
mkdir -p "$ADB_STATE" "$TASK_ROOT/.tmp"
chmod 700 "$ADB_STATE"
if [[ ! -x "$ADB_ROOT/usr/bin/adb" ]]; then
  echo 'ADB is missing from .cache/tools/android-tools.' >&2
  exit 1
fi
export ADB_SERVER_SOCKET=tcp:5047
export ADB_MDNS_AUTO_CONNECT=0
export ANDROID_ADB_LOG_PATH="$TASK_ROOT/.tmp/adb.log"
export LD_LIBRARY_PATH="$ADB_ROOT/usr/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
# ADB writes its key to ~/.android and ignores ANDROID_USER_HOME.
# Map that directory into the project without changing HOME or the host files.
exec "$TASK_ROOT/scripts/env.sh" bwrap \
  --ro-bind / / \
  --tmpfs "$HOME" \
  --bind "$PROJECT_ROOT" "$PROJECT_ROOT" \
  --bind "$ADB_STATE" "$HOME/.android" \
  --dev-bind /dev /dev \
  --chdir "$TASK_ROOT" \
  "$ADB_ROOT/usr/bin/adb" "$@"
