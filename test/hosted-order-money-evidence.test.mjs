import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeOrder} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';
import {prepareExactOrderMoneyEvidenceCsv} from '../shopify-hosted/extensions/order-audit/src/order-money-evidence.js';

const conn=connection('https://money.example.com','ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40));
const source=(id,overrides={})=>({
 id,date_modified_gmt:'2026-12-01T11:56:06',date_created_gmt:'2026-11-01T00:00:00',status:'pending',
 currency:'BDT',prices_include_tax:false,discount_total:'100.00',discount_tax:'1.00',
 shipping_total:'45.10',shipping_tax:'2.22',total_tax:'22.33',total:'1067.98',
 line_items:[{id:10,name:'Sensitive fixture item name',quantity:1,subtotal:'1100.55',total:'1000.55',subtotal_tax:'21.11',total_tax:'20.11'}],
 shipping_lines:[{id:11,method_title:'Sensitive fixture method',total:'45.10',total_tax:'2.22'}],
 coupon_lines:[{id:12,code:'private-coupon',discount:'100.00',discount_tax:'1.00'}],
 fee_lines:[],refunds:[],billing:{email:'private@example.com'},customer_note:'Private customer note',...overrides,
});

function fixture(sourceIds,first,second){
 const requests=[];
 return {requests,fetcher:async(raw,options)=>{
  assert.equal(options.method,'GET');
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'error');
  assert.equal(options.cache,'no-store');
  assert.match(options.headers.Authorization,/^Basic /);
  const url=new URL(raw),params=url.searchParams,fields=params.get('_fields').split(',');
  assert.equal(url.origin,conn.url);
  assert.equal(url.pathname,'/wp-json/wc/v3/orders');
  assert.equal(params.get('include'),[...sourceIds].sort((a,b)=>a-b).join(','));
  assert.equal(params.get('per_page'),String(sourceIds.length));
  assert.equal(params.get('page'),'1');
  assert.equal(params.get('orderby'),'id');
  assert.equal(params.get('order'),'asc');
  for(const field of ['line_items','shipping_lines','coupon_lines','fee_lines','refunds'])assert(fields.includes(field));
  for(const field of ['billing','shipping','customer_note','customer_id','meta_data'])assert(!fields.includes(field));
  const rows=[first,second][requests.length];
  assert(Array.isArray(rows),'Only the two exact source reads are expected');
  requests.push(url.href);
  return Response.json(rows,{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':rows.length?'1':'0'}});
 }};
}

function csvRows({files}){
 const [header,...lines]=files[0].csv.trimEnd().split('\r\n'),keys=header.split(',');
 return lines.map(line=>Object.fromEntries(line.split(',').map((value,index)=>[keys[index],value])));
}

test('the two-read report exposes exactly the synthetic discount and grand differences without customer data',async()=>{
 const order=source(492351,{discount_total:'100.01',total:'1067.97'});
 const sourceIds=[order.id],m=fixture(sourceIds,[order],[{...order,billing:{email:'new-private@example.com'}}]),progress=[];
 const result=await prepareExactOrderMoneyEvidenceCsv(conn,{sourceIds,fetcher:m.fetcher,progress:event=>progress.push(event)});
 assert.equal(m.requests.length,2);
 assert.deepEqual(progress,[{phase:'source',done:1,total:1},{phase:'verify',done:1,total:1}]);
 assert.deepEqual(result.counts,{verified:1,changed:0,unverified:0,matched:0,different:1,review:0});
 const [row]=csvRows(result);
 assert.equal(row.source_order_id,'492351');
 assert.equal(row.source_modified_utc,'2026-12-01T11:56:06.000Z');
 assert.equal(row.source_total_discrepancies,'discount_total_mismatch|grand_total_mismatch');
 assert.deepEqual([row.stored_discount,row.item_subtotal,row.item_total,row.recomputed_discount,row.discount_delta],
  ['100.01','1100.55','1000.55','100.00','0.01']);
 assert.deepEqual([row.stored_grand,row.recomputed_grand,row.grand_delta,row.shipping_delta,row.tax_delta],
  ['1067.97','1067.98','-0.01','0.00','0.00']);
 assert.throws(()=>normalizeOrder(order,'test-owner','BDT'),error=>
  error.orderTotalDiscrepancies.join('|')===row.source_total_discrepancies);
 assert.doesNotMatch(JSON.stringify(result),/private|sensitive|@example/i);
});

test('stored rounded tax is added once and tax-inclusive pricing does not rewrite the original operands',async()=>{
 const order=source(1,{prices_include_tax:true}),sourceIds=[1],m=fixture(sourceIds,[order],[order]);
 const report=await prepareExactOrderMoneyEvidenceCsv(conn,{sourceIds,fetcher:m.fetcher});
 const [row]=csvRows(report),normalized=normalizeOrder(order,'test-owner','BDT');
 assert.equal(row.prices_include_tax,'true');
 assert.equal(row.arithmetic_state,'matched');
 assert.deepEqual([row.item_tax,row.shipping_line_tax,row.recomputed_tax,row.recomputed_grand],
  ['20.11','2.22','22.33','1067.98']);
 assert.equal(Number(row.recomputed_tax)*100,normalized.expectedTax);
 assert.equal(Number(row.recomputed_grand)*100,normalized.expectedTotal);
});

test('a changed allowlisted money component or UTC revision invalidates the evidence without exposing values',async()=>{
 const one=source(1),two=source(2),three=source(3),sourceIds=[3,2,1];
 const m=fixture(sourceIds,[one,two,three],[
  {...one,coupon_lines:[{...one.coupon_lines[0],discount_tax:'1.01'}]},
  {...two,date_modified_gmt:'2026-12-01T11:56:07'},
  {...three,date_modified_gmt:'2026-02-30T11:56:06'},
 ]);
 const report=await prepareExactOrderMoneyEvidenceCsv(conn,{sourceIds,fetcher:m.fetcher});
 assert.deepEqual(report.counts,{verified:0,changed:2,unverified:1,matched:0,different:0,review:0});
 assert.deepEqual(csvRows(report).map(row=>[row.source_order_id,row.evidence_state,row.review_reason,row.stored_grand]),[
  ['1','changed','source_changed',''],['2','changed','source_changed',''],['3','unverified','invalid_revision','']
 ]);
});

test('both reads normalize UTC to full milliseconds and reject rollover or non-GMT timestamps',async()=>{
 const sourceIds=[1,2,3,4];
 const rows=[
  source(1,{date_modified_gmt:'2026-12-01T11:56:06.1'}),
  source(2,{date_modified_gmt:'2026-02-29T11:56:06.007Z'}),
  source(3,{date_modified_gmt:'2026-12-01T24:00:00.000Z'}),
  source(4,{date_modified_gmt:'2026-12-01T11:56:06.001+00:00'}),
 ];
 const m=fixture(sourceIds,rows,[{...rows[0],date_modified_gmt:'2026-12-01T11:56:06.100Z'},...rows.slice(1)]);
 const report=await prepareExactOrderMoneyEvidenceCsv({...conn,url:conn.url+'/'},{sourceIds,fetcher:m.fetcher});
 assert.deepEqual(csvRows(report).map(row=>[row.evidence_state,row.review_reason,row.source_modified_utc]),[
  ['verified','','2026-12-01T11:56:06.100Z'],
  ['unverified','invalid_revision',''],['unverified','invalid_revision',''],['unverified','invalid_revision',''],
 ]);
});

test('missing money, fee lines and unsupported tax bases stay explicit; refund amounts remain source summary only',async()=>{
 const rows=[
  source(1,{refunds:[{id:20,reason:'private refund reason'}]}),
  source(2,{fee_lines:[{id:21,total:'-5.00',total_tax:'0.00'}]}),
  source(3,{refunds:[{id:22,total:'-15.50',reason:'private refund reason'}]}),
  source(4,{fee_lines:undefined}),
  source(5,{shipping_lines:[{id:11,total:'0.00',total_tax:'2.22'}]}),
 ];
 const sourceIds=rows.map(row=>row.id),m=fixture(sourceIds,rows,rows);
 const report=await prepareExactOrderMoneyEvidenceCsv(conn,{sourceIds,fetcher:m.fetcher});
 const [unknownRefund,fee,refund,missingFee,tax]=csvRows(report);
 assert.equal(unknownRefund.review_reason,'unverified_refund_summary');
 assert.equal(unknownRefund.refund_summary_total,'');
 assert.equal(unknownRefund.stored_grand,'');
 assert.equal(fee.review_reason,'unsupported_order_fees');
 assert.equal(fee.fee_total,'-5.00');
 assert.equal(fee.recomputed_grand,'');
 assert.equal(refund.refund_evidence,'source_summary_only');
 assert.equal(refund.refund_summary_total,'-15.50');
 assert.equal(refund.recomputed_grand,'1067.98');
 assert.equal(missingFee.review_reason,'missing_or_invalid_financial_fields');
 assert.equal(missingFee.stored_grand,'');
 assert.equal(tax.review_reason,'unsupported_tax_basis');
 assert.equal(tax.recomputed_tax,'');
 assert.doesNotMatch(JSON.stringify(report),/private|sensitive/i);
});

test('Woo refund summaries retain negative decimal strings, including signed zero',async()=>{
 const totals=['-15','-2.5','-0.00','-0','0.00',2.5,'-1.234',undefined];
 const rows=totals.map((total,index)=>source(index+1,{refunds:[{id:100+index,total}]}));
 const sourceIds=rows.map(row=>row.id),m=fixture(sourceIds,rows,rows);
 const report=await prepareExactOrderMoneyEvidenceCsv(conn,{sourceIds,fetcher:m.fetcher});
 assert.deepEqual(csvRows(report).map(row=>[row.refund_evidence,row.refund_summary_total,row.review_reason]),[
  ['source_summary_only','-15.00',''],['source_summary_only','-2.50',''],
  ['source_summary_only','0.00',''],['source_summary_only','0.00',''],
  ...Array.from({length:4},()=>['','','unverified_refund_summary']),
 ]);
});

test('the engine bounds explicit IDs and stops on a non-exact response or cancellation',async()=>{
 const never=()=>assert.fail('Invalid ID selection must not reach WooCommerce');
 for(const sourceIds of [[],[1,1],[0],Array(11).fill(1),Array(1)])await assert.rejects(
  prepareExactOrderMoneyEvidenceCsv(conn,{sourceIds,fetcher:never}),/1 to 10/);
 await assert.rejects(prepareExactOrderMoneyEvidenceCsv({...conn,secret:'invalid'},{sourceIds:[1],fetcher:never}),/WooCommerce REST key/i);
 const sourceIds=[1,2],m=fixture(sourceIds,[source(1)],[source(1),source(2)]);
 await assert.rejects(prepareExactOrderMoneyEvidenceCsv(conn,{sourceIds,fetcher:m.fetcher}),/every requested order/);
 assert.equal(m.requests.length,1);
 const valid=fixture([1],[source(1)],[source(1)]);
 let stopped=false;
 await assert.rejects(prepareExactOrderMoneyEvidenceCsv(conn,{sourceIds:[1],fetcher:valid.fetcher,
  stop:()=>stopped,progress:()=>{stopped=true;}}),/stopped/);
 assert.equal(valid.requests.length,1);
});
