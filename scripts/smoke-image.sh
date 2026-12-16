#!/usr/bin/env bash
# Starts an image with placeholder settings and checks that the API answers. The model is never
# called (no task is created), so the placeholders are enough.
set -euo pipefail
image=$1
name=tollgate-smoke-$$
docker run -d --name "$name" -p 18000:8000 \
  -e CLIENT_KEY=smoke -e MODEL_URL=http://127.0.0.1:9/v1 -e MODEL_NAME=none -e MODEL_KEY=none \
  "$image" > /dev/null
trap 'docker logs "$name" 2>&1 | tail -n 30; docker rm -f "$name" > /dev/null' EXIT
for _ in $(seq 1 60); do
  if curl -fs http://127.0.0.1:18000/health | grep -q '"ok"'; then
    curl -fs -H 'Content-Type: application/json' -d '{"clientKey":"smoke"}' http://127.0.0.1:18000/getBalance | grep -q '"errorId":0'
    curl -fs -H 'Content-Type: application/json' -d '{"clientKey":"wrong"}' http://127.0.0.1:18000/getBalance | grep -q 'ERROR_KEY_DOES_NOT_EXIST'
    echo "image starts and answers"
    exit 0
  fi
  sleep 2
done
echo "image did not answer on /health" >&2
exit 1
