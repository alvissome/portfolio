import assert from 'node:assert/strict';
import {describeStocksCafeScope,inspectFlexCsv,inspectStocksCafeResults,inspectStocksCafePortfolioCoverage} from '../.github/scripts/portfolio-sync/coverage.mjs';
import test from 'node:test';
import {retrieveFlex,retrieveFlexTrades} from '../.github/scripts/portfolio-sync/flex.mjs';
import {connectStocksCafe} from '../.github/scripts/portfolio-sync/stockscafe.mjs';
import {compareAccountExports} from '../.github/scripts/portfolio-sync/compare.mjs';
import {reconcileExecutions} from '../.github/scripts/portfolio-sync/reconcile.mjs';
import {scheduledTradeCutoff} from '../.github/scripts/portfolio-sync/trading-day.mjs';

test('scheduled trade cutoff uses the broker date and skips US equity closures',()=>{
  const monday=new Date('2026-12-13T22:10:00Z');
  assert.equal(scheduledTradeCutoff('2026-12-13',monday),'2026-12-11');
  assert.equal(scheduledTradeCutoff('2026-12-11',monday),'2026-12-11');
  assert.equal(scheduledTradeCutoff('2026-12-25',new Date('2026-12-27T22:10:00Z')),'2026-12-24');
  assert.equal(scheduledTradeCutoff('2027-03-26',new Date('2027-03-28T22:10:00Z')),'2027-03-25');
  assert.equal(scheduledTradeCutoff('2027-11-26',new Date('2027-11-28T22:10:00Z')),'2027-11-26');
  assert.equal(scheduledTradeCutoff('2026-12-11',new Date('2026-12-14T22:10:00Z')),'2026-12-11');
  assert.throws(()=>scheduledTradeCutoff(undefined,monday),/unavailable/);
  assert.throws(()=>scheduledTradeCutoff('2026-12-14',monday),/future/);
});

const ack='<FlexStatementResponse><Status>Success</Status><ReferenceCode>123</ReferenceCode><Url>https://example.invalid</Url></FlexStatementResponse>';
const error=code=>`<FlexStatementResponse><Status>Fail</Status><ErrorCode>${code}</ErrorCode><ErrorMessage>private</ErrorMessage></FlexStatementResponse>`;

test('Flex polls with bounded delays and ignores the returned URL',async()=>{
  const responses=[ack,error('1019'),'<?xml version="1.0"?><FlexQueryResponse><FlexStatements /></FlexQueryResponse>'];
  const urls=[],delays=[];
  const result=await retrieveFlex({token:'12345',queryId:'67890',from:'2026-10-01',to:'2026-10-31',
    fetcher:async(url,options)=>{
      urls.push(url);
      assert.equal(options.redirect,'error');
      return new Response(responses.shift());
    },
    sleep:async n=>delays.push(n)});
  assert.equal(result.format,'xml');
  assert.equal(urls[0].searchParams.get('fd'),'20261001');
  assert.equal(urls[0].searchParams.get('td'),'20261031');
  assert.equal(urls[1].searchParams.get('q'),'123');
  assert.equal(urls[1].hostname,urls[0].hostname);
  assert.deepEqual(delays,[1000,5000]);
});

test('Flex lookback applies only to SendRequest and excludes explicit dates',async()=>{
  const urls=[];
  const responses=[ack,'Col1,Col2\nfield,value'];
  const base={token:'12345',queryId:'98765',sleep:async()=>{}};
  await retrieveFlex({...base,days:45,fetcher:async url=>{
    urls.push(url);
    return new Response(responses.shift());
  }});
  assert.equal(urls[0].searchParams.get('p'),'45');
  assert.equal(urls[0].searchParams.has('fd'),false);
  assert.equal(urls[1].searchParams.has('p'),false);
  await assert.rejects(retrieveFlex({...base,days:45,from:'2026-10-01',to:'2026-10-31',
    fetcher:()=>assert.fail()}),/Invalid Flex lookback/);
});

test('Flex uses the lookback after an unavailable dated request only when enabled',async()=>{
  const requests=[];
  const csv='Col1,Col2\nfield,value';
  const options={token:'12345',queryId:'98765',from:'2026-10-29',to:'2026-12-12',sleep:async()=>{},
    fetcher:async url=>{
      requests.push(url.searchParams);
      return new Response(url.pathname.endsWith('GetStatement') ? csv : url.searchParams.has('p') ? ack : error('1001'));
    }};
  await assert.rejects(retrieveFlexTrades(options),{message:'Flex SendRequest failed (1001).'});
  assert.ok(requests.every(params=>params.get('td')==='20261212'));
  requests.length=0;
  assert.deepEqual(await retrieveFlexTrades({...options,lookbackOnUnavailable:true}),
    {format:'csv',body:csv,usedLookback:true});
  assert.equal(requests[7].get('p'),'45');
  assert.equal(requests[7].has('fd'),false);
  assert.equal(requests[7].has('td'),false);
});

test('Flex stops on invalid credentials or exhausted throttling and suppresses provider details',async()=>{
  const base={token:'12345',queryId:'98765',sleep:async()=>{}};
  await assert.rejects(retrieveFlex({...base,fetcher:async()=>new Response(error('1012'))}),
    {message:'Flex SendRequest failed (1012).'});
  let count=0;
  await assert.rejects(retrieveFlex({...base,fetcher:async()=>{
    count++;
    return new Response('',{status:429});
  }}),{message:'Flex SendRequest failed (HTTP 429).'});
  assert.equal(count,7);
  await assert.rejects(retrieveFlex({...base,from:'2026-02-30',to:'2026-03-01',fetcher:()=>assert.fail()}),/Invalid Flex date/);
});

test('StocksCafe discovers paginated tools, accepts MCP events and refuses write tools',async()=>{
  const calls=[];
  const client=await connectStocksCafe({token:'sc_mcp_fixture',fetcher:async(url,options)=>{
    assert.equal(url,'https://mcp.stocks.cafe/mcp');
    assert.equal(options.headers.Authorization,'Bearer sc_mcp_fixture');
    if (options.method==='DELETE') {
      assert.equal(options.headers['Mcp-Session-Id'],'example-session');
      return new Response(null,{status:204});
    }
    const {id,method,params}=JSON.parse(options.body);
    calls.push(method);
    const json=result=>({jsonrpc:'2.0',id,result});
    if (method==='initialize') return Response.json(json({protocolVersion:'2025-03-26',capabilities:{tools:{}}}),
      {headers:{'Mcp-Session-Id':'example-session'}});
    assert.equal(options.headers['Mcp-Session-Id'],'example-session');
    if (method==='notifications/initialized') return new Response(null,{status:202});
    if (method==='tools/list') return Response.json(json(params.cursor
      ? {tools:[{name:'add_transaction',inputSchema:{type:'object'}}]}
      : {tools:[{name:'get_holdings',inputSchema:{type:'object'}}],nextCursor:'page-2'}));
    return new Response(`event: message\ndata: ${JSON.stringify(json({content:[]}))}\n\n`,
      {headers:{'Content-Type':'text/event-stream'}});
  }});
  assert.deepEqual((await client.listTools()).map(tool=>tool.name),['get_holdings','add_transaction']);
  await assert.rejects(client.read('add_transaction'),/outside the read-only allowlist/);
  assert.deepEqual(await client.read('get_holdings'),{content:[]});
  assert.deepEqual(calls,['initialize','notifications/initialized','tools/list','tools/list','tools/call']);
  await client.close();
});

test('StocksCafe rejects unauthenticated or faulty MCP responses without exposing contents',async()=>{
  await assert.rejects(connectStocksCafe({token:'sc_mcp_fixture',fetcher:async()=>new Response('private',{status:401})}),
    {message:'StocksCafe initialize failed (HTTP 401).'});
});

const header='Symbol\tExchange\tName\tCurrency\tShares\tAveragePrice\tClose\tCostInBaseCurrency\tValueInBaseCurrency\tProfitAndLossPlusDividendInBaseCurrency\tDividendPercent';
const holding='XYZ\tUSX\tExample\tUSD\t1.5\t20\t22\t40\t44\t6\t0.5%';
const cash='CASH\t\t\tSGD\t0';
const tsv=(row=holding,balance=cash)=>[header,row,balance].filter(Boolean).join('\n');
const sample=()=>({cash:tsv(),srs:tsv(),cpf:tsv()});
test('TSV comparison reports changed account fields and keeps unknown cash distinct from zero',()=>{
  assert.equal(compareAccountExports(sample(),sample()).equivalent,true);
  const candidate=sample();
  candidate.srs=tsv(holding.replace('\t1.5\t','\t1.25\t'),'');
  candidate.cpf=tsv(holding.replace(/^XYZ/,'ABC'));
  const diff=compareAccountExports(sample(),candidate);
  assert.equal(diff.equivalent,false);
  assert.deepEqual(diff.accounts.srs.changed,[{listing:['USX','XYZ'],fields:['Shares']}]);
  assert.equal(diff.accounts.srs.cash,'unverified');
  assert.deepEqual(diff.accounts.cpf.missing,[['USX','XYZ']]);
  assert.deepEqual(diff.accounts.cpf.extra,[['USX','ABC']]);
});

const first={account:'fixture-account',executionId:'one',portfolio:'p',listing:'ABC',date:'2026-10-09',
  side:'BUY',currency:'USD',quantity:'1.50',price:'22.00',commissionCurrency:'USD',commission:'1.0'};
const second={...first,executionId:'two'};
const existing={...first,id:'destination',quantity:'1.5'};
const link={account:first.account,executionId:first.executionId,destinationId:existing.id};
const reconcile=options=>reconcileExecutions({broker:[first,second],destination:[existing],complete:true,...options});
const statuses=report=>report.records.map(row=>row.status);

test('distinct identical fills require explicit links and remain distinct on rerun',()=>{
  assert.deepEqual(statuses(reconcile({links:[link]})),['matched','ambiguous-legacy-match']);
  assert.deepEqual(statuses(reconcile({})),['ambiguous-legacy-match','ambiguous-legacy-match']);
  assert.deepEqual(statuses(reconcile({broker:[first,first]})),['duplicate-source-id']);
  assert.throws(()=>reconcile({links:[link,{...link,executionId:'two'}]}),/unique/);
});

test('correction, missing coverage, fees and fractional execution discrepancies are held for review',()=>{
  assert.deepEqual(statuses(reconcile({broker:[first,{...second,originalExecutionId:'one'}],links:[link]})),
    ['correction-review','correction-review']);
  assert.deepEqual(statuses(reconcile({complete:false,links:[link]})),['coverage-unverified','coverage-unverified']);
  assert.deepEqual(statuses(reconcile({destination:[{...existing,commission:'1.25'}],links:[link]})),
    ['linked-record-differs','unmatched-review']);
  const report=reconcile({broker:[{...first,quantity:'0.75'}],links:[link],unsupported:['fx','transfer']});
  assert.deepEqual(statuses(report),['linked-record-differs']);
  assert.deepEqual(report.unsupported,['fx','transfer']);
});

test('StocksCafe coverage recognizes holdings and explicit cash, including zero',()=>{
  const holdings={structuredContent:{holdings:[{symbol:'XYZ',quantity:'0.5'}]}};
  assert.deepEqual(inspectStocksCafeResults(holdings,{content:[{type:'text',text:'{"cashBalance":{"SGD":0}}'}]}),
    {holdings:true,cash:true});
  assert.deepEqual(inspectStocksCafeResults(holdings,{structuredContent:{nav:200,cashFlow:14}}),{holdings:true,cash:false});
  assert.deepEqual(inspectStocksCafeResults({structuredContent:{holdings:[{symbol:'CASH',shares:'0'}]}}),
    {holdings:false,cash:true});
  assert.deepEqual(inspectStocksCafeResults(undefined,{content:[{type:'text',text:'Cash balance: 1'}]}),
    {holdings:false,cash:false});
});

test('Flex coverage tracks open positions and ending cash separately from trades',()=>{
  const trades='Symbol,Quantity,TradePrice\nXYZ,2,3';
  const positions='HEADER,Open Positions,Symbol,Quantity,PositionValue\nDATA,Open Positions,XYZ,0.5,9';
  const cash='HEADER,Cash Report,Currency,EndingCash\nDATA,Cash Report,SGD,0';
  assert.deepEqual(inspectFlexCsv(trades),{holdings:false,cash:false,openPositionsSection:false,cashReportSection:false});
  assert.deepEqual(inspectFlexCsv([trades,positions,cash].join('\n')),{holdings:true,cash:true,openPositionsSection:true,cashReportSection:true});
  assert.deepEqual(inspectFlexCsv('Symbol,Quantity,PositionValue\nXYZ,,9\nCurrency,EndingCash\nUSD,'),{holdings:false,cash:false,openPositionsSection:true,cashReportSection:true});
});


test('StocksCafe portfolio audit calls each declared scope and never counts an unscoped summary',async()=>{
  const calls=[];
  const client={read:async(name,args)=>{
    calls.push([name,args]);
    return {structuredContent:{holdings:[{ticker:'XYZ',quantity:1}],cashBalance:args.labelId==='id-4' ? null : 0}};
  }};
  const tools=new Map([
    ['get_holdings',{inputSchema:{properties:{labelId:{type:'string'}},required:['labelId']}}],
    ['get_portfolio_summary',{inputSchema:{properties:{}}}]
  ]);
  const labels={structuredContent:{labels:Array.from({length:5},(_,i)=>({id:'id-'+i,name:'fixture-'+i}))}};
  assert.deepEqual(await inspectStocksCafePortfolioCoverage(client,tools,labels),{labelsRecognized:5,scopeConfirmed:true,holdings:5,cash:4,scopedCalls:5,successfulReads:5});
  assert.equal(calls.length,5);
  assert.ok(calls.every(([name])=>name==='get_holdings'));
  assert.deepEqual(await inspectStocksCafePortfolioCoverage(client,tools),{labelsRecognized:0,scopeConfirmed:false,holdings:0,cash:0,scopedCalls:0,successfulReads:0});
  assert.equal(calls.length,5);
});

test('scoped labels can come from nested JSON or fenced MCP text',async()=>{
  const portfolio={data:{portfolio_labels:Array.from({length:5},(_,i)=>({
    portfolio_label_id:'private-'+i,label_name:'fixture-'+i
  }))}};
  const labels={content:[{type:'text',text:'```json\n'+JSON.stringify(portfolio)+'\n```'}]};
  const tools=new Map([['get_holdings',{inputSchema:{properties:{portfolio_label_ids:{type:'array',items:{type:'string'}}}}}]]);
  const calls=[];
  const client={read:async(name,args)=>{
    calls.push(args.portfolio_label_ids);
    return {structuredContent:{holdings:[{symbol:'XYZ',shares:'1'}]}};
  }};
  assert.deepEqual(await inspectStocksCafePortfolioCoverage(client,tools,labels),
    {labelsRecognized:5,scopeConfirmed:true,holdings:5,cash:0,scopedCalls:5,successfulReads:5});
  assert.deepEqual(calls,[['private-0'],['private-1'],['private-2'],['private-3'],['private-4']]);
});


test('portfolio evidence can come from an explicitly labelled grouped response or nullable MCP filters',async()=>{
  const ids=[1,2,3,4,5];
  const labels={structuredContent:{labels:ids.map(id=>({id,name:'fixture-'+id}))}};
  const combined=[{structuredContent:{positions:ids.map(portfolio_id=>({portfolio_id,symbol:'XYZ',shares:1}))}},
    {structuredContent:{cashBalance:100,byPortfolio:[{portfolio_label:'fixture-1',cashBalance:0}]}}];
  const tools=new Map([['get_portfolio_summary',{inputSchema:{properties:{
    portfolio_label_id:{anyOf:[{type:'integer'},{type:'null'}]}
  }}}]]);
  const calls=[];
  const client={read:async(name,args)=>{
    calls.push(args.portfolio_label_id);
    return args.portfolio_label_id===5 ? null : {structuredContent:{cashBalance:0}};
  }};
  assert.deepEqual(await inspectStocksCafePortfolioCoverage(client,tools,labels,combined),
    {labelsRecognized:5,scopeConfirmed:true,holdings:5,cash:4,scopedCalls:4,successfulReads:3});
  assert.deepEqual(calls,[2,3,4,5]);
});


test('public scope diagnostics report only allowlisted structural names and counts',()=>{
  const tests=new Map([['get_holdings',{inputSchema:{properties:{
    portfolio_label:{type:'string',enum:['Private Portfolio']},'Private Field':{type:'object'}
  }}}]]);
  const labels={structuredContent:{labels:[{label:'Private Portfolio',id:'private-id'}]}};
  const combined=[{structuredContent:{holdings:[{symbol:'PRIVATE-TICKER',shares:1234}],PrivateKey:'private-value'}}];
  const report=describeStocksCafeScope(tests,labels,combined);
  assert.equal(report.labelsWithId,1);
  assert.deepEqual(report.schemas,[{parameters:2,named:['portfoliolabel']},{parameters:0,named:[]}]);
  assert.deepEqual(report.holdings.keys,['holdings','shares','symbol']);
  assert.doesNotMatch(JSON.stringify(report),/private|1234/i);
});


test('generic StocksCafe scope is accepted only with the requested singleton label ID',async()=>{
  const ids=[1,2,3,4,5];
  const labels={structuredContent:{result:ids.map(labelId=>({labelId,labelName:'fixture-'+labelId}))}};
  const tools=new Map(['get_holdings','get_portfolio_summary'].map(name=>[name,{inputSchema:{
    properties:{portfolio:{type:'string'}}
  }}]));
  const client={read:async(name,{portfolio})=>{
    if (!portfolio.startsWith('fixture-')) {
      return {structuredContent:{labelIds:ids,result:[{symbol:'XYZ',shares:2}],cashBalance:50}};
    }
    const id=Number(portfolio.at(-1));
    if (name==='get_holdings') {
      return {structuredContent:{labelIds:[id], result:[{symbol:'XYZ',shares:2}]}};
    }
    return {structuredContent:{labelIds:[id], cashBalance:0}};
  }};
  const result=await inspectStocksCafePortfolioCoverage(client,tools,labels);
  assert.deepEqual(result,{labelsRecognized:5,scopeConfirmed:true,holdings:5,cash:5,scopedCalls:10,successfulReads:10});
  const tooBroad={read:async()=>({structuredContent:{labelIds:ids,result:[{symbol:'XYZ',shares:2}],cashBalance:50}})};
  assert.deepEqual(await inspectStocksCafePortfolioCoverage(tooBroad,tools,labels),
    {labelsRecognized:5,scopeConfirmed:true,holdings:0,cash:0,scopedCalls:20,successfulReads:20});
});
