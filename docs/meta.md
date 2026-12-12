# Meta integration setup

Use a Meta Developer app and test assets you are authorized to administer. Set `META_GRAPH_VERSION` to the Graph API version supported by your app, and configure the app ID, app secret, and random webhook verification token server-side.

## Facebook and Instagram lead ads

1. Register the browser-facing `/api/v1/meta/oauth/callback` as the exact `META_OAUTH_REDIRECT_URI`. Configure `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_VERSION`, `META_FRONTEND_REDIRECT_URL`, `META_WEBHOOK_VERIFY_TOKEN`, and `TOKEN_ENCRYPTION_KEY` on the server. When using Facebook Login for Business, set `META_FACEBOOK_CONFIG_ID` and grant the same permissions in the Login for Business configuration.
2. Request `ads_read`, `leads_retrieval`, `pages_show_list`, `pages_read_engagement`, and `pages_manage_metadata`. Confirm App Review, business verification, and Leads Access Manager grants for your app and Pages.
3. Enter `https://<backend-host>/api/v1/webhooks/facebook` as the Meta dashboard Callback URL. Use the hostname in the frontend's `API_ORIGIN` as `<backend-host>`, and use `META_WEBHOOK_VERIFY_TOKEN` as the Verify token. Subscribe the app to the Page object's `leadgen` field. The frontend HTTPS origin can forward the same path through the existing Next.js rewrite. The API verifies the signature over the original request bytes.
4. Sign in from **Meta Lead Ads** and select the Pages you want to receive leads from. The CRM subscribes each selected Page, lists its forms, and routes new forms to a default campaign named after the Page. For an existing subscribed Page, click **Enable automatic import** in **Setup**. Existing form mappings keep their campaign. Instagram Instant Form leads arrive through the connected Page. Use **Sync Meta leads** for historical imports.
5. Set `META_AUTO_SYNC=true` to enable fallback polling every two minutes when webhooks are unhealthy and ten minutes when healthy and the daily user-token check. Workspace owners receive a reconnect notification when the token first becomes invalid or has fewer than 10 days remaining.
6. To permit automatic WhatsApp outreach for a real-time lead from one form, configure `META_OPT_IN_FORM_ID`, `META_OPT_IN_FIELD`, and `META_OPT_IN_ACCEPTED_VALUE` for a question whose wording explicitly records opt-in. Leave them blank if there is no explicit opt-in question. Historical imports enter with unknown consent.

[Meta Lead Ads guide](https://developers.facebook.com/docs/marketing-api/guides/lead-ads/) · [Meta Webhooks for Leads](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-leadgen/)

### Intake, recovery, and proxy trust

The API acknowledges valid deliveries after writing the IDs to MariaDB. When Redis is ready, it submits a priority job immediately. Without Redis or with `RUN_WORKER=false`, it starts an immediate in-process attempt. Durable MariaDB scans recover pending events after restarts and queue failures. Pages with automatic import refresh their forms every five minutes and on delivery for a new form. The CRM verifies the form against the Page's Meta form list before routing it. Forms missing from a complete listing are marked unavailable, and their leads stay in the CRM. Disabled and manually unmapped forms retain their intake diagnostics. Leads that Meta has not made available retry after 2, 5, 15 and 60 seconds, then use bounded slower backoff. The in-app alert is immediate after lead save. Email digests remain batched. With `META_AUTO_SYNC`, the lead poller checks mapped, enabled forms using a DB lease and a 15-minute overlap. The first poll looks back 15 minutes. `META_POLL_INTERVAL_SECONDS` overrides both health-dependent defaults. CRM admins can view runtime worker, Redis and polling settings at `GET /api/v1/health/meta` using their workspace header. Use connection sync for older leads.

For a direct Express endpoint keep `TRUST_PROXY=0`. For a proxied endpoint, prefer a comma-separated list of trusted proxy CIDRs in `TRUST_PROXY`. A numeric value trusts exactly that many hops and requires a fixed path and an edge that strips or overwrites incoming forwarded headers. Hostinger ingress and Next.js can introduce different hops depending on the entry point. Verify the actual chain and restrict direct API access before enabling numeric trust for multiple hops. The local proxy test proves byte preservation and independent client IP buckets for the tested topology. The deployed ingress chain still needs verification.

The health panel reports webhook and poller create-to-save p50/p95 separately, sampling up to 500 recent leads per source and excluding manual backfills. Use 2-10 seconds as a staging target for webhook delivery and first browser render. Meta dispatch, network, queue and browser delays affect the result. Mock webhook-to-database timings are local regression checks.

### API and legacy credentials

Use the authenticated session and `x-workspace-id` for management calls. A CRM admin can pass `clientId` as the workspace client owner's membership ID. Eligible client owners use their own membership.

- `GET /api/v1/meta/oauth/start` returns the authorization URL. The callback redirects with `status=select_pages` and an opaque `selectionId`. The 15-minute selection is tied to the requesting workspace and user. The callback allows 20 requests per minute per IP. For `missing_scopes`, read `GET /api/v1/meta/oauth/result` to retrieve the exact permission names.
- Use `GET /api/v1/meta/oauth/selections/:selectionId` to list discovered Pages. Send `POST` with `pageIds` to verify leads access and connect just those Pages. Use `DELETE` to cancel. A CRM admin can explicitly move a linked Page by sending `moves`, keyed by selected Page ID with the current holder's workspace ID. A move disables the previous form mappings and starts a new lead intake boundary. Imported leads stay in their original workspace.
- CRM admins can read `GET /api/v1/meta/overview` from a workspace they administer. Admin Panel shows the latest 100 audit entries with the action, actor, timestamp, workspace, and Page ID when applicable.
- `GET /api/v1/meta/connections` lists visible connections. Append `/:connectionId/pages`, `/:connectionId/forms`, or `/:connectionId/ad-accounts` to list assets.
- Send `PATCH` to `/:connectionId/pages/:pageId` with `enabled`, or to `/:connectionId/forms/:formId` with `enabled`, `campaignConnectionId`, or both. Use the CRM record IDs returned by the list endpoints. Set `campaignConnectionId` to null to clear a mapping.
- Send `DELETE /:connectionId/pages/:pageId` to unsubscribe and remove a Page. Imported leads remain in the workspace.
- Use `GET /:connectionId/failures` for failed lead IDs, form IDs, error classes and attempt counts. Send `POST /:connectionId/failures/:eventId/retry` to requeue after fixing the cause. Expired Page credentials mark the connection for reconnect immediately.
- Send `POST` to `/:connectionId/sync` to queue a historical import. CRM admins can queue an explicit past date range of up to 30 days via `POST /:connectionId/backfill` with ISO timestamps `from` and `to`. Send `DELETE` to `/:connectionId` to remove the connection and its credentials. A `cleanupPending` result indicates that at least one provider cleanup call could not be confirmed. Imported leads remain in the CRM.

The development integration screen's legacy Facebook URLs use the shared OAuth and management code for workspace-level connections. The legacy OAuth callback URI still requires registration at `PUBLIC_API_ORIGIN/api/v1/meta/facebook/callback` when using that screen. OAuth attempts started before the upgrade must be restarted. Existing legacy Page credentials remain usable in development. Reconnect to provision a complete production connection and enable signed production delivery.

After building and pointing the CLI at the intended database, preview legacy Facebook credential conversion with `npm run migrate:meta-credentials -w backend -- --dry-run`. Review the counts and explicitly pass `--apply` to update eligible rows in place. The command requires the original `CREDENTIAL_KEY` and the new Meta encryption configuration. It reports counts and can safely be rerun.

## Conversions API for CRM

In Meta Events Manager, create a CRM dataset or convert an existing dataset to CRM, then generate its Conversions API access token. Use the Meta Instant Forms Conversion Leads integration. Workspace managers register the dataset under the selected connection. Campaign-specific bindings take precedence over the connection default. The dataset token is encrypted at rest and excluded from responses. [Meta dataset setup](https://developers.facebook.com/documentation/ads-commerce/conversions-api/conversion-leads-integration/crm-integration/2-getting-started-with-integration)

In **Meta Lead Ads → Conversions**, a workspace owner or admin enables feedback once and acknowledges responsibility for data sharing and form disclosures. The CRM audits that action. Feedback uses the Meta Lead ID by default. Hashed contact matching is optional. The workspace setting applies to future eligible events. Use a new stage change on a test lead after enabling it.

- Read `GET /api/v1/meta/stage-mappings`. Update `PATCH /api/v1/meta/stage-mappings/:stage` with `eventName` and `enabled`. Defaults are `Lead` (New), `Lead_Contacted`, `Lead_Qualified`, `Lead_Converted`, and `Lead_Lost`. Follow-up is disabled by default.
- Use `GET /api/v1/meta/connections/:connectionId/datasets` and `PUT /api/v1/meta/connections/:connectionId/datasets/:datasetId`. Send `campaignIds`, `connectionDefault`, and `accessToken` for setup or rotation.
- Use `POST /api/v1/leads/bulk-status` with `ids` and `status` for manager bulk updates. Delivery status appears in the lead detail timeline. Managers can read `GET /api/v1/meta/conversion-events/counts` and requeue a failed or token-expired event with `POST /api/v1/meta/conversion-events/:eventId/retry`.
- `META_TEST_EVENT_CODE` applies outside production only. Use a staging CRM dataset to validate sends.

The first eligible Meta import queues an initial `Lead` event as Meta recommends. Each real stage change is captured with its original time in the same transaction as the lead write. A repeated request for the current stage creates no event. Moving from A to B and back to A records each real move. Retries reuse the original event ID.

Delivery checks that workspace feedback is still enabled and the lead has not opted out. A missing WhatsApp opt-in answer does not block Meta feedback. Events at or before lead generation in Unix seconds or more than seven days after the recorded stage change are skipped. Expired dataset tokens park pending events until the affected token is rotated. [Meta payload specification](https://developers.facebook.com/documentation/ads-commerce/conversions-api/conversion-leads-integration/payload-specification) · [CRM integration guide](https://developers.facebook.com/documentation/ads-commerce/conversions-api/conversion-leads-integration)

## WhatsApp Cloud API

1. For development, use the Meta test number and allowlisted test recipients. Set `META_TEST_TOKEN`, `META_TEST_WABA_ID`, and `META_TEST_PHONE_ID`. The test-number button is disabled in production.
2. Configure [WhatsApp Embedded Signup](https://developers.facebook.com/docs/whatsapp/embedded-signup/) for your business and app and set `META_WHATSAPP_CONFIG_ID`. Confirm the current signup event payload and registration flow for your Meta configuration during staging. Check advanced access for `whatsapp_business_management` and `whatsapp_business_messaging`, and the applicable Tech Provider, billing, App Review and Business Verification requirements. Enter a registration PIN during the flow if your number requires registration.
3. Configure `/api/v1/webhooks/whatsapp` for the `whatsapp_business_account` object's `messages` field. Connecting a number subscribes the app to its WABA.
4. Sync approved templates in **Templates**. Create an eligible synthetic lead, open its WhatsApp conversation, and use an approved template with the authorized test recipient. Confirm sent, delivered and read receipts and a reply in the shared inbox. Test a duplicate webhook, an opt-out, and a disabled automation.
5. Free-text messages require an active 24-hour customer service window. Templates require recorded consent. Inbound STOP, UNSUBSCRIBE, and OPT OUT set the lead to opted out. Ambiguous outbound provider responses are shown as unknown pending a receipt, to avoid duplicate sends.
6. Optionally set `MEDIA_ORIGIN` to the dedicated HTTPS origin serving approved files. An agent can send links from this origin within the service window. Incoming images and documents can be downloaded from an authorized conversation.

[Meta Cloud API overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform) · [Meta’s Cloud API reference collection](https://www.postman.com/meta/whatsapp-business-platform/documentation/wlk6lh4/whatsapp-cloud-api)

## Staging status

The provider code uses official endpoints. Live account authorization, real lead retrieval, approved template delivery, and Embedded Signup must be checked with your app and authorized Meta test assets before launch.
