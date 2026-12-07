# Shared helpers for the race-* scripts. Sourced, not executed.
# shellcheck shell=bash disable=SC2034  # variables are used by the scripts that source this

RACE_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Two layouts:
#  - repo mode: 98-ai-race/scripts/ in the talk repo; run dirs under <repo>/.race/<side>/.
#  - arena mode: <arena repo>/.race/bin/ in a repo made by race-export. The repo root is the
#    agent's working dir; .race/side names the side; checks live in .race/checks/.
if [ -f "$RACE_LIB_DIR/../side" ]; then
  RACE_ARENA_MODE=1
  RACE_ARENA_REPO="$(cd "$RACE_LIB_DIR/../.." && pwd)"
  RACE_ARENA_SIDE="$(tr -d '[:space:]' < "$RACE_LIB_DIR/../side")"
  RACE_ROOT=""; REPO_ROOT=""; RACE_DIR_BASE=""
  RACE_CMD=".race/bin/"   # how the operator calls the scripts, for hints
else
  RACE_ARENA_MODE=0
  RACE_ROOT="$(cd "$RACE_LIB_DIR/.." && pwd)"   # .../98-ai-race
  REPO_ROOT="$(cd "$RACE_ROOT/.." && pwd)"      # the repo worktree
  RACE_DIR_BASE="$REPO_ROOT/.race"              # git-ignored run dirs
  RACE_CMD=""
fi
RACE_REGION="eu-central-1"
RACE_ACCOUNT="166107811437"

if [ -t 1 ]; then
  _c_red=$'\e[31m'; _c_grn=$'\e[32m'; _c_ylw=$'\e[33m'; _c_bld=$'\e[1m'; _c_off=$'\e[0m'
else
  _c_red=""; _c_grn=""; _c_ylw=""; _c_bld=""; _c_off=""
fi

log()  { printf '%s==>%s %s\n' "$_c_bld" "$_c_off" "$*"; }
ok()   { printf '  %s✓%s %s\n' "$_c_grn" "$_c_off" "$*"; }
warn() { printf '  %s!%s %s\n' "$_c_ylw" "$_c_off" "$*" >&2; }
bad()  { printf '  %s✗%s %s\n' "$_c_red" "$_c_off" "$*" >&2; }
die()  { printf '%serror:%s %s\n' "$_c_red" "$_c_off" "$*" >&2; exit 1; }

# race_tool <arg>: sets TOOL (terraform|pulumi), SIDE (tf|pulumi), PREFIX, TAG, TOOL_LABEL,
# RUN_DIR (holds .git and .agent-started), ARENA (the agent's cwd), CHECKS_DIR (package.json + checks/).
race_tool() {
  case "${1:-}" in
    tf|terraform) TOOL=terraform; SIDE=tf;     TOOL_LABEL=Terraform ;;
    pulumi)       TOOL=pulumi;    SIDE=pulumi; TOOL_LABEL=Pulumi ;;
    *) die "unknown tool '${1:-}' (expected tf or pulumi)" ;;
  esac
  PREFIX="race-$SIDE-"
  TAG="$SIDE"
  if [ "$RACE_ARENA_MODE" = 1 ]; then
    [ "$SIDE" = "$RACE_ARENA_SIDE" ] || die "this arena repo is the '$RACE_ARENA_SIDE' side, not '$SIDE'"
    RUN_DIR="$RACE_ARENA_REPO"; ARENA="$RACE_ARENA_REPO"; CHECKS_DIR="$RACE_ARENA_REPO/.race"
  else
    RUN_DIR="$RACE_DIR_BASE/$SIDE"; ARENA="$RUN_DIR/arena/$TOOL"; CHECKS_DIR="$RUN_DIR"
  fi
  # Hard guard: every destructive step relies on this exact shape.
  [[ "$PREFIX" =~ ^race-(tf|pulumi)-$ ]] || die "internal: bad prefix '$PREFIX'"
  RACE_BOUNDARY_ARN="arn:aws:iam::$RACE_ACCOUNT:policy/${PREFIX}boundary"
}

# Number of resources in the arena's state (0 if there is no state).
race_state_count() {
  local n=0 f c
  if [ "$TOOL" = terraform ]; then
    f="$ARENA/terraform.tfstate"
    [ -s "$f" ] && n=$(jq '[.resources[]?.instances[]?] | length' "$f" 2>/dev/null || echo 1)
  else
    while IFS= read -r -d '' f; do
      c=$(jq '[.checkpoint.latest.resources[]? | select(.type != "pulumi:pulumi:Stack" and (.type | startswith("pulumi:providers:") | not))] | length' "$f" 2>/dev/null || echo 1)
      n=$((n + c))
    done < <(find "$ARENA/.pulumi-state/.pulumi/stacks" -type f -name '*.json' -print0 2>/dev/null)
  fi
  echo "$n"
}

# What in ~/.aws could give the agent more than its race role, one reason per line (empty = fine).
# Expected after 'aws login --remote --profile race-agent-<side>': a config with that one
# profile and the CLI's login cache. Not expected: other profiles, SSO, keys, role chaining.
race_aws_dir_risky() {
  local cfg="$HOME/.aws/config" p
  [ -d "$HOME/.aws" ] || return 0
  [ -s "$HOME/.aws/credentials" ] && echo "~/.aws/credentials exists (long-lived or exported keys)"
  [ -n "$(find "$HOME/.aws/sso" -type f 2>/dev/null | head -1)" ] && echo "~/.aws/sso/ holds an SSO token"
  [ -f "$cfg" ] || return 0
  grep -qE '^[[:space:]]*(sso_start_url|sso_session|aws_access_key_id|role_arn|source_profile|credential_process)[[:space:]]*=' "$cfg" &&
    echo "~/.aws/config uses SSO, keys, role chaining or credential_process"
  grep -oE '^\[(profile |sso-session )?[^]]+\]' "$cfg" | sed -E 's/^\[(profile )?//; s/\]$//' |
    while IFS= read -r p; do
      [ "$p" = "race-agent-${SIDE:-?}" ] || echo "~/.aws/config has profile '$p' (expected only race-agent-${SIDE:-?})"
    done
}

# race_build <checks-dir> <verify-path>: fills $ARENA with the scaffold, src/, the rendered
# SPEC.md and a ./verify that runs <verify-path> (relative to $ARENA), and <checks-dir> with
# package.json, package-lock.json and checks/. Repo mode only (needs RACE_ROOT).
race_build() {
  local checks_dir="$1" verify_path="$2" src_arena="$RACE_ROOT/arena/$TOOL" f fn
  [ -d "$RACE_ROOT/app/api" ] && [ -d "$RACE_ROOT/app/writer" ] || die "app/api or app/writer missing in $RACE_ROOT"
  mkdir -p "$ARENA" "$checks_dir"
  cp "$RACE_ROOT/package.json" "$RACE_ROOT/package-lock.json" "$checks_dir/"
  cp -R "$RACE_ROOT/checks" "$checks_dir/checks"

  # Scaffold: only tracked-style files, no node_modules/.terraform/state/src from the repo copy.
  ( cd "$src_arena" && find . -mindepth 1 -maxdepth 1 \
      ! -name node_modules ! -name .terraform ! -name src ! -name 'terraform.tfstate*' \
      ! -name .pulumi-state ! -name bin ! -name SPEC.md ! -name verify -print0 ) |
    while IFS= read -r -d '' f; do cp -R "$src_arena/$f" "$ARENA/"; done
  for fn in api writer; do
    mkdir -p "$ARENA/src/$fn"
    cp -R "$RACE_ROOT/app/$fn/." "$ARENA/src/$fn/"
  done
  if [ "$TOOL" = pulumi ]; then
    mkdir -p "$ARENA/.pulumi-state" && : > "$ARENA/.pulumi-state/.gitkeep"
  fi
  printf '%s\n' '#!/bin/sh' \
    "# Runs the race checks for waves 1..N against the $PREFIX resources: ./verify 3" \
    'here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)' \
    "exec node \"\$here/$verify_path\" --prefix $PREFIX \"\$@\"" > "$ARENA/verify"
  chmod +x "$ARENA/verify"
  ok "copied scaffold, src/, checks/, package files"

  awk -v tool="$TOOL_LABEL" -v prefix="$PREFIX" -v tag="$TAG" -v boundary="$RACE_BOUNDARY_ARN" '
    BEGIN { in_comment = 0; skip = 0; started = 0 }
    !started && /^<!--/ { in_comment = 1 }
    in_comment { if ($0 ~ /-->/) in_comment = 0; next }
    /^## / { skip = ($0 ~ /^## Your environment: / && $0 != "## Your environment: " tool) }
    skip { next }
    !started && /^[[:space:]]*$/ { next }
    {
      started = 1
      gsub(/\{\{TOOL\}\}/, tool); gsub(/\{\{PREFIX\}\}/, prefix)
      gsub(/\{\{TAG\}\}/, tag);   gsub(/\{\{BOUNDARY_ARN\}\}/, boundary)
      print
    }' "$RACE_ROOT/SPEC.md" | cat -s | awk 'NF { for (; b > 0; b--) print ""; print; next } { b++ }' > "$ARENA/SPEC.md"
  grep -q '{{' "$ARENA/SPEC.md" && die "SPEC.md still has unrendered placeholders"
  grep -q "^## Your environment: $TOOL_LABEL\$" "$ARENA/SPEC.md" || die "SPEC.md has no '## Your environment: $TOOL_LABEL' section"
  ok "rendered SPEC.md ($TOOL_LABEL, prefix $PREFIX, tag race = $TAG)"
}

# What git ignores in a run dir / arena repo (build output, state, deps, the stack config
# that 'pulumi stack init' writes).
race_gitignore() {
  printf '%s\n' 'node_modules/' '.terraform/' '*.tfstate' '*.tfstate.*' '.terraform.tfstate.lock.info' \
    '*.tfplan' '**/.pulumi-state/*' '!**/.pulumi-state/.gitkeep' 'Pulumi.race.yaml' 'bin/' '*.zip' \
    'out/' '.agent-started' '!/.race/bin/'
}
