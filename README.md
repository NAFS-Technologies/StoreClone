# StoreClone · NAFS Technologies

**Development release (0.1.0), not yet production-certified.** An embedded Shopify app for merchants who own or have permission to reuse a source catalog. Paste a source URL or pair an authorized Shopify store, scan, select records, configure destination mappings and overrides, preview, and explicitly confirm an import.

## Run locally / deploy

1. Create a Shopify app in the Dev Dashboard and a development store. Enable embedded app, managed installation and the scopes in `shopify.app.toml`. Set the app URL and webhook URLs to your HTTPS endpoint, replace the client ID, and deploy the app configuration with Shopify CLI.
2. Copy `.env.example` to `.env`. Populate `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `APP_URL`, and a persistent random 32-byte `ENCRYPTION_KEY` (e.g. `openssl rand -hex 32`). Never commit credentials.
3. Use Node.js 24: `npm install`, `npm test`, then `node --env-file=.env src/server.mjs`. Or run `docker compose up --build -d` behind an HTTPS reverse proxy. Persist the data volume and encryption key. The HTTP port is intentionally bound to loopback in Compose.
4. Install/open StoreClone from the destination Shopify Admin. The app verifies App Bridge ID tokens, exchanges them for encrypted expiring offline tokens and refreshes those tokens as needed.
5. For an authenticated source, install the same app on the source, open it there, generate a one-time destination-specific pairing code, and redeem it in the destination. Revoke pairing from either store when needed.
6. Scan the public URL or authorized source, select individual products/collections/assets, set mappings and price adjustments, confirm rights and currency, review conflicts, and approve the immutable preview. New products are drafts; collections are created unpublished.
7. Review submitted and review-required records in history. Shopify processes images asynchronously; inspect the actual Shopify catalog and Files after import. Download JSON reports. Never blindly rerun an interrupted import; scan and preview again first.

## Implemented

- Public homepage, product and collection URL discovery via exposed storefront JSON, plus heuristic homepage media candidate discovery. No password, anti-bot, or access-control bypass.
- Authorized catalog discovery, including taxonomy, SEO, variants, inventory available quantities, unit cost and collection membership. Source-store pairing is explicit and destination-bound.
- Catalog selection and individual exclusions, collection/media checkboxes, source/destination mappings, SKU prefix, price adjustment and reusable presets.
- Existing-product matching by persisted source ID, exact handle, SKU or barcode; conflict exclusion for ambiguous matches.
- Draft product creation via GraphQL productSet, with images, variants, vendor/type/tags, taxonomy and supported metadata. Explicitly mapped stock/cost on new and matched existing variants, with compare-and-swap stock safety.
- Selected scalar field updates, non-destructive matched variant updates, skip/duplicate options, manual collection creation and additive membership. No existing variant deletion or existing image replacement. Per-variant price, compare-at price, SKU, barcode and shipping controls, user-specified currency multiplier, portable product/variant/collection metafields with digest checks and mapped product references, supported automated collection conditions, and guarded rollback of verified existing-product values.
- Optional Shopify Files import of discovered Shopify CDN image candidates; portable result report with banner metadata. Theme block included for merchant-driven reuse of imported files.
- Persistent single-process SQLite queue, checkpoints, history, idempotent confirmation, cancellation of queued jobs, encrypted shop tokens, signed webhooks, SSRF protections, sanitized descriptions.
- Docker deployment files, development tests, and CI workflow.

## Safety and limitations

Public URLs do not expose exact stock, costs, private fields or unpublished products. Product and collection endpoints may be unavailable or incomplete. Authorized public raster media from external CDNs is supported through staged uploads; protected and unsupported formats remain excluded. Supported legacy tag/title/type/vendor conditions can be converted to modern collection sources; other collections fall back to manual memberships. Collections use the current compatible legacy GraphQL mutation arguments; migrate to the new collection source model before deprecation removal. Inventory import sets available quantities at explicitly mapped locations; source quantities may have changed by execution. Existing variant structure is preserved and selected image append retains existing media; exact stock updates require explicit mapping and expected destination quantities. No customer, order, payment or private theme data is accessed. The app does not overwrite or publish theme files.

The initial backend intentionally uses Node.js, SQLite and a single-process queue rather than the eventual PostgreSQL/Valkey/worker stack. Do not run multiple replicas against the same database. 50k-product performance, Shopify GraphQL schema compatibility, live token exchange/refresh, staff authorization, app distribution, review and install flows are **not certified until validated in real development stores**. No claim of lossless migration or successful execution against live stores is made. Rollback does not delete new records or restore media/metafields/collections; advanced rule conditions, metafield definitions, metaobjects, videos, complete automated synchronization, billing and multi-worker operations remain outstanding. See `docs/RELEASE-GATES.md`.

## Tests

`npm test` runs local unit/integration tests with mocked Shopify and source responses. `npm run check` also checks the application entry points. GitHub Actions installs dependencies and runs these checks. Mock tests do not replace live Shopify sandbox validation. Use a fresh development store for the first end-to-end import, and take a backup before any production migration.

## Storefront content iteration

Optional discovery now includes responsive desktop/mobile candidates, slide grouping, headings and CTAs plus public/authorized navigation. Supported raster images are downloaded with DNS-pinned SSRF checks, staged through Shopify, deduplicated by tenant-scoped content hash, and checked for processing readiness. Existing product images may be appended while retaining existing file IDs; replacement is still intentionally unavailable. Navigation is recreated only as new `storeclone-*` menus and only mapped source product/collection or home/catalog destinations are retained. Export a content package and apply it using the slider block in an unpublished theme. No theme file is overwritten. Additional scope: `read_online_store_navigation`, `write_online_store_navigation`. Live testing is still required; unsupported image formats and asynchronous processing failures are reported.

## Durable jobs and recurring previews

The SQLite worker uses a renewable exclusive database lease. Each import operation is checkpointed separately before and after execution; after a crash or safe stop, an operator may continue remaining operations without replaying completed or uncertain writes. Uncertain writes must be inspected and re-previewed. A scheduled authorized-source scan creates an incremental preview only; it never writes stock or products unattended. Pause/resume schedules, manually trigger a preview, and approve changes in import history. Destination switching opens the authorized destination's own Shopify Admin context. A synthetic 50,000-record ledger test covers local checkpoint storage, not live Shopify throughput. Single-host SQLite remains the deployment constraint; distributed PostgreSQL/Valkey, bulk JSONL and full live load testing are not yet completed.

## Live Shopify preflight

Run `npm run preflight:shopify` with `STORECLONE_TEST_SOURCE_SHOP`, `STORECLONE_TEST_SOURCE_TOKEN`, `STORECLONE_TEST_DESTINATION_SHOP` and `STORECLONE_TEST_DESTINATION_TOKEN` set in a private local environment. Use two distinct authorized development stores. The check performs only read-only API requests: verifies API version, shop identity, installation scopes, and validates the actual application GraphQL documents against each store's introspected schema. Tokens and raw shop data are not printed. This is a prerequisite, not proof that installation, writes, reconciliation, theme activation or review gates pass. See `docs/RELEASE-GATES.md`.


## WooCommerce catalog migration

Choose **WooCommerce** as the source platform and enter the canonical HTTPS WordPress installation URL and a dedicated WooCommerce REST API key with Read permissions (WooCommerce → Settings → Advanced → REST API). The API user must be able to read products, categories and the currency setting. Credentials are encrypted in the job queue for up to one hour, removed when consumed or cancelled, and never returned in job responses. Only GET requests are made, and authenticated requests cannot follow redirects. Revoke the key in WooCommerce when migration is finished.

The adapter imports simple and variable product catalogs, descriptions, prices and active sale comparison prices, SKU/GTIN, images, native brand/vendor data, tags, direct category memberships and brand collections. Exact tracked quantities require mapping WooCommerce stock to a Shopify location. New products are drafts; unsupported product types, wildcard/duplicate variants, disabled variants and ambiguous shared parent stock are reported rather than silently converted. WooCommerce category hierarchy is flattened into manual collections. Theme/banner discovery is optional and heuristic; the theme itself is not copied. The sample option previews up to 20 eligible selected products and skips existing products without creating collections or homepage assets. Review and explicitly confirm to write the sample. Reopen the scan from Import history to configure the full migration.

Customers, historical orders/refunds, reviews, coupons, WordPress pages/blogs, redirects, plugin-specific metadata, cost, passwords and continuous WooCommerce sync are not supported by this catalog adapter. Do not treat it as a full operational store migration. Test on a development store before importing live catalog data; review availability, currency, tax settings, mappings and images before publication.


### Additional WooCommerce data (experimental, disabled for protected data by default)

Use **Additional WooCommerce data** after importing the catalog. The app requests optional Shopify scopes. Customer and historical order migration requires Shopify protected customer data approval, historical order access, deployment of the optional scopes, and ENABLE_WOO_HISTORY=true. Do not enable on a production store without privacy and development-store verification. Customer and order payloads are encrypted in temporary per-record snapshots, excluded from reports, deleted after processing or expiry, and purged on customer redaction/data requests or uninstall. Reports contain counts and generic reconciliation reasons; source identity claims are HMAC-based. Customer requests still require a merchant privacy workflow.

Customers are created only if no exact email match exists; existing profiles are preserved. Supported orders preserve dates, net line totals, shipping, taxes, explicit paid dates, COD gateway labels and completed status. Historical paid transactions are recorded, not charged; inventory is bypassed, receipts disabled, and third-party automations must be paused. Orders with refunds, cancelled/failed/custom states, fees, non-reconciling totals, currency differences or ambiguous prices are excluded for manual reconciliation. Existing order/customer records are not overwritten. Historical discounts are reflected in net prices with original discount metadata; they are not reconstructed as live promotions. Product links are resolved only from prior product mapping and exact SKU (or single simple variant). Unmapped items remain historical custom lines. Source/order snapshots are paginated, bounded to 200,000 records per entity, checkpointed per record, and never automatically retry uncertain writes. This is not a claim of 200k load-test validation. The order-only UTC modified-after filter supports another read-only change-window preview; prior records are skipped, not updated. Supported simple coupons are created with a future start date (2099) so nothing goes live accidentally; restricted/used/expired coupons are excluded.


### Content and SEO migration

The additional-data panel supports public WordPress REST pages and posts (unpublished, sanitized HTML; posts target an existing Shopify blog handle and use a clearly labeled imported-author placeholder). The original author, theme blocks, featured images, internal link rewriting and WordPress plugins are not automatically recreated. Product 301 redirect creation is available only for already-mapped active Shopify products; same-origin canonical source paths are validated and existing redirects are preserved. Category hierarchy can be selected as a separate new Shopify menu, capped at supported nesting/size. Recognized Yoast and Rank Math SEO fields, WooCommerce short descriptions and known cost-of-goods metadata may be selected in catalog import. Arbitrary metadata is not copied. Product reviews need a compatible review-app import, and are not currently written to Shopify. 


### Review and refund exports

Select reviews or refund reconciliation separately from native Shopify writes. These export-only previews require the protected-data switch and explicit authorization. Approved reviews with mapped destination products are exported in batches of 500 as Judge.me-template CSV with pending moderation (`curated=not-yet`); reviewer names and emails are omitted and reviews are not marked verified. Import these files through the merchant-selected Judge.me review app after reviewing them. Review text can contain personal data; do not enable without privacy review. Refund archive exports preserve source order number/ID, currency, order total, recorded refunded amount and refund IDs; they do not create Shopify Refund objects or trigger payment actions. Refund history still requires native reconciliation before claiming full financial migration. Data request fulfillment, protected access approvals, privacy review, and live API verification remain production release gates.
