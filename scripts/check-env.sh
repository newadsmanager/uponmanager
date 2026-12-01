#!/usr/bin/env bash
# scripts/check-env.sh — verifies this Mac can develop AI Ads Manager.
# Usage: bash scripts/check-env.sh
set -u
ok()   { printf "  \033[32m✓\033[0m %s\n" "$1"; }
warn() { printf "  \033[33m!\033[0m %s\n" "$1"; }
bad()  { printf "  \033[31m✗\033[0m %s\n" "$1"; FAIL=1; }
FAIL=0

echo "Checking development environment…"

if [ "$(uname)" = "Darwin" ]; then
  V=$(sw_vers -productVersion); ok "macOS $V"
  case "$V" in 11.*) ok "Big Sur detected: use Node 22 LTS and VS Code 1.106 (see docs/SETUP-BIG-SUR.md)";; esac
else
  warn "Not macOS ($(uname)); instructions target macOS Big Sur but the project is portable."
fi

ARCH=$(uname -m)
if [ "$ARCH" = "x86_64" ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = "1" ]; then
  warn "Terminal is running under Rosetta on Apple Silicon; native arm64 is recommended."
fi
ok "CPU architecture: $ARCH"

if command -v node >/dev/null 2>&1; then
  NV=$(node -v); MAJOR=${NV#v}; MAJOR=${MAJOR%%.*}
  if [ "$MAJOR" = "22" ]; then ok "Node.js $NV (LTS line supported on Big Sur)"
  elif [ "$MAJOR" -ge 24 ] 2>/dev/null; then bad "Node.js $NV: official Node 24+ binaries require macOS 13.5+. Install Node 22."
  else bad "Node.js $NV is too old. Install Node 22 LTS."; fi
else
  bad "Node.js not found. Install Node 22 LTS (docs/SETUP-BIG-SUR.md, step 3)."
fi

command -v npm >/dev/null 2>&1 && ok "npm $(npm -v)" || bad "npm not found"
command -v git >/dev/null 2>&1 && ok "$(git --version)" || bad "git not found. Run: xcode-select --install"
command -v openssl >/dev/null 2>&1 && ok "openssl available (for TOKEN_ENCRYPTION_KEY)" || warn "openssl not found"
if command -v code >/dev/null 2>&1; then ok "VS Code CLI: $(code --version 2>/dev/null | head -1)"
else warn "'code' command not on PATH (VS Code → Cmd+Shift+P → 'Shell Command: Install code command in PATH')"; fi

if grep -q "YOUR-PROJECT-REF" public/assets/js/config.js 2>/dev/null; then
  warn "public/assets/js/config.js still has placeholder Supabase values."
else
  ok "config.js has Supabase values"
fi

echo
[ $FAIL -eq 0 ] && echo "Environment looks good. Run: npm run dev" || echo "Fix the items marked ✗ and run this again."
exit $FAIL
