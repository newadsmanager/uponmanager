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
META_SIMULATION=false
META_APP_ID=${META_APP_ID:-}
META_APP_SECRET=${META_APP_SECRET:-}
META_API_VERSION=v26.0
META_REDIRECT_URI=https://${PROJECT_REF}.supabase.co/functions/v1/meta-oauth
META_SCOPES=ads_management,ads_read,business_management,pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish
OPENAI_MODEL=${OPENAI_MODEL:-gpt-5.5}
TOKEN_ENCRYPTION_KEY=${TOKEN_ENCRYPTION_KEY:-}
EOF

if [[ -n "${OPENAI_API_KEY:-}" ]]; then
  echo "AI_SIMULATION=false" >> "$ENV_FILE"
  echo "OPENAI_API_KEY=$OPENAI_API_KEY" >> "$ENV_FILE"
else
  echo "AI_SIMULATION=true" >> "$ENV_FILE"
fi

for required in META_APP_ID META_APP_SECRET TOKEN_ENCRYPTION_KEY; do
  if [[ -z "${!required:-}" ]]; then
    echo "$required is required in your shell environment." >&2
    rm -f "$ENV_FILE"
    exit 1
  fi
done

npx --yes supabase@latest secrets set --project-ref "$PROJECT_REF" --env-file "$ENV_FILE"
npx --yes supabase@latest db push --project-ref "$PROJECT_REF"
npx --yes supabase@latest functions deploy --project-ref "$PROJECT_REF"

rm -f "$ENV_FILE"
echo "Supabase Edge Functions deployed for project $PROJECT_REF"
