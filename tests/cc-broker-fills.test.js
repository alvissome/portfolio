import test from 'node:test';
import assert from 'node:assert/strict';
import {brokerStageChoices, previewBrokerStageFill, readBrokerFills} from '../assets/cc-broker-fills.js';
import {cashAllowance} from '../assets/cc-cash-allowance.js';

const header = 'ClientAccountID,CurrencyPrimary,AssetClass,Symbol,ListingExchange,TradeID,TradeDate,TransactionType,Quantity,TradePrice,Proceeds,Taxes,IBCommission,IBCommissionCurrency,NetCash,Notes/Codes,OrigTradeID,OrigTransactionID,Buy/Sell,IBExecID,LevelOfDetail,FXRateToBase';
const trade = 'TEST123,USD,STK,TEST,NASDAQ,123,20261208,ExchTrade,100,125,-12500,-0.1,-1,USD,-12501.1,,0,0,BUY,exec.1,EXECUTION,1.3';
const [fill] = readBrokerFills(header+'\n'+trade);
const config = {plans:{TEST:{id:'plan',symbol:'TEST',currency:'USD',stages:[{id:'plan-s4',key:'s4',budget:20000,spent:0,completed:false}]}},decisions:{}};
const state = {cash:{brokers:20000},cashImportInfo:{brokers:{importedAt:'2026-12-09T12:00:00Z'}}};
const options = {stageId:'plan-s4',fx:fill.fxRateToBase,included:true,completed:true,now:'2026-12-11T06:00:00Z',today:'2026-12-11',cashId:'cash-fill'};

test('IBKR stage preview retains execution identity and avoids a second cash deduction', () => {
  const preview = previewBrokerStageFill(config,state,fill,options);
  assert.equal(fill.debit,12501.1);
  assert.equal(preview.stageKey,'s4');
  assert.equal(preview.stageCompleted,true);
  assert.equal(preview.execution.amount,16251.43);
  assert.equal(preview.allowanceDebit,0);
  assert.equal(cashAllowance(preview.next,state).spent,0);
  assert.equal(preview.next.cashUsage['cash-fill'].status,'reflected');
  assert.equal(config.plans.TEST.stages[0].spent,0);
  assert.deepEqual(brokerStageChoices(preview.next,fill),[]);
});

test('IBKR stage preview deducts cash once and rejects a repeated execution on an open stage', () => {
  const preview = previewBrokerStageFill(config,state,fill,{...options,completed:false,included:false});
  assert.equal(preview.stageCompleted,false);
  assert.equal(cashAllowance(preview.next,state).spent,16251.43);
  assert.deepEqual(brokerStageChoices(preview.next,fill),[]);
});

test('duplicate and corrected broker rows cannot be imported', () => {
  assert.deepEqual(readBrokerFills([header,trade,trade].join('\n')),[]);
  const correction = trade.replace(',123,',',124,').replace(',,0,0,BUY,exec.1',',C,123,0,BUY,exec.2');
  assert.deepEqual(readBrokerFills([header,trade,correction].join('\n')),[]);
});

test('a pending order requires a confirmed exact final fill before releasing its reservation', () => {
  const order = {id:'order',status:'ordered',symbol:'TEST',planId:'plan',stageId:'plan-s4',reserved:17000,unitEstimate:100,entryLimit:125,updatedAt:'2026-12-07T00:00:00Z'};
  const ordered = {...config,decisions:{order}};
  assert.throws(()=>previewBrokerStageFill(ordered,state,fill,options),/confirmed final/);
  const preview = previewBrokerStageFill(ordered,state,fill,{...options,finalOrder:true});
  assert.equal(preview.next.decisions.order.reserved,0);
  assert.equal(preview.next.decisions.order.status,'filled');
  assert.equal(preview.next.cashUsage['cash-fill'].orderId,'order');
});

test('a matching legacy fill dated the following Singapore day is held as already recorded', () => {
  const plan = config.plans.TEST;
  const earlier = {id:'plan-s3',key:'s3',completed:true,spent:16251.43,fillDate:'2026-12-09',
    fills:[{date:'2026-12-09',quantity:100,price:125}]};
  const withLegacyFill = {...config,plans:{TEST:{...plan,stages:[earlier,...plan.stages]}}};
  assert.deepEqual(brokerStageChoices(withLegacyFill,fill),[]);
});
