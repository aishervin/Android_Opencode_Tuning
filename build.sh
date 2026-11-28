#!/usr/bin/env bash
# build.sh — produce distributable artifacts
#   dist/shen-bank-install.sh   single self-extracting file (easiest to share)
#   dist/shen-bank-skill.tar.gz skill + bundled assets (for the agent)
#   dist/shen-keybank.tar.gz    plain source folder
set -eu
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VER="$(sed -n 's/^.*shen-bank \([0-9.]*\).*$/\1/p' bin/shen-bank | head -1)"
[ -n "$VER" ] || VER="1.0.0"
DIST="dist"
rm -rf "$DIST" build
mkdir -p "$DIST" build/pkg build/skill/assets

# --- plain source
cp -a bin lib catalog install.sh README.fa.md build/pkg/
tar -C build/pkg -czf "$DIST/shen-keybank.tar.gz" .
echo "  $DIST/shen-keybank.tar.gz"

# --- skill (SKILL.md + assets/)
cp -a skill/SKILL.md build/skill/
cp -a bin lib catalog install.sh README.fa.md build/skill/assets/
tar -C build/skill -czf "$DIST/shen-bank-skill.tar.gz" .
echo "  $DIST/shen-bank-skill.tar.gz"

# --- self-extracting single file
B64="$(tar -C build/pkg -czf - . | base64 | tr -d '\n')"
{
cat <<'HDR'
#!/usr/bin/env bash
# Shen Key-Bank — self-extracting installer.
#   bash shen-bank-install.sh            install
#   bash shen-bank-install.sh --no-cron  install without cron
set -eu
command -v node >/dev/null 2>&1 || { echo "Node.js 18+ is required (pkg install nodejs)"; exit 1; }
TMP="$(mktemp -d "${TMPDIR:-/tmp}/shen-bank.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
BASE64_PAYLOAD='
HDR
echo "$B64"
cat <<'FTR'
'
printf '%s' "$BASE64_PAYLOAD" | base64 -d | tar -C "$TMP" -xzf -
bash "$TMP/install.sh" "$@"
FTR
} > "$DIST/shen-bank-install.sh"
chmod +x "$DIST/shen-bank-install.sh"
echo "  $DIST/shen-bank-install.sh  ($(wc -c < "$DIST/shen-bank-install.sh") bytes, v$VER)"
rm -rf build
