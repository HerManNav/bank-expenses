# BankExpenses

BankExpenses is a private web app for personal EUR accounts at Spanish banks supported by Enable Banking. One passkey can open multiple accounts, each with its own bank connection, transaction archive, and spending summary. Open the gear menu in the header and choose **Download Excel** to export the selected account.

For a separate public deployment with an empty database and fresh credentials, follow the [production deployment runbook](DEPLOY-PRODUCTION.md). The steps below describe the personal deployment.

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

## Share BankExpenses

1. Open the BankExpenses URL and choose **Create my passkey**. Return to the same URL and choose **Sign in with a passkey** on later visits.
2. Open **Connect bank or wallet** and follow **First-time setup**. Create a public certificate and copy the **Allowed redirect URL** into your **Account Information (AIS)** production application in Enable Banking. Activate it by linking your own accounts, then save the application ID in BankExpenses. [Enable Banking registration](https://enablebanking.com/docs/api/control-panel/) · [Restricted activation](https://enablebanking.com/docs/api/linked-accounts/)
3. Choose your bank or a supported payment provider in Spain and approve read-only access. Assign each connection to its own account. For later imports, select an account and use **Sync now**.

Each sign-in has its own transactions and Enable Banking application. BankExpenses encrypts the generated private signing key for that sign-in and stores each bank session separately. The Cloudflare operator controls the server and its encryption keys. Someone moving from the old local setup registers a fresh application with the generated certificate and reapproves the same bank account. The existing transaction archive stays with that account. [Enable Banking terms](https://enablebanking.com/terms/)

## Connect the owner’s bank account

1. Generate a dedicated signing key and certificate. If you have the Codex Python bundle on this Windows PC, it already includes `cryptography`.

   ```powershell
   $bankPython = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
   & $bankPython -B .\tools\setup_keys.py bank
   ```

   You can also run `python tools/setup_keys.py bank` from any Python 3.11+ environment with `cryptography` installed. This sends the private signing key directly to the Worker’s `ENABLE_BANKING_PRIVATE_KEY` secret and writes only the public `enable-banking-public.crt` file locally.

2. In [Enable Banking](https://enablebanking.com/cp/applications), create a **Production** application, upload the public certificate, and register your BankExpenses Worker URL followed by `/auth/callback` as the only redirect URL. If the Control Panel offers a services choice, select **Account Information (AIS)** only. In restricted personal mode, use **Activate by linking accounts**, choose Spain and your bank, and select your spending account. The same Worker’s `/privacy.html` provides the app’s privacy and personal-use text if the portal asks for links. Use your own email for its data protection contact. [Enable Banking restricted setup](https://enablebanking.com/docs/api/linked-accounts)

3. Add the application UUID to the Worker as `ENABLE_BANKING_APP_ID`. In BankExpenses, select your bank and choose **Open approval**. Approve read-only account information access on your bank’s site. Assign the returned accounts and select **Save and import**. BankExpenses imports up to 12 months of available transactions for new accounts. Use **Sync now** for later updates.

## Add another account

1. In the Enable Banking Control Panel, open your existing application and choose **Link accounts**. Add the personal bank or wallet account and keep existing accounts linked. [Enable Banking Control Panel](https://enablebanking.com/cp/applications) · [Account linking guide](https://enablebanking.com/docs/api/linked-accounts)
2. Open **Connect bank or wallet**, choose the provider, and approve read-only access for the accounts you want to use. BankExpenses lists the accounts returned in that approval.
3. For an existing connection, select its current account to renew access and preserve history. For a new connection, choose an empty account or **Create an account**, then select **Save and import**. Use the account dropdown to switch and the pencil to rename an account.

## Sync PayPal and other payment accounts

- Connect your bank and PayPal using the steps above. Choose **PayPal** as the provider and import it into its own BankExpenses account. Other payment providers listed for your Enable Banking application in Spain can be connected and synced separately. [Enable Banking provider coverage](https://enablebanking.com/blog/2025/07/10/changelog-june-2025)
- Select the month of the charge and click **Sync now** from either the bank or PayPal dashboard. It updates both sides, requests PayPal activity for the selected month within the recent 90-day history when available, and prioritizes that month when requesting additional payment details. BankExpenses first looks for a unique shared reference and matching euro amount. It can also match a unique payment of the same amount when the bank posts within three weekdays and seven calendar days.
- The bank dashboard and Excel categorize the original bank debit once, using the matched PayPal merchant and payment description. The PayPal account shows its own purchase details. YouTube Premium and YouTube Music Premium appear under **Entertainment → Streaming & music** when the provider identifies the service.
- Recognized Steam, Valve and Eneba purchases appear under **Entertainment → Video games**. The app checks available statement, PayPal and matched receipt details each time you open a month, so catalog updates also apply to existing history. A generic Google payment stays in **Charges pending review** when the available evidence gives no category. Product labels such as Google One and YouTube Premium provide that distinction.
- Open **Review PayPal matches** on the bank dashboard to inspect the matches. A payment may be linked to PayPal activity while its category still needs review. **Sync now** looks for available PayPal details across authorized history, and can use product names from purchase receipts. Historical access and receipt detail depend on what the provider returns. [Enable Banking transaction details](https://enablebanking.com/docs/faq/#what-is-the-difference-between-entry_reference-and-transaction_id-transaction-properties)
- For a verified subscription, check **Use for matching monthly payments** before saving. BankExpenses can then reuse the name in past and future months when the same PayPal account has exactly one purchase with the same merchant and euro amount, within three days of the billing day. A different price or an ambiguous match needs review. To remove the rule, clear the checkbox on the original verified charge and save. Use **Ignore monthly name for this charge** to correct one occurrence.

## Automatically forward purchase receipts

1. In BankExpenses, open **Connect bank or wallet → Forward purchase receipts** and select **Create receipt address**. Each sign-in gets its own private receiving address.
2. Add the address in your email settings. If Gmail sends a confirmation code, select **Check receipts** in BankExpenses and enter the code in Gmail. Set up a filter that forwards only purchase confirmations from the senders you choose. [Gmail forwarding instructions](https://support.google.com/mail/answer/10957?hl=en)
3. Use **Sync now** to update the bank or wallet transactions. BankExpenses can extract details from supported PayPal email formats and from merchant emails with structured order data. It compares the euro total, purchase date and available transaction or order references. For a single linked PayPal wallet, it can also use an authenticated receipt’s merchant and invoice number, or a unique merchant and amount match within one day of purchase. The receipt adds item details to the existing debit on the dashboard and in Excel. Ambiguous charges, unmatched currency conversions and receipts without usable purchase details may stay in review. [PayPal line items](https://developer.paypal.com/v5/checkout/pass-line-items/) · [PayPal reporting identifiers](https://developer.paypal.com/reports/settlement/)

If the deployment has Gmail enabled, choose **Import receipts from Gmail** on the first bank or wallet sync or in **Connect bank or wallet**. One Google approval covers up to 12 months of supported PayPal receipts and insurance receipts and renewals in a single import. Select **?** next to the button to see what the app reads and stores. The access token, message bodies, and insurance PDFs stay in the browser.

Insurance imports use authenticated mail from supported insurers including Línea Directa, MAPFRE, AXA, Allianz, DKV, FIATC and others. The policy type can come from the message or a text-based PDF up to 1 MB and 12 pages. BankExpenses uses the amount due and an explicit charge date when available, or the renewal notice date as a fallback. It applies the subtype to a single matching debit across your accounts. Ambiguous matches keep their current category, and manual categories take precedence. Forwarded purchase confirmations and Gmail imports are available from the same menu.

If an update improves receipt parsing, **Sync now** can offer a one-time Gmail reimport. It refreshes matches across your saved history and preserves saved category choices.

### Enable Gmail history on a deployment

Enable the Gmail API in a Google Cloud project, configure the OAuth consent screen with `https://www.googleapis.com/auth/gmail.readonly`, and create a Web application OAuth client with the BankExpenses origin as an authorized JavaScript origin. For testing, add the owner’s Gmail account as a Google test user and set `GMAIL_OAUTH_TEST_CLIENT_ID` on the Worker. Only the BankExpenses owner sees the Gmail connection in this mode. For general availability, set `GMAIL_OAUTH_CLIENT_ID` after completing Google’s applicable restricted-scope and domain verification. [Gmail browser client setup](https://developers.google.com/workspace/gmail/api/quickstart/js) · [Restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)

Use **Disable receipt address** and remove the email filter to stop new imports. Previously extracted purchase details stay with your history. Resend stores forwarded emails in the United States for 30 days on its free plan. BankExpenses stores the extracted purchase fields encrypted in D1. [Resend storage and retention](https://resend.com/security/gdpr)

### Enable receipt forwarding on a deployment

1. In a dedicated Resend Free account, open **Emails → Receiving → Receiving address** and copy the assigned `<id>.resend.app` domain. This address works with a `workers.dev` deployment. Resend Free currently includes 100 emails per day and 3,000 per month across all users of the deployment. [Receiving guide](https://resend.com/docs/dashboard/receiving/introduction) · [Resend limits](https://resend.com/pricing)
2. Create a webhook for `email.received` at `https://YOUR-WORKER/webhooks/resend-receipts`. Use a key from the dedicated Resend account that can retrieve received emails. A sending-only key cannot retrieve them. [Webhook signatures](https://resend.com/docs/webhooks/verify-webhooks-requests) · [Resend key permissions](https://resend.com/docs/api-reference/api-keys/create-api-key)
3. Set `RESEND_RECEIPT_DOMAIN` to the assigned domain, set `RESEND_API_KEY` to the API key, and set `RESEND_WEBHOOK_SECRET` to the webhook signing secret. Enter the values at the `wrangler secret put` prompts or in the Cloudflare dashboard. The existing deploy command with `--keep-vars` preserves these values.

   ```powershell
   npx wrangler secret put RESEND_RECEIPT_DOMAIN
   npx wrangler secret put RESEND_API_KEY
   npx wrangler secret put RESEND_WEBHOOK_SECRET
   ```

## Daily use and safety

- The connection requests up to 12 months of available history automatically. Your provider may ask for extra confirmation and controls which dates it makes available. Later syncs refresh recent activity and keep the imported history. Use **Connect bank or wallet** to renew expired approval. Failed syncs preserve the last completed dataset. [Enable Banking history FAQ](https://enablebanking.com/docs/faq/#why-is-only-90-days-of-transactions-history-available)
- The pie chart and 12-month chart share category and exclusion filters. Select a pie slice to open its group, then select a subcategory to highlight it and show its charges below the pie. Select a histogram segment to filter both charts by its category. Use the Left and Right keys on the dashboard or select a month label to change months. The browser’s Back and Forward buttons restore chart selections and filters.
- Select a category in the histogram legend to exclude it across all months. Select it again to include it. Grey segments show excluded spending. Check **Hide excluded categories** to remove those segments from the bars while keeping their legend controls. **Monthly average** is on by default. It counts included spending in completed calendar months with imported data, including months with zero included spending. The current month remains visible and enters the average at the next month boundary in mainland Spain.
- **Charges pending review** shows uncategorized charges first and excluded internal transfers below. Selecting a spending category such as **Rent** adds the charge to that month’s charts and Excel totals and removes it from the excluded amount. You can change or clear a manual category in the transaction’s category details. The app shows the transfer recipient and concept when the bank provides them.
- **Sync now** saves transfer concepts from the bank feed and checks available details for missing internal-transfer concepts. **Refresh bank history** requests up to 12 months with existing approval when available and merges the results into saved history. **Check bank concepts** checks the selected account’s imported months. The original concept appears alongside the transfer when the feed provides it.
- **Import bank concepts** adds concepts from bank statements or receipts to existing internal transfers. Paste the date, negative EUR amount and concept, separated by tabs, one transfer per line. BankExpenses leaves ambiguous matches and previously saved concepts for you to review.
- The dashboard and new Excel exports apply the current catalog to every imported month. BankExpenses looks for complete merchant names anywhere in the statement’s merchant or description fields, including Spanish and Catalan text and numeric branch suffixes. Saved category and transfer decisions take priority. Charges with conflicting merchant evidence can stay in review.
- Uncertain outgoing transfers enter **Charges pending review** even when their recipient resembles a merchant. Choose **Mark as internal** for a transfer between your accounts.
- Insurance premiums appear under **Taxes** by policy type, including vehicle, home, health and dental, life, funeral, travel, pet, accident and income protection, rent guarantee, legal protection, business liability, credit and surety, device, boat, and agricultural insurance. A recognized insurer whose charge lacks a clear policy type appears under **Insurance**. The app uses the statement’s product wording and specialist labels. Previously saved manual categories take priority. [DGSFP insurance sector report](https://dgsfp.mineco.gob.es/es/Publicaciones/DocumentosPublicaciones/Informe%20del%20sector%202025.pdf) · [Línea Directa policy documents](https://www.lineadirecta.com/condiciones-generales.html) · [DKV product range](https://dkv.es/particulares) · [ARAG product range](https://www.arag.es/productos/)
- **Investments** shows recognized outgoing and incoming investment transactions for the selected month. Brokerage, pension, and cryptocurrency cash flows are excluded from spending totals. Investment transactions, refunds, and excluded transfers remain visible in the Excel transaction detail.
- The Worker rejects bank applications with payment permissions. It encrypts the connection, archived transactions and review decisions in D1. Cloudflare runs the Worker and holds its secrets. Enable Banking handles the read-only bank connection. The Excel download is an ordinary readable file. [Revoke consent through Enable Banking](https://enablebanking.com/data-sharing-consents/)
- Each account in BankExpenses connects to one personal bank or payment account. The browser calculates categories and generates the workbook. Cloudflare limits and provider availability apply to each import. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [D1 Free plan](https://developers.cloudflare.com/d1/reference/faq/)
- If you previously enabled a Windows Task Scheduler job for this project, disable it there. The new deployment needs a new consent and starts its own archive in D1.

### ING Spain internal transfer concepts

**December 2026 support update.** Enable Banking could not confirm whether ING Spain’s production account-information API includes the original concept for internal transfers, which field would contain it, or whether its connector could expose it for new or historical transfers. The transaction schema allows free text in `remittance_information`. The detail endpoint requires a `transaction_id`, which the provider supplies when additional details are available. [Transaction schema](https://enablebanking.com/docs/api/reference/#transaction) · [Transaction identifiers FAQ](https://enablebanking.com/docs/faq/#what-is-the-difference-between-entry_reference-and-transaction_id-transaction-properties)

Enable Banking suggested testing historical access with `strategy=longest` and following `continuation_key` until the last page. BankExpenses already uses that strategy for extended imports. A full-year reimport with renewed consent reached January and February 2026. For the three checked transfers, the raw response had only `Traspaso interno emitido` in `remittance_information`, a null `note`, and no detail ID. Extended history recovered the transactions without recovering the concepts. [Get account transactions](https://enablebanking.com/docs/api/reference/#get-account-transactions) · [Pagination FAQ](https://enablebanking.com/docs/faq/#how-does-transaction-fetching-with-a-continuation-key-work)

**Awaiting ING Spain’s reply.** The inquiry asks whether its production account-information API exposes the original concept for transfers between accounts held by the same person and, if so, which field contains it. Use ING’s answer to decide whether to request a connector change or evaluate another supported read-only source. Keep account and transaction details out of the support correspondence.

## Local checks

Run `npm test`. The tests use synthetic bank responses and SQLite to exercise transaction import, encryption, passkey authorization, account isolation, and the Excel export. Verify your actual passkey, bank approval, and first sync in the deployed app.

## Merchant directory sources

The directory adapts public business records and regulatory registers. It covers everyday spending across Spain, including Catalan merchants, home and professional services, healthcare, veterinary practices, travel, recreation, museums, associations, charities, shipping, and classes. The browser classifies transactions and creates Excel workbooks in a local background worker. Cloudflare serves the public catalogue as a cacheable static file. The report worker matches complete merchant names at Unicode word boundaries. It checks distinctive truncations, joined names, and names with a dropped article in a small set of candidates that share a prefix. A shortened match must agree across the candidate categories. A separate set of INE municipalities and settlements helps interpret location suffixes in card descriptors, including shortened place names next to a country code.

The build keeps company names and categories. It uses registration numbers to join regulatory records and omits those numbers and contact details from the browser asset. Official records take priority over Overture Places. Among Overture records, confidence of at least 0.98 takes priority over the supplemental tier starting at 0.91. A property trading name that corroborates its activity can qualify at 0.85. Unmapped activities, conflicting categories at the same priority, generic labels, and municipality-only names are excluded. The build requires at least 500,000 distinct normalized business names. Alias variants stay in the curated rules and do not inflate that count.

- [Barcelona commercial census, 2024](https://datos.gob.es/es/catalogo/l01080193-censo-locales-en-planta-baja-destinados-a-actividad-economica-de-la-ciudad-de-barcelona) · [CSV](https://opendata-ajuntament.barcelona.cat/data/dataset/fe177673-0f83-42e7-b35a-ddea901be8bc/resource/38babeec-5c47-43d3-84e7-b13a4b89004f/download) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- [Barcelona sports facilities](https://datos.gob.es/es/catalogo/l01080193-listado-de-equipamientos-de-deportes-de-la-ciudad-de-barcelona) · [CSV](https://opendata-ajuntament.barcelona.cat/data/dataset/13cbdd2a-fbb8-406f-a0f1-8e7f3d52103b/resource/6409e71a-6c79-4d21-9c14-373dbd01f26d/download) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- [Terrassa commercial census](https://datos.gob.es/es/catalogo/l01082798-censo-de-actividades-economicas-de-terrassa1) · [CSV](https://opendata.terrassa.cat/dataset/af36f3df-24a6-45b6-86b5-ccf30eaecdf2/resource/ac5f908b-0135-4ff4-8084-2d3591bfc385/download/actual_cens_activitat.csv) · [CC BY](https://www.opendefinition.org/licenses/cc-by)
- [Diputació de Barcelona municipal census, via Consorci AOC](https://dadesobertes.seu-e.cat/dataset/cens-activitats-economiques-ens-locals-gia-diba) · [CSV](https://dadesobertes.seu-e.cat/csv/cens_municipal_activitats_establiments_diba.csv) · [CC0](https://creativecommons.org/publicdomain/zero/1.0/)
- [Ajuntament de Madrid business activities census](https://datos.madrid.es/dataset/200085-0-censo-locales) · [Activities CSV](https://datos.madrid.es/dataset/200085-0-censo-locales/resource/200085-5-censo-locales/download/200085-5-censo-locales.csv) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- [Generalitat de Catalunya tourism register](https://datos.gob.es/ca/catalogo/a09002970-establecimientos-de-alojamiento-turistico-inscritos-en-el-registro-de-turismo-de-catalunya) · [CSV](https://analisi.transparenciacatalunya.cat/api/v3/views/t2h3-cgys/export.csv?accessType=DOWNLOAD) · [Reuse terms](https://administraciodigital.gencat.cat/ca/dades/dades-obertes/informacio-practica/llicencies/)
- INE municipal names as of 1 January 2026, used to identify location-only labels. [Municipality register](https://www.ine.es/dyngs/INEbase/es/operacion.htm?c=Estadistica_C&cid=1254736177031&idp=1254734710990) · [Workbook](https://www.ine.es/daco/daco42/codmun/26codmun.xlsx)
- Fuente: elaboración propia a partir de datos del sitio web del Banco de España (www.bde.es). [Spanish insurance company list](https://www.bde.es/webbe/es/estadisticas/otras-clasificaciones/clasificacion-entidades/listas-instituciones-financieras/listas-empresas-seguros-pais/lista-ic-es.html) · [CSV](https://www.bde.es/webbe/es/estadisticas/otras-clasificaciones/clasificacion-entidades/listas-instituciones-financieras/listas-empresas-seguros-pais/lista-ic-es.csv)
- CNMC energy registers, snapshot 2 December 2026. [Electricity suppliers](https://sede.cnmc.gob.es/listado/censo/2) · [Gas suppliers](https://sede.cnmc.gob.es/listado/censo/4) · [Electricity distributors](https://sede.cnmc.gob.es/listado/censo/1) · [Gas distributors](https://sede.cnmc.gob.es/listado/censo/3)
- CNMC national register of electronic communications operators, snapshot 2 December 2026. [Register](https://numeracionyoperadores.cnmc.es/operadores) · [ZIP](https://numeracionyoperadores.cnmc.es/rosce.zip)
- Comunidad de Madrid property agents register, company records, snapshot 2 December 2026. [RAIN open data](https://datos.comunidad.madrid/dataset/registro_agentes_inmobiliarios)
- Red.es accredited domain registrars, snapshot 2 December 2026. [Registrar directory](https://www.dominios.es/es/agentes-registradores/nuestros-agentes-registradores)
- Generalitat de Catalunya, Departament de Justícia i Qualitat Democràtica, 28 November 2026. The build uses only registered association, federation and foundation names with an identifiable legal designation. [Register of Catalan legal entities](https://analisi.transparenciacatalunya.cat/Legislaci-just-cia/Entitats-jur-diques-del-Registre-d-entitats-de-Cat/y6fz-g3ff)
- Instituto Nacional de Estadística, municipalities as of 1 January 2026 and nationwide population units as of 1 January 2025. The matcher uses normalized place names. [Municipal names workbook](https://www.ine.es/daco/daco42/codmun/26codmun.xlsx) · [Nomenclátor national ZIP](https://www.ine.es/nomen2/Descarga?anioNacional=2025)
- Overture Maps Foundation and its Places data providers, release 2026-11-18.0. [Source attribution](https://docs.overturemaps.org/attribution/#places) · [CDLA Permissive 2.0](licenses/cdla-permissive-2.0.md) · [Apache 2.0](licenses/apache-2.0.txt) · [CC0](https://creativecommons.org/publicdomain/zero/1.0/)
- Curated labels include Ferreteria AnWal in L’Hospitalet and Eskokat, the operator of Retruc. ITV and its dotted forms describe a vehicle inspection. [AnWal owner interview](https://ferreteria-y-bricolaje.cdecomunicacion.es/ferreterias/203363/abdel-el-joven-ferretero-que-ha-resucitado-la-historica-ferreteria-tormo-en-barcelona-vi-la-oportunidad-y-no-lo-he-dudado/amp) · [Retruc operator](https://retrucbcn.com/politica-de-privacidad/) · [DGT inspection stations](https://www.dgt.es/conoce-la-dgt/con-quien-trabajamos/itv/index.html)

Save the source exports under the paths below. Save the Red.es listing pages as `red-es-registrars-0.html` through the final page in `.build`.

```sh
python -m pip install duckdb==2.0.1
python tools/extract_overture_places.py 2026-11-18.0 .build/overture-es-places.csv
python tools/build_merchant_directory.py .build/bcn-census-2024.csv .build/bcn-sports.csv .build/terrassa-census.csv .build/diba-establiments.csv .build/madrid-actividades.csv .build/cat-turisme.csv .build/insurance-es.csv .build/overture-es-catalog-release.csv public/static/merchant-directory-data.js --energy .build/cnmc-electric.html .build/cnmc-gas.html .build/cnmc-electric-network.html .build/cnmc-gas-network.html --telecom .build/cnmc-telecom.zip --property-register .build/rain-madrid.csv --domains .build --municipalities .build/codmun26.xlsx --settlements .build/ine-nomenclator-2025.zip --associations .build/cat-entitats.csv
python -B -m unittest discover -s test -p "*_test.py"
```
