# BankExpenses

BankExpenses is a private web app for one personal EUR account at ING Spain. The Cloudflare Worker reads posted transactions through Enable Banking, and the dashboard summarizes them by month and category. Select **Download Excel** to generate a workbook with **Monthly Summary** and **Transactions** from one completed sync.

## Deploy on Cloudflare Free

1. Put the source in a **private GitHub repository**. Use Node.js 24 LTS or later locally. Install the pinned Wrangler tool and sign in to your Cloudflare account.

   ```sh
   npm ci
   npm test
   npx wrangler login
   npx wrangler d1 create bank-expenses
   ```

2. Replace the placeholder `database_id` in `wrangler.jsonc` with the returned ID. Apply the migration and deploy. Cloudflare’s first deployment gives you a `workers.dev` URL. The Worker returns `403` until the sign-in and origin settings below match.

   ```sh
   npx wrangler d1 migrations apply bank-expenses --remote
   npx wrangler deploy
   ```

3. In **Workers & Pages → bank-expenses → Access**, protect **All traffic**. In the linked Access application, allow only your own email address. Remove any broad or bypass policy. Copy its **Application Audience (AUD) Tag**. The app checks the Access identity independently on every page and API request. [Cloudflare setup](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)

4. Add these runtime values in the Worker’s **Settings → Variables and Secrets**. Keep the email and private keys out of GitHub.

   | Name | Value |
   | --- | --- |
   | `APP_ORIGIN` | Exact public HTTPS origin of your Worker without a trailing slash |
   | `ACCESS_AUDIENCE` | Access application’s AUD tag |
   | `ACCESS_EMAIL` | Your allowed email address |
   | `DATA_KEY` | Base64-encoded random 32-byte encryption key stored as a Worker secret |

   To create `DATA_KEY` without printing it or writing it to a file, run `python tools/setup_keys.py data` in a Python environment that can run the standard library. The helper refuses to replace an existing key. Maintain a secure backup if you provision the key yourself. Changing or losing this key makes the stored archive unreadable.

5. Before connecting ING, verify that a signed-out browser gets an Access sign-in prompt and that your allowed email opens BankExpenses. To automate subsequent deploys, connect the private repository under **Settings → Build** using **Workers Builds**. Give the GitHub App access to this repository only. Use `npx wrangler deploy` as the deploy command and disable preview builds. Runtime secrets stay in the Worker. [Workers Builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)

## Open BankExpenses on Windows

Double-click `Open BankExpenses.cmd`. On first launch, paste the deployed Worker URL, starting with `https://`. The launcher opens your default browser and saves the URL in the Git-ignored `.bankexpenses-url` file. To point the launcher at a different deployment, replace that file’s URL. Sign in through Cloudflare Access when prompted.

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

- The job runs at **01:00 Madrid time** through both Spanish time changes. The first sync requests up to 90 days. Later syncs refresh recent activity and keep the imported history. Repeat **Connect ING** when approval expires. The nightly job preserves the last completed dataset if a bank download fails.
- **Category rules** take effect in order. Use `Excluded` for transfers you want omitted from the spending totals. Credits and refunds remain visible in the Excel transaction detail. Open or refresh the workbook by downloading it again. The Worker keeps the underlying data current while your PC is off.
- The Worker rejects bank applications with payment permissions. It encrypts the connection, archived transactions and editable rules in D1. Cloudflare runs the Worker and holds its secrets. Enable Banking handles the read-only bank connection. The Excel download is an ordinary readable file. [Revoke consent through Enable Banking](https://enablebanking.com/data-sharing-consents/)
- The app is designed for one personal account on Workers Free. The nightly Worker fetches and commits the data. The browser does the category calculation and Excel export to keep those tasks outside the Worker’s 10 ms CPU budget. Cloudflare limits and bank availability still apply. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [D1 Free plan](https://developers.cloudflare.com/d1/reference/faq/)
- If you previously enabled a Windows Task Scheduler job for this project, disable it there. The new deployment needs a new consent and starts its own archive in D1.

## Local checks

Run `npm test`. The tests use synthetic bank responses and SQLite to exercise transaction import, locking, encryption, route authorization, the Madrid schedule, and the Excel export without bank credentials. A live rollout still requires verifying your Access policy, ING approval and first scheduled run inside your Cloudflare account.
