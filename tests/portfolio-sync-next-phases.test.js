import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {connectStocksCafe,connectStocksCafePilot} from '../.github/scripts/portfolio-sync/stockscafe.mjs';
import {openPilotJournal} from '../.github/scripts/portfolio-sync/pilot-journal.mjs';
import {compareBrokerCashEvidence,compareDashboardCash,dashboardRefreshReadiness} from '../.github/scripts/portfolio-sync/dashboard-readiness.mjs';
import {auditDashboardHoldings,previewDashboardRefresh,readDashboardHoldingsBaseline,reconcileDashboardHoldings} from '../.github/scripts/portfolio-sync/dashboard-audit.mjs';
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
    create:async (request,payload)=>{
      assert.equal(request.symbol,'DEMO');
      assert.equal(request.addtocash,true);
      assert.equal(request.fees,1.09);
      assert.equal(payload.expectedBrokerCashEffect,'-301.09');
      writes++;
    },
    verify:async()=>({transactionId:'demo-id',holdingsMatched:true,cashMatched:true})
  };
  await assert.rejects(runPilotCreate({preview:{...preview,candidate:{...preview.candidate,shares:'3',expectedBrokerCashEffect:'-451.09'}},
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
  const draft=previewDashboardRefresh(result);
  assert.equal(draft.requiresReview,true);
  const first=draft.rows[0];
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

test('private pilot transport submits only the approved addtocash create request to its simulated provider',async()=>{
  const writes=[];
  const {request}=describePilotCreate(preview);
  const properties=Object.fromEntries(Object.entries(request).map(([key,v])=>[key,{type:typeof v}]));
  properties.action.enum=['BUY','SELL','FEES'];
  const fetcher=async (_url,options)=>{
    if (options.method==='DELETE') return new Response(null,{status:204});
    const body=JSON.parse(options.body);
    const reply=result=>Response.json({jsonrpc:'2.0',id:body.id,result});
    if (body.method==='initialize') return reply({protocolVersion:'2025-03-26',capabilities:{tools:{}}});
    if (body.method==='notifications/initialized') return new Response(null,{status:202});
    if (body.method==='tools/list') return reply({tools:[{name:'add_transaction',
      inputSchema:{properties,required:['portfolio','action','date']}}]});
    if (body.params.name==='list_portfolio_labels') {
      return reply({structuredContent:{labels:[{labelName:'Investment Main',labelId:12}]}});
    }
    writes.push(body.params);
    return reply({structuredContent:{transactionId:123}});
  };
  const readClient=await connectStocksCafe({token:'sc_mcp_demo',fetcher});
  await assert.rejects(readClient.read('add_transaction',request),/read-only/);
  await readClient.close();
  const existingActions=process.env.GITHUB_ACTIONS;
  delete process.env.GITHUB_ACTIONS;
  let pilotClient;
  try {
    pilotClient=await connectStocksCafePilot({token:'sc_mcp_demo',fetcher});
  } finally {
    if (existingActions!==undefined) process.env.GITHUB_ACTIONS=existingActions;
  }
  const state={portfolio:'Investment Main',symbol:'DEMO',exchange:'USX',currency:'USD',shares:'1',cash:'1000'};
  const journal=journalFixture();
  const call={preview,approvedDigest:approval,journal,
    preflight:async()=>({...state,status:'ready'}),
    verify:async (payload,before)=>({transactionId:'123',
      ...checkPilotSideEffects(payload,before,{...state,shares:'3',cash:'698.91'})})};
  assert.equal((await pilotClient.runCreate(call)).status,'verified');
  assert.equal((await pilotClient.runCreate(call)).status,'already-claimed');
  assert.deepEqual(writes,[{name:'add_transaction',arguments:request}]);
  await pilotClient.close();
});

test('an inconsistent IBKR net cash value prevents construction of a request',()=>{
  assert.throws(()=>describePilotCreate({...preview,candidate:{...preview.candidate,
    expectedBrokerCashEffect:'-300.00'}}),/IBKR net cash/);
});

test('readiness reports missing legacy Investment scope and holds account cash for separate verification',()=>{
  const fields=Object.fromEntries(['nativeCurrency','quantity','nativeCost','nativeClose',
    'baseCost','baseValue','baseProfitWithDividends','valuationDate'].map(key=>[key,{status:'matched'}]));
  const portfolios=['Investment Main','Investment HK','Investment SG','CPF-IS','CPF-SRS']
    .map(label=>({label,status:'observed',holdings:[{status:'observed',fields}],extra:[]}));
  const draft=dashboardRefreshReadiness({portfolios});
  assert.equal(draft.status,'preview-only');
  assert.deepEqual(draft.accounts[0].missingScopes,['Investment (TOS)']);
  assert.equal(draft.accounts[0].hasCompleteInventory,false);
  assert.equal(draft.accounts[1].hasCompleteInventory,true);
  assert.equal(draft.accounts[1].cash,'not-compared');
});

test('cash comparison retains explicit zero and does not net discrepancies between labels',()=>{
  const capturedOn='2026-12-09';
  const evidence={capturedOn,labels:[
    {label:'A',exportSgd:'100.10',cashViewSgd:'101.10'},
    {label:'B',exportSgd:'25.30',cashViewSgd:'24.30'},
    {label:'C',exportSgd:'0',cashViewSgd:'0.00'}
  ]};
  assert.deepEqual(compareDashboardCash(evidence,['A','B','C'],capturedOn),{
    status:'different',exportSgd:'125.40',cashViewSgd:'125.40',differenceSgd:'0.00'
  });
  assert.equal(compareDashboardCash(evidence,['C'],capturedOn).status,'matched');
  assert.equal(compareDashboardCash(evidence,['missing'],capturedOn).status,'unverified');
  assert.throws(()=>compareDashboardCash(evidence,['A'],'2026-12-10'),/date or scope/);
});

test('independent cash corroboration matches native currencies without clearing SGD export differences',()=>{
  const capturedOn='2026-12-09';
  const evidence={capturedOn,labels:[
    {label:'Investment Main',exportSgd:'100.00',cashViewSgd:'110.00',nativeCashView:{USD:'40.00'}},
    {label:'Investment HK',exportSgd:'60.00',cashViewSgd:'60.00',nativeCashView:{USD:'10.00',HKD:'60.00'}},
    {label:'Investment SG',exportSgd:'3.00',cashViewSgd:'3.00',nativeCashView:{SGD:'3.00'}},
    {label:'Investment (TOS)',exportSgd:'0.00',cashViewSgd:'0.00',nativeCashView:{}}
  ]};
  const bridge={capturedOn,openingReportDate:'2026-12-07',through:'2026-12-08',
    currencies:{USD:{ibkrClosingCash:'50.00'},HKD:{ibkrClosingCash:'60.00'},SGD:{ibkrClosingCash:'3.00'}}};
  const cash=dashboardRefreshReadiness({capturedOn,portfolios:[]},evidence,bridge).accounts[0];
  assert.equal(cash.cash.status,'different');
  assert.deepEqual(cash.nativeBrokerCash,{status:'matched',through:'2026-12-08',mismatches:[]});
  assert.deepEqual(cash.cashPreview,{status:'candidate',cashSgd:'173.00',capturedOn,
    brokerThrough:'2026-12-08',source:'StocksCafe cash view corroborated in native currency by IBKR',
    exportDifferenceSgd:'10.00'});
  bridge.currencies.HKD.ibkrClosingCash='61.00';
  assert.deepEqual(compareBrokerCashEvidence(evidence,bridge,capturedOn).mismatches,['HKD']);
  assert.equal(dashboardRefreshReadiness({capturedOn,portfolios:[]},evidence,bridge)
    .accounts[0].cashPreview.status,'held-for-review');
  assert.equal(dashboardRefreshReadiness({capturedOn,portfolios:[]},evidence)
    .accounts[0].cashPreview.status,'held-for-review');
});

test('live dashboard baseline requires the six selected labels and scoped row evidence',async()=>{
  const labels=['Investment Main','Investment (TOS)','Investment HK','Investment SG','| CPF-IS','| CPF-SRS']
    .map((labelName,index)=>({labelName,labelId:index+1}));
  const tools=new Map([['get_holdings',{inputSchema:{properties:{portfolio:{type:'integer'}}}}]]);
  let repeatHolding=false;
  const client={read:async (_name,{portfolio})=>{
    const holding={labelIds:[portfolio],symbol:'DEMO',shares:1,exchange:'USX',currency:'USD'};
    const structuredContent={holdings:repeatHolding ? [holding,holding] : [holding]};
    const content=[{type:'text',text:JSON.stringify(structuredContent)}];
    return portfolio===1 ? {content} : {structuredContent,content};
  }};
  const baseline=await readDashboardHoldingsBaseline(client,tools,{structuredContent:{labels}},'2026-12-09');
  assert.equal(baseline.split('\n').length,7);
  assert.match(baseline,/"Investment \(TOS\)","2026-12-09"/);
  repeatHolding=true;
  const repeated=await readDashboardHoldingsBaseline(client,tools,{structuredContent:{labels}},'2026-12-09');
  assert.equal(repeated.split('\n').length,13);
  await assert.rejects(readDashboardHoldingsBaseline(client,tools,{structuredContent:{labels:labels.slice(0,5)}},
    '2026-12-09'),/scope is incomplete/);
});
