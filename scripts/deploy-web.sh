#!/usr/bin/env bash
# Build the frontend and upload it to Amplify Hosting (manual deploy, no Git link).
# Usage: AMPLIFY_APP_ID=<id> scripts/deploy-web.sh   (uses AWS profile sarcastic-soul, ap-south-1)
set -euo pipefail
APP="${AMPLIFY_APP_ID:?set AMPLIFY_APP_ID}"
BRANCH="${BRANCH:-main}"
AWS=(aws --profile "${AWS_PROFILE_NAME:-sarcastic-soul}" --region "${AWS_REGION:-ap-south-1}")
cd "$(dirname "$0")/.."
npm run build
rm -f /tmp/fog-mode-dist.zip
(cd dist && zip -qr /tmp/fog-mode-dist.zip .)
read -r JOB URL < <("${AWS[@]}" amplify create-deployment --app-id "$APP" --branch-name "$BRANCH" --query '[jobId,zipUploadUrl]' --output text)
curl -sf -X PUT -H "Content-Type: application/zip" --upload-file /tmp/fog-mode-dist.zip "$URL"
"${AWS[@]}" amplify start-deployment --app-id "$APP" --branch-name "$BRANCH" --job-id "$JOB" --query 'jobSummary.status' --output text
for _ in $(seq 1 60); do
  S=$("${AWS[@]}" amplify get-job --app-id "$APP" --branch-name "$BRANCH" --job-id "$JOB" --query 'job.summary.status' --output text)
  [[ "$S" == "SUCCEED" || "$S" == "FAILED" || "$S" == "CANCELLED" ]] && break
  sleep 3
done
echo "Job $JOB: $S  https://$BRANCH.$APP.amplifyapp.com"
[[ "$S" == "SUCCEED" ]]
