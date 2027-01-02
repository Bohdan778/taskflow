#!/bin/sh
# Pulls base images for a CI job (#426) from this repository's own copies in
# GHCR and gives them their Docker Hub names, so that docker compose and the
# Dockerfiles find them locally:
#
#   sh scripts/images/pull.sh postgres:16 python:3.11-slim
#
# Public registries limit pulls by IP address, and GitHub's runners share
# theirs with other projects: Docker Hub refused them (#317), then ECR Public
# did. ECR is still asked for an image without a copy, for example in a pull
# request that has just changed a version.
set -eu

copies=ghcr.io/bohdan778/taskflow-ci-images

for image in "$@"; do
  from="$copies:$(printf '%s' "$image" | tr ':' '-')"
  if ! docker pull "$from"; then
    echo "::warning::Could not pull our copy of $image from GHCR: trying ECR Public"
    from="public.ecr.aws/docker/library/$image"
    docker pull "$from"
  fi
  docker tag "$from" "$image"
done
