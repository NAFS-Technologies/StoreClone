# StoreClone · NAFS Technologies

StoreClone is a **Shopify-hosted custom app** for importing authorized Shopify storefront catalogs and migrating WooCommerce stores. The active project is [`shopify-hosted/`](shopify-hosted/). Shopify hosts its Preact App Home and customer audit action. Its foreground migration workflow needs no separate server, database or credential relay.

The app targets Shopify API **2026-10**. Automated checks and a successful build do not certify live migration fidelity or large-store throughput. Follow [the release gates](docs/RELEASE-GATES.md) before releasing a version or running a production migration.

## Merchant workflows

| Workspace | Purpose |
| --- | --- |
| Migrations | Scan a public Shopify storefront/collection or authorized WooCommerce catalog, select records, review mappings and confirm draft creation. |
| Full migration | Connect WooCommerce, select catalog/customer/sales/content/export modules, review counts and permissions, then process in dependency order. |
| Incremental migration | Reuse the last fully reconciled UTC change window for supported modules, scan new catalog/customer records, update selected mapped fields and reconcile orders. |
| Full migration history | Open Products → More actions → StoreClone Additional data → Full migration history to view the latest run, up to five prior summaries and their CSVs. |
| Final cutover | Guided non-demo run with explicit freeze/backup confirmation and required catalog/customer/order reconciliation modules. Does not publish the store or change DNS. |
| Additional data | Open the Products action to reconcile or selectively process one source page, including mapped-product updates and customer detail merges. |
| Source catalogs | Find prior source summaries and make a fresh scan. |
| Settings | Save defaults and open the Orders and Products actions for historical-access checks and catalog recovery. |

Full migration has connection, selection, review and activity steps. Export batches and consolidated reports provide native **Download CSV** controls and an optional text view. Downloads include a UTF-8 BOM, preserve Bengali text and escape spreadsheet formulas.

Open **Customers → More actions → StoreClone customer audit** in Shopify Admin. Unlock an existing saved connection within the action or enter the read-only source keys. Audit all WooCommerce customers or select records from one source page. Audit CSVs contain source hashes and field match statuses. The **Missing customers** task prepares a separate Shopify import CSV for eligible customers and includes customer contact details.

In a customer migration, **Keep Bangladesh district metadata** allows new profiles to retain valid WooCommerce billing and shipping district codes in an app-owned Shopify customer metafield. StoreClone compares the saved codes and their companion native addresses before releasing the write claim. These records stay in address review because Shopify checkout uses the native address. The customer audit reports native address matches and district metadata matches separately.

**Review customer migration** checks normalized email addresses and phone numbers across the pinned WooCommerce cohort. Every source account that shares a contact identity goes to review, including accounts on later pages. StoreClone rechecks that contact evidence before starting or resuming. Close an older checkpoint that predates this contact check before starting a new run. Settled Shopify records are kept and checked on the new run.

In **StoreClone customer audit**, **All customers** also produces a Shopify ownership CSV. It lists every indexed Shopify profile by hash and records whether an exact WooCommerce source tag or registration email proves its owner, whether matching needs review, or whether the scan found no matching WooCommerce identity. StoreClone rechecks the indexed Shopify identities before exporting. If a Shopify profile has no usable identity, the audit puts unmatched WooCommerce customers in review. The CSV contains hashes and statuses, without customer contact fields.

The full customer audit previews existing profiles that could receive district metadata. Eligibility requires a verified source link, an explicitly absent metafield, and one exact native address for each missing district role. The CSV records each address check and backfill status.

Open **Customers → More actions → StoreClone district backfill** to preview eligible profiles and select the ones to backfill. StoreClone rechecks the WooCommerce source and the Shopify profile before saving each batch. It creates missing district metadata, preserves the native addresses and default address, and reads back every write. Existing matching metadata is verified on replay, and conflicts go to review.

Open **Products → More actions → StoreClone catalog audit** to compare current WooCommerce products and variants with their Shopify records. Choose a Shopify location to verify available quantities. Select **Include collections and their members** to check WooCommerce categories, brands and Shopify collection membership. The CSV includes field results, unmatched records and duplicate identifier evidence.

Open **Products → More actions → StoreClone Additional data → Catalog recovery** to review uncertain source identities or archive eligible unchanged drafts from the latest catalog batch. StoreClone checks source ownership and the Shopify revision before archiving.

For older WooCommerce imports, the catalog CSV can show provisional comparisons when handle, title and unique variant evidence agree. Verify the source link before using these records in a sync.

Open **Products → More actions → StoreClone link products by Woo ID** to preview up to 25 exact WooCommerce product IDs or one source catalog page. Use the IDs reported by the order audit for a focused preview, or sample five products from a source page. Choose verified matches and confirm the source identity for each selected Shopify product. StoreClone rechecks WooCommerce products and variations and the native Shopify ownership before saving the identity.

For exact product IDs, **Check products with a different Shopify handle** can find a candidate when Shopify has no product at the WooCommerce handle. StoreClone checks the title, the complete variant set and options, matching source barcodes where present, and exact SKU ownership in both catalogs. The preview shows both handles for confirmation. Saving records the source identity and preserves the Shopify product fields.

In the same action, choose **Fill missing short descriptions**, **Fill missing product attributes**, or **Fill missing Google product attributes** to preview up to 25 exact WooCommerce product IDs. Select and confirm the products to save. StoreClone rechecks the product links and creates only the selected missing WooCommerce metafields. Product attributes use the same non-variation mapping as new imports. Google attributes use the existing supported product metadata keys. Existing values that differ are held for review.

Choose **Fill missing Google variant attributes** and enter up to 25 WooCommerce parent and variation ID pairs, such as `175877:179069`. StoreClone verifies the parent link, the unique SKU in both stores and the exact selected options. It fills the same Google metadata keys on the selected Shopify variants. This repair preserves barcodes and leaves existing differing metafields for review.

Choose **Fill missing variant weights** to preview up to 25 exact WooCommerce parent and variation ID pairs. StoreClone displays the current and proposed weights for physical Shopify variants whose weight is unset or zero. It checks the WooCommerce weight unit, the source link, the unique SKU and option match, and the Shopify inventory owner. After confirmation it writes only the selected weights and verifies the native readback. A populated weight that differs, a shipping requirement mismatch, or a shared inventory item goes to review.

Select **Shopify storefront** as the source platform for a comparison to a public Shopify source. The report separates exact source links, legacy candidates, and the source catalog outside the observed import footprint. It can check members of corresponding collections. Public data leaves exact stock, hidden records, native video and image byte identity unverified.

For WooCommerce, **Include product redirects** verifies stored Shopify paths and targets for current mapped product permalinks. Public redirect delivery and historical plugin rules are outside the comparison.

Use **Audit data** in the same action to check public WordPress pages and posts or public images and videos independently. Enter the Shopify blog handle to verify article placement. The media report checks file association, metadata, available video renditions and image bytes when both originals are readable. An original filename can identify a candidate, which needs byte verification. Private attachments and video byte identity remain unverified.

Enter up to 25 **WordPress attachment IDs** to compare a sample without scanning all Shopify Files. StoreClone reports IDs unavailable from the public API and checks the expected StoreClone and original filenames for the attachments it finds. The CSV identifies unavailable Shopify originals and unreadable bytes separately. A missing filename leaves other names unexamined.

Open **Products → More actions → StoreClone WordPress media** to preview up to 25 public WordPress images or MP4 videos using a snapshot CSV with `id,url,bytes,sha256` columns. The action accepts originals up to 20 MB. StoreClone checks known filenames and compares Shopify originals at the same upload size to find renamed copies. To save a missing file, add its local original and confirm. StoreClone stages the verified bytes, then checks the Shopify original and Files index after creation. For MP4s, it also checks that Shopify has a ready playback rendition. An incomplete or ambiguous search holds the upload for review.

If a storefront feed or file lookup stops partway, the report retains completed checks and flags the outstanding records. A capped product feed limits collection membership comparisons to observed product links. Full membership and publication require complete source evidence.

Open **Orders → More actions → StoreClone order audit** for the read-only historical comparison. The audit reconciles source orders against a verified Shopify order census. CSVs contain source identifiers and field verdicts. They omit names, contact details and addresses.

Choose **Verify historical order access** in the same action to verify that StoreClone can read a Shopify order created more than 60 days ago. This check needs only the Shopify connection.

The full audit rechecks the source orders observed at the start. If some orders change or cannot be reread, the report retains verified comparisons and marks the affected rows for review. A partial report leaves the full source scope open.

Use **Check WooCommerce date filter** to corroborate a short, closed HPOS change window. The check rereads candidate IDs and revisions after the final boundary ranks. When a witnessed revision changes on the same side of the window, StoreClone verifies the exact order ID and final revision before offering the candidate CSV. Changed counts, ranks or in-window revisions require another check or the full census.

Select **Previously imported StoreClone orders** to check tagged orders without reading the full WooCommerce history. StoreClone verifies each source link against its recorded marker before comparing fields. Unresolved links appear in review.

Select **Shopify order identities** when reconciling a private WooCommerce database snapshot. StoreClone rechecks the full Shopify order index before offering CSV files. Keep the files private and save every part from the same export. For each source order, prepare a JSONL row with numeric `id`, ISO UTC `date_created_gmt`, `total` as a decimal string, `currency`, and the verified WooCommerce display `number` as a string. Run `node scripts/reconcile-snapshot-orders.mjs <canonical-woo-url> <shop.myshopify.com> <source.jsonl> <index.csv> [more-index-parts.csv ...]`. The script checks the evidence checksum and reports source IDs, exact Shopify links, and review status. Fresh order previews still control imports.

Select **Order contact recovery preview** for a read-only check of missing buyer phone and shipping on previously imported orders. StoreClone checks the source link, buyer, totals, and payment ledger before counting candidates. Shipping also requires a matching completed date on a closed, fulfilled order. The CSV records status and order identifiers and omits phone and address values. Shopify's order update API has no billing address field.

Open **Orders → More actions → StoreClone order contact recovery** to confirm individual missing phone and shipping fields from a fresh preview. StoreClone rereads the selected source and checks Shopify before each change. It verifies the order, payment ledger, line items, and linked customer after each write and stops on an uncertain result. Keep selected orders free of concurrent edits during the save. Shopify can emit order update events that trigger automations.

Open **Discounts → More actions → StoreClone discount audit** to compare WooCommerce coupons, including usage, scope and expiry. The CSV contains store-bound coupon hashes, field verdicts, and WooCommerce expiry timestamps. For verified Shopify owners it also includes the Shopify discount ID and native schedule timestamps.

## Supported data

| Data | Destination behavior |
| --- | --- |
| Products and variants | New drafts with supported options, prices, SKU/barcode, descriptions, images, vendor/tags, recognized SEO/custom metadata and optional explicitly mapped inventory. |
| Categories and brands | Unpublished collections, source identity mappings and supported memberships. Optional category hierarchy menu. |
| Mapped products | Explicit selection of title, description, vendor, type, SEO, variant prices and cost. Optional inventory uses compare-and-set; missing variants and empty galleries can be added to eligible drafts. |
| Customers | Supported email/address creation with stable source identity checks; optional missing-field/address additions. Existing marketing consent is preserved. |
| Historical orders | Supported records with exact line amounts, mapped variants, source provenance and duplicate protection. A single coupon is imported natively when its line allocations are exactly proportional. Other discount allocations require review before creating an order. |
| Coupons | Supported restrictions and mappings; unsupported rules require review. |
| WordPress content | Public pages and posts created unpublished, supported public images and videos imported into Shopify Files, and eligible redirects mapped to active products. |
| Reviews | Compatible CSV for a merchant-selected review app. Reviewer identity requires explicit permission; reviews remain pending/unverified in exports. |
| Refunds, order audit, shipping/tax | Archive/reconciliation/configuration CSVs. Checkout configuration remains manual. Experimental terminal-order handling requires separate development-store verification. |

Public Shopify storefront APIs cannot expose private data or exact inventory. Only Shopify and WooCommerce sources are supported. Unsupported source records remain explicit exceptions.

WordPress video imports require a direct MP4, MOV or WebM URL on the source origin that permits cross-origin reads and serves the correct content type and size. StoreClone checks the resulting Shopify video and its playable output before counting the file as created.

WordPress image imports up to 20 MB pin the source bytes at preview. Confirmation stages those bytes and verifies Shopify's signed original before counting the file as created. StoreClone compares the expected filename first, then the original filename. A previously uploaded image can be reused when its metadata and original bytes match. This lookup leaves other filenames unexamined.

New WordPress pages and articles keep a hashed source identity in Shopify. StoreClone looks for it across pages or blogs before comparing handles and titles. Source renames, blog moves, and conflicting identities go to review. Earlier imports without markers can still match on the original handle and content. A renamed record from an earlier import may require manual identity review.

Before saving a WordPress page or article, StoreClone rereads the source content and the attachment metadata used in its preview. A change stops confirmation and requires a fresh preview. StoreClone verifies each reused inline image against Shopify's signed original at preview and confirmation. Images with different or unreadable originals go to review. Source image responses must allow credential-free reads from `https://extensions.shopifycdn.com`.

Shopify can change a customer's default address when an order is created with an attached customer. StoreClone verifies the customer, creates the order with its historical addresses, and then links the customer. The import checks that the customer's saved addresses, default address, and contact details are preserved. Conflicting customer identities go to review. An already-imported order can still reconcile after a later profile change. Unknown historical marketing consent is left unspecified.

## Migration workflow

1. Install in the destination store and verify scopes. Historical orders require protected customer-data access and `read_all_orders` alongside order permissions.
2. Connect WooCommerce with its canonical HTTPS URL and a dedicated **read-only REST key**. The source must allow authenticated cross-origin requests and expose `X-WP-Total`/`X-WP-TotalPages`. **Remember WooCommerce connection** saves one encrypted connection per Shopify app installation. After a successful unlock, StoreClone can reuse it for catalog, full, incremental and targeted migrations in the same browser and Shopify account. Reuse requires the current Shopify vault and its encrypted browser copy. A new browser or cleared site data requires the passphrase. If you lose it, forget the saved connection and reconnect with the keys.
3. Choose modules, fields, currency settings and any inventory destination. Historical orders and mapped updates require matching store currencies.
4. Inspect the preview. Demo/sample mode performs a bounded real import after confirmation: up to 20 draft products and 5 records per other eligible module.
5. Confirm and keep the app open. Save each CSV batch before acknowledging it. Pause finishes the current record or catalog batch.
6. Review exceptions, destination totals, media processing and memberships. Configure checkout, review apps and theme placement separately; publish drafts after verification.

## Incremental migration

For existing Shopify products that lack a StoreClone source ID, use **Products → More actions → StoreClone link products by Woo ID**. Preview exact IDs or a source page. StoreClone requires matching titles, complete variant options and unique Shopify SKUs before recording the link. When both stores provide barcodes, a match can use any Shopify barcode on the exact variant. Conflicting barcode evidence goes to review, including when an order preview relies on a legacy product match. Catalog preview and confirmation also check all Shopify barcode values before creating a WooCommerce product. Open **Products → More actions → StoreClone Additional data** and choose **Update explicitly mapped products** for a separate preview of price, stock and other field changes.

When several SKUs on one retained Shopify product each have a verified zero-stock duplicate, use **Verify retained products**. Enter all duplicate variant pairs for the product. After tracking corrections pass verification, select one retained product and confirm its source link.

In **StoreClone Additional data**, choose **Add collection members** to preview one WooCommerce category in its mapped Shopify collection. Enter the category slug, such as `bronzer`. The preview shows existing matches, proposed additions, unmapped products and unmatched Shopify members. Link unresolved products first, then confirm the proposed additions.

Collection additions and scoped WooCommerce coupons recheck the selected Shopify records' source links under the migration claim. Changed or missing links go to review. Coupon confirmation also rechecks the WooCommerce coupon page and its currency.

Open **Incremental migration**, authorize the same WooCommerce source, select modules and choose **Use last reconciled change window**. The window covers modified orders and order reconciliation, with a five-minute overlap. A module advances its saved timestamp only when all its records have been accounted for without exceptions. Interrupted runs, demo runs and gaps leave the timestamp in place. If no common timestamp exists, enter both UTC dates manually or scan without a window. Only the most recent source's watermarks are retained.

Mapped product updates scan the full source catalog, check source variations before processing each page, and write only the selected fields that differ. A variation can change independently of its parent timestamp. Older product watermarks remain readable in saved reports. Close any older paused product-update run through recovery and preview a fresh scan.

Catalog and customer modules scan the source. Reviews are explicit CSV exports with a stable source review ID for external deduplication. Existing orders with lifecycle differences remain reconciliation exceptions by default. A separate experimental opt-in can record a full missing historical manual payment with the original processed date only on an already mapped, exactly matching unpaid order with no transactions, no refunds and matching fulfillment, currency and outstanding balance. It omits the amount argument for non-Plus stores and verifies the resulting transaction. A separate lifecycle option is restricted to Shopify partner development stores. It can reconcile an exactly matched unpaid cancellation, complete single-location merchant-managed fulfillment or one missing offline refund with a verified manual payment parent. Other cases remain review-only, including all production-store lifecycle writes. Merchant-managed fulfillment permission must be approved. No customer notifications, restocking or live payment gateway refunds are requested. A complete product scan reports mapped destination products absent from the source without deleting or archiving them. Phone-only creation requires a valid international phone. Ambiguous phone matches require review. Nothing is deleted automatically.

Review exports use Judge.me template columns and mark the reviews pending. Review identities and revisions stay in a separate non-PII manifest. Load manifests for successfully imported batches into StoreClone to skip unchanged reviews and flag edits for review. Manifests are kept in memory and must be loaded again when resuming. Judge.me CSV imports preserve the review date and cannot transfer a verified-buyer badge. Existing coupons are reconciled by source identity and exact code. The optional update path modifies inactive, unused, store-wide amounts and usage limits. Restricted, activated, renamed or unmapped discounts require review.

In **Additional data → Coupons**, enter up to 25 exact WooCommerce coupon IDs to preview a selected batch. StoreClone checks source records and Shopify code ownership again before creating the selected inactive coupons. The scheduled start keeps them inactive, and their full WooCommerce expiry timestamp is retained as metadata for activation review.

Change windows include the UTC start and exclude the UTC end. Earlier order timestamps remain readable in reports. A fresh unwindowed reconciliation is required before they can seed a new window. Paused runs created before the current order or WordPress original-byte checks need a fresh preview after closing the checkpoint through StoreClone's recovery flow.

## Checkpoints and recovery

Private Shopify AppInstallation metafields hold bounded summaries, safe configuration, hashed source-page fingerprints and compare-and-set write claims. An opted-in connection is encrypted separately with a key derived from your passphrase. Checkpoints exclude credentials, raw customer/order data, authorization confirmations and reviewer/experimental consent. Product and collection identities use app-owned metafields.

**Resume saved full migration** restores settings. Reuse the unlocked connection for the same source or reconnect. Review the preview and consent options, and confirm again. Source fingerprints detect changed content and shifted pagination even when counts are unchanged. A full run can resume its own never-dispatched catalog rows. Uncertain writes and unrelated sessions remain blocked for reconciliation. Captured destination field values protect mapped updates against concurrent edits.

Checkpoints created before the November 30, 2026 audit remain readable but cannot use the stronger resume path. Inspect pending writes, close the old checkpoint and make a fresh preview. Imported records remain in Shopify and source mappings protect against duplicate creation.

The extension processes work in the foreground. Closing it stops further processing; saved checkpoints support later authorized continuation. The 500-record catalog journal and source-page ceilings are safety bounds, not production throughput benchmarks.

## Development and verification

Use Node.js 24. From the repository root:

```sh
npm ci --ignore-scripts
npm test
npm run preflight:hosted -- --syntax-only
npm ci --prefix shopify-hosted
npm --prefix shopify-hosted run check:bundle
npx playwright install chromium
npm run test:ui
node scripts/test-hosted-ui.mjs
```

For a focused hosted test, include its native-host locale fixture:

```sh
node --import ./test/helpers/hosted-runtime.mjs --test test/hosted-resume-boundaries.test.mjs
```

The hosted browser test exercises the packaged release bundle with mocked Shopify host services and APIs. It covers routes, selection, confirmation, checkpoints, full migration and report downloads. The separate root UI test covers the optional server implementation. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to use an existing Chromium binary.

Edit shared UI copy and diagnostics in `shopify-hosted/locales/en.default.json`. The build emits each extension's native locale separately from JavaScript. The bundle gate validates referenced locale keys, application configurations and the 64 KiB compressed limit. Do not import the locale JSON into runtime code.

For live **read-only** schema/scope verification, privately configure `STORECLONE_HOSTED_TEST_SHOP` and `STORECLONE_HOSTED_TEST_TOKEN` for an authorized development installation, then run `npm run preflight:hosted`. Never put tokens in source control or chat. This check does not execute imports.

## Build and release

From `shopify-hosted/`:

```sh
npm ci
npm run check:bundle
npm run build
```

The default configuration serves the existing Lavishta.com custom app; `--config gear-and-go` serves the other existing registration. Preserve their client IDs and extension UID. App Home UI extensions use custom distribution; public App Store distribution is outside this model.

The main-only **Prepare Shopify-hosted app release** workflow builds and stages an **unreleased** version with an app-scoped service token from the matching GitHub environment. It does not automatically release or permit configuration/extension deletion. Complete [the release gates](docs/RELEASE-GATES.md), inspect the staged version and release it in Shopify Dev Dashboard. Merging into `main` alone does not update installed stores.

Only Preact ships as a runtime dependency. Shopify CLI, the extension SDK, esbuild and Terser are pinned build tools. CI audits runtime dependencies at moderate severity and the full toolchain at high severity; development-only moderate advisories are reported separately.

## References

- [November 30 audit](docs/AUDIT-2026-11-30.md)
- [Shopify-hosted release gates](docs/RELEASE-GATES.md)
- [Optional server implementation](docs/LEGACY-SERVER.md) and [historical server gates](docs/LEGACY-SERVER-RELEASE-GATES.md)

The original root Node/SQLite implementation is retained as a separate reference. Its Docker, queue, synchronization and billing setup is not part of the active Shopify-hosted deployment.

### Migration verification

The `hosted-scale` CI job runs `npm run benchmark:hosted` against generated synthetic pages and an in-memory Shopify checkpoint API. It covers 132k customers, 198k orders and a 100,001-row paused/resumed refund archive. Run the separate protected **Validate hosted development-store API** workflow using authorized development-store credentials, then complete the live fixture checks in [release gates](docs/RELEASE-GATES.md). Neither the scale job nor read-only preflight is a production throughput certification.

The catalog metadata option preserves a narrow set of Google for WooCommerce product attributes (brand, MPN, GTIN, color, material, pattern and size) as inert WooCommerce metafields on newly imported products and eligible variations. The source's existing native barcode remains unchanged. Unknown plugins, internal sync state and credentials are never copied generically. Existing mapped-product metadata updates require a separate explicit review. Existing-order manual payments are also development-store-only until live verification; they share the lifecycle source/line/amount guards.
