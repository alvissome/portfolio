import assert from 'node:assert/strict';
import test from 'node:test';
import {createDashboardBackup} from '../assets/dashboard-backup.js';
import {previewDashboardState} from '../.github/scripts/portfolio-sync/dashboard-state-preview.mjs';

test('rehearses account-specific share and cash changes while preserving planning and history',()=>{
  const state={accountImportVersion:1,holdings:[
    {ticker:'DEMO',accountType:'Cash',currency:'USD',shares:2,average_cost:100,portfolioType:'Core'},
    {ticker:'DEMO',accountType:'Retirement - SRS',currency:'USD',shares:1,average_cost:90}
  ],watchlist:[{symbol:'DEMO'}],cash:{brokers:150,srs:10,cpfIs:0,growth:75000,dividend:0}};
  const performance={snapshots:{'2026-12-08':{accounts:{cash:{invested:200,cash:150}}}}};
  const backupText=createDashboardBackup(state,performance);
  const day='2026-12-09';
  const source={status:'preview-only',brokerThrough:'2026-12-08',stocksCafeCapturedOn:day,
    investment:[{market:'US',ticker:'DEMO',currency:'USD',brokerShares:3,status:'matched'}],
    retirement:[{market:'US',ticker:'DEMO',currency:'USD',shares:1,portfolio:'CPF-SRS'}]};
  const cashEvidence={capturedOn:day,labels:[
    {label:'Investment Main',exportSgd:'110.00',cashViewSgd:'100.00',nativeCashView:{USD:'80.00'}},
    ...['Investment SG','Investment HK','Investment (TOS)','CPF-IS'].map(label=>
      ({label,exportSgd:'0',cashViewSgd:'0',nativeCashView:{}})),
    {label:'CPF-SRS',exportSgd:'10.00',cashViewSgd:'10.00',nativeCashView:{SGD:'10.00'}}
  ]};
  const brokerCashEvidence={capturedOn:day,openingReportDate:'2026-12-07',through:'2026-12-08',
    currencies:{USD:{ibkrClosingCash:'80.00'}}};
  const report=previewDashboardState({backupText,source,cashEvidence,brokerCashEvidence});
  assert.deepEqual(report.quantities.changes,
    [{ticker:'DEMO',accountType:'Cash',from:2,to:3,costBasis:'verify-before-apply'}]);
  assert.deepEqual(report.quantities.review,[]);
  assert.equal(report.cash[0].cashSgd,'100.00');
  assert.equal(report.cash[0].differenceSgd,'-50.00');
  assert.equal(report.separateReserves.growth,75000);
  assert.equal(report.historySnapshots,1);
  assert.equal(report.performanceHistoryPreserved,true);
  assert.equal(state.holdings[0].shares,2);
  assert.equal(state.cash.brokers,150);
  const stale=previewDashboardState({backupText,source:{...source,brokerThrough:day},cashEvidence,brokerCashEvidence});
  assert.equal(stale.cash[0].reason,'broker-cash-cutoff-mismatch');
  assert.equal(stale.cash[1].status,'candidate');
  const undated=previewDashboardState({backupText,source,cashEvidence,brokerCashEvidence,
    nativeCash:{brokerThrough:source.brokerThrough,reportDatesAgree:false,status:'amounts-agree-date-unverified'}});
  assert.equal(undated.cash[0].reason,'native-cash-needs-same-cutoff-match');
  assert.equal(undated.cash[0].differenceSgd,undefined);
});
