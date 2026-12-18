#!/usr/bin/env bash
set -euo pipefail
TASK_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
export TMPDIR="$TASK_ROOT/.tmp"
export XDG_CACHE_HOME="$TASK_ROOT/.cache"
export XDG_CONFIG_HOME="$TASK_ROOT/.cache/config"
export XDG_DATA_HOME="$TASK_ROOT/.cache/data"
export XDG_STATE_HOME="$TASK_ROOT/.cache/state"
export npm_config_cache="$TASK_ROOT/.cache/npm"
export PLAYWRIGHT_BROWSERS_PATH="$TASK_ROOT/.cache/ms-playwright"
export NO_PROXY="${NO_PROXY:+$NO_PROXY,}localhost,127.0.0.1,::1"
export no_proxy="$NO_PROXY"
# GLib/WebKit must interpret the Cyrillic project path as UTF-8.
export LANG=C.UTF-8
export LC_ALL=C.UTF-8
if [[ -d "$TASK_ROOT/.cache/webkit-compat/usr/lib/x86_64-linux-gnu" ]]; then
  export LD_LIBRARY_PATH="$TASK_ROOT/.cache/webkit-compat/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi
mkdir -p "$TMPDIR" "$XDG_CACHE_HOME" "$PLAYWRIGHT_BROWSERS_PATH"
cd "$TASK_ROOT"
exec "$@"
