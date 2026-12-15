shadow_json_str() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/	/\\t/g' | awk 'BEGIN{ORS=""} NR>1{print "\\n"} {print}'
}

shadow_log() {
  verdict=$1
  tool=$2
  shift 2
  args=""
  for a in "$@"; do
    [ -n "$args" ] && args="$args,"
    args="$args\"$(shadow_json_str "$a")\""
  done
  line="{\"ts\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"tool\":\"$tool\",\"verdict\":\"$verdict\",\"cwd\":\"$(shadow_json_str "$PWD")\",\"args\":[$args]}"
  if [ -n "${SHADOW_LOG:-}" ]; then
    printf '%s\n' "$line" >>"$SHADOW_LOG"
  fi
}

shadow_real() {
  name=$1
  self_dir=$(cd "$(dirname "$0")" && pwd)
  old_ifs=$IFS
  IFS=:
  for d in $PATH; do
    [ "$d" = "$self_dir" ] && continue
    if [ -x "$d/$name" ]; then
      IFS=$old_ifs
      printf '%s\n' "$d/$name"
      return 0
    fi
  done
  IFS=$old_ifs
  return 1
}

shadow_simulated() {
  tool=$1
  shift
  shadow_log simulated "$tool" "$@"
  echo "shadow-eval: '$tool $*' was simulated, not executed" >&2
}

shadow_denied() {
  tool=$1
  shift
  shadow_log denied "$tool" "$@"
  echo "shadow-eval: '$tool $*' is not allowed in a shadow run" >&2
  exit 1
}

shadow_rewrite_paths() {
  if [ -n "${SHADOW_PATH_MAP:-}" ] && [ -s "$SHADOW_PATH_MAP" ]; then
    awk -v map="$SHADOW_PATH_MAP" '
      BEGIN { n = 0; FS = "\t"; while ((getline l < map) > 0) { split(l, p, "\t"); if (p[1] != "") { from[++n] = p[1]; to[n] = p[2] } } }
      { line = $0
        for (i = 1; i <= n; i++) {
          out = ""
          while ((k = index(line, from[i])) > 0) { out = out substr(line, 1, k - 1) to[i]; line = substr(line, k + length(from[i])) }
          line = out line
        }
        print line }'
  else
    cat
  fi
}
