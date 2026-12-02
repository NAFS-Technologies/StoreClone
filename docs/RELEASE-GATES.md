# Shopify-hosted StoreClone release gates

These gates apply to the active `shopify-hosted/` App Home and native audit extensions. The [optional server implementation has separate requirements](LEGACY-SERVER-RELEASE-GATES.md).

## Build and automated verification

- Install dependencies from both lockfiles; pass syntax preflight, unit/integration tests and both browser workflows.
- Validate native locale references and the compressed size of each extension.
- Build the release bundles with `npm run build` in `shopify-hosted/` for browser verification. Stage with `npm run deploy -- --no-input --no-release` from the release checkout. Its predeploy build emits both the bundles and each extension’s native locale file in that checkout.
- Pass the runtime security gate and high/critical build-tool gate; record development-only moderate advisories.
- Stage from `main` with the release workflow or authorized CLI using `--no-release`; inspect configuration and extensions before release.

## Authorized development-store validation

- Validate actual API 2026-10 schema/scopes with `preflight:hosted` against authorized development installations.
- Verify offline direct access, protected customer data and historical-order permissions. Limit app access to trusted migration administrators.
- Test native desktop/mobile rendering, navigation, labels, keyboard behavior, confirmation, loading and CSV downloads. Mocked browser tests are not native-renderer certification.
- Use controlled Shopify/WooCommerce fixtures with real source CORS and read-only keys. Production records are not test fixtures.

## Data fidelity and recovery

- Test simple/multi-variant products, SEO, categories/brands, cost, shipping/tax flags, inventory/backorders, weights, media and empty collections.
- Test explicit mapped fields and additions. Concurrently edit captured destination values and verify that stale writes stop; verify inventory compare-and-set.
- Preview a mapped product whose price and stock already match. Change the stock on one destination variant and verify that confirmation reports a conflict. Confirm that the approved update writes only changed stock and that a fresh replay writes none.
- Link an existing development product and verify that replay leaves one source identity on the same Shopify product. Test a duplicate SKU, conflicting identity and changed WooCommerce variation before running the incremental update preview.
- Preview one mapped category. Verify the member counts, skip private products, hold unmapped products and confirm that only the approved additions appear in the existing collection after replay.
- Run the read-only catalog audit with collections enabled. Verify exact member identities, including a same-count replacement, and report private products, unmapped members, automatic rules and Online Store publication separately.
- Compare a sampled Shopify import against its public source. Verify exact source markers, uncertain legacy candidates, changed variants and collection members, and no missing-record claims for products outside the sample. Leave private inventory, media identity, and unavailable public memberships unverified.
- Test customer identity after email changes, conflicting identities, missing fields and addresses. Existing profile values and consent must remain intact.
- Shopify drops Bangladesh district text and codes on customer address writes. Verify the default hold for customer creation, address merges and customer CSV preparation. Test opt-in new customer creation with a known WooCommerce district, exact native address and default billing readback, app-owned district and role readback, duplicate replay and uncertain response recovery. Audit metadata separately from native addresses. Verify historical order addresses and checkout separately.
- Verify that the bulk customer scan completes for its starting ID range when new accounts register. Hold the export if any account in the starting set is missing from the scan.
- Test paid/COD/unpaid orders, discounts, taxes, financial/fulfillment states, gross receipts, refunds, net payments, currencies and dates. A conflicting current customer profile must stop before mutation.
- Verify each native payment and refund against its source amount, currency, gateway and processed time. Change a transaction while keeping the total unchanged and verify that the audit reports a difference. Compare the source completion time with Shopify's order close time separately from the creation time of its fulfillment record.
- Verify order lines against WooCommerce product and variation IDs, SKU, Shopify selected options and source line attributes. Check previously imported orders again at confirmation and verify that changed or missing records enter review.
- Run the read-only Orders audit against a large fixture with sparse Shopify matches. Verify one CSV row per source order, exact candidate reads, independent billing and variant verdicts, snapshot drift detection and zero Shopify mutations.
- Verify billing and shipping separately for a single-name WooCommerce customer. Confirm both native addresses survive order creation and replay, and verify that audit exports contain match status without the address values.
- Validate terminal-order options separately without real money. Cancellation may affect only freshly created, verified zero-payment orders without restock or notification. Historical refund transactions must reconcile; keep experimental mode off until validated.
- Verify content/media, hierarchy menus, redirects, reviews, Unicode exports and configuration handoffs.
- Run the WordPress content and media audits against native Shopify records. Verify draft publication, inline image associations, and playable native video renditions. Confirm a changing rendered source record enters review while other records finish. Verify redirect storage separately from public delivery.
- Read back newly saved Shopify pages and articles and verify the approved title, handle, body, draft status and article summary. Check native store policies, theme-rendered pages and inline image dependencies separately before publishing.
- Pause inside catalog batches, source pages and CSV acknowledgement. Reconnect from another session and resume. Change source content or page identities without changing total counts; recovery must stop.
- Simulate lost responses and stale claims. Uncertain writes remain blocked and completed records are not recreated.
- Test old checkpoints: reports remain readable, unsafe legacy resume is rejected, and closing a reconciled checkpoint preserves destination data.

- Test opt-in manual payment recording on an imported unpaid order with matching source/destination financial and fulfillment state, exact outstanding balance and no authorizations/transactions; confirm historical processed date, no charge or receipt, and lost-response handling. Test rejected partial, refunded, changed, fulfilled-mismatch and ambiguous records. Keep this option off until live development-store verification passes.
- Verify missing-source product reports without deletion, customer notes and destination received/refunded/net totals in order reconciliation CSVs.
- Test incremental change-window overlap, no advancement on gaps/review/demo/interruption, source switching, and phone-only identity conflicts. Verify review source IDs in the selected destination review app before deduplicating or importing repeated exports.

- Validate the development-only lifecycle paths with synthetic orders: exact source identity and line matches, single-location fulfillment, no notification, no restock, no third-party action, no live gateway refund, backdated offline refund, and uncertain-response recovery. The merchant bundle omits these experimental repair writes. Development source tests retain the development-store guard.
- Before importing WordPress pages or articles with inline images, verify that the Media module has imported the corresponding attachments to Shopify Files. Check the draft's exact image references and alt text, and confirm a changed or missing file holds the draft for review.
- Verify WooCommerce homepage, shop, cart, checkout and account routes in Shopify's native storefront. Check template-backed page matches and compare written policies in Shopify Settings before publishing any policy drafts.

- Verify review manifests using imported CSV batches: same destination, unchanged/edited reviews, invalid files, non-PII storage, and resume with the same manifests. Verify official review-app import and review date/media presentation.
- Verify stable coupon source tags and scheduled-only amount/usage updates, including code conflicts, changed eligibility, activation, concurrent edits, and lost responses. Never test live active discounts.

## Scale and cutover

Measure representative live throughput, memory, rate limits and long foreground runs. Synthetic tests/page ceilings do not certify large-store capacity. Freeze source/destination during cutover and pause external order automations as appropriate. Re-scan changes, inspect all exceptions/totals, save exports and verify asynchronous media/memberships before publishing. Configure checkout, review apps and theme placement explicitly.

## Evidence boundaries

A successful build, green CI and inspection of an older installed version are separate evidence. Record the exact version/store used for live verification. A submitted mutation becomes verified only after reconciliation; a merged PR does not mean installed stores are updated.

## Repeatable scale benchmark and development preflight

Run `npm run benchmark:hosted` (Node 24). The CI scale job processes 132,000 synthetic customers and 198,000 synthetic orders through the actual paged normalization path and 100,001 refund-archive rows through the full checkpointed export path, including pause/resume. It reports retained heap samples, elapsed time and source-read count. It does not simulate real Shopify writes, API latency, external automations or rate limits, and the Node heap measurements are not Shopify browser measurements.

For the read-only live API gate, configure the GitHub environment `storeclone-development` with required reviewers, main-branch deployment restriction, variable `STORECLONE_HOSTED_TEST_SHOP` (a partner development shop's myshopify.com domain), and secret `STORECLONE_HOSTED_TEST_TOKEN` (an authorized token from that development installation). Run **Validate hosted development-store API** from Actions on main. The preflight refuses a non-development or mismatched shop, verifies the pinned API version, validates granted scopes and introspects the GraphQL schema. It performs no mutations and prints no tokens or customer data. Do not add real store credentials to source code.

After the API gate passes, install the exact release version in a development store, use synthetic WooCommerce fixtures, and complete the write/side-effect cases above. Shopify documents a five-order-per-minute creation limit for trial/development stores: https://shopify.dev/docs/api/admin-graphql/latest/mutations/orderCreate. Do not use that rate or the synthetic benchmark rate to predict paid-store migration duration. Measure a representative authorized migration separately. The extension remains foreground-only.

- Verify allowlisted Google for WooCommerce product and variation attributes (brand, MPN, GTIN, color, material, pattern, size) as inert `woocommerce.google_product_attributes` JSON metafields; never copy Google IDs, synchronization credentials/state or unrelated plugin metadata. Existing-product metadata remains a separate targeted mapping review.
- The historical manual payment option now shares the development-store-only lifecycle guard, verifies imported source ID and original lines, and requires a verified manual SALE transaction with the original amount/date. Keep production lifecycle writes disabled until live fixture verification and separate release approval.
