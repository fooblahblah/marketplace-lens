#!/usr/bin/env bash
# Develop the image service on the GPU box from this machine.
#   scripts/server.sh deploy   copy server/ to the box
#   scripts/server.sh start    deploy, then (re)start it in tmux with auto-reload
#   scripts/server.sh stop     stop it
#   scripts/server.sh logs     show the last log lines (logs -f to follow)
#   scripts/server.sh health   call /health
# The GPU box: MPLENS_HOST (user@host, for ssh), set in the environment or in
# scripts/local.env (gitignored), e.g. MPLENS_HOST=me@192.168.1.50.
# MPLENS_PORT (default 8000). The token is read from server/.env (MPLENS_TOKEN=...).
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$HERE/scripts/local.env" ] && . "$HERE/scripts/local.env"
HOST="${MPLENS_HOST:?set MPLENS_HOST=user@host (or put it in scripts/local.env)}"
PORT="${MPLENS_PORT:-8000}"
REMOTE_DIR="workspace/marketplace-lens-server"
TOKEN="$(sed -n 's/^MPLENS_TOKEN=//p' "$HERE/server/.env" 2>/dev/null || true)"

remote() { ssh -o BatchMode=yes "$HOST" bash -s; }   # remote login shell is fish

deploy() {
  rsync -az --delete --exclude .venv --exclude data --exclude __pycache__ --exclude server.log \
    "$HERE/server/" "$HOST:$REMOTE_DIR/"
  echo "deployed to $HOST:~/$REMOTE_DIR"
}

case "${1:-}" in
  deploy) deploy ;;
  start)
    deploy
    remote <<REMOTE
set -e
cd ~/$REMOTE_DIR
uv sync -q
tmux kill-session -t mplens 2>/dev/null || true
# tmux runs commands with the login shell (fish): use bash explicitly
tmux new-session -d -s mplens "bash -c 'set -a; [ -f .env ] && . ./.env; set +a; exec uv run uvicorn app:app --host 0.0.0.0 --port $PORT --reload 2>&1 | tee -a server.log'"
echo "started in tmux session 'mplens' on port $PORT"
REMOTE
    ;;
  stop) echo 'tmux kill-session -t mplens && echo stopped' | remote ;;
  logs)
    if [ "${2:-}" = "-f" ]; then echo "tail -f ~/$REMOTE_DIR/server.log" | remote
    else echo "tail -n ${2:-40} ~/$REMOTE_DIR/server.log" | remote; fi ;;
  health) curl -fsS -H "X-Mplens-Token: $TOKEN" "http://${HOST#*@}:$PORT/health"; echo ;;
  *) sed -n '2,10p' "$0"; exit 1 ;;
esac
