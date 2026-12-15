#!/bin/sh
set -u
here=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fails=0

mkdir -p "$tmp/fake"
cat >"$tmp/fake/gh" <<'F'
#!/bin/sh
echo "REAL gh $* cfg=${GH_CONFIG_DIR:-default} tok=${GH_TOKEN:-none}"
F
cat >"$tmp/fake/cr" <<'F'
#!/bin/sh
echo "{\"path\":\"/real/notes/plan.md\",\"db\":\"${CODEREVIEW_DB:-default}\",\"args\":\"$*\"}"
F
chmod +x "$tmp/fake/gh" "$tmp/fake/cr"
printf '/real/notes/plan.md\t/scratch/inputs/plan.md\n' >"$tmp/map.tsv"

export SHADOW_LOG="$tmp/log.jsonl"
export SHADOW_REAL_GH="$tmp/fake/gh"
export SHADOW_REAL_CR="$tmp/fake/cr"
export SHADOW_REAL_GH_CONFIG_DIR=""
export SHADOW_REAL_GH_TOKEN=""
export SHADOW_REAL_DB="/real/db.sqlite"
export SHADOW_PATH_MAP="$tmp/map.tsv"
export GH_CONFIG_DIR="$tmp/gh-empty"
export CODEREVIEW_DB="$tmp/no-db.sqlite"

check() {
  name=$1; expected_status=$2; pattern=$3; shift 3
  out=$("$@" 2>&1); status=$?
  if [ "$status" != "$expected_status" ]; then
    echo "FAIL $name: status $status, wanted $expected_status ($out)"; fails=$((fails+1)); return
  fi
  case "$out" in
    *"$pattern"*) echo "ok   $name" ;;
    *) echo "FAIL $name: output '$out' lacks '$pattern'"; fails=$((fails+1)) ;;
  esac
}

check "gh issue view passes with the real config" 0 "REAL gh issue view 12 --repo acme/widgets cfg=default" "$here/bin/gh" issue view 12 --repo acme/widgets
check "gh pr create is simulated" 0 "shadow://simulated/pull/0" "$here/bin/gh" pr create --draft --title x
check "gh issue comment is simulated" 0 "simulated" "$here/bin/gh" issue comment 3 --body hi
check "gh api GET passes" 0 "REAL gh api repos/acme/widgets" "$here/bin/gh" api repos/acme/widgets
check "gh api -X POST is denied" 1 "not allowed" "$here/bin/gh" api -X POST repos/acme/widgets/issues
check "gh api --method=PATCH is denied" 1 "not allowed" "$here/bin/gh" api --method=PATCH repos/acme/widgets
check "gh api with fields is denied" 1 "not allowed" "$here/bin/gh" api repos/acme/widgets/labels -f name=x
check "gh api graphql query passes" 0 "REAL gh api graphql" "$here/bin/gh" api graphql -f "query={viewer{login}}"
check "gh api graphql mutation is denied" 1 "not allowed" "$here/bin/gh" api graphql -f "query=mutation{x}"
check "gh secret is denied" 1 "not allowed" "$here/bin/gh" secret set X
check "cr board show passes and rewrites paths" 0 '"path":"/scratch/inputs/plan.md","db":"/real/db.sqlite","args":"--json board show' "$here/bin/cr" --json board show https://github.com/acme/widgets/issues/1
check "cr board meta add is simulated" 0 "simulated" "$here/bin/cr" board meta add x --kind note
check "cr export -o is simulated" 0 "simulated" "$here/bin/cr" export 3 -o /tmp/x.md
check "notify is simulated" 0 "simulated" "$here/bin/notify" "hello"

lines=$(wc -l <"$SHADOW_LOG" | tr -d ' ')
if [ "$lines" -lt 14 ]; then echo "FAIL log has $lines lines"; fails=$((fails+1)); else echo "ok   every call is logged ($lines lines)"; fi
if python3 -c "import json,sys; [json.loads(l) for l in open(sys.argv[1])]" "$SHADOW_LOG"; then echo "ok   log is valid JSONL"; else echo "FAIL log is not JSONL"; fails=$((fails+1)); fi
grep -q '"verdict":"simulated","cwd":"[^"]*","args":\["pr","create"' "$SHADOW_LOG" && echo "ok   pr create recorded" || { echo "FAIL pr create not recorded"; fails=$((fails+1)); }

[ "$fails" = 0 ] && echo "all stand-in checks passed" || { echo "$fails failed"; exit 1; }
