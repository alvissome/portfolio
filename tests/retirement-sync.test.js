import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readRetirementDraft} from '../.github/scripts/portfolio-sync/retirement-source.mjs';
import {confirmRetirementReview,planRetirementReview,retirementReviewPending,retirementMovements,planRetirementConfirmation} from '../assets/retirement-sync.js';

const scopes=[{id:'srs',name:'CPF-SRS'},{id:'cpf',name:'CPF-IS'}];
const schema={inputSchema:{properties:{labelId:{type:'string'}}}};
const sgdHolding={symbol:'FUND',exchange:'SGX',currency:'SGD',shares:12,averagePrice:9,close:10,
  costInBaseCurrency:108,valueInBaseCurrency:120,profitAndLossPlusDividendInBaseCurrency:14};
const state={accountImportVersion:1,cash:{srs:40,cpfIs:18,brokers:99},holdings:[]};
function mock({conflicting=false}={}) {
  return {
    listTools:async()=>['get_holdings','get_portfolio_summary'].map(name=>({name,...schema})),
    read:async(name,args)=>{
      if(name==='list_portfolio_labels')return {structuredContent:{labels:scopes}};
      const {labelId}=args;
      return {structuredContent:{labelId,baseCurrency:'SGD',...(name==='get_holdings'
        ? {holdings:[sgdHolding]} : {holdingsCount:1,...(labelId==='srs'
          ? {cashBalance:0,...(conflicting?{cashBalances:{SGD:2}}:{})}
          : {})})}};
    }
  };
}
test('retirement sync retains explicit zero, holds missing cash, and requires approval against reviewed state',async()=>{
  const draft=await readRetirementDraft(mock());
  const review=planRetirementReview(draft,state);
  const [srs,cpf]=review.accounts;
  assert.equal(srs.cash,0);
  assert.equal(srs.previousCash,40);
  assert.deepEqual(srs.changes,[{ticker:'FUND.SI',before:null,after:[12,'SGD',9,2]}]);
  assert.match(cpf.issue,/verified SGD cash/);
  const options={review,latest:draft,current:state,saved:state,selected:['srs']};
  assert.equal(confirmRetirementReview(options)[0].account,'srs');
  assert.throws(()=>confirmRetirementReview({...options,saved:{...state,cash:{...state.cash,srs:22}}}),/changed/);
  assert.throws(()=>confirmRetirementReview({...options,selected:['cpf']}),/changed/);
  assert.equal(state.cash.srs,40);
});

test('conflicting StocksCafe cash evidence blocks application',async()=>{
  const draft=await readRetirementDraft(mock({conflicting:true}));
  assert.match(draft.entries[0].issue,/conflicting SGD cash/);
});

test('missing dividend reporting retains dashboard dividends while reviewing a changed quantity',async()=>{
  const client=mock();
  const read=client.read;
  client.read=async(name,args)=>{
    const result=await read(name,args);
    if(name==='get_holdings')for(const row of result.structuredContent.holdings){
      delete row.costInBaseCurrency;
      delete row.valueInBaseCurrency;
      delete row.profitAndLossPlusDividendInBaseCurrency;
    }
    return result;
  };
  const saved={...state,holdings:[{ticker:'FUND.SI',accountType:'Retirement - SRS',importAccount:'srs',
    shares:8,currency:'SGD',average_cost:9,bDiv:23}]};
  const review=planRetirementReview(await readRetirementDraft(client),saved);
  assert.equal(review.accounts[0].dividendsUnavailable,true);
  assert.deepEqual(review.accounts[0].changes[0].after,[12,'SGD',9,23]);
});

test('automatic review opens once per preview with differences or validation issues',()=>{
  const capturedAt='2026-12-22T07:00:00Z';
  const changed={capturedAt,accounts:[{changes:[],previousCash:1,cash:2}]};
  assert.equal(retirementReviewPending(changed,null),true);
  assert.equal(retirementReviewPending(changed,capturedAt),false);
  assert.equal(retirementReviewPending({capturedAt,accounts:[{changes:[],previousCash:1,cash:1}]},null),false);
  assert.equal(retirementReviewPending({capturedAt,accounts:[{issue:'Missing balance'}]},null),true);
  assert.equal(retirementReviewPending({accounts:[],message:'Preview expired'},null),false);
});

import {todaySG} from '../assets/performance-core.js';

test('reconciliation snapshots only selected retirement accounts and reviews boundary movements',async()=>{
  const draft=await readRetirementDraft(mock());
  const review=planRetirementReview(draft,state);
  const date=todaySG();
  const history={flows:{
    deposit:{id:'deposit',account:'srs',date,kind:'contribution',total:42},
    purchase:{id:'purchase',account:'srs',date,kind:'buy',total:0},
    cpf:{id:'cpf',account:'cpf',date,kind:'withdrawal',total:-30}
  }};
  assert.deepEqual(retirementMovements(history,'srs',date).flows.map(row=>row.id),['deposit']);
  const {next,performance}=planRetirementConfirmation(history,state,[review.accounts[0].file],date);
  assert.equal(next.cash.srs,0);
  assert.equal(next.cash.cpfIs,18);
  assert.equal(next.cash.brokers,99);
  assert.deepEqual(Object.keys(performance.snapshots[date].accounts),['srs']);
  assert.equal(performance.snapshots[date].accounts.srs.invested,120);
  assert.equal(performance.settings.capture.srs.needsReconciliation,false);
  assert.equal(performance.flows,undefined);
});
