#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

PROJECT_REF=${SUPABASE_PROJECT_REF:-zvkibrayxseuewvaqkav}
ENV_FILE=${SUPABASE_ENV_FILE:-.env.supabase.deploy}

if [[ -z "${SUPABASE_ACCESS_TOKEN:-}" ]]; then
  echo "SUPABASE_ACCESS_TOKEN is required."
  echo "Create it at https://supabase.com/dashboard/account/tokens"
  exit 1
fi

cat > "$ENV_FILE" <<EOF
APP_URL=https://uponmanager.com
ALLOWED_ORIGINS=https://uponmanager.com,http://127.0.0.1:5500,http://localhost:5500,http://localhost:5173
META_SIMULATION=true
META_API_VERSION=v26.0
META_REDIRECT_URI=https://${PROJECT_REF}.supabase.co/functions/v1/meta-oauth
EOF

npx --yes supabase@latest secrets set --project-ref "$PROJECT_REF" --env-file "$ENV_FILE"
npx --yes supabase@latest functions deploy --project-ref "$PROJECT_REF"

rm -f "$ENV_FILE"
echo "Supabase Edge Functions deployed for project $PROJECT_REF"
