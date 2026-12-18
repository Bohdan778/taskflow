#!/bin/sh
# The GHCR name and tags of one image (#239), for .github/workflows/images.yml:
#
#   sh scripts/images/tags.sh taskflow-backend
#
# From GitHub Actions' own variables it writes to GITHUB_OUTPUT:
#   push=true|false  whether this run publishes
#   tags=...         full image references, separated by spaces
#
#   main (push or Run workflow)  ghcr.io/<owner>/<name>:main and :sha-<7 chars>,
#     or only :sha-<7 chars> when main has moved on since this commit (a
#     re-run of an older run), so :main never goes back to older code
#   tag v* (push or Run workflow) ghcr.io/<owner>/<name>:<tag>
#   anything else (a pull request, another branch): push=false, nothing is
#   published, and the tag is :check.
set -eu

name=${1:?usage: tags.sh IMAGE_NAME}
: "${GITHUB_EVENT_NAME:?}" "${GITHUB_REF:?}" "${GITHUB_SHA:?}" "${GITHUB_REPOSITORY_OWNER:?}" "${GITHUB_OUTPUT:?}"

# GHCR names are lower case; GitHub owners need not be.
owner=$(printf '%s' "$GITHUB_REPOSITORY_OWNER" | tr '[:upper:]' '[:lower:]')
image="ghcr.io/$owner/$name"

push=false
tags="$image:check"
case "$GITHUB_EVENT_NAME" in
  push | workflow_dispatch)
    case "$GITHUB_REF" in
      refs/heads/main)
        push=true
        short=$(printf '%s' "$GITHUB_SHA" | cut -c1-7)
        # Where main is now. "Re-run jobs" keeps the run's own GITHUB_SHA,
        # so an older run re-run after a newer one would move :main back.
        # MAIN_SHA, if set, stands in for the API (local checks).
        : "${GITHUB_REPOSITORY:?}"
        main_sha=${MAIN_SHA:-$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha)}
        if [ -z "$main_sha" ]; then
          echo "::error::Could not read where main is now"
          exit 1
        fi
        if [ "$main_sha" = "$GITHUB_SHA" ]; then
          tags="$image:main $image:sha-$short"
        else
          echo "::notice::main is at ${main_sha%"${main_sha#???????}"} now, not this commit: only :sha-$short is published, :main stays"
          tags="$image:sha-$short"
        fi
        ;;
      refs/tags/v*)
        tag=${GITHUB_REF#refs/tags/}
        # A Docker tag: letters, digits, _ . - and at most 128 characters.
        if ! printf '%s' "$tag" | grep -Eq '^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$'; then
          echo "::error::Git tag $tag is not a valid image tag (letters, digits, _ . -)"
          exit 1
        fi
        push=true
        tags="$image:$tag"
        ;;
    esac
    ;;
esac

if [ "$push" = false ]; then
  echo "::notice::Not a push to main or a v* tag: the images are built, nothing is published"
fi

echo "push=$push" >> "$GITHUB_OUTPUT"
echo "tags=$tags" >> "$GITHUB_OUTPUT"
echo "push: $push"
echo "tags: $tags"
