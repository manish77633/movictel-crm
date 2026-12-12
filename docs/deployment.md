# Deploy movictel-crm

## Data services

Create an empty MySQL database in Hostinger and attach it to the Express API website. Set `DB_HOST=127.0.0.1`, `DB_PORT=3306`, and copy the full database name, username and password into `DB_NAME`, `DB_USER` and `DB_PASSWORD`. Alternatively set a single `DATABASE_URL` with the `mysql://` scheme. When present, the URL takes precedence. The API creates its InnoDB tables on startup. The new database starts empty and does not import the old MongoDB data.

For background automation and WhatsApp jobs, configure a Redis instance with a no-eviction policy and persistence and set `REDIS_URL`. To run the CRM without that worker, set `RUN_WORKER=false`.

## Backend

On Hostinger, use the repository root, Express, Node.js 24, build script `build:api` and entry file `backend/hostinger.cjs`. The frontend stays in its own Node.js website with project root `frontend`. Set the frontend's `API_ORIGIN` to the backend HTTPS URL and the backend's `FRONTEND_ORIGIN` to the frontend HTTPS URL. Configure the admin bootstrap values below before the first start on a fresh database.

On Railway or Render, install the monorepo with `npm ci`, build with `npm run build -w backend`, and start using `npm run start -w backend`. Set `NODE_ENV=production`, enable `TRUST_PROXY=1` when one trusted platform proxy sits in front of Express, and use `/api/v1/health` as the readiness endpoint. The API process runs one BullMQ worker by default. Start with one API replica, since Socket.IO events are published in process. Configure the admin and Google Sheets variables listed below.

## Frontend

Create a Vercel project rooted at `frontend` and set `API_ORIGIN` to the backend’s HTTPS origin. The Next.js config forwards API and Socket.IO polling requests to the backend. Set `FRONTEND_ORIGIN` and `PUBLIC_API_ORIGIN` on the backend to the browser-facing Vercel or custom domain. Confirm proxied cookies and Socket.IO polling in staging.

## Google Sheets lead intake

Create workspaces for the teams or clients you manage and connect campaign sheets inside them. To provision the first admin, set
`CRM_ADMIN_EMAIL` to a new email address, include it in `GOOGLE_SHEETS_ADMIN_EMAILS`,
and set `CRM_ADMIN_PASSWORD` to a strong password of at least 12 characters. Deploy
and log in with those credentials. After the account is created, remove the two
`CRM_ADMIN_*` bootstrap variables and keep the email in the allowlist.

Enable the Google Sheets API in Google Cloud and create a service account. Put
its email in `GOOGLE_SHEETS_CLIENT_EMAIL` and its PEM private key in
`GOOGLE_SHEETS_PRIVATE_KEY` (literal `\n` line breaks also work). Set
`GOOGLE_SHEETS_ADMIN_EMAILS` to a comma-separated list of verified agency
accounts allowed to connect sheets. Set these values on the API and cron process only.

In the client's workspace, open **Admin panel → Campaign sheets**. Share the
private spreadsheet with the displayed service account as **Viewer**. Copy the
URL while the leads tab is selected so the link includes its `gid`. A link
without a `gid` uses the first tab. The first row must have a stable ID header
such as `Lead ID` or Meta's `id`, plus a name, phone, or email header. Keep long
lead IDs as plain text to preserve all digits. Supported Meta headers include
`full_name`, `phone_number`, `email`, and `campaign_name`.

Give each sheet a campaign name in the CRM. Click **Sync now** for one sheet
or **Sync all** for the workspace. Each connection deduplicates its own Lead IDs.
New rows become leads. Later syncs refresh the original sheet fields in lead details
and retain CRM statuses, notes, assignments, and edited contact fields.

Use **Admin panel → Client access** to create or grant access to multiple client
accounts in each workspace. Select individual campaigns for each client or grant
all current and future campaigns. Change the selection with **Edit campaigns**.
The client's dashboard offers **All campaigns**, individual campaign filters, and
**Refresh leads** for the campaigns they can access. Store phone numbers with their
country code for WhatsApp links.

**Remove access** removes a client from the current workspace. **Delete account**
removes the client everywhere and requires admin access to all of their workspaces.
**Remove sheet** disconnects the spreadsheet and archives its CRM leads. Workspace
owners can delete a workspace from **Manage workspaces**, which stops its sheet syncs
and removes member access while retaining the archived CRM records.

The backend checks for sheets due to sync every 10 seconds while it is running.
Each sheet becomes due one minute after its last attempt. Manual refresh fetches
immediately when the sheet is available. If your web service sleeps or stops,
use an independent job every minute for unattended imports. If you configure
that job, set `SHEETS_AUTO_SYNC=false` on the web service to avoid duplicate reads.
The web service and scheduled command share the same database leases.

After building the backend, run `npm run sync:sheets -w backend` from the
repository root to test the scheduled command. On a Hostinger VPS, set the
deployment path, Node binary path, and backend environment for cron. Example:

```cron
* * * * * cd /srv/relay && /usr/bin/flock -n /srv/relay/sheets-sync.lock /usr/bin/node backend/dist/sync-sheets.js
```

The command uses the backend MySQL connection and does not require Redis.
The existing API also runs a persistent BullMQ worker by default for other CRM
features. Use a VPS or another runtime supporting that worker for the full CRM.

### Meta feedback for campaign sheets

Configure `META_GRAPH_VERSION` and the `TOKEN_ENCRYPTION_KEY` keyring on the API.
In **Admin panel → Campaign sheets → Meta feedback**, save the client's Events
Manager CRM dataset ID and Conversions API token. In the same workspace, select
that dataset ID on additional campaigns to reuse its token. Replacing the token
updates all sheet campaigns attached to that dataset. Disconnecting removes the
mapping for the selected campaign. Replacing the workbook or primary tab also
clears the mapping so the new source can be reviewed before sending feedback.

Use the original Meta Lead ID in the Sheet's Lead ID column. Run **Sync now**
after deploying to populate the ID on previously imported rows. In the campaign's
**Meta feedback** dialog, confirm authorization if you have permission to share
eligible leads' CRM outcomes with Meta. The campaign setting covers existing and
future leads and respects opt-outs. Individual **Meta feedback consent** recorded
in **Edit lead** also works. Moving the lead to **Interested** or **Converted** queues
`Lead_Qualified` or `Lead_Converted`, respectively. Saving a mapping, syncing a
Sheet, or recording consent does not send previous status changes. The lead's
timeline shows the result. For a staging smoke test, set `META_TEST_EVENT_CODE`
on a non-production API, then verify the event in Meta Events Manager.

The Sheet sender uses its own mappings, credentials, event type, and delivery
schedule. Its setup uses the dataset token and does not require Facebook Login
or a lead webhook. Connect only campaigns whose Meta leads belong to the
configured client and use a single ingestion path for each form.

## New lead notifications

Under **Admin panel → Client access → Campaigns**, select each sheet connection
and its permitted tabs. Team members inherit the client's access. Existing
connection-wide grants include every tab. Removing or switching a specific tab
clears its previous tab-level grant.

Google Sheets sync creates website notifications for new leads. Client owners
receive them for accessible tabs. Team members receive them for leads assigned
to them. Opening the bell marks the inbox read. Users can mark individual
items unread or delete selected items.

For optional email summaries, set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
`SMTP_PASSWORD`, and `SMTP_FROM` on the backend or scheduled sync process.
Use a verified sender and a TLS-enabled SMTP endpoint with password
authentication. Port 465 uses implicit TLS. Other ports require STARTTLS.
Client owners automatically receive summaries for new leads in their accessible
tabs. They can turn on emails for individual teammates under **Team**. Teammates
receive summaries only for their newly assigned leads. Recipients get one email per sync run, with campaign
counts, up to 20 lead links, and a dashboard link for the full batch. Initial
imports when connecting or replacing tabs do not alert on historical rows.

SMTP must be reachable from the backend host. [Render Free web services](https://render.com/docs/free) block outbound SMTP ports 25, 465 and 587. Temporary SMTP rejections are
retried with backoff. Confirm delivery in staging with a test client before
enabling it for clients. Ambiguous SMTP delivery failures are kept for
inspection without automatic retry.
