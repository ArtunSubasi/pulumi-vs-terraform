#!/usr/bin/env bash
# Wipe all demo state so every showcase starts from zero.
#
#   reset.sh          state, .terraform/, workspaces, plans, generated files, Pulumi stacks
#
# Edits made on stage are not touched: undo them with `git restore <dir>`.
# Keeps node_modules/ and the provider mirror, so `make prep` afterwards is quick and offline.
set -euo pipefail
source "$(dirname "$0")/lib.sh"

log "Terraform / OpenTofu"
for p in $(tf_projects) $(tofu_projects); do
  rm -rf "$p"/.terraform "$p"/terraform.tfstate* "$p"/terraform.tfstate.d "$p"/*.tfplan "$p"/out
  # env-per-directory/prod keeps its state outside the root (../.state)
  case "$p" in */env-per-directory/*) rm -rf "$p/../.state" ;; esac
  # Nested test fixtures / local modules may write files too
  find "$p" -type d -name out -not -path '*/node_modules/*' -prune -exec rm -rf {} +
  ok "$(rel "$p")"
done

log "Pulumi"
for p in $(pulumi_projects); do
  find "$p/.pulumi-state" -mindepth 1 ! -name .gitkeep -exec rm -rf {} + 2>/dev/null || true
  rm -rf "$p"/bin "$p"/out
  # Stack files: committed ones go back to their committed (salt-free) version.
  # Uncommitted ones are removed only if Pulumi generated them (salt / secrets inside).
  for f in "$p"/Pulumi.*.yaml; do
    [ -e "$f" ] || continue
    if git -C "$p" ls-files --error-unmatch "$(basename "$f")" >/dev/null 2>&1; then
      git -C "$p" checkout -q -- "$(basename "$f")"
    elif grep -qE '^encryptionsalt:|^encryptedkey:|secure:' "$f"; then
      rm -f "$f"
    fi
  done
  ok "$(rel "$p")"
done
