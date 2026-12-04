# Shared helpers for the race-* scripts. Sourced, not executed.
# shellcheck shell=bash disable=SC2034  # variables are used by the scripts that source this

RACE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"   # .../98-ai-race
REPO_ROOT="$(cd "$RACE_ROOT/.." && pwd)"                        # the repo worktree
RACE_DIR_BASE="$REPO_ROOT/.race"                                 # git-ignored run dirs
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

# race_tool <arg>: sets TOOL (terraform|pulumi), SIDE (tf|pulumi), PREFIX, TAG, TOOL_LABEL, RUN_DIR, ARENA.
race_tool() {
  case "${1:-}" in
    tf|terraform) TOOL=terraform; SIDE=tf;     TOOL_LABEL=Terraform ;;
    pulumi)       TOOL=pulumi;    SIDE=pulumi; TOOL_LABEL=Pulumi ;;
    *) die "unknown tool '${1:-}' (expected tf or pulumi)" ;;
  esac
  PREFIX="race-$SIDE-"
  TAG="$SIDE"
  RUN_DIR="$RACE_DIR_BASE/$SIDE"
  ARENA="$RUN_DIR/arena/$TOOL"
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

# Files in ~/.aws that could hold credentials or an SSO token. The CLI's own
# cli/cache/session.db (created by any aws call) holds none and is ignored.
race_aws_dir_risky() {
  [ -d "$HOME/.aws" ] || return 0
  find "$HOME/.aws" -type f ! -path "$HOME/.aws/cli/cache/session.db" -printf '%P\n' 2>/dev/null
}
