# Meta integration deployment and operations

The Meta connection authorizes Pages and forms. Signed lead notifications are queued in MariaDB before delivery is acknowledged. The API can drain intake and conversion jobs without Redis. See [Meta setup](meta.md) for the authentication, mapping and delivery configuration.

## Configuration and Hostinger

- Configure `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_VERSION`, `META_WEBHOOK_VERIFY_TOKEN`, `META_OAUTH_REDIRECT_URI`, `META_FRONTEND_REDIRECT_URL` and `TOKEN_ENCRYPTION_KEY` on the API. Keep secrets in the deployment environment.
- Point the Hostinger frontend's `API_ORIGIN` at the API origin. Register the public API URL for `/api/v1/webhooks/facebook`, and register the exact browser-facing OAuth callback URL. If the webhook passes through a proxy, verify that the original request bytes and signature are forwarded. Verify the real proxy hop chain before configuring `TRUST_PROXY`.
- Deploy the database schema with the existing startup procedure. Verify API and proxied health checks. The Meta field indicates whether configuration was parsed. Perform a separate authenticated staging smoke test for actual provider connectivity.
- Register `/api/v1/meta/deauthorize` and `/api/v1/meta/data-deletion` on the API. The verified deletion callback removes the app user's connection and provider credentials and returns a confirmation URL. Lead submitters' contact records follow the workspace operator's deletion process. Review the public `/privacy` and `/data-deletion` pages with the operator before publishing them.
- Start Meta fallback polling with `META_AUTO_SYNC=true` only after test forms and the intended Page subscriptions have been verified. Treat the live staging smoke test and Meta review as go-live gates.

## Key rotation

1. Back up MariaDB and retain the old key in secret storage. Configure a new `TOKEN_ENCRYPTION_KEY_VERSION` and `TOKEN_ENCRYPTION_KEY`. Add the previous version to the JSON map in `TOKEN_ENCRYPTION_PREVIOUS_KEYS`. Restart all API and worker processes with the same keyring.
2. Build the API. Run `npm run rotate:meta-credentials -w backend -- --dry-run` and review the counts. Run with `--apply` against the intended database. The command updates only records whose stored ciphertext still matches the snapshot.
3. Rerun the dry run. Investigate failures or remaining eligible records before retiring previous keys. Legacy values from the older credential format use the separate migration in [Meta setup](meta.md).

## Runbook

- **Token expired.** Reconnect for a Facebook user or Page issue. For a parked conversion, verify the CRM dataset in Events Manager and replace the dataset token. Retry failed and parked events while their timestamps are still eligible.
- **Webhook missing leads.** Check the connection, Page subscription, form mapping and last received timestamp. Review failed intake and the polling watermark. Use historical sync for an older gap.
- **CAPI failures.** Review conversion health and the redacted error class. Inspect the provider trace ID where available. Alert on structured log events with `alert=meta_intake_retries_exhausted` or `alert=meta_conversion_retries_exhausted`. Wire those events to the operator’s log alerting service.
- **Graph version upgrade.** Test OAuth, all Graph reads, Page subscription and dataset delivery on staging with the candidate version. Set `META_GRAPH_VERSION` on all processes together after the smoke test. Restore the previous version if staging regressions require it and that version is still supported.

## Staging smoke test

1. Use a test Page and form, connect as an authorized account, enable the Page and map the form to a staging campaign. Submit a synthetic lead with Meta's Lead Ads Testing Tool. Verify the signed Hostinger delivery and duplicate handling.
2. Set up a staging CRM dataset and Events Manager credential for Conversion Leads. Configure `META_TEST_EVENT_CODE` on the non-production API. Verify the initial Lead event and an eligible stage change in Test Events.
3. Check admin, client owner and teammate boundaries. Confirm the previous Google Sheets workflow and report values on the same synthetic data. Pick the campaign's optimization stage in Ads Manager based on its event volume.
4. Record redacted failure details. Complete Business Verification and App Review with an authorized screencast once the staging smoke test passes.
