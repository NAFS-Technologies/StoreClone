# Release gates

## Gate A — functional development-store validation

- Install into two fresh development stores; verify App Bridge, token claims, managed install, offline exchange and refresh, source pairing/revocation and HMAC webhook delivery.
- Test actual storefront endpoints on stores using current themes, market currency, pagination, password-protected stores and unavailable collections.
- Validate all GraphQL documents against API 2026-10 and execute real imports (simple/default variant, three options, multi-variant, collection membership, images, SEO, taxonomy, inventory/cost/location mapping).
- Re-scan destination after mutation; reconcile actual fields and media status. Check draft/unpublished behavior. Test repeated confirmation, stale preview, partial mutation failures and process interruption.
- Confirm least-privilege staff behavior and shop deletion; verify public app security/compliance requirements.
- Test embedded mobile/desktop UI, keyboard workflow, accessible labels and confirmation dialog.
- Confirm theme block installs and renders in an unpublished Online Store 2.0 theme.

## Gate B — fidelity and control

- Stable bulk JSONL discovery and imports; performance and memory tests at 5k, 20k, 50k products.
- Precise field-level variant overrides, full safe variant creation/update, image append/replace, cost and stock update with compare-and-set, per-field before/after diff, durable compensating rollback with post-write concurrency guards.
- Automated collection conditions using current collection source schema; metafield definitions and reference remapping, metaobjects, variants >250, shipping/tax, video and 3D media, navigation and rich content.
- Staged media download/upload, content hashes, image reconciliation, linked image handling, theme-aware slider/banner mapping and destination preview.
- Connected-store destination picker via explicit authorization without cross-tenant access, location and taxonomy selectors, currency handling and optional publishing with exact channel selection.

## Gate C — production architecture

- Migrate queue/database to PostgreSQL and Valkey-backed workers, tenant-scoped rate limiting, job leasing, safe resumability/retries, cancellation, job progress and reports.
- Add retention policy, source link revocation cleanup, credential rotation and backups, observability, secure deployment, abuse prevention, load tests and disaster recovery.
- Validate policy and IP/content permission workflows, accessibility, Shopify App Store listing/billing, terms and privacy policy. No public release before gates pass.

## Intentional boundaries

No password or anti-bot bypass, no third-party paid-theme cloning, no unlicensed media reuse, no access to orders/customers/payments, no automatic live theme changes, no automatic publishing of new products. Do not label a submitted GraphQL mutation as verified until destination reconciliation completes.

## Catalog fidelity iteration

Implemented portable product, variant and collection metafields, digest-based updates, explicit product-reference remapping, legacy simple automated rules converted to modern collection sources, user-supplied price conversion rate, independent variant fields, compare-and-swap stock updates, post-write verification and guarded rollback for supported existing-product scalar/variant/quantity fields. Do not claim full lossless fidelity: metaobject definitions/entries, non-product references, rich media, larger variant catalogs, image replacement and full rollback remain open. Live Shopify tests are mandatory.

## Durability iteration

Exclusive worker leasing, per-record import checkpoint ledger, interruption-safe continuation, safe stop, tenant daily/active quotas, source-authorized scheduled incremental previews, and explicit destination admin switching have been implemented. A 50k-record synthetic ledger test is included. Outstanding: true bulk JSONL discovery/ingestion, distributed workers and storage, live 5k/20k/50k benchmarks, managed billing, production App Store approval, and automatic scheduled writes (not enabled for safety).

## Preflight (read-only)

Run the credential-safe `npm run preflight:shopify` against two distinct development shops, using authorized Admin API tokens in a private environment. It verifies API version and access scopes, collects the actual statically resolvable `api.gql` call documents and validates their syntax and schema against each store. A nonzero exit blocks release. It does not execute mutations, test merchant session/token exchange, staff authorization, webhook delivery, media uploads, or embedded UX. Record its result, then perform the complete Gate A fixture migration and reconciliation; never use production stores as test fixtures.

## Workspace UI iteration

Native catalog views, detail pages, persistent drafts and save bar, per-product conflict choices, resource picker, banner metadata and ordering, onboarding progress and persistent operations routes have been implemented. Drafts preserve source snapshots, not live stock. Individual fields cannot widen global selected fields; a new preview and explicit confirmation are required. Complete embedded browser QA, accessibility verification, native picker permissions and theme-editor activation before production. Background notifications and automated retry of uncertain writes are not enabled; use history and fresh preview for recovery.

## Control center and synchronization iteration

The server-backed application includes CSV and signed catalog-only backup sources, readiness checks, bulk rules, snapshot comparison and checkpoint-derived analytics. Automatic matched-product sync is opt-in and disabled by default until validated in Shopify development stores. Read-only Shopify App Pricing integration requires an approved public app, Partner credentials and configured plans; actual subscription enforcement, usage billing and commercial approval are not yet enabled. Compact catalog pagination and bounded checkpoint summaries reduce UI/network work, but PostgreSQL/distributed workers, Shopify Bulk API, full rollback, live load benchmarks, accessibility and production compliance remain release gates. The separate Shopify-hosted extension does not share the server-backed capabilities.

## Shopify-hosted edition release gate (no VPS)

- Verify `npm run check:bundle` in `shopify-hosted/`, dedicated hosted CI and runtime security audit. The legacy server browser smoke test is not a substitute for hosted App Home testing.
- Stage an unreleased version using the main-only `prepare-hosted-release.yml` workflow with a service account token scoped to the chosen app. The workflow must not permit configuration/extension deletion or automatically release.
- On a development store, grant product, Files, location and inventory scopes; verify app-owned product/collection definitions, direct Admin API online authorization, private AppInstallation metafield CAS and two-device recovery, including lost mutation responses and interrupted batches.
- Test Shopify public storefront and a merchant-controlled WooCommerce source with real CORS/read-only REST keys. Verify that no key is persisted; verify drafts, variant options, prices, stock and image readiness, collection-only memberships, mapped renamed handles, saved presets and guarded archive. Reconfirm permissions on each resumed preview.
- Verify foreground performance at 250 selected records; larger source scans and collections-only batches must remain responsive. The 50k selection test is synthetic and does not certify Shopify throughput. Do not claim full background or large-order migration under the hosted runtime.
- Review and release the staged app version only after these checks pass. The currently known moderate minimatch advisory is confined to build-only Shopify extension type-generation tooling; no forced SDK downgrade, no user-supplied glob processing in the hosted bundle. Track upstream patch.


## Unified hosted migration release verification (required, not yet certified)

- CI: hosted GraphQL syntax preflight, unit/integration tests, native route/browser checks, bundle size and security gates. Run live read-only hosted schema preflight against each authorized development installation. Confirm offline direct access and protected customer data/read_all_orders permissions; restrict app access to trusted migration admins.
- Prepare an unreleased app version using the existing main-only workflow and app-scoped credentials. No automatic release or production writes.
- Use a controlled WooCommerce fixture containing simple/variable products, different inventory/cost/weights, empty/nested categories, SEO, customers with two addresses, paid/COD/unpaid orders, unpaid failed/cancelled orders, full/partial refunds with dates, discounts, review images, WordPress pages/posts/media and redirects. Pause third-party automations. Compare every native write and CSV export against the source fixture. Test terminal orders separately with no real money: orderCreate recorded refund transactions must reconcile net/refund totals; cancellation must affect only newly created zero-payment orders and never restock or notify. If incompatible, leave the experimental mode off.
- Verify existing product scalar/variant update and inventory CAS against a concurrent edit, customer merge preserving existing values and marketing consent, historical order mismatch reporting, cutoff UTC filters, source drift, media readiness, collection memberships, navigation and duplicate/uncertain write handling. Check cancellation and refund records are not misrepresented as original-date native refunds.
- Run a demo first and then a complete foreground migration in two development stores. Measure 5k/20k/50k product selection and batches, 10k/100k/200k customer/order records, rate-limit behavior, memory and pause/restart. Development-store order throttles make production throughput a separate benchmark. Synthetic tests are not equivalent to a production-scale import.
- Freeze source/destination during final cutover, re-scan additions and changes, review all exceptions and order totals, preserve audit/refund files, manually configure shipping/tax and review apps, publish drafts only after reconciliation, then create redirects. Live release remains blocked until protected access, schema, fixture, merchant UX and throughput gates are evidenced.
