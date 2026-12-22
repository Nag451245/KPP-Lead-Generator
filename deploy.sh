#!/usr/bin/env bash
# Puts the backend on Google Cloud Run in Mumbai, because KPPP opens only from India. Run it in Google Cloud Shell:
#   bash deploy.sh        a test copy with throwaway data, to see whether KPPP opens (or an update of the live one)
#   bash deploy.sh live   the real one, using the Firestore data
set -euo pipefail
cd "$(dirname "$0")"
PROJECT=kppleadgenerator REGION=asia-south1 SERVICE=kpp-leads
IDENTITY="$SERVICE@$PROJECT.iam.gserviceaccount.com"

gcloud config set project "$PROJECT" --quiet
echo "Checking billing"
gcloud services enable cloudbilling.googleapis.com --quiet
if [ "$(gcloud billing projects describe "$PROJECT" --format='value(billingEnabled)' --quiet)" != True ]; then
  echo "Link a billing account first: https://console.cloud.google.com/billing/linkedaccount?project=$PROJECT"; exit 1
fi

# Before anything else asks for these: gcloud would stop to offer switching them on.
echo "Switching on the Google services this needs (1 to 2 minutes the first time)"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com firestore.googleapis.com iam.googleapis.com cloudresourcemanager.googleapis.com --quiet

# Lets only the person with the link below choose the password. It stops working once one is chosen.
code=$(openssl rand -hex 16)
env=("SETUP_CODE=$code")
if [ "${1:-}" = live ]; then
  read -rp "Is the Render service suspended? Two running copies would damage the data. Type yes: " answer
  [ "$answer" = yes ] || { echo "Suspend it in Render first (Settings, at the bottom)."; exit 1; }
  env+=("FIRESTORE_PROJECT=$PROJECT")
fi

echo "Setting up access"
gcloud iam service-accounts describe "$IDENTITY" >/dev/null 2>&1 || { gcloud iam service-accounts create "$SERVICE" --quiet; sleep 15; }
number=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
grant() { gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$1" --role="$2" --condition=None --quiet >/dev/null; }
grant "$IDENTITY" roles/datastore.user
grant "$number-compute@developer.gserviceaccount.com" roles/run.builder

# One copy at most, because the data must not be changed by two. It stops, and stops costing, when nobody uses it.
echo "Building and starting the app (several minutes)"
gcloud run deploy "$SERVICE" --source web-app --region "$REGION" --service-account "$IDENTITY" --allow-unauthenticated \
  --memory 2Gi --cpu 1 --no-cpu-throttling --execution-environment gen2 --min-instances 0 --max-instances 1 --timeout 300 --quiet \
  --remove-env-vars APP_PASSWORD --update-env-vars "$(IFS=,; echo "${env[*]}")"

url=$(gcloud run services describe "$SERVICE" --region "$REGION" --format='value(status.url)')
echo; echo "Open this link. The first time, choose your password there:"; echo "$url/#setup=$code"
