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

## Shopify-native merchant interface

The embedded UI uses Shopify App Bridge and the stable Polaris 2 web-component CDN (`polaris-2.js`). Home, Imports, Import history, Schedules and Settings are native admin navigation destinations. The import wizard separates source, record selection, mapping and review; Shopify tables provide responsive list layouts, selection/filtering, pagination, status badges and loading states. Maps use structured editors (taxonomy destination IDs remain an advanced manual field). The native confirmation overlay protects import, rollback, stop, resume, schedule and connection actions. Existing server-side rules and job endpoints are preserved. Run `npm run test:ui` after `npx playwright install chromium` to test the workflow with mocked API responses in Chromium; no Shopify store is modified. A real embedded development-store visual/accessibility test and Shopify Built for Shopify review remain separate release requirements.

## Catalog workspace

Source catalogs now retain tenant-scoped, revisioned draft selections and mapping rules. Shopify App Bridge's contextual Save Bar is used for unsaved changes; explicit save/discard actions remain available. A saved draft never retains the rights or currency confirmation. The resource explorer separates Products, Collections, Brands, Categories, Media and Menus, with dedicated product/collection detail pages, group-level product selection, media grid/list views and banner metadata/order editing. Preview conflicts support individual exclusions, narrowed fields and explicit destination products chosen through Shopify Resource Picker. All changes require a newly generated server preview and explicit import confirmation. Persistent operation URLs and checkpoint summaries make jobs reopenable. Imported banner content can be exported and opened in the Shopify theme editor; merchant must configure/save the theme block. No automatic theme publication. Media previews allowlist Shopify CDN images; other authorized raster images are uploaded via the existing staged media flow but have placeholders until imported. Live Shopify UI, Resource Picker, Save Bar and theme-editor verification are still required.
