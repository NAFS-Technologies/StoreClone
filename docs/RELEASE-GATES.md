# Shopify-hosted StoreClone release gates

These gates apply to the active `shopify-hosted/` App Home extension. The [optional server implementation has separate requirements](LEGACY-SERVER-RELEASE-GATES.md).

## Build and automated verification

- Install dependencies from both lockfiles; pass syntax preflight, unit/integration tests and both browser workflows.
- Validate native locale references and the compressed bundle ceiling.
- Run Shopify CLI builds for the chosen existing configurations.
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
- Test customer identity after email changes, conflicting identities, missing fields and addresses. Existing profile values and consent must remain intact.
- Test paid/COD/unpaid orders, discounts, taxes, financial/fulfillment states, gross receipts, refunds, net payments, currencies and dates. A conflicting current customer profile must stop before mutation.
- Validate terminal-order options separately without real money. Cancellation may affect only freshly created, verified zero-payment orders without restock or notification. Historical refund transactions must reconcile; keep experimental mode off until validated.
- Verify content/media, hierarchy menus, redirects, reviews, Unicode exports and configuration handoffs.
- Pause inside catalog batches, source pages and CSV acknowledgement. Reconnect from another session and resume. Change source content or page identities without changing total counts; recovery must stop.
- Simulate lost responses and stale claims. Uncertain writes remain blocked and completed records are not recreated.
- Test old checkpoints: reports remain readable, unsafe legacy resume is rejected, and closing a reconciled checkpoint preserves destination data.

- Test opt-in manual payment recording on an imported unpaid order with matching source/destination financial and fulfillment state, exact outstanding balance and no authorizations/transactions; confirm historical processed date, no charge or receipt, and lost-response handling. Test rejected partial, refunded, changed, fulfilled-mismatch and ambiguous records. Keep this option off until live development-store verification passes.
- Verify missing-source product reports without deletion, customer notes and destination received/refunded/net totals in order reconciliation CSVs.
- Test incremental change-window overlap, no advancement on gaps/review/demo/interruption, source switching, and phone-only identity conflicts. Verify review source IDs in the selected destination review app before deduplicating or importing repeated exports.

- Validate the development-only lifecycle paths with synthetic orders: exact source identity and line matches, single-location fulfillment, no notification, no restock, no third-party action, no live gateway refund, backdated offline refund, and uncertain-response recovery. Production lifecycle writes must stay gated until verified and reviewed separately.

- Verify review manifests using imported CSV batches: same destination, unchanged/edited reviews, invalid files, non-PII storage, and resume with the same manifests. Verify official review-app import and review date/media presentation.
- Verify stable coupon source tags and scheduled-only amount/usage updates, including code conflicts, changed eligibility, activation, concurrent edits, and lost responses. Never test live active discounts.

## Scale and cutover

Measure representative live throughput, memory, rate limits and long foreground runs. Synthetic tests/page ceilings do not certify large-store capacity. Freeze source/destination during cutover and pause external order automations as appropriate. Re-scan changes, inspect all exceptions/totals, save exports and verify asynchronous media/memberships before publishing. Configure checkout, review apps and theme placement explicitly.

## Evidence boundaries

A successful build, green CI and inspection of an older installed version are separate evidence. Record the exact version/store used for live verification. A submitted mutation becomes verified only after reconciliation; a merged PR does not mean installed stores are updated.
