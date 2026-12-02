# BankExpenses

BankExpenses is a private web app for one personal EUR account at ING Spain. The Cloudflare Worker reads posted transactions through Enable Banking, and the dashboard summarizes them by month and category. Select **Download Excel** to generate a workbook with **Monthly Summary** and **Transactions** from one completed sync.

## Deploy on Cloudflare Free

1. Put the source in a **private GitHub repository**. Use Node.js 24 LTS or later locally. Install the pinned Wrangler tool and sign in to your Cloudflare account.

   ```sh
   npm ci
   npm test
   npx wrangler login
   npx wrangler d1 create bank-expenses --jurisdiction eu
   ```

2. Set `database_id` in `wrangler.jsonc` to the returned ID. Apply the migrations and deploy. Cloudflare’s first deployment gives you a `workers.dev` URL.

   ```sh
   npx wrangler d1 migrations apply bank-expenses --remote
   npx wrangler deploy --keep-vars
   ```

3. Add `APP_ORIGIN` in the Worker’s **Settings → Variables and Secrets**. Set it to the exact public HTTPS origin of your Worker without a trailing slash. The Worker handles owner sign-in using a WebAuthn passkey, with no separate Cloudflare Zero Trust subscription.

4. Run these once from your Windows account. The tools send the keys directly to Wrangler. The one-time setup code is protected by Windows on this PC and expires after 48 hours.

   ```powershell
   python tools/setup_keys.py data
   python tools/setup_keys.py auth
   python tools/setup_keys.py owner
   ```

   Changing or losing `DATA_KEY` makes the stored archive unreadable. Keep keys out of GitHub.

5. Open the Windows launcher and enter **C** in its prompt to copy your setup code. Paste it into the BankExpenses page and choose **Create my passkey**. Save the passkey with a provider you can recover, such as a synced passkey manager. Sign out and confirm that signing in with your passkey reopens the dashboard. Remove the local `.bankexpenses-setup.dpapi` file after enrollment. If the code expires before enrollment, delete the `OWNER_SETUP` Worker secret and the local protected file, then rerun the owner setup command.

   To automate subsequent deploys, connect the private repository under **Settings → Build** using **Workers Builds**. Allow only this repository and use `npx wrangler deploy --keep-vars` with preview builds disabled. [Workers Builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)

## Open BankExpenses on Windows

Double-click `Open BankExpenses.cmd`. If prompted, paste the deployed Worker URL, starting with `https://`. The launcher opens your default browser and saves the URL in the Git-ignored `.bankexpenses-url` file. Sign in with your passkey.

## Set up BankExpenses for someone else

Share the source privately. Each person deploys a separate Worker and an empty D1 database on their own Cloudflare account. Before running any Wrangler command that targets production, check that `wrangler.jsonc` names their Worker and contains the ID of their new database. They set their own `APP_ORIGIN`, generate their own encryption and setup secrets, and register their own Enable Banking application with their own certificate and callback URL.

On their Windows PC, they run the **Deploy on Cloudflare Free** steps through `python tools/setup_keys.py owner`. From the launcher they copy their one-time setup code, open their own URL, paste the code, and choose **Create my passkey**. They then follow **Connect ING** with their own account. The existing BankExpenses URL supports a single owner and has no guest registration.

## Connect ING

1. Generate a dedicated signing key and certificate. If you have the Codex Python bundle on this Windows PC, it already includes `cryptography`.

   ```powershell
   $bankPython = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
   & $bankPython -B .\tools\setup_keys.py bank
   ```

   You can also run `python tools/setup_keys.py bank` from any Python 3.11+ environment with `cryptography` installed. This sends the private signing key directly to the Worker’s `ENABLE_BANKING_PRIVATE_KEY` secret and writes only the public `enable-banking-public.crt` file locally.

2. Open **Connect ING** in BankExpenses and copy its **Allowed redirect URL**. In [Enable Banking](https://enablebanking.com/cp/applications), create a **Production** application, upload the public certificate, and register the displayed callback as the only redirect URL. If the Control Panel offers a services choice, select **Account Information (AIS)** only. In restricted personal mode, use **Activate by linking accounts**, choose Spain and ING, and select your spending account. The same Worker’s `/privacy.html` provides the app’s privacy and personal-use text if the portal asks for links. Use your own email for its data protection contact. [Enable Banking restricted setup](https://enablebanking.com/docs/api/linked-accounts)

3. Add the application UUID to the Worker as `ENABLE_BANKING_APP_ID`. In BankExpenses, choose **Open ING approval**. Approve only read-only account information access to the same personal account in ING’s official flow. After the secure callback returns you to the dashboard, choose **Sync now**. Compare the first month with ING, then select **Enable nightly updates**.

## Daily use and safety

- The job runs at **01:00 Madrid time** through both Spanish time changes. The first standard sync requests up to 90 days. Later syncs refresh recent activity and keep the imported history. To ask for older data, go to **Connect ING**, check **Request up to 12 months of available history**, and approve in ING. BankExpenses tries the import immediately on return and shows the earliest transaction returned. ING controls which dates it makes available. Repeat **Connect ING** when approval expires. Failed syncs preserve the last completed dataset. [Enable Banking history FAQ](https://enablebanking.com/docs/faq/#why-is-only-90-days-of-transactions-history-available)
- Choose a month or tag, then select a chart label to see its categories and transactions. Use the back arrow to return one level. The bundled merchant catalogue recognizes Catalan and Spanish descriptions and shops and providers in Catalonia. The stacked 12-month chart uses the same category groups as the pie chart. Select a monthly bar to view that month in the pie chart.
- Open **Needs review** above the charts to set a category for a charge. Choose **All charges** to revisit a categorized debit or restore its automatic category. The charts show categorized spending. The workbook includes a separate row for amounts awaiting review.
- The report excludes clear internal transfers. Use **Review transfers** to confirm ambiguous debits or correct automatic exclusions. **Refresh recent history** asks ING for up to 90 days of recent transfer details. Category and transfer decisions update the dashboard and the next Excel download.
- Credits, refunds and excluded transfers remain visible in the Excel transaction detail. Download the workbook again for an updated snapshot. The Worker keeps the underlying data current while your PC is off.
- The Worker rejects bank applications with payment permissions. It encrypts the connection, archived transactions and review decisions in D1. Cloudflare runs the Worker and holds its secrets. Enable Banking handles the read-only bank connection. The Excel download is an ordinary readable file. [Revoke consent through Enable Banking](https://enablebanking.com/data-sharing-consents/)
- The app is designed for one personal account on Workers Free. The nightly Worker fetches and commits the data. The browser does the category calculation and Excel export to keep those tasks outside the Worker’s 10 ms CPU budget. Cloudflare limits and bank availability still apply. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [D1 Free plan](https://developers.cloudflare.com/d1/reference/faq/)
- If you previously enabled a Windows Task Scheduler job for this project, disable it there. The new deployment needs a new consent and starts its own archive in D1.

## Local checks

Run `npm test`. The tests use synthetic bank responses and SQLite to exercise transaction import, locking, encryption, passkey authorization, the Madrid schedule, and the Excel export without bank credentials. Verify your actual passkey, ING approval, and first scheduled run in the deployed app.
