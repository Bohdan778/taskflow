#!/bin/sh
# Copies official images to this repository's own GHCR package (#426), for
# .github/workflows/ci-images.yml, after `docker login ghcr.io`:
#
#   sh scripts/images/copy.sh postgres:16 redis:7-alpine
#
# postgres:16 becomes ghcr.io/bohdan778/taskflow-ci-images:postgres-16, for
# linux/amd64, the platform of the runners. It comes from ECR Public, or from
# Docker Hub if ECR refuses. An image that neither gives is an error, and its
# copy in GHCR stays as it was; the others are still copied.
#
# With --missing first, only the images that have no copy yet: a branch must
# not replace the copies that main uses.
set -u

copies=ghcr.io/bohdan778/taskflow-ci-images
source=https://github.com/Bohdan778/taskflow
failed=0
missing=no
if [ "${1:-}" = --missing ]; then
  missing=yes
  shift
fi

name() { # IMAGE: its name in GHCR
  printf '%s:%s' "$copies" "$(printf '%s' "$1" | tr ':' '-')"
}

fetch() { # IMAGE: pull it from the first registry that gives it, into $from
  for registry in public.ecr.aws/docker/library docker.io/library; do
    from="$registry/$1"
    docker pull --platform linux/amd64 "$from" && return 0
  done
  return 1
}

publish() { # IMAGE: $from under its name in GHCR
  to=$(name "$1")
  # The same layers; the label links the package to this repository.
  printf 'FROM %s\n' "$from" |
    docker build --platform linux/amd64 --label "org.opencontainers.image.source=$source" --tag "$to" - &&
    docker push "$to"
}

if [ "$#" -eq 0 ]; then
  echo "::error::No images to copy: is scripts/images/base.txt there?"
  exit 1
fi

for image in "$@"; do
  if [ "$missing" = yes ]; then
    if answer=$(docker manifest inspect "$(name "$image")" 2>&1); then
      echo "::notice::$image has a copy already"
      continue
    fi
    case "$answer" in
      *"manifest unknown"*) ;; # GHCR has no such tag
      *) # no answer: the copy may be there
        echo "::error::$image is not copied, GHCR did not say whether it has a copy: $answer"
        failed=1
        continue
        ;;
    esac
  fi
  if fetch "$image" && publish "$image"; then
    echo "::notice::$image is copied from $from"
  else
    echo "::error::$image is not copied; if it had a copy, CI goes on with that one"
    failed=1
  fi
done
exit "$failed"
