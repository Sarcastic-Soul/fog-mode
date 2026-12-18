#!/usr/bin/env bash
# Writes the Amazon Location map key (created by amplify/backend.ts) to .env.local for Vite.
# The key is meant for browsers: it can only fetch map tiles, only from this site's pages.
# Usage: scripts/map-key.sh   (uses AWS profile sarcastic-soul, ap-south-1)
set -euo pipefail
cd "$(dirname "$0")/.."
REGION="${AWS_REGION:-ap-south-1}"
KEY=$(aws location describe-key --key-name fog-mode-map --profile "${AWS_PROFILE_NAME:-sarcastic-soul}" --region "$REGION" --query Key --output text)
touch .env.local
grep -v '^VITE_MAP_' .env.local > .env.local.tmp || true
{ cat .env.local.tmp; echo "VITE_MAP_KEY=$KEY"; echo "VITE_MAP_REGION=$REGION"; } > .env.local
rm -f .env.local.tmp
echo "Wrote VITE_MAP_KEY to .env.local"
