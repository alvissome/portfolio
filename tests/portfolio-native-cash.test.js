import assert from 'node:assert/strict';
import test from 'node:test';
import {reconcileNativeCash} from '../.github/scripts/portfolio-sync/native-cash.mjs';

const date='2026-12-08';
const names=['Investment Main','Investment HK','Investment SG','Investment (TOS)','CPF-IS','CPF-SRS'];
const labels={structuredContent:{labels:names.map((label,id)=>({label,id:id+1}))}};
const tools=new Map([['get_portfolio_summary',{inputSchema:{properties:{portfolio:{type:'integer'}}}}]]);
const broker={USD:'8000.25',HKD:'5300.00',SGD:'3000.10'};
const balances=[{USD:'8000.26'},[{currency:'HKD',balance:'5300.00'}],{SGD:'3000.10'},{USD:'-0.01'}];

function run(override={}) {
  const calls=[];
  const client={read:async (tool,{portfolio})=>{
    assert.equal(tool,'get_portfolio_summary');
    calls.push(portfolio);
    const structuredContent={labelIds:[portfolio],asOfDate:date,cashBalances:balances[portfolio-1],...override[portfolio]};
    return {structuredContent,content:[{type:'text',text:JSON.stringify(structuredContent)}]};
  }};
  return reconcileNativeCash(client,tools,labels,broker,date).then(result=>({result,calls}));
}

test('native cash uses exact cents, verified scope and date, and reads each MCP response once',async()=>{
  assert.deepEqual(await run(),{result:{status:'matched',reportDatesAgree:true,nativeScopesObserved:4},calls:[1,2,3,4]});
  assert.deepEqual((await run({4:{cashBalances:{USD:'0.00'}}})).result,{status:'different',reportDatesAgree:true,nativeScopesObserved:4});
  assert.deepEqual((await run({4:{asOfDate:undefined}})).result,{status:'amounts-agree-date-unverified',reportDatesAgree:false,nativeScopesObserved:4});
});

test('cash totals in base currency and unscoped or ambiguous evidence cannot certify agreement',async()=>{
  for (const override of [
    {cashBalances:undefined,cashBalanceInBaseCurrency:'8000.26',symbol:'CASH',currency:'USD',shares:'8000.26'},
    {labelIds:[2]},
    {cashBalances:[{currency:'USD',balance:'8000.26'},{currency:'USD',balance:'0'}]}
  ]) {
    assert.deepEqual((await run({1:override})).result,{status:'unverified',reportDatesAgree:false,nativeScopesObserved:3});
  }
});
