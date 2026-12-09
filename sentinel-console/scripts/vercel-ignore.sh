#!/usr/bin/env bash
# Vercel builds on exit 1 and skips on exit 0.
case "${VERCEL_GIT_COMMIT_REF:-}" in
  sentinel-nexus-secure-v1|sentinel-v11-realtime-learning)
    exit 1
    ;;
  dev/sentinel-gateway-completion-20261206|dev/sentinel-pr12-review-20261209)
    if [[ -n "${LSE_RESEARCH_DATABASE_URL:-}" && "${DATABASE_URL:-}" == "$LSE_RESEARCH_DATABASE_URL" ]]; then
      case "$DATABASE_URL" in
        postgresql://sentinel_lse_research:*@ep-twilight-tree-bazc7ne7[-a-z]*.c-8.eu-central-1.aws.neon.tech/neondb\?*)
          exit 1
          ;;
      esac
    fi
    ;;
esac
exit 0
