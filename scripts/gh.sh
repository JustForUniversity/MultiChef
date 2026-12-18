#!/usr/bin/env bash
set -euo pipefail
TASK_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
umask 077
export GH_CONFIG_DIR="$TASK_ROOT/.cache/github-cli"
export GIT_CONFIG_GLOBAL="$GH_CONFIG_DIR/gitconfig"
export GH_NO_UPDATE_NOTIFIER=1
export GH_NO_EXTENSION_UPDATE_NOTIFIER=1
mkdir -p "$GH_CONFIG_DIR"
GH_EXECUTABLE="$TASK_ROOT/.cache/tools/github-cli/bin/gh"
if [[ ! -x "$GH_EXECUTABLE" ]]; then
  echo "Project-local GitHub CLI is not installed in .cache/tools/github-cli/bin/gh" >&2
  exit 1
fi
exec "$TASK_ROOT/scripts/env.sh" "$GH_EXECUTABLE" "$@"
