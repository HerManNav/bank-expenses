# BankExpenses

BankExpenses is a private web app for personal EUR accounts at ING Spain. Each workspace has its own passkey, approved account, transaction archive, and spending summary. Select **Download Excel** to generate a workbook with **Monthly Summary** and **Transactions** from one completed sync.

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

## Invite a friend

1. As owner, choose **Invite someone → Create invite** and send the link privately to one person. Each link expires after 48 hours and works once.
2. The invited person opens the link, chooses **Create my passkey**, and enters their own workspace.
3. In their workspace, **Connect ING** shows their redirect URL and setup steps. They create a restricted Production application in their own Enable Banking account and activate it by linking their own personal EUR account at ING Spain. They register the displayed redirect URL and generate or provide their own application key. [Enable Banking restricted setup](https://enablebanking.com/docs/api/linked-accounts/) · [Application registration](https://enablebanking.com/docs/api/control-panel/)
4. They download the connector from their dashboard and install Node.js 24 or later. To import, they choose **Sync now → Get sync code**, run `node bank-connector.mjs` in the download folder, and paste the code. On their first run, the connector asks for the application ID and the path to their private key file. It opens the approval flow by providing a link. After approving, they copy the returned approval address into the connector, then choose **Check import** in the dashboard.

On future imports, the connector uses the saved local profile and asks for a fresh sync code. Run it with `--renew` to ask ING for a fresh approval, or `--setup` to choose the key file again. The profile stores the consent encrypted and references the original private key file. The application key and bank session stay on the invited person's computer. The hosted app receives booked transactions and limited account metadata for the import. Each user’s archive uses a separate encryption key derived by the Worker. The hosting operator controls the Worker and its root key. [Enable Banking API key guidance](https://enablebanking.com/docs/api/reference/)

Enable Banking documents free restricted use for private individuals accessing their own linked accounts for personal purposes. Each invited person uses their own restricted application locally. [Enable Banking terms](https://enablebanking.com/terms/)

## Connect the owner’s ING account

1. Generate a dedicated signing key and certificate. If you have the Codex Python bundle on this Windows PC, it already includes `cryptography`.

   ```powershell
   $bankPython = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
   & $bankPython -B .\tools\setup_keys.py bank
   ```

   You can also run `python tools/setup_keys.py bank` from any Python 3.11+ environment with `cryptography` installed. This sends the private signing key directly to the Worker’s `ENABLE_BANKING_PRIVATE_KEY` secret and writes only the public `enable-banking-public.crt` file locally.

2. Open **Connect ING** in BankExpenses and copy its **Allowed redirect URL**. In [Enable Banking](https://enablebanking.com/cp/applications), create a **Production** application, upload the public certificate, and register the displayed callback as the only redirect URL. If the Control Panel offers a services choice, select **Account Information (AIS)** only. In restricted personal mode, use **Activate by linking accounts**, choose Spain and ING, and select your spending account. The same Worker’s `/privacy.html` provides the app’s privacy and personal-use text if the portal asks for links. Use your own email for its data protection contact. [Enable Banking restricted setup](https://enablebanking.com/docs/api/linked-accounts)

3. Add the application UUID to the Worker as `ENABLE_BANKING_APP_ID`. In BankExpenses, choose **Open ING approval**. Approve read-only account information access to the same personal account in ING’s official flow. On return, BankExpenses imports up to 12 months of available transactions. Compare the imported history with ING and use **Sync now** for future updates.

## Daily use and safety

- The bank connection requests up to 12 months of available history automatically. ING may ask for an extra confirmation and controls which dates it makes available. Later syncs refresh recent activity and keep the imported history. Repeat **Connect ING** when approval expires. Failed syncs preserve the last completed dataset. [Enable Banking history FAQ](https://enablebanking.com/docs/faq/#why-is-only-90-days-of-transactions-history-available)
- Choose a month or tag, then select a chart label to see its categories and transactions. Use the back arrow to return one level. The bundled merchant catalogue recognizes Catalan and Spanish descriptions and shops and providers in Catalonia. The stacked 12-month chart uses the same category groups as the pie chart. Select a monthly bar to view that month in the pie chart.
- **Review charges** under the pie chart opens a dialog with uncategorized charges first and internal transfers below. Use it to assign a category, mark a charge as an internal transfer, or correct an automatic transfer exclusion. Category and transfer decisions update the dashboard and the next Excel download. The workbook includes a separate row for amounts awaiting review.
- Credits, refunds and excluded transfers remain visible in the Excel transaction detail. Download the workbook again for an updated snapshot. The Worker keeps the underlying data current while your PC is off.
- The Worker rejects bank applications with payment permissions. It encrypts the connection, archived transactions and review decisions in D1. Cloudflare runs the Worker and holds its secrets. Enable Banking handles the read-only bank connection. The Excel download is an ordinary readable file. [Revoke consent through Enable Banking](https://enablebanking.com/data-sharing-consents/)
- The app supports one personal account per workspace on Workers Free. The browser calculates categories and generates the workbook. Cloudflare limits and bank availability apply to each import. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [D1 Free plan](https://developers.cloudflare.com/d1/reference/faq/)
- If you previously enabled a Windows Task Scheduler job for this project, disable it there. The new deployment needs a new consent and starts its own archive in D1.

## Local checks

Run `npm test`. The tests use synthetic bank responses and SQLite to exercise transaction import, encryption, passkey authorization, workspace isolation, and the Excel export without bank credentials. Verify your actual passkey, ING approval, and first sync in the deployed app.

## Merchant directory sources

The bundled directory adapts the 2024 commercial census and sports facility directory from Ajuntament de Barcelona and the commercial census from Ajuntament de Terrassa. The build normalizes names, maps the selected activities to spending categories, and removes placeholders and conflicting categories. The browser matches bank descriptions locally. The source CSVs include other fields. The generated directory contains only merchant names and categories.

- [Barcelona commercial census, 2024](https://datos.gob.es/es/catalogo/l01080193-censo-locales-en-planta-baja-destinados-a-actividad-economica-de-la-ciudad-de-barcelona) · [CSV](https://opendata-ajuntament.barcelona.cat/data/dataset/fe177673-0f83-42e7-b35a-ddea901be8bc/resource/38babeec-5c47-43d3-84e7-b13a4b89004f/download) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- [Barcelona sports facilities](https://datos.gob.es/es/catalogo/l01080193-listado-de-equipamientos-de-deportes-de-la-ciudad-de-barcelona) · [CSV](https://opendata-ajuntament.barcelona.cat/data/dataset/13cbdd2a-fbb8-406f-a0f1-8e7f3d52103b/resource/6409e71a-6c79-4d21-9c14-373dbd01f26d/download) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- [Terrassa commercial census](https://datos.gob.es/es/catalogo/l01082798-censo-de-actividades-economicas-de-terrassa1) · [CSV](https://opendata.terrassa.cat/dataset/af36f3df-24a6-45b6-86b5-ccf30eaecdf2/resource/ac5f908b-0135-4ff4-8084-2d3591bfc385/download/actual_cens_activitat.csv) · [CC BY](https://www.opendefinition.org/licenses/cc-by)

Save the source CSVs under the paths below, or substitute your own paths, and regenerate the browser asset.

```sh
python tools/build_merchant_directory.py .build/bcn-census-2024.csv .build/bcn-sports.csv .build/terrassa-census.csv public/merchant-directory-data.js
```
