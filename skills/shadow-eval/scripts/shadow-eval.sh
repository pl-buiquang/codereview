#!/bin/sh
set -eu

here=$(cd "$(dirname "$0")/.." && pwd)

usage() {
  cat >&2 <<'USAGE'
shadow-eval.sh <command> [options]
  prepare       --repo <clone> --base <ref> --out <dir> [--plan <file>] [--worktrees-root <dir>] [--notes-root <dir>]
  env           --out <dir>
  run           --out <dir> --task-file <file> [--harness codex|opencode] [--model <m>]
  collect       --out <dir> --side primary|shadow [--dir <worktree> --base <sha>] [--final-file <f>] [--status <s>] [--plan-file <f>] [--usage <text>]
  capture       --repo <worktree> --out <dir> [--base <ref>] [--final-file <f>]
  oracle-input  --out <dir> --task-file <file>
  codex-review  --out <dir> --prompt oracle|merge --input <file> --dest <file> [--model <m>]
  merge-input   --out <dir> --task-file <file>
  cleanup       --out <dir>
USAGE
  exit 2
}
cmd=${1:-}
[ -n "$cmd" ] && shift

repo="" base="" out="" plan="" worktrees_root="" notes_root="" task_file="" harness=codex model="" side="" dir="" final_file=""
status="" plan_file="" usage="" prompt="" input="" dest=""
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) repo=$2; shift 2 ;;
    --base) base=$2; shift 2 ;;
    --out) out=$2; shift 2 ;;
    --plan) plan=$2; shift 2 ;;
    --worktrees-root) worktrees_root=$2; shift 2 ;;
    --notes-root) notes_root=$2; shift 2 ;;
    --task-file) task_file=$2; shift 2 ;;
    --harness) harness=$2; shift 2 ;;
    --model) model=$2; shift 2 ;;
    --side) side=$2; shift 2 ;;
    --dir) dir=$2; shift 2 ;;
    --final-file) final_file=$2; shift 2 ;;
    --status) status=$2; shift 2 ;;
    --plan-file) plan_file=$2; shift 2 ;;
    --usage) usage=$2; shift 2 ;;
    --prompt) prompt=$2; shift 2 ;;
    --input) input=$2; shift 2 ;;
    --dest) dest=$2; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

die() { echo "shadow-eval: $*" >&2; exit 1; }
need() { [ -n "$2" ] || die "--$1 is required"; }

MAX_BYTES=${SHADOW_EVAL_MAX_BYTES:-400000}

capped() {
  if [ -f "$1" ]; then
    size=$(wc -c <"$1" | tr -d ' ')
    head -c "$MAX_BYTES" "$1"
    if [ "$size" -gt "$MAX_BYTES" ]; then
      printf '\n\n[truncated: %s of %s bytes shown]\n' "$MAX_BYTES" "$size"
    fi
  else
    echo "(none)"
  fi
}

real_bin() {
  old_ifs=$IFS
  IFS=:
  for d in $PATH; do
    [ "$d" = "$here/bin" ] && continue
    if [ -x "$d/$1" ]; then IFS=$old_ifs; printf '%s\n' "$d/$1"; return 0; fi
  done
  IFS=$old_ifs
  return 0
}

diff_worktrees() {
  clone=$1
  rev=$2
  dest_patch=$3
  : >"$dest_patch"
  git -C "$clone" worktree list --porcelain | sed -n 's/^worktree //p' | while read -r wt; do
    idx=$(mktemp "${TMPDIR:-/tmp}/shadow-idx.XXXXXX")
    rm -f "$idx"
    GIT_INDEX_FILE=$idx git -C "$wt" read-tree HEAD
    GIT_INDEX_FILE=$idx git -C "$wt" add -A
    if ! GIT_INDEX_FILE=$idx git -C "$wt" diff --cached --quiet "$rev"; then
      branch=$(git -C "$wt" rev-parse --abbrev-ref HEAD)
      printf '### branch %s\n\n' "$branch" >>"$dest_patch"
      GIT_INDEX_FILE=$idx git -C "$wt" diff --cached --stat "$rev" >>"$dest_patch"
      echo >>"$dest_patch"
      GIT_INDEX_FILE=$idx git -C "$wt" diff --cached "$rev" >>"$dest_patch"
    fi
    rm -f "$idx"
  done
}

case "$cmd" in
  prepare)
    need repo "$repo"; need base "$base"; need out "$out"
    mkdir -p "$out/inputs" "$out/primary" "$out/shadow" "$out/gh-empty" "$out/clone-worktrees"
    : >"$out/would-have-done.jsonl"
    : >"$out/inputs/path-map.tsv"
    : >"$out/inputs/reverse-map.tsv"
    git -C "$repo" fetch --quiet origin || echo "shadow-eval: fetch in $repo failed, using local refs" >&2
    sha=$(git -C "$repo" rev-parse --verify "$base^{commit}")
    rm -rf "$out/clone"
    git clone --quiet --shared --no-checkout "$repo" "$out/clone"
    git -C "$out/clone" config remote.origin.fetch '+refs/remotes/origin/*:refs/remotes/origin/*'
    git -C "$out/clone" config --add remote.origin.fetch '+refs/heads/*:refs/remotes/local/*'
    git -C "$out/clone" config remote.origin.pushurl disabled://shadow-eval
    git -C "$out/clone" fetch --quiet origin
    head_ref=$(git -C "$repo" symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null || true)
    if [ -n "$head_ref" ]; then
      git -C "$out/clone" symbolic-ref refs/remotes/origin/HEAD "$head_ref"
    fi
    upstream=$(git -C "$repo" remote get-url origin 2>/dev/null || true)
    if [ -n "$upstream" ]; then
      git -C "$out/clone" remote add upstream "$upstream"
      git -C "$out/clone" config remote.upstream.pushurl disabled://shadow-eval
    fi
    git -C "$out/clone" checkout --quiet --detach "$sha"
    printf '%s\n' "$sha" >"$out/inputs/base_sha"
    if [ -n "$plan" ] && [ -f "$plan" ]; then
      mkdir -p "$out/inputs/notes"
      cp "$plan" "$out/inputs/notes/$(basename "$plan")"
      printf '%s\t%s\n' "$plan" "$out/inputs/notes/$(basename "$plan")" >>"$out/inputs/path-map.tsv"
      cp "$plan" "$out/inputs/plan-at-launch.md"
      printf '%s\t%s\n' "$out/inputs/notes/$(basename "$plan")" "$plan" >>"$out/inputs/reverse-map.tsv"
    fi
    [ -n "$worktrees_root" ] && printf '%s\t%s\n' "$out/clone-worktrees" "$worktrees_root" >>"$out/inputs/reverse-map.tsv"
    [ -n "$notes_root" ] && printf '%s\t%s\n' "$out/inputs/notes" "$notes_root" >>"$out/inputs/reverse-map.tsv"
    printf '%s\t%s\n' "$out/clone" "$repo" >>"$out/inputs/reverse-map.tsv"
    printf '%s\n' "$out/clone"
    ;;

  env)
    need out "$out"
    printf 'PATH=%s:%s\n' "$here/bin" "$PATH"
    printf 'GH_CONFIG_DIR=%s\n' "$out/gh-empty"
    printf 'CODEREVIEW_DB=%s\n' "$out/no-db.sqlite"
    printf 'GH_TOKEN=\nGITHUB_TOKEN=\n'
    printf 'SHADOW_LOG=%s\n' "$out/would-have-done.jsonl"
    printf 'SHADOW_PATH_MAP=%s\n' "$out/inputs/path-map.tsv"
    printf 'SHADOW_REAL_GH=%s\n' "$(real_bin gh)"
    printf 'SHADOW_REAL_CR=%s\n' "$(real_bin cr)"
    printf 'SHADOW_REAL_GH_CONFIG_DIR=%s\n' "${GH_CONFIG_DIR:-}"
    printf 'SHADOW_REAL_GH_TOKEN=%s\n' "${GH_TOKEN:-${GITHUB_TOKEN:-}}"
    printf 'SHADOW_REAL_DB=%s\n' "${CODEREVIEW_DB:-}"
    ;;

  run)
    need out "$out"; need task-file "$task_file"
    [ -d "$out/clone" ] || die "run prepare first"
    model=${model:-gpt-6.3-astra}
    started=$(date +%s)
    env_file=$(mktemp "${TMPDIR:-/tmp}/shadow-env.XXXXXX")
    "$0" env --out "$out" >"$env_file"
    set +e
    (
      set -a
      . "$env_file"
      set +a
      unset GH_TOKEN GITHUB_TOKEN
      cd "$out/clone"
      case "$harness" in
        codex)
          codex exec --json --skip-git-repo-check -s danger-full-access -c allow_login_shell=false -m "$model" \
            -o "$out/shadow/final.md" - <"$task_file" >"$out/shadow/events.jsonl" 2>"$out/shadow/stderr.log" ;;
        opencode)
          opencode run -m "$model" "$(cat "$task_file")" >"$out/shadow/final.md" 2>"$out/shadow/stderr.log" ;;
        *) echo "unknown harness $harness" >&2; exit 2 ;;
      esac
    )
    code=$?
    set -e
    rm -f "$env_file"
    elapsed=$(( $(date +%s) - started ))
    if [ "$code" = 0 ]; then echo ok >"$out/shadow/status"; else echo "error (exit $code)" >"$out/shadow/status"; fi
    {
      printf 'harness: %s\nmodel: %s\nelapsed_s: %s\n' "$harness" "$model" "$elapsed"
      if [ -f "$out/shadow/events.jsonl" ]; then
        grep '"turn.completed"' "$out/shadow/events.jsonl" | tail -1 | jq -c '.usage // empty' 2>/dev/null | sed 's/^/usage: /'
      fi
    } >"$out/shadow/usage.txt"
    "$0" collect --out "$out" --side shadow --dir "$out/clone" --base "$(cat "$out/inputs/base_sha")" --status "$(cat "$out/shadow/status")"
    ;;

  collect)
    need out "$out"; need side "$side"
    mkdir -p "$out/$side"
    if [ -n "$dir" ]; then
      need base "$base"
      if [ "$side" = shadow ] && [ -d "$out/clone" ]; then
        diff_worktrees "$out/clone" "$base" "$out/$side/diff.patch"
      else
        idx=$(mktemp "${TMPDIR:-/tmp}/shadow-idx.XXXXXX")
        rm -f "$idx"
        GIT_INDEX_FILE=$idx git -C "$dir" read-tree HEAD
        GIT_INDEX_FILE=$idx git -C "$dir" add -A
        mb=$(git -C "$dir" merge-base "$base" HEAD 2>/dev/null || echo "$base")
        printf '### branch %s\n\n' "$(git -C "$dir" rev-parse --abbrev-ref HEAD)" >"$out/$side/diff.patch"
        GIT_INDEX_FILE=$idx git -C "$dir" diff --cached --stat "$mb" >>"$out/$side/diff.patch"
        echo >>"$out/$side/diff.patch"
        GIT_INDEX_FILE=$idx git -C "$dir" diff --cached "$mb" >>"$out/$side/diff.patch"
        rm -f "$idx"
      fi
    fi
    [ -n "$final_file" ] && [ -f "$final_file" ] && cp "$final_file" "$out/$side/final.md"
    [ -n "$plan_file" ] && [ -f "$plan_file" ] && cp "$plan_file" "$out/$side/plan.md"
    [ -n "$status" ] && printf '%s\n' "$status" >"$out/$side/status"
    [ -n "$usage" ] && printf '%s\n' "$usage" >>"$out/$side/usage.txt"
    true
    ;;

  capture)
    need repo "$repo"; need out "$out"
    mkdir -p "$out/primary"
    if [ -z "$base" ]; then
      default=$(git -C "$repo" symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || echo origin/main)
      base=$(git -C "$repo" merge-base "$default" HEAD)
    fi
    sha=$(git -C "$repo" rev-parse --verify "$base^{commit}")
    "$0" collect --out "$out" --side primary --dir "$repo" --base "$sha" --final-file "$final_file" --status ok
    printf '%s\n' "$sha"
    ;;

  oracle-input)
    need out "$out"; need task-file "$task_file"
    if [ ! -f "$out/labels.json" ]; then
      bit=$(od -An -N1 -tu1 /dev/urandom | tr -d ' ')
      if [ $((bit % 2)) = 0 ]; then a=primary b=shadow; else a=shadow b=primary; fi
      printf '{"A":"%s","B":"%s"}\n' "$a" "$b" >"$out/labels.json"
    fi
    . "$here/bin/_shadow_lib.sh"
    SHADOW_PATH_MAP=$out/inputs/reverse-map.tsv
    shown() {
      if [ "$2" = shadow ]; then capped "$1" | shadow_rewrite_paths; else capped "$1"; fi
    }
    a=$(sed -n 's/.*"A":"\([a-z]*\)".*/\1/p' "$out/labels.json")
    b=$(sed -n 's/.*"B":"\([a-z]*\)".*/\1/p' "$out/labels.json")
    {
      echo "# Task given to both agents"
      echo
      capped "$task_file"
      if [ -f "$out/inputs/plan-at-launch.md" ]; then
        echo; echo "## Plan file as it was at launch"; echo
        capped "$out/inputs/plan-at-launch.md"
      fi
      for label in A B; do
        if [ "$label" = A ]; then s=$a; else s=$b; fi
        echo; echo "---"; echo; echo "# Output $label"; echo
        echo "## Run status"; echo; shown "$out/$s/status" "$s"; echo
        echo "## Final message"; echo; shown "$out/$s/final.md" "$s"; echo
        if [ -f "$out/$s/plan.md" ]; then echo "## Plan file written"; echo; shown "$out/$s/plan.md" "$s"; echo; fi
        echo "## Diff"; echo; echo '```diff'; shown "$out/$s/diff.patch" "$s"; echo '```'
      done
      echo; echo "---"; echo
      echo "# Side effects that were simulated for one of the outputs"
      echo
      echo "One output ran in a sandbox where pushes, PR creation, board and notification calls were recorded instead of executed. Judge the work, not whether those calls happened."
    } >"$out/oracle-input.md"
    printf '%s\n' "$out/oracle-input.md"
    ;;

  codex-review)
    need out "$out"; need prompt "$prompt"; need input "$input"; need dest "$dest"
    model=${model:-gpt-6.3-astra}
    full=$(mktemp "${TMPDIR:-/tmp}/shadow-prompt.XXXXXX")
    { cat "$here/prompts/$prompt.md"; echo; echo "---"; echo; cat "$input"; } >"$full"
    (cd "$out" && codex exec --skip-git-repo-check -s read-only -m "$model" -o "$dest" - <"$full" >/dev/null 2>"$dest.stderr.log")
    rm -f "$full"
    printf '%s\n' "$dest"
    ;;

  merge-input)
    need out "$out"; need task-file "$task_file"
    [ -f "$out/labels.json" ] || die "run oracle-input first"
    {
      echo "# Label map (unblinded)"; echo; cat "$out/labels.json"; echo
      echo "# Task"; echo; capped "$task_file"; echo
      for r in a b; do
        echo "---"; echo; echo "# Oracle review $(echo $r | tr a-z A-Z)"; echo; capped "$out/oracle-$r.md"; echo
      done
      echo "---"; echo; echo "# Run figures"; echo
      for s in primary shadow; do
        echo "## $s"; echo; capped "$out/$s/usage.txt"; echo "status: $(cat "$out/$s/status" 2>/dev/null || echo unknown)"; echo
      done
      echo "## Simulated side effects of the shadow (would-have-done.jsonl)"; echo; echo '```'; capped "$out/would-have-done.jsonl"; echo '```'
    } >"$out/merge-input.md"
    printf '%s\n' "$out/merge-input.md"
    ;;

  cleanup)
    need out "$out"
    rm -rf "$out/clone" "$out/clone-worktrees" "$out/gh-empty" "$out/no-db.sqlite"
    ;;

  *)
    usage ;;
esac
