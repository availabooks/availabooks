#!/usr/bin/env bash
# Keeps one comment per preview on a pull request up to date (.github/workflows/preview-*.yml).
#   preview-comment.sh <marker> <body file>
# Edits the comment that starts with <marker>, or adds one. A closed PR's run only edits.
# Env: GH_TOKEN, GITHUB_REPOSITORY, PR, ACTION.
set -euo pipefail
marker="<!-- $1 -->"
body="$marker
$(cat "$2")"
id=$(gh api "repos/$GITHUB_REPOSITORY/issues/$PR/comments?per_page=100" \
  --jq "[.[] | select(.body | startswith(\"$marker\"))][0].id // empty")
if [ -n "$id" ]; then
  gh api -X PATCH "repos/$GITHUB_REPOSITORY/issues/comments/$id" -f body="$body" > /dev/null
elif [ "$ACTION" != closed ]; then
  gh api "repos/$GITHUB_REPOSITORY/issues/$PR/comments" -f body="$body" > /dev/null
fi
