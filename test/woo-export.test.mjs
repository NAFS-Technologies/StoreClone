import test from 'node:test';
import assert from 'node:assert/strict';
import {refundArchiveRow,exportCsv} from '../src/woo-export.mjs';
test('refund archive preserves totals and rejects overrefunds',()=>{
 const o={id:1,number:'1001',currency:'BDT',total:'100.00',status:'refunded',refunds:[{id:3,total:'-30.00'},{id:4,total:'-20.00'}]};
 assert.equal(refundArchiveRow(o).refund_total,'50.00');
 assert.throws(()=>refundArchiveRow({...o,refunds:[{id:3,total:'-101.00'}]}));
});
test('Judge.me export has pending moderation column and escapes CSV/formulas',()=>{
 const csv=exportCsv('reviews',[{product_handle:'one',body:'=1+1, "text"',rating:5,curated:'not-yet'}]);
 assert.match(csv,/product_handle,title,body,rating,review_date,reviewer_name,reviewer_email,curated/);
 assert.ok(csv.includes("'=1+1,"));
 assert.ok(csv.includes('"not-yet"'));
});
