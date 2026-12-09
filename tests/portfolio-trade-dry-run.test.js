import test from 'node:test';
import assert from 'node:assert/strict';
import {previewBrokerDashboard} from '../.github/scripts/portfolio-sync/broker-dashboard.mjs';
import {previewPilotTrade} from '../.github/scripts/portfolio-sync/pilot-preview.mjs';
import {compareLiveTradeEvidence,dryRunTrades} from '../.github/scripts/portfolio-sync/trade-dry-run.mjs';

const fields = [
  'ClientAccountID','CurrencyPrimary','AssetClass','Symbol','ListingExchange','TradeID','TradeDate',
  'TransactionType','Quantity','TradePrice','Proceeds','Taxes','IBCommission','IBCommissionCurrency',
  'NetCash','Notes/Codes','OrigTradeID','OrigTransactionID','Buy/Sell','IBExecID','LevelOfDetail'
];
const fill = [
  'demo','USD','STK','DEMO','NYSE','trade-1','20261118','ExchTrade','1','148.98','-148.98',
  '-0.09000027','-1.000003','USD','-150.07000327','P','','0','BUY','exec-1','EXECUTION'
];
const exportHeader = 'Sell (-1) Buy (1) Fees (0),Exchange,Symbol,Units Purchased or Sold,Price Paid or Received,Date of transaction (YYYY-MM-DD),Currency,Total before fees,Total after fees,Label Name';
const destination = '1,USX,DEMO,1,148.980000,2026-11-18,USD,148.98,150.07,Main';
const run = (rows,dest=[]) => dryRunTrades({
  flexCsv:[fields,...rows].map(row=>row.join(',')).join('\n'),
  stocksCafeCsv:[exportHeader,...dest].join('\n'),
  from:'2026-11-04',to:'2026-12-08',account:'demo',portfolio:'Main'
}).records;

test('trade replay compares individual fills in scope at USD cent precision and preserves original decimals',()=>{
  const otherFill=[...fill];
  otherFill[5]='trade-2';
  otherFill[8]='2';
  otherFill[10]='-297.96';
  otherFill[11]='-0.00000459';
  otherFill[12]='-0.000051';
  otherFill[14]='-297.96005559';
  otherFill[19]='exec-2';
  const records=run([fill,['ClientAccountID','Amount','TradeID'],['demo','50',''],fields,otherFill],
    [destination,destination.replace(/Main$/,'Other')]);
  assert.deepEqual(records.map(row=>row.status),['unique-looking-match-review','no-match-review']);
  assert.equal(records[0].commission,'-1.000003');
  assert.equal(records[1].net,'-297.96005559');
});

test('trade replay holds repeated identities, corrections and identical-looking distinct fills',()=>{
  assert.equal(run([fill,fill],[destination])[0].status,'duplicate-execution-id');
  const correction=[...fill];
  correction[5]='trade-2';
  correction[16]='trade-1';
  correction[19]='exec-2';
  assert.deepEqual(run([fill,correction],[destination]).map(row=>row.status),['trade-review','trade-review']);
  correction[16]='';
  assert.deepEqual(run([fill,correction],[destination]).map(row=>row.status),['ambiguous-match-review','ambiguous-match-review']);
});

test('live comparison proposes a unique ID pair, and holds indistinguishable executions across accounts',()=>{
  const trade={id:'destination-fixture',date:'2026-11-18',symbol:'DEMO',side:'BUY',currency:'USD',
    quantity:'1',price:'148.98',fee:'1.09'};
  const compare=(fills,transactions=[trade])=>compareLiveTradeEvidence({
    flexCsv:[fields,...fills].map(row=>row.join(',')).join('\n'),
    transactions,from:'2026-11-04',to:'2026-12-08'
  });
  assert.deepEqual(compare([fill]),{links:[{account:'demo',executionId:'exec-1',destinationId:'destination-fixture'}],
    unresolved:0,unlinkedDestination:0});
  const other=[...fill];
  other[0]='other-fixture';
  assert.deepEqual(compare([fill,other]),{links:[],unresolved:2,unlinkedDestination:1});
  assert.throws(()=>compare([fill],[trade,trade]),/IDs were not unique/);
});

test('pilot preview checks the saved IDs first and proposes only a uniquely absent fill after the cutoff',()=>{
  const ledger={version:1,window:{from:'2026-11-04',to:'2026-11-18'},
    links:[{account:'demo',executionId:'exec-1',destinationId:'stable-fixture',
      portfolio:'Investment Main',date:'2026-11-18'}]};
  const existing={id:'stable-fixture',date:'2026-11-18',symbol:'DEMO',side:'BUY',currency:'USD',
    quantity:'1',price:'148.98',fee:'1.09'};
  const more=[...fill];
  more[5]='trade-2';
  more[6]='20261119';
  more[19]='exec-2';
  const preview=(rows,transactions=[existing])=>previewPilotTrade({
    ledger,flexCsv:[fields,...rows].map(row=>row.join(',')).join('\n'),transactions,to:'2026-11-20'
  });
  assert.equal(preview([fill]).status,'no-unmatched-fill');
  const report=preview([fill,more]);
  assert.equal(report.status,'candidate-for-review');
  assert.equal(report.candidate.executionId,'exec-2');
  assert.equal(report.candidate.expectedBrokerCashEffect,'-150.07000327');
  assert.equal(report.candidate.stocksCafeCashEffectVerified,false);
  assert.equal(preview([fill,more],[{...existing,id:'different-fixture'}]).status,'verified-mapping-needs-review');
  assert.equal(preview([fill,more,more]).status,'ambiguous-trade-evidence');
});

test('broker dashboard replay uses IBKR inventory while grouping legacy labels and preserving CPF/SRS',()=>{
  const snapshotCsv=[
    'ClientAccountID,CurrencyPrimary,ListingExchange,Symbol,Conid,AssetClass,ReportDate,Quantity,PositionValue',
    'demo,USD,NYSE,DEMO,1,STK,20261117,3,450',
    'ClientAccountID,CurrencyPrimary,LevelOfDetail,ToDate,EndingCash,EndingSettledCash',
    'demo,USD,Currency,20261117,1000,1000'
  ].join('\n');
  const tradeCsv=[fields,fill].map(row=>row.join(',')).join('\n');
  const labels=['Investment Main','Investment (TOS)','Investment SG','Investment HK','CPF-SRS','CPF-IS'];
  const holdingsCsv=['Portfolio,ExportCapturedSGT,Exchange,Symbol,Currency,Shares',
    ...labels.map((label,index)=>[label,'2026-11-19',index===0?'XUSX':'USX',index<2?'DEMO':'OTHER'+index,'USD',index<2?2:1].join(','))
  ].join('\n');
  const result=previewBrokerDashboard({snapshotCsv,tradeCsv,holdingsCsv,through:'2026-11-18'});
  const match=result.investment.find(row=>row.ticker==='DEMO');
  assert.equal(match.brokerShares,4);
  assert.equal(match.recordedShares,4);
  assert.equal(match.status,'matched');
  assert.equal(result.brokerNativeCash.USD,'849.93');
  assert.equal(result.appliedExecutions,1);
  assert.equal(result.retirement.length,2);
  assert.equal(result.investment.some(row=>row.ticker==='OTHER5'),false);
  assert.equal(result.reviewRequired,true);
  assert.throws(()=>previewBrokerDashboard({snapshotCsv,holdingsCsv,through:'2026-11-18'}),/Fill evidence/);
});
