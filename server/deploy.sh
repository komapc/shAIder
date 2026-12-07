#!/usr/bin/env bash
# deploy.sh — build and deploy the shAIder API to Cloud Run in Google Cloud
# project lipu-main. Idempotent; run from anywhere.
#
# Gemini runs keyless on Vertex AI as the service account shaider-api, and the
# rate-limit counters live in the project's Firestore (default) database
# (europe-west1), collection "ratelimit", expired by a TTL policy on expiresAt.
set -euo pipefail

PROJECT="${PROJECT:-lipu-main}"
REGION="${REGION:-europe-west1}"
SERVICE=shaider-api
SA="$SERVICE@$PROJECT.iam.gserviceaccount.com"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
g() { gcloud --project "$PROJECT" --quiet "$@"; }

g iam service-accounts describe "$SA" >/dev/null 2>&1 ||
  g iam service-accounts create "$SERVICE" --display-name "shAIder API (Cloud Run)"
for role in roles/aiplatform.user roles/datastore.user; do
  g projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$SA" \
    --role "$role" --condition=None >/dev/null
done
g firestore databases describe --database='(default)' >/dev/null 2>&1 ||
  g firestore databases create --location="$REGION" --type=firestore-native
g firestore fields ttls update expiresAt --collection-group=ratelimit --enable-ttl --async >/dev/null

# Max 2 instances x 20 requests is the hard ceiling behind the rate limiter.
g run deploy "$SERVICE" --source "$ROOT" --region "$REGION" \
  --service-account "$SA" --allow-unauthenticated \
  --max-instances 2 --concurrency 20 --timeout 120 --memory 512Mi --cpu 1 \
  --set-env-vars "^|^GOOGLE_CLOUD_PROJECT=$PROJECT|GOOGLE_CLOUD_LOCATION=global|GEMINI_MODEL=${GEMINI_MODEL:-gemini-3.5-flash}|ALLOWED_ORIGINS=${ALLOWED_ORIGINS:-https://shader.lipu.dev}"
