#!/bin/sh
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fails=0
ok() { echo "ok   $1"; }
ko() { echo "FAIL $1"; fails=$((fails+1)); }

git init --quiet --bare "$tmp/origin.git"
git clone --quiet "$tmp/origin.git" "$tmp/main" 2>/dev/null
cd "$tmp/main"
git config user.email t@example.com; git config user.name t
echo one >a.txt; git add a.txt; git commit --quiet -m init; git push --quiet origin HEAD:main 2>/dev/null
git remote set-head origin main >/dev/null 2>&1 || git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
echo plan >"$tmp/plan.md"
out="$tmp/eval"

clone=$("$here/scripts/shadow-eval.sh" prepare --repo "$tmp/main" --base origin/main --out "$out" --plan "$tmp/plan.md" --worktrees-root "$tmp/worktrees" --notes-root "$tmp/notes")
[ "$clone" = "$out/clone" ] && ok "prepare prints the clone" || ko "prepare printed $clone"
[ "$(git -C "$clone" rev-parse HEAD)" = "$(git -C "$tmp/main" rev-parse origin/main)" ] && ok "clone at base" || ko "clone not at base"
git -C "$clone" rev-parse --verify --quiet origin/main >/dev/null && ok "origin/main mirrored in the clone" || ko "origin/main missing in clone"
if git -C "$clone" push --quiet origin HEAD:refs/heads/x 2>/dev/null; then ko "push from the clone succeeded"; else ok "push from the clone fails"; fi
[ -z "$(git -C "$tmp/origin.git" branch --list x)" ] && ok "origin untouched" || ko "origin got a branch"
grep -q "$out/inputs/notes/plan.md" "$out/inputs/path-map.tsv" && ok "plan mapped into scratch" || ko "plan not mapped"

"$here/scripts/shadow-eval.sh" env --out "$out" >"$tmp/env"
grep -q "^GH_CONFIG_DIR=$out/gh-empty$" "$tmp/env" && grep -q "^PATH=$here/bin:" "$tmp/env" && ok "env traps" || ko "env traps"

git -C "$clone" worktree add --quiet "$out/clone-worktrees/wt" -b pbq/issue-1 2>/dev/null
echo two >"$out/clone-worktrees/wt/b.txt"
git -C "$out/clone-worktrees/wt" -c user.email=t@example.com -c user.name=t commit --quiet --allow-empty -m wip
echo untracked >"$out/clone-worktrees/wt/c.txt"
"$here/scripts/shadow-eval.sh" collect --out "$out" --side shadow --dir "$clone" --base "$(cat "$out/inputs/base_sha")" --status ok
grep -q "c.txt" "$out/shadow/diff.patch" && grep -q "b.txt" "$out/shadow/diff.patch" && ok "shadow diff covers worktrees and untracked files" || ko "shadow diff incomplete"
git -C "$out/clone-worktrees/wt" status --porcelain | grep -q "c.txt" && ok "real index untouched" || ko "index changed"

git -C "$tmp/main" checkout --quiet -b feature
echo three >"$tmp/main/a.txt"
echo "done" >"$tmp/final.md"
"$here/scripts/shadow-eval.sh" capture --repo "$tmp/main" --out "$out" --final-file "$tmp/final.md" >/dev/null
grep -q "+three" "$out/primary/diff.patch" && ok "capture diffs the primary worktree" || ko "capture diff"

echo "do the task" >"$tmp/task.md"
printf 'Worked in %s on %s/inputs/notes/plan.md\n' "$out/clone-worktrees/wt" "$out" >"$out/shadow/final.md"
"$here/scripts/shadow-eval.sh" oracle-input --out "$out" --task-file "$tmp/task.md" >/dev/null
grep -q '"A":"\(primary\|shadow\)","B":"\(primary\|shadow\)"' "$out/labels.json" && ok "labels written" || ko "labels"
grep -q "# Output A" "$out/oracle-input.md" && grep -q "# Output B" "$out/oracle-input.md" && ok "oracle input has A and B" || ko "oracle input"
if grep -q "$out" "$out/oracle-input.md"; then ko "scratch paths leak into the oracle input"; else ok "no scratch path in the oracle input"; fi
grep -q "Worked in $tmp/worktrees/wt on $tmp/main/../plan.md\|Worked in $tmp/worktrees/wt on $tmp/plan.md" "$out/oracle-input.md" && ok "shadow paths mapped back to real ones" || ko "reverse map: $(grep 'Worked in' "$out/oracle-input.md")"
grep -c '^### branch ' "$out/oracle-input.md" | grep -q '^2$' && ok "same diff headers on both sides" || ko "diff headers differ"
cp "$out/labels.json" "$tmp/labels1"
"$here/scripts/shadow-eval.sh" oracle-input --out "$out" --task-file "$tmp/task.md" >/dev/null
cmp -s "$tmp/labels1" "$out/labels.json" && ok "labels stable across rebuilds" || ko "labels changed"

echo "review a" >"$out/oracle-a.md"; echo "review b" >"$out/oracle-b.md"
"$here/scripts/shadow-eval.sh" merge-input --out "$out" --task-file "$tmp/task.md" >/dev/null
grep -q "review a" "$out/merge-input.md" && grep -q "Label map" "$out/merge-input.md" && ok "merge input" || ko "merge input"

"$here/scripts/shadow-eval.sh" cleanup --out "$out"
[ ! -e "$out/clone" ] && [ -f "$out/oracle-input.md" ] && ok "cleanup drops the clone, keeps artifacts" || ko "cleanup"

[ "$fails" = 0 ] && echo "all pipeline checks passed" || { echo "$fails failed"; exit 1; }
