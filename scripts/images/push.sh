#!/bin/sh
# Publishes a local image under every reference in TAGS (#239), for
# .github/workflows/images.yml, after `docker login ghcr.io`:
#
#   TAGS="ghcr.io/owner/name:main ghcr.io/owner/name:sha-abc1234" sh scripts/images/push.sh image
set -eu

local_image=${1:?usage: push.sh LOCAL_IMAGE}
: "${TAGS:?set TAGS to the references to push, separated by spaces}"

for ref in $TAGS; do
  docker tag "$local_image" "$ref"
  docker push "$ref"
done
# The digest the registry now serves for these tags: #246 can pin it.
docker image inspect --format '{{join .RepoDigests "\n"}}' "$local_image"
