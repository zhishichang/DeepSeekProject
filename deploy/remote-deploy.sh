#!/usr/bin/env bash
set -euo pipefail
TAG="${1:?usage: remote-deploy.sh <image-tag>}"
cd "$(dirname "$0")"
if [ ! -f .env ]; then echo ".env missing in $(pwd)" >&2; exit 1; fi
set -a; . ./.env; set +a
: "${ACR_REGISTRY:?ACR_REGISTRY missing in .env}"
: "${ACR_NAMESPACE:?ACR_NAMESPACE missing in .env}"
BACKEND_REPO="${BACKEND_REPO:-deepseek-chat-backend}"
WEB_REPO="${WEB_REPO:-deepseek-chat-web}"
PREV_TAG=""
if [ -f .image_tag ]; then PREV_TAG="$(tr -d '[:space:]' < .image_tag)"; fi
export BACKEND_IMAGE="$ACR_REGISTRY/$ACR_NAMESPACE/$BACKEND_REPO:$TAG"
export WEB_IMAGE="$ACR_REGISTRY/$ACR_NAMESPACE/$WEB_REPO:$TAG"

HEALTH_URL="http://127.0.0.1:${HTTP_PORT:-80}/api/health"

health() {
  for _ in $(seq 1 24); do
    if curl -fsS --connect-timeout 3 --max-time 5 "$HEALTH_URL" >/dev/null 2>&1; then return 0; fi
    sleep 5
  done
  return 1
}

deploy() {
  docker compose pull backend migrate web || return 1
  docker compose up -d --no-build --remove-orphans || return 1
}

if deploy && health; then
  echo "$TAG" > .image_tag
  echo "deployed $TAG"
  exit 0
fi

echo "deploy of $TAG failed" >&2
if [ -n "$PREV_TAG" ]; then
  echo "rolling back to $PREV_TAG" >&2
  export BACKEND_IMAGE="$ACR_REGISTRY/$ACR_NAMESPACE/$BACKEND_REPO:$PREV_TAG"
  export WEB_IMAGE="$ACR_REGISTRY/$ACR_NAMESPACE/$WEB_REPO:$PREV_TAG"
  if deploy && health; then echo "rolled back to $PREV_TAG" >&2
  else echo "rollback to $PREV_TAG failed; manual action required" >&2; fi
fi
exit 1
