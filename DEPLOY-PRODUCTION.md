# BankExpenses production deployment

Use this runbook when the operator approves a public launch. Start with a fresh checkout of the private repository and an empty Cloudflare D1 database. Keep the current personal Worker, Gmail test client and bank history in their existing environment. Releases come from the source repository and its schema migrations.

## Before provisioning

| Operator provides or approves | Deployment work |
| --- | --- |
| An owned domain, the chosen HTTPS hostname and Cloudflare access to its DNS zone. The current `workers.dev` address is a shared hosting domain. | Provision a separate Worker and EU D1 database, then attach the custom hostname. |
| The public service name, support and privacy contact addresses, and approval of the published privacy policy, retention period and launch terms. Use service addresses. | Publish accurate public information on the same origin and link it from the sign-in and consent screens. |
| Confirmation from Enable Banking that the public service fits its terms and an approved plan for any provider or verification charges. | Keep individual account-information applications and verify the onboarding flow against the provider’s current requirements. |
| A decision about offering Gmail receipt import and optional receipt forwarding. If offering Gmail, access to a service-managed Google Cloud project and the ability to verify the domain and respond to Google. | Prepare verification materials and wire in the new OAuth client after approval. Keep the bank and wallet flow usable independently. |
| A service-controlled owner passkey, secure key recovery storage and two disposable sign-ins for validation. | Enroll the operator and test independent account setup, signed-in API access and data isolation. |

Enable Banking describes its free account as personal use and evaluation. Each BankExpenses user will set up their own Enable Banking application. Confirm the hosted public use with Enable Banking before launch. Plan Cloudflare capacity for signups, syncing and storage against the current limits. [Enable Banking terms](https://enablebanking.com/terms/) · [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)

## Provision an empty deployment

1. Use a fresh checkout with Node.js 24 LTS or later. Run `npm ci` and `npm test`. Log into Cloudflare with `npx wrangler login` and confirm the account with `npx wrangler whoami`.
2. Copy `wrangler.production.example.jsonc` to `wrangler.production.local.jsonc`. The local copy is ignored by Git. Set the custom hostname in `routes` and the matching `APP_ORIGIN` as an HTTPS origin without a trailing slash. Check that the Worker name, D1 name and rate-limit namespace are unique to this deployment. Create an empty database in the target account and set its returned ID in the local config. Confirm that the D1 ID differs from the personal deployment’s `wrangler.jsonc`. The EU jurisdiction controls database storage location. [Cloudflare custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) · [D1 database location](https://developers.cloudflare.com/d1/configuration/data-location/)

   ```powershell
   npx wrangler d1 create bank-expenses-production --jurisdiction eu --config wrangler.production.local.jsonc
   npx wrangler deploy --dry-run --outdir .build/production-dry-run --config wrangler.production.local.jsonc
   ```

3. Keep `workers_dev` and preview URLs disabled. Leave the schedule empty and `ENABLE_NIGHTLY_SYNC` unset for manual **Sync now**. Apply the repository’s migrations to the new database and deploy. Cloudflare’s first deployment can be locked while owner sign-in is being set up. [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/)

   ```powershell
   npx wrangler d1 migrations apply bank-expenses-production --remote --config wrangler.production.local.jsonc
   npx wrangler deploy --keep-vars --config wrangler.production.local.jsonc
   ```

4. Generate separate cryptographically random 32-byte values encoded as standard Base64 for `DATA_KEY` and `AUTH_KEY`. Save recoverable copies in a service-managed secret vault and enter the values into Wrangler’s prompts or the target Worker’s secret settings. Losing `DATA_KEY` makes the archive unreadable. Keep keys out of Git, CI output, tickets and shell history. [Cloudflare Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

   ```powershell
   npx wrangler secret put DATA_KEY --config wrangler.production.local.jsonc
   npx wrangler secret put AUTH_KEY --config wrangler.production.local.jsonc
   python tools/setup_keys.py owner --config wrangler.production.local.jsonc
   ```

5. In this checkout, open `Open BankExpenses.cmd`, enter the new production URL and follow its prompt to copy the one-time setup code. Enroll the service operator’s passkey, then check sign-out and sign-in. Clear the setup secret and remove this checkout’s protected setup file after enrollment. Public passkey registration becomes available after the owner has enrolled. Reserve the owner sign-in for administration and use standard passkey registrations for household or demo bank data.
6. Leave `ENABLE_BANKING_APP_ID`, `ENABLE_BANKING_PRIVATE_KEY` and `GMAIL_OAUTH_TEST_CLIENT_ID` unset in production. Leave both receipt integrations off until approved and tested. Users create their own passkeys and follow **Connect bank or wallet** to create a certificate, register their own read-only Enable Banking app, set its displayed callback and approve their accounts. Each person grants access from their own bank, wallet and, when enabled, Google account.

Copy only the tracked source and schema migrations. Exclude database exports, archives, passkey records, bank sessions and signing keys, OAuth settings from the personal project, receipt forwarding addresses, mail data and local launcher files. Start with fresh secrets and separate service accounts or projects where applicable.

## Owner sign-in with Google

For a personal deployment, create a **Web application** OAuth client in [Google Auth Platform Personal mode](https://console.cloud.google.com/auth/overview/personal) with the Google Account the owner will use. Use a separate client for Gmail receipt import. Set the authorized redirect URI to `APP_ORIGIN` followed by `/auth/google/callback`. For the current personal Worker, enter `https://bank-expenses.ge-najim.workers.dev/auth/google/callback`. The login scopes are `openid email`. [Google client setup](https://support.google.com/cloud/answer/15549257?hl=en)

Apply migration `0005_owner_google.sql` with the other D1 migrations, deploy, and add `GOOGLE_SIGNIN_CLIENT_ID` and `GOOGLE_SIGNIN_CLIENT_SECRET` to the Worker’s Variables and Secrets. Use a Cloudflare secret for the client secret. [Cloudflare Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

Sign in as the BankExpenses owner with the existing passkey in a regular browser. Select **Link Google sign-in**, choose **Continue to Google**, and authorize the intended Google Account. The link applies to the existing owner account. Leave the passkey available as a backup. Guests use their existing passkeys.

To test Google sign-in, open BankExpenses while signed out and select **Continue with Google**. Choose the linked account on Google’s sign-in page. Google returns you to BankExpenses in the same tab. Check the same workspaces and transaction history.

For an owner-only deployment, set `GOOGLE_SIGNIN_ONLY=true` after verifying that the linked Google account signs in and confirming that there are no passkey-only guest accounts or active invitations. Google-only mode accepts Google owner sessions and disables passkey sign-in, registration, and invitations. Keep the prior Worker version available for rollback.

To disable Google sign-in on a deployment with passkey access enabled, remove `GOOGLE_SIGNIN_CLIENT_SECRET` from the Worker. Existing sessions follow the normal sign-out and expiry rules.

## Gmail verification

Google shows its unverified warning on the private Gmail test client because BankExpenses requests `gmail.readonly`, a restricted scope. This Google prompt authorizes the optional receipt import. Removing the warning from the public Gmail flow requires Google to approve the production project for that scope. Publishing the consent screen alone leaves the verification requirement in place. [Gmail scope classification](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)

1. Set up a separate service-managed Google Cloud production project. Enable the Gmail API, configure an **External** audience and create a **Web application** OAuth client with the exact production HTTPS origin under **Authorized JavaScript origins**. The browser token flow uses the client ID. Keep the generated client secret in Google’s project. [Gmail browser client setup](https://developers.google.com/workspace/gmail/api/quickstart/js)
2. Verify the owned domain in Google Search Console with a project owner or editor account. Set the app name, public homepage, same-domain privacy policy, support email and developer contacts in Google Auth Platform. Add terms if applicable. Confirm all URLs load without a passkey and show the actual service and applicable policies. [Google brand verification](https://developers.google.com/identity/verification/authentication-verification)
3. Request only `https://www.googleapis.com/auth/gmail.readonly`. Explain that the browser searches PayPal confirmation emails from the previous 12 months after consent. It keeps the token and raw messages in browser memory and sends extracted merchant, item, amount, date and references to the Worker. Google treats server-stored Gmail-derived fields as restricted data. Plan for Google’s required security assessment and recurring review for this architecture, and provide a tested way to delete that data on request. [Restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification) · [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy)
4. Submit the application details, minimal-scope justification and an end-to-end video with the consent screen and first PayPal sync. Use a dedicated test Gmail account with test receipts and a separate reviewer path prepared with Google’s instructions. Give Google access to the demo it requests using disposable accounts. Keep personal archives and bank credentials out of the evidence. The operator responds to any ownership, policy and assessment requests. Record Google’s decision before enabling Gmail publicly.
5. After Google approves the production origin and scope, set `GMAIL_OAUTH_CLIENT_ID` as a variable on the production Worker. Test with a regular sign-in and separate Gmail account. If approval is pending, leave this variable unset. Passkey signup, bank and PayPal sync and categories remain available without Gmail.

Optional receipt forwarding uses separate service-owned Resend settings. Use a new receiving domain or subdomain, API key and webhook signing secret. Configure `email.received` to `https://<production-host>/webhooks/resend-receipts` and set `RESEND_RECEIPT_DOMAIN`, `RESEND_API_KEY` and `RESEND_WEBHOOK_SECRET` on the production Worker. Confirm capacity, retention and data location before offering it. Document receipt-only forwarding and confirm that unrelated mail is excluded in validation. [Resend receiving webhooks](https://resend.com/docs/dashboard/webhooks/event-types/email-received) · [Resend GDPR and data retention](https://resend.com/security/gdpr)

## Launch checks and operations

- Run `npm test` and the production dry run from the exact release commit. Verify the custom origin works, the old origin and preview URLs are outside this environment, passkey signup is rate-limited and a signed-out client cannot read account APIs.
- Use two fresh passkey sign-ins in separate browser profiles. Verify that each sees an empty dashboard initially, uses its own Enable Banking application, and cannot read or change the other's account, receipt inbox, sync targets or exports. Try another sign-in’s account URL and scoped API path. Check that a bank approval with multiple accounts can assign them separately.
- Import a small test archive and run **Sync now** from both a bank and PayPal workspace. Check that a matched PayPal purchase appears once in the bank total and a generic unsupported debit stays in review. If Gmail is enabled, verify that a first sync imports older receipts automatically after consent, records the import result and updates both workspaces. If forwarding is enabled, verify one authenticated test receipt, one invalid webhook request and receipt separation between sign-ins.
- Before collecting public financial data, assign a service operator to handle bank and Gmail consent revocation, data exports, deletion and incident response. The app currently documents revocation and exports account transactions to Excel. It has no self-service full-account deletion or passkey recovery. Write, implement as needed and rehearse a user-scoped erasure procedure covering encrypted records, receipts, sign-in state and backup expiry. Define the service’s recovery process and verify it on disposable accounts.
- Record the release commit, target hostname, Worker name, database ID, deployed version and secret locations in the service’s private operations record. Monitor errors and quotas without recording receipt contents or transaction identifiers. Review dependent provider terms, privacy text and catalog attribution before launch.
- Before later migrations, verify an encrypted recovery path in the production environment and the data key in the service vault. Record the previous Worker version. Use Cloudflare’s Worker version rollback for compatible code changes and a separate recovery decision for schema or data changes. Keep the production database separate from every test or personal environment. [Cloudflare Worker rollbacks](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/) · [D1 recovery](https://developers.cloudflare.com/d1/reference/time-travel/)
