import test from 'node:test';
import assert from 'node:assert/strict';
import {confirmedBrokerCashThrough,planScheduledStageSync} from '../.github/scripts/portfolio-sync/cc-stage-sync.mjs';
import {sourceSignature} from '../assets/performance-core.js';

const header='ClientAccountID,CurrencyPrimary,AssetClass,Symbol,ListingExchange,TradeID,TradeDate,TransactionType,Quantity,TradePrice,Proceeds,Taxes,IBCommission,IBCommissionCurrency,NetCash,Notes/Codes,OrigTradeID,OrigTransactionID,Buy/Sell,IBExecID,LevelOfDetail,FXRateToBase,OrderReference';
const row='TEST01,USD,STK,EXAMPLE,NASDAQ,1001,20261208,ExchTrade,10,125,-1250,0,-1,USD,-1251,,0,0,BUY,exec.1,EXECUTION,1.3,entry-1';
const csv=header+'\n'+row;
const stage={id:'stage-4',key:'s4',budget:1700,spent:0,completed:false};
const strategy={plans:{EXAMPLE:{id:'plan-1',symbol:'EXAMPLE',currency:'USD',stages:[stage]}},
  decisions:{order:{id:'order',status:'ordered',symbol:'EXAMPLE',planId:'plan-1',stageId:'stage-4',unitEstimate:10,
    reserved:1700,entryLimit:125,brokerOrderRef:'entry-1',updatedAt:'2026-12-07T20:00:00.000Z'}}};
const data={cashPositions:{brokers:20000},holdings:{}};
const history={settings:{investmentStrategy:strategy,capture:{cash:{needsReconciliation:false,reconciledOn:'2026-12-10',
  sourceSignature:sourceSignature(data,'cash'),brokerCash:20000}}},
  snapshots:{'2026-12-10':{accounts:{cash:{cashVerified:true,brokerCash:20000,source:'reconciliation confirmation'}}}}};
const window={from:'2026-11-01',through:'2026-12-10',now:'2026-12-11T00:00:00.000Z'};
const plan = (options={}) => planScheduledStageSync({csv,history,data,...window,...options});

test('a verified linked execution completes the stage atomically with no planning deduction and is idempotent',()=>{
  const synced=plan();
  const saved=synced.plans.EXAMPLE.stages[0];
  assert.equal(saved.completed,true);
  assert.equal(saved.spent,1626.3);
  assert.equal(synced.decisions.order.reserved,0);
  assert.equal(Object.values(synced.cashUsage)[0].status,'reflected');
  assert.deepEqual(synced.brokerSync.review,[]);
  assert.deepEqual(plan({history:{...history,settings:{...history.settings,investmentStrategy:synced}}}),synced);
  assert.equal(data.cashPositions.brokers,20000);
  assert.equal(strategy.plans.EXAMPLE.stages[0].spent,0);
});

test('unlinked fills land in the private review queue even when quantity and price fit',()=>{
  const next=plan({csv:csv.replace(/entry-1$/,'')});
  assert.equal(next.plans,strategy.plans);
  assert.equal(next.cashUsage,undefined);
  assert.equal(next.brokerSync.review[0].reason,'unlinked-order');
  assert.equal(next.brokerSync.review[0].fill.debit,1251);
  assert.equal(next.brokerSync.review[0].actionable,true);
});

test('only a matching verified cash basis covers older executions',()=>{
  assert.equal(confirmedBrokerCashThrough(history,data),'2026-12-10');
  const changed={...data,cashPositions:{brokers:20001}};
  assert.equal(confirmedBrokerCashThrough(history,changed),null);
  assert.equal(plan({data:changed}).brokerSync.review[0].reason,'cash-cutoff');
  const sameDay=plan({csv:csv.replace('20261208','20261210')});
  assert.equal(sameDay.brokerSync.review[0].reason,'cash-cutoff');
  assert.equal(sameDay.cashUsage,undefined);
});

test('split and corrected executions do not release the order reservation',()=>{
  const split=plan({csv:csv+'\n'+row.replace('exec.1','exec.2')});
  assert.deepEqual(split.brokerSync.review.map(r=>r.reason),['partial-or-split','partial-or-split']);
  assert.equal(split.decisions.order.reserved,1700);
  const duplicate=plan({csv:csv+'\n'+row});
  assert.equal(duplicate.brokerSync.review[0].reason,'broker-evidence');
  assert.equal(duplicate.brokerSync.review[0].actionable,false);
});

test('a missing execution is made non-actionable after a new scheduled check',()=>{
  const pending=plan({csv:csv.replace(/entry-1$/,'')});
  const next=plan({csv:header,history:{...history,settings:{...history.settings,investmentStrategy:pending}}});
  assert.equal(next.brokerSync.review[0].reason,'not-in-latest-report');
  assert.equal(next.brokerSync.review[0].actionable,false);
});

test('equal-price and equal-quantity executions for different broker identities remain separate',()=>{
  const synced=plan();
  const laterStage={...stage,id:'stage-5',key:'s5'};
  const secondOrder={...strategy.decisions.order,id:'order-2',stageId:laterStage.id,brokerOrderRef:'entry-2'};
  const following={...synced,plans:{EXAMPLE:{...synced.plans.EXAMPLE,stages:[...synced.plans.EXAMPLE.stages,laterStage]}},
    decisions:{...synced.decisions,'order-2':secondOrder}};
  const second=plan({csv:csv.replace('exec.1','exec.2').replace(/entry-1$/,'entry-2'),
    history:{...history,settings:{...history.settings,investmentStrategy:following}}});
  assert.equal(second.plans.EXAMPLE.stages[1].completed,true);
  assert.equal(Object.keys(second.cashUsage).length,2);
});

test('a split order already journalled as one manual fill is not offered for another stage',()=>{
  const parts=[
    row.replace(',10,125,-1250,0,-1,USD,-1251,',',4,125,-500,0,-1,USD,-501,'),
    row.replace(',10,125,-1250,0,-1,USD,-1251,',',6,125,-750,0,0,USD,-750,').replace('exec.1','exec.2')
  ];
  const report=[header+',IBOrderID',...parts.map(part=>part+',broker-1')].join('\n');
  const manual={...stage,completed:true,spent:1626.3,fills:[{date:'2026-12-09',currency:'USD',quantity:10,price:125}]};
  const later={...stage,id:'stage-5',key:'s5'};
  const strategyWithManual={...strategy,decisions:{},plans:{EXAMPLE:{...strategy.plans.EXAMPLE,stages:[manual,later]}}};
  const next=plan({csv:report,history:{...history,settings:{...history.settings,investmentStrategy:strategyWithManual}}});
  assert.deepEqual(next.brokerSync.review,[]);
  assert.equal(next.plans.EXAMPLE.stages[1].spent,0);
  assert.equal(next.cashUsage,undefined);
});

test('incomplete or unidentifiable split orders remain in review',()=>{
  const part=row.replace(',10,125,-1250,0,-1,USD,-1251,',',4,125,-500,0,-1,USD,-501,').replace(/entry-1$/,'');
  const manual={...stage,completed:true,spent:1626.3,fills:[{date:'2026-12-09',currency:'USD',quantity:10,price:125}]};
  const later={...stage,id:'stage-5',key:'s5'};
  const strategyWithManual={...strategy,decisions:{},plans:{EXAMPLE:{...strategy.plans.EXAMPLE,stages:[manual,later]}}};
  const next=plan({csv:header+'\n'+part,history:{...history,settings:{...history.settings,investmentStrategy:strategyWithManual}}});
  assert.equal(next.brokerSync.review[0].reason,'unlinked-order');
});
