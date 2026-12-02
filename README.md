# BankExpenses

BankExpenses is a private web app for personal EUR accounts at Spanish banks supported by Enable Banking. One passkey can open multiple workspaces. Each workspace has its own approved account, transaction archive, and spending summary. Select **Download Excel** to generate a workbook with **Monthly Summary** and **Transactions** for the selected workspace.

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

1. The owner’s **Invite someone** button is temporarily disabled. Existing invite links expire after 48 hours and work once.
2. The invited person opens the link, chooses **Create my passkey**, and enters their own workspace.
3. In their workspace, choose **Connect bank → Create public certificate**. Register a restricted **Production** application in their own Enable Banking Control Panel. Select **Generate outside the browser and import public certificate**, paste the copied public certificate into a plain-text file named `bankexpenses.crt`, and select that file in Enable Banking. Enter the workspace’s exact redirect URL, select **Account Information (AIS)** only, and use **Activate by linking accounts** with their own bank account. [Enable Banking registration](https://enablebanking.com/docs/api/control-panel/) · [Restricted activation](https://enablebanking.com/docs/api/linked-accounts/)
4. Copy the application ID into BankExpenses, choose a Spanish bank, and approve read-only access on the bank’s site. If the bank supplies multiple personal EUR accounts, choose which one to import. For later imports, use **Sync now** in the browser.

BankExpenses stores the generated private signing key encrypted for the invited person’s sign-in. Each workspace stores its own encrypted bank session. The Cloudflare operator controls the server and its encryption keys. Each invitee registers and activates their own Enable Banking application. Someone moving from the old local setup registers a fresh application with the generated certificate and reapproves the same bank account. The existing transaction archive stays in their workspace. [Enable Banking terms](https://enablebanking.com/terms/)

## Connect the owner’s bank account

1. Generate a dedicated signing key and certificate. If you have the Codex Python bundle on this Windows PC, it already includes `cryptography`.

   ```powershell
   $bankPython = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
   & $bankPython -B .\tools\setup_keys.py bank
   ```

   You can also run `python tools/setup_keys.py bank` from any Python 3.11+ environment with `cryptography` installed. This sends the private signing key directly to the Worker’s `ENABLE_BANKING_PRIVATE_KEY` secret and writes only the public `enable-banking-public.crt` file locally.

2. Open **Connect bank** in BankExpenses and copy its **Allowed redirect URL**. In [Enable Banking](https://enablebanking.com/cp/applications), create a **Production** application, upload the public certificate, and register the displayed callback as the only redirect URL. If the Control Panel offers a services choice, select **Account Information (AIS)** only. In restricted personal mode, use **Activate by linking accounts**, choose Spain and your bank, and select your spending account. The same Worker’s `/privacy.html` provides the app’s privacy and personal-use text if the portal asks for links. Use your own email for its data protection contact. [Enable Banking restricted setup](https://enablebanking.com/docs/api/linked-accounts)

3. Add the application UUID to the Worker as `ENABLE_BANKING_APP_ID`. In BankExpenses, select your bank and choose **Open bank approval**. Approve read-only account information access to the same personal account on your bank’s site. On return, BankExpenses imports up to 12 months of available transactions. Compare the imported history with your bank and use **Sync now** for future updates.

## Add another account

1. In the [Enable Banking Control Panel](https://enablebanking.com/cp/applications), open your existing application and choose **Link accounts**. Add the additional personal account, even if it is at the same bank. Keep the existing account linked. Your application ID, signing certificate, and redirect URL carry over to the new workspace. [Enable Banking account linking](https://enablebanking.com/docs/api/linked-accounts)
2. In BankExpenses, select **+** beside the **Workspace** menu and enter a name. Open **Connect bank**, select the bank, and approve read-only access. If the bank returns multiple personal EUR accounts that are available for this workspace, choose the one to import here.
3. Use the **Workspace** menu to switch between accounts and the pencil icon to rename the selected workspace. The bank name appears beside those controls. Each workspace syncs, reviews charges, and exports its workbook separately. Your existing account starts in **Main workspace**.

## Daily use and safety

- The bank connection requests up to 12 months of available history automatically. Your bank may ask for extra confirmation and controls which dates it makes available. Later syncs refresh recent activity and keep the imported history. Repeat **Connect bank** when approval expires. Failed syncs preserve the last completed dataset. [Enable Banking history FAQ](https://enablebanking.com/docs/faq/#why-is-only-90-days-of-transactions-history-available)
- The pie chart and 12-month chart share category, tag, and exclusion filters. Select a pie slice or a category name to drill down. Select a month label to view that month in the pie chart. The browser’s Back and Forward buttons restore both charts’ filters.
- Click a segment or its legend swatch to exclude it across all months. Click again to include it. Grey segments show excluded spending. **Monthly average** is on by default and counts only included spending across imported months, including imported months with zero included spending.
- **Charges pending review** shows the number and value of uncategorized charges. It opens a dialog with those charges first and internal transfers below. Use it to assign a category, mark a charge as an internal transfer, or correct an automatic transfer exclusion. Category and transfer decisions update the dashboard and the next Excel download.
- The dashboard and new Excel exports apply the current catalog to every imported month, including Spanish and Catalan statement descriptions. Saved category and transfer decisions take priority.
- Uncertain outgoing transfers enter **Charges pending review** even when their recipient resembles a merchant. Choose **Mark as internal** for a transfer between your accounts. Insurance premiums and recognized insurers appear under **Taxes → Insurance**.
- **Investments** shows recognized outgoing and incoming investment transactions for the selected month. Brokerage, pension, and cryptocurrency cash flows are excluded from spending totals. Investment transactions, refunds, and excluded transfers remain visible in the Excel transaction detail.
- The Worker rejects bank applications with payment permissions. It encrypts the connection, archived transactions and review decisions in D1. Cloudflare runs the Worker and holds its secrets. Enable Banking handles the read-only bank connection. The Excel download is an ordinary readable file. [Revoke consent through Enable Banking](https://enablebanking.com/data-sharing-consents/)
- The app supports one personal account per workspace on Workers Free. The browser calculates categories and generates the workbook. Cloudflare limits and bank availability apply to each import. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [D1 Free plan](https://developers.cloudflare.com/d1/reference/faq/)
- If you previously enabled a Windows Task Scheduler job for this project, disable it there. The new deployment needs a new consent and starts its own archive in D1.

## Local checks

Run `npm test`. The tests use synthetic bank responses and SQLite to exercise transaction import, encryption, passkey authorization, workspace isolation, and the Excel export without bank credentials. Verify your actual passkey, bank approval, and first sync in the deployed app.

## Merchant directory sources

The bundled directory adapts public business records from Barcelona, Terrassa, other municipalities in the Barcelona province, the Catalan tourism register, Madrid, Banco de España, and Overture Places. The build normalizes names, assigns supported spending categories, and removes placeholders and conflicting categories. Existing records from official sources take priority over the supplemental Overture data, which uses a minimum confidence score of 0.98. The browser matches bank descriptions locally. The generated directory contains only trading names and categories.

- [Barcelona commercial census, 2024](https://datos.gob.es/es/catalogo/l01080193-censo-locales-en-planta-baja-destinados-a-actividad-economica-de-la-ciudad-de-barcelona) · [CSV](https://opendata-ajuntament.barcelona.cat/data/dataset/fe177673-0f83-42e7-b35a-ddea901be8bc/resource/38babeec-5c47-43d3-84e7-b13a4b89004f/download) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- [Barcelona sports facilities](https://datos.gob.es/es/catalogo/l01080193-listado-de-equipamientos-de-deportes-de-la-ciudad-de-barcelona) · [CSV](https://opendata-ajuntament.barcelona.cat/data/dataset/13cbdd2a-fbb8-406f-a0f1-8e7f3d52103b/resource/6409e71a-6c79-4d21-9c14-373dbd01f26d/download) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- [Terrassa commercial census](https://datos.gob.es/es/catalogo/l01082798-censo-de-actividades-economicas-de-terrassa1) · [CSV](https://opendata.terrassa.cat/dataset/af36f3df-24a6-45b6-86b5-ccf30eaecdf2/resource/ac5f908b-0135-4ff4-8084-2d3591bfc385/download/actual_cens_activitat.csv) · [CC BY](https://www.opendefinition.org/licenses/cc-by)
- [Diputació de Barcelona municipal census, via Consorci AOC](https://dadesobertes.seu-e.cat/dataset/cens-activitats-economiques-ens-locals-gia-diba) · [CSV](https://dadesobertes.seu-e.cat/csv/cens_municipal_activitats_establiments_diba.csv) · [CC0](https://creativecommons.org/publicdomain/zero/1.0/)
- [Ajuntament de Madrid business activities census](https://datos.madrid.es/dataset/200085-0-censo-locales) · [Activities CSV](https://datos.madrid.es/dataset/200085-0-censo-locales/resource/200085-5-censo-locales/download/200085-5-censo-locales.csv) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- [Generalitat de Catalunya tourism register](https://datos.gob.es/ca/catalogo/a09002970-establecimientos-de-alojamiento-turistico-inscritos-en-el-registro-de-turismo-de-catalunya) · [CSV](https://analisi.transparenciacatalunya.cat/api/v3/views/t2h3-cgys/export.csv?accessType=DOWNLOAD) · [Reuse terms](https://administraciodigital.gencat.cat/ca/dades/dades-obertes/informacio-practica/llicencies/)
- Fuente: elaboración propia a partir de datos del sitio web del Banco de España (www.bde.es). [Spanish insurance company list](https://www.bde.es/webbe/es/estadisticas/otras-clasificaciones/clasificacion-entidades/listas-instituciones-financieras/listas-empresas-seguros-pais/lista-ic-es.html) · [CSV](https://www.bde.es/webbe/es/estadisticas/otras-clasificaciones/clasificacion-entidades/listas-instituciones-financieras/listas-empresas-seguros-pais/lista-ic-es.csv)
- Overture Maps Foundation and its Places data providers, release 2026-11-18.0. [Source attribution](https://docs.overturemaps.org/attribution/#places) · [CDLA Permissive 2.0](licenses/cdla-permissive-2.0.md) · [Apache 2.0](licenses/apache-2.0.txt) · [CC0](https://creativecommons.org/publicdomain/zero/1.0/)

Save the source CSVs under the paths below, or substitute your own paths, and regenerate the browser asset.

```sh
python -m pip install duckdb==2.0.1
python tools/extract_overture_places.py 2026-11-18.0 .build/overture-es-places.csv
python tools/build_merchant_directory.py .build/bcn-census-2024.csv .build/bcn-sports.csv .build/terrassa-census.csv .build/diba-establiments.csv .build/madrid-actividades.csv .build/cat-turisme.csv .build/insurance-es.csv .build/overture-es-places.csv public/merchant-directory-data.js
```
