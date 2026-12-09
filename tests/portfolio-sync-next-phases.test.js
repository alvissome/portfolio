import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openPilotJournal} from '../.github/scripts/portfolio-sync/pilot-journal.mjs';
import {auditDashboardHoldings,previewDashboardRefresh,reconcileDashboardHoldings} from '../.github/scripts/portfolio-sync/dashboard-audit.mjs';
import {summarizeCreateSchema} from '../.github/scripts/portfolio-sync/stockscafe-schema-check.mjs';
import {checkPilotSideEffects,describePilotCreate,runPilotCreate} from '../.github/scripts/portfolio-sync/stockscafe-create-pilot.mjs';

const preview={
  status:'candidate-for-review',portfolio:'Investment Main',
  candidate:{account:'demo',executionId:'exec-1',date:'2026-12-09',exchange:'USX',
    symbol:'DEMO',side:'BUY',shares:'2',price:'150',currency:'USD',ibkrCommission:'-1',
    ibkrTax:'-0.09',expectedBrokerCashEffect:'-301.09'}
};
const approval=describePilotCreate(preview).approvalDigest;

function journalFixture() {
  const entries=new Map();
  return {
    entries,
    async claim(key,state) {
      if (entries.has(key)) return false;
      entries.set(key,state);
      return true;
    },
    async complete(key,id) { entries.set(key,id); }
  };
}

test('simulated create verifies the approved payload and allows only one call per execution',async()=>{
  const journal=journalFixture();
  let writes=0;
  const adapter={
    preflight:async()=>({status:'ready'}),
    create:async payload=>{
      assert.equal(payload.symbol,'DEMO');
      assert.equal(payload.expectedBrokerCashEffect,'-301.09');
      writes++;
    },
    verify:async()=>({transactionId:'demo-id',holdingsMatched:true,cashMatched:true})
  };
  await assert.rejects(runPilotCreate({preview:{...preview,candidate:{...preview.candidate,shares:'3'}},
    approvedDigest:approval,journal,adapter}),/Approval does not match/);
  assert.equal(journal.entries.size,0);
  const outcomes=await Promise.all([1,2].map(()=>runPilotCreate({preview,approvedDigest:approval,journal,adapter})));
  assert.deepEqual(outcomes.map(x=>x.status).sort(),['already-claimed','verified']);
  assert.equal(writes,1);
});

test('a simulated unknown create outcome stays pending and suppresses retries',async()=>{
  const journal=journalFixture();
  let writes=0;
  const adapter={preflight:async()=>({status:'ready'}),
    create:async()=>{writes++;throw Error('timeout');}};
  const invocation={preview,approvedDigest:approval,journal,adapter};
  assert.equal((await runPilotCreate(invocation)).status,'reconciliation-required');
  assert.equal((await runPilotCreate(invocation)).status,'already-claimed');
  assert.equal(writes,1);
});

test('dashboard field audit reports only scoped coverage and preserves missing fields',async()=>{
  const labels={structuredContent:{labels:[{labelName:'Demo',labelId:1},{labelName:'Other',labelId:2}]}};
  const tools=new Map([['get_holdings',{inputSchema:{properties:{portfolio:{type:'integer'}}}}]]);
  const result=await auditDashboardHoldings({read:async()=>({structuredContent:{holdings:[
    {labelIds:[1],symbol:'SECRET_A',shares:3,exchange:'USX',currency:'USD',averagePrice:100,
      close:105,valueInBaseCurrency:414}
  ]}})},tools,labels);
  assert.equal(result.recognizedLabels,2);
  assert.equal(result.scopedHoldings,1);
  assert.equal(result.fields.quantity,1);
  assert.equal(result.fields.baseValue,1);
  assert.equal(result.fields.baseCost,0);
  assert.equal(result.fields.valuationDate,0);
  assert.doesNotMatch(JSON.stringify(result),/SECRET|USD|414|Demo/);
});

test('same-date comparison keeps export-only costs and flags an MCP quantity difference',async()=>{
  const day='2026-12-09';
  const holdings=[
    {labelName:'Investment Main',labelId:1},{labelName:'Investment HK',labelId:2},
    {labelName:'Investment SG',labelId:3},{labelName:'| CPF-IS',labelId:4},{labelName:'| CPF-SRS',labelId:5}
  ];
  const labels={structuredContent:{labels:holdings}};
  const tools=new Map([['get_holdings',{inputSchema:{properties:{portfolio:{type:'integer'}}}}]]);
  const client={read:async(_name,args)=>({structuredContent:{holdings:[{
    labelIds:[args.portfolio],symbol:'DEMO',exchange:'USX',currency:'USD',
    shares:args.portfolio===1?4:3,averagePrice:10,close:12
  }]}})};
  const header='Portfolio,ExportCapturedSGT,Exchange,Symbol,Currency,Shares,AveragePrice,Close,CostInBaseCurrency,ValueInBaseCurrency,ProfitAndLossPlusDividendInBaseCurrency,DividendPercent,ValuationTimestamp';
  const csv=[header,...holdings.map(row=>[row.labelName.replace(/^\|\s*/,''),day,
    'USX','DEMO','USD',3,10,12,39,48,9,'',''].join(','))].join('\n');
  const result=await reconcileDashboardHoldings(client,tools,labels,csv,{capturedOn:day});
  assert.equal(result.portfolios.length,5);
  const fields=result.portfolios[0].holdings[0].fields;
  assert.deepEqual(fields.quantity,{export:'3',mcp:'4',status:'different'});
  assert.deepEqual(fields.baseCost,{export:'39',mcp:null,status:'mcp-unverified'});
  assert.deepEqual(fields.valuationDate,{export:null,mcp:null,status:'export-unverified'});
  const first=previewDashboardRefresh(result).rows[0];
  assert.equal(first.inventory.quantity,undefined);
  assert.equal(first.inventory.nativeClose,'12');
  assert.equal(first.exportEvidence.baseCost,'39');
  await assert.rejects(reconcileDashboardHoldings(client,tools,labels,csv,{capturedOn:'2026-12-10'}),/different date/);
});

test('create schema audit reports only recognized create inputs and suppresses provider payload values',()=>{
  const inputSchema={properties:{symbol:{type:'string',default:'private-value'},
    addToCashTransactions:{type:'boolean'},'private-input':{type:'string'}},required:['symbol','private-input']};
  const result=summarizeCreateSchema([{name:'add_transaction',inputSchema},{name:'delete_transaction',inputSchema}]);
  assert.equal(result.length,1);
  assert.equal(result[0].name,'add_transaction');
  assert.deepEqual(result[0].inputs,[{field:'symbol',required:true,type:'string'},
    {field:'addtocashtransactions',required:false,type:'boolean'}]);
  assert.equal(result[0].otherRequired,1);
  assert.doesNotMatch(JSON.stringify(result),/private|delete/);
});

test('create schema resolves nullable references and safe cash defaults',()=>{
  const [tool]=summarizeCreateSchema([{name:'add_transaction',inputSchema:{
    required:['portfolio'],properties:{
      portfolio:{$ref:'#/$defs/Portfolio'},
      shares:{anyOf:[{type:'number'},{type:'null'}]},
      updateCash:{type:['null','boolean'],default:false}
    },$defs:{Portfolio:{oneOf:[{type:'integer'},{type:'string'}]}}
  }}]);
  assert.deepEqual(tool.inputs,[
    {field:'portfolio',required:true,type:'integer | string'},
    {field:'shares',required:false,type:'null | number'},
    {field:'updatecash',required:false,type:'boolean | null',default:false}
  ]);
});

test('a disk journal blocks duplicate creates across reopened handlers',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'stockscafe-journal-'));
  try {
    const {executionKey,approvalDigest,payload}=describePilotCreate(preview);
    const first=await openPilotJournal(directory), reopened=await openPilotJournal(directory);
    const claim={approvalDigest,reference:payload.reference};
    const results=await Promise.all([first.claim(executionKey,claim),reopened.claim(executionKey,claim)]);
    assert.equal(results.filter(Boolean).length,1);
    await first.complete(executionKey,'demo-id');
    assert.equal(await reopened.claim(executionKey,claim),false);
  } finally {
    await rm(directory,{recursive:true,force:true});
  }
});

test('pilot readback requires both the position change and the broker cash movement',()=>{
  const {payload}=describePilotCreate(preview);
  const before={portfolio:payload.portfolio,exchange:'USX',symbol:'DEMO',currency:'USD',shares:'1',cash:'500'};
  assert.deepEqual(checkPilotSideEffects(payload,before,{...before,shares:'3',cash:'198.91'}),
    {holdingsMatched:true,cashMatched:true});
  assert.deepEqual(checkPilotSideEffects(payload,before,{...before,shares:'3',cash:'500'}),
    {holdingsMatched:true,cashMatched:false});
  assert.deepEqual(checkPilotSideEffects(payload,before,{...before,shares:'3',cash:'198.91',currency:'SGD'}),
    {holdingsMatched:false,cashMatched:false});
});
