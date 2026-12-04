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

const discountEvidenceColumns=[
 'discount_representation','discount_positive_amount','discount_single_coupon','discount_coupon_code_format',
 'discount_coupon_amount_match','discount_whole_minor_unit_gross','discount_proportional_line_allocation',
];
const discountEvidence=row=>discountEvidenceColumns.map(key=>row[key]);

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
 assert.deepEqual(discountEvidence(row),Array(7).fill(''));
 assert.equal(row.discount_ordered_lines_minor,'');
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

test('a balancing positive fee and its tax reconcile while the order stays held',async()=>{
 const order=source(1,{status:'completed',total_tax:'25.93',total:'1116.58',
  fee_lines:[{id:99911,name:'=Private fee title',total:'45.00',total_tax:'3.60'}]});
 const sourceIds=[1],m=fixture(sourceIds,[order],[order]);
 const report=await prepareExactOrderMoneyEvidenceCsv(conn,{sourceIds,fetcher:m.fetcher});
 const [row]=csvRows(report);
 assert.deepEqual(report.counts,{verified:1,changed:0,unverified:0,matched:0,different:0,review:1});
 assert.deepEqual([row.arithmetic_state,row.review_reason,row.source_total_discrepancies],['review','unsupported_order_fees','']);
 assert.deepEqual([row.fee_count,row.fee_positive_count,row.fee_negative_count,row.fee_taxed_count],['1','1','0','1']);
 assert.deepEqual([row.fee_total,row.fee_tax,row.recomputed_tax,row.tax_delta,row.recomputed_grand,row.grand_delta],
  ['45.00','3.60','25.93','0.00','1116.58','0.00']);
 assert.deepEqual([row.discount_delta,row.shipping_delta],['0.00','0.00']);
 assert.equal(row.source_status,'completed');
 assert.deepEqual(discountEvidence(row),Array(7).fill(''));
 assert.equal(row.discount_ordered_lines_minor,'');
 assert.doesNotMatch(report.files[0].csv,/private|sensitive|99911/i);
});

test('mixed-sign fee counts survive cancellation and negative net fees expose stored discrepancies',async()=>{
 const positive={id:21,total:'5.00',total_tax:'0.75'};
 const rows=[
  source(1,{fee_lines:[positive,{id:22,total:'-5.00',total_tax:'-0.75'}]}),
  source(2,{total_tax:'21.84',total:'1063.46',fee_lines:[positive,{id:22,total:'-9.00',total_tax:'-1.25'}]}),
 ];
 const sourceIds=[1,2],m=fixture(sourceIds,rows,rows);
 const report=await prepareExactOrderMoneyEvidenceCsv(conn,{sourceIds,fetcher:m.fetcher});
 const [balanced,different]=csvRows(report);
 assert.deepEqual(report.counts,{verified:2,changed:0,unverified:0,matched:0,different:1,review:1});
 assert.deepEqual([balanced.fee_count,balanced.fee_positive_count,balanced.fee_negative_count,balanced.fee_taxed_count,
  balanced.fee_total,balanced.fee_tax],['2','1','1','2','0.00','0.00']);
 assert.deepEqual([balanced.arithmetic_state,balanced.review_reason],['review','unsupported_order_fees']);
 assert.deepEqual([different.arithmetic_state,different.review_reason,different.source_total_discrepancies],
  ['different','unsupported_order_fees','tax_total_mismatch|grand_total_mismatch']);
 assert.deepEqual([different.fee_total,different.fee_tax,different.recomputed_tax,different.tax_delta,
  different.recomputed_grand,different.grand_delta],['-4.00','-0.50','21.83','0.01','1063.48','-0.02']);
});

test('the projected lifecycle status is allowlisted and checked across both reads',async()=>{
 const custom=source(1,{status:'=Private custom lifecycle'}),known=source(2,{status:'processing'});
 const sourceIds=[1,2],m=fixture(sourceIds,[custom,known],[custom,{...known,status:'completed'}]);
 const report=await prepareExactOrderMoneyEvidenceCsv(conn,{sourceIds,fetcher:m.fetcher});
 const [unknown,changed]=csvRows(report);
 assert(m.requests.every(url=>new URL(url).searchParams.get('_fields').split(',').includes('status')));
 assert.deepEqual([unknown.evidence_state,unknown.source_status],['verified','unknown']);
 assert.deepEqual([changed.evidence_state,changed.source_status,changed.review_reason],['changed','','source_changed']);
 assert.doesNotMatch(report.files[0].csv,/private|sensitive/i);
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
 assert.equal(fee.arithmetic_state,'different');
 assert.equal(fee.recomputed_grand,'1062.98');
 assert.equal(fee.grand_delta,'5.00');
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

test('exact totals diagnose independent native discount constraints without disclosing codes',async()=>{
 const line=(id,quantity,subtotal,total)=>({id,name:'Private item',quantity,subtotal,total,subtotal_tax:'0.00',total_tax:'0.00'});
 const coupon=(code,discount)=>[{id:12,code,discount,discount_tax:'0.00'}];
 const order=(id,items,coupons,discount='30.00',total='270.00')=>source(id,{
  line_items:items,coupon_lines:coupons,discount_total:discount,discount_tax:'0.00',
  shipping_total:'0.00',shipping_tax:'0.00',total_tax:'0.00',shipping_lines:[],total,
 });
 const proportional=[line(10,1,'100.00','90.00'),line(11,1,'200.00','180.00')];
 const valid=order(1,proportional,coupon('  private-coupon  ','30.00'));
 const rows=[
  valid,
  order(2,proportional,coupon('=private coupon','30.00')),
  order(3,[line(10,3,'100.00','90.00'),proportional[1]],coupon('private-coupon','30.00')),
  order(4,[line(10,1,'100.00','95.00'),line(11,1,'200.00','175.00')],coupon('private-coupon','30.00')),
  order(5,proportional,[]),
  order(6,[line(10,1,'100.00','100.00')],coupon('private-coupon','0.00'),'0.00','100.00'),
  order(7,[line(10,1,'100.00','100.00')],[],'0.00','100.00'),
  order(8,proportional,[...coupon('private-coupon','20.00'),{id:13,code:'other-private',discount:'10.00',discount_tax:'0.00'}]),
  order(9,proportional,coupon('private-coupon','29.99')),
 ];
 const sourceIds=rows.map(row=>row.id),m=fixture(sourceIds,rows,rows);
 const result=await prepareExactOrderMoneyEvidenceCsv(conn,{sourceIds,fetcher:m.fetcher});
 assert.equal(m.requests.length,2);
 assert.deepEqual(csvRows(result).map(discountEvidence),[
  ['passed','passed','passed','passed','passed','passed','passed'],
  ['review','passed','passed','failed','passed','passed','passed'],
  ['review','passed','passed','passed','passed','failed','passed'],
  ['review','passed','passed','passed','passed','passed','failed'],
  ['review','passed','failed','','','passed','passed'],
  ['review','failed','passed','passed','passed','passed','passed'],
  ['not_applicable','','','','','',''],
  ['review','passed','failed','','','passed','passed'],
  ['review','passed','passed','passed','failed','passed','passed'],
 ]);
 assert.deepEqual(csvRows(result).slice(4).map(row=>row.discount_ordered_lines_minor),Array(5).fill(''));
 assert.deepEqual(rows.map(row=>Boolean(normalizeOrder(row,'test-owner','BDT').input.discountCode)),
  [true,false,false,false,false,false,false,false,false]);
 assert.doesNotMatch(result.files[0].csv,/private|sensitive|@example/i);
});

test('exact totals blank discount diagnostics for changed source and malformed discount amounts',async()=>{
 const one=source(1),two=source(2,{coupon_lines:[{id:12,code:'private-coupon',discount:'1e2',discount_tax:'1.00'}]});
 const sourceIds=[1,2],m=fixture(sourceIds,[one,two],[
  {...one,coupon_lines:[{...one.coupon_lines[0],code:'changed-private-coupon'}]},two,
 ]);
 const report=await prepareExactOrderMoneyEvidenceCsv(conn,{sourceIds,fetcher:m.fetcher});
 const rows=csvRows(report);
 assert.deepEqual(rows.map(row=>[row.evidence_state,row.review_reason]),[
  ['changed','source_changed'],['unverified','missing_or_invalid_financial_fields'],
 ]);
 assert.deepEqual(rows.map(discountEvidence),[Array(7).fill(''),Array(7).fill('')]);
 assert.ok(normalizeOrder(two,'test-owner','BDT').input.discountCode);
 assert.doesNotMatch(report.files[0].csv,/private|sensitive|@example/i);
});

test('exact totals expose ordered numeric Woo allocations only for stable line evidence',async()=>{
 const first={...source(1).line_items[0],id:90017,sku:'Private SKU',quantity:2,subtotal:'500.00',total:'450.00'};
 const second={...first,id:90003,quantity:1,subtotal:'600.55',total:'550.55',subtotal_tax:'0.00',total_tax:'0.00'};
 const sourceIds=[1,2,3,4,5,6];
 const rows=sourceIds.map(id=>source(id,{line_items:[first,second]}));
 const [,reordered,allocated,coupon,malformed,duplicate]=rows;
 const m=fixture(sourceIds,rows,[
  rows[0],
  {...reordered,line_items:[second,first]},
  {...allocated,line_items:[{...first,total:'449.99'},{...second,total:'550.56'}]},
  {...coupon,coupon_lines:[{...coupon.coupon_lines[0],code:'private-changed-coupon'}]},
  {...malformed,line_items:[{...first,subtotal:'5e2'},second]},
  {...duplicate,line_items:[first,{...second,id:first.id}]},
 ]);
 const report=await prepareExactOrderMoneyEvidenceCsv(conn,{sourceIds,fetcher:m.fetcher});
 assert.equal(m.requests.length,2);
 const column='discount_ordered_lines_minor';
 assert.equal(report.files[0].csv.split('\r\n')[0].split(',').at(-1),column);
 const audited=csvRows(report);
 assert.deepEqual(audited.map(row=>[row.evidence_state,row.arithmetic_state,row[column]]),[
  ['verified','matched','1:2:50000:5000|2:1:60055:5000'],
  ['verified','matched',''],
  ['changed','',''],
  ['changed','',''],
  ['unverified','',''],
  ['unverified','',''],
 ]);
 assert.deepEqual(audited[1],{...audited[0],source_order_id:'2',[column]:''});
 assert.doesNotMatch(report.files[0].csv,/private|sensitive|@example|90017|90003/i);
});
