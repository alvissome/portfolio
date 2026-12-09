import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectStocksCafeTransactions} from '../.github/scripts/portfolio-sync/stockscafe-transactions.mjs';

const schema={properties:{portfolio:{type:'integer'},limit:{type:'integer',maximum:50}},required:['portfolio']};
const tools=new Map([['get_transactions',{inputSchema:schema}]]);
const labels={structuredContent:{labels:[{labelId:123,labelName:'Investment Main'}]}};
const row={transactionId:'private-id',symbol:'DEMO',quantity:4,price:12,date:'2026-11-01',
  description:'private-description',notes:'private-notes','private-dynamic-key':42};
const response=rows=>({structuredContent:{transactions:rows},
  content:[{type:'text',text:JSON.stringify({transactions:rows})}]});

test('transaction audit uses the scoped read and reports repeatable identifiers without exposing values',async()=>{
  const calls=[];
  const client={read:async(name,args)=>{
    calls.push({name,args});
    return response([row,{...row,transactionId:'private-id-2'}]);
  }};
  const report=await inspectStocksCafeTransactions(client,tools,labels);
  assert.deepEqual(calls,Array.from({length:2},()=>({name:'get_transactions',args:{portfolio:123,limit:20}})));
  assert.equal(report.repeatableTransactionId,'transactionid');
  assert.equal(report.repeatableReference,null);
  assert.equal(report.noteFieldReturned,true);
  assert.equal(report.scope,'portfolio-filter-requested');
  assert.doesNotMatch(JSON.stringify(report),/private|DEMO|2026-11-01|123/);
});

test('transaction audit does not certify repeated identifiers with changed or duplicate rows',async()=>{
  let reads=0;
  const client={read:async()=>response([{...row,quantity:++reads}])};
  assert.equal((await inspectStocksCafeTransactions(client,tools,labels)).repeatableTransactionId,null);
  const duplicate={read:async()=>response([row,row])};
  assert.equal((await inspectStocksCafeTransactions(duplicate,tools,labels)).repeatableTransactionId,null);
});

test('transaction audit reports unrecognized required schema inputs without logging their names or calling the tool',async()=>{
  const unsupported=new Map([['get_transactions',{inputSchema:{
    properties:{'unrecognized-private-field':{type:'string'}},required:['unrecognized-private-field']
  }}]]);
  const report=await inspectStocksCafeTransactions({read:()=>assert.fail()},unsupported,labels);
  assert.equal(report.status,'no-usable-inputs');
  assert.equal(report.unrecognizedRequired,1);
  assert.doesNotMatch(JSON.stringify(report),/private/);
});
