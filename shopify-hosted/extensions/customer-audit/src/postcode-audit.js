import {adminQuery} from '../../app-home/src/admin.js';
import {verifyAccess} from '../../app-home/src/additional.js';
import {checkStop, customerCohort} from '../../app-home/src/customer-bulk.js';

const FIELDS = 'id,billing.country,billing.state,billing.postcode,shipping.country,shipping.state,shipping.postcode';
const DISTRICT = /^BD-(0[1-9]|[1-5]\d|6[0-4])$/;
const newGroup = () => ({addresses: 0, fourDigit: 0, missing: 0, invalid: 0});

export async function prepareBangladeshPostcodeCoverage(conn, {query = adminQuery, fetcher = fetch, progress = () => {}, stop = () => false} = {}) {
  checkStop(stop);
  const shop = await verifyAccess(query, 'customers_audit');
  const groups = {dhaka: newGroup(), outside: newGroup(), unknown: newGroup()};
  const observed = new Map();
  let sourceCustomers = 0;
  for await (const {rows, total} of customerCohort(conn, fetcher, stop, FIELDS)) {
    for (const row of rows) {
      for (const address of [row.billing, row.shipping]) {
        if (typeof address?.country !== 'string') throw Error('WooCommerce did not return the expected billing and shipping fields.');
        if (address.country.trim().toUpperCase() !== 'BD') continue;
        const district = typeof address.state === 'string' ? address.state.trim().toUpperCase() : '';
        const region = district === 'BD-13' ? 'dhaka' : DISTRICT.test(district) ? 'outside' : 'unknown';
        const group = groups[region];
        group.addresses++;
        const postcode = typeof address.postcode === 'string' ? address.postcode.trim() : '';
        if (address.postcode == null || typeof address.postcode === 'string' && !postcode) group.missing++;
        else if (!/^[1-9]\d{3}$/.test(postcode)) group.invalid++;
        else {
          group.fourDigit++;
          if (region === 'unknown') continue;
          if (!observed.has(postcode)) observed.set(postcode, {dhaka: 0, outside: 0});
          observed.get(postcode)[region]++;
        }
      }
      sourceCustomers++;
    }
    progress(sourceCustomers, total);
  }
  checkStop(stop);
  const current = await verifyAccess(query, 'customers_audit');
  if (current.myshopifyDomain !== shop.myshopifyDomain) throw Error('The Shopify destination changed during the postcode audit.');
  checkStop(stop);
  const overlap = {postcodes: 0, dhakaAddresses: 0, outsideAddresses: 0};
  for (const {dhaka, outside} of observed.values()) {
    if (!dhaka || !outside) continue;
    overlap.postcodes++;
    overlap.dhakaAddresses += dhaka;
    overlap.outsideAddresses += outside;
  }
  return {shop, sourceCustomers, groups, overlap};
}
