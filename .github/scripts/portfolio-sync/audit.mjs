import {writeFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {retrieveFlex} from './flex.mjs';
import {inspectStocksCafeTransactions,readStocksCafePilotTrades} from './stockscafe-transactions.mjs';
import {compareLiveTradeEvidence,inspectFlexTradeReport,validDate} from './trade-dry-run.mjs';
import {connectStocksCafe,readTools} from './stockscafe.mjs';
import {describeStocksCafeScope,inspectFlexCsv,inspectStocksCafeResults,inspectStocksCafePortfolioCoverage} from './coverage.mjs';

function logCoverage(source,coverage) {
  const status = present => present ? 'observed' : 'unverified';
  console.log(`${source} coverage: holdings ${status(coverage.holdings)}; cash balance ${status(coverage.cash)}.`);
}

async function main() {
  const {values} = parseArgs({options:{
    source:{type:'string',default:'both'}, from:{type:'string'}, to:{type:'string'}, 'catalog-file':{type:'string'}
  }});
  if (!['both','stockscafe','ibkr','ibkr-trades','stockscafe-trades','trade-reconcile'].includes(values.source)) throw Error('Unknown audit source.');
  const readStocksCafe=['both','stockscafe','stockscafe-trades','trade-reconcile'].includes(values.source);
  if (values['catalog-file'] && (process.env.GITHUB_ACTIONS || !readStocksCafe || values.source==='trade-reconcile')) {
    throw Error('Schema files are supported only for a private local StocksCafe audit.');
  }
  if (readStocksCafe) {
    const client=await connectStocksCafe({token:process.env.STOCKSCAFE_MCP_READ_TOKEN});
    try {
      const catalog=await client.listTools();
      const tools=new Map(catalog.map(tool=>[tool.name,tool]));
      const found=readTools.filter(name=>tools.has(name));
      let calls=0, labels;
      for (const name of ['get_access_info','list_portfolio_labels']) {
        const tool=tools.get(name);
        if (tool && !tool.inputSchema.required?.length) {
          const result=await client.read(name);
          if (name==='list_portfolio_labels') labels=result;
          calls++;
        }
      }
      if (values['catalog-file']) {
        await writeFile(values['catalog-file'],JSON.stringify(catalog,null,2)+'\n',{flag:'wx',mode:0o600});
      }
      if (values.source==='trade-reconcile') {
        const today=Date.now();
        const from=values.from??new Date(today-45*86_400_000).toISOString().slice(0,10);
        const to=values.to??new Date(today-86_400_000).toISOString().slice(0,10);
        if (!validDate(from) || !validDate(to) || from>to) throw Error('Invalid trade comparison window.');
        const report=await retrieveFlex({token:process.env.IBKR_FLEX_TOKEN,queryId:process.env.IBKR_FLEX_TRADES_QUERY_ID,from,to});
        if (report.format!=='csv') throw Error('Trade reconciliation requires a Flex CSV.');
        console.log('Live trade reconciliation: IBKR Flex CSV retrieved.');
        const transactions=await readStocksCafePilotTrades(client,tools,labels,{from,to});
        const result=compareLiveTradeEvidence({flexCsv:report.body,transactions,from,to});
        console.log('Live trade reconciliation: '+JSON.stringify({
          oneToOneMatchesObserved:result.links.length>0,
          unresolvedBrokerEvidence:result.unresolved>0,
          unmatchedStocksCafeEvidence:result.unlinkedDestination>0
        }));
        return;
      }
      if (values.source==='stockscafe-trades') {
        const evidence=await inspectStocksCafeTransactions(client,tools,labels);
        console.log('StocksCafe transaction audit: '+JSON.stringify(evidence));
        return;
      }
      console.log(`StocksCafe MCP: ${found.length}/${readTools.length} documented read tools discovered, ${calls} account-access checks succeeded.`);
      const data = [];
      for (const name of ['get_holdings','get_portfolio_summary']) {
        const tool=tools.get(name);
        if (!tool || tool.inputSchema.required?.length) {
          console.log(`StocksCafe ${name}: no verified default call.`);
          data.push(null);
          continue;
        }
        try {
          data.push(await client.read(name));
        } catch {
          console.log(`StocksCafe ${name}: read failed.`);
          data.push(null);
        }
      }
      logCoverage('StocksCafe',inspectStocksCafeResults(...data));
      const scoped=await inspectStocksCafePortfolioCoverage(client,tools,labels,data);
      if (scoped.scopeConfirmed) console.log(`StocksCafe scoped evidence: holdings ${scoped.holdings}/5; cash balance ${scoped.cash}/5.`);
      else console.log(`StocksCafe scoped evidence: recognized ${scoped.labelsRecognized} portfolio labels; expected five.`);
      if (scoped.scopeConfirmed) console.log(`StocksCafe scoped requests: ${scoped.successfulReads}/${scoped.scopedCalls} succeeded.`);
      if (scoped.scopeConfirmed && (scoped.holdings!==5 || scoped.cash!==5)) {
        console.log('StocksCafe scope diagnostics: '+JSON.stringify(describeStocksCafeScope(tools,labels,data)));
      }
    } finally {
      await client.close();
    }
  }
  if (values.source!=='stockscafe') {
    const isTrades=values.source==='ibkr-trades';
    const queryId=isTrades ? process.env.IBKR_FLEX_TRADES_QUERY_ID : process.env.IBKR_FLEX_QUERY_ID;
    if (isTrades && !queryId) {
      console.error('Set IBKR_FLEX_TRADES_QUERY_ID securely.');
      process.exitCode=1;
      return;
    }
    const days=isTrades && values.from===undefined && values.to===undefined ? 45 : undefined;
    const report=await retrieveFlex({token:process.env.IBKR_FLEX_TOKEN,queryId,
      from:values.from,to:values.to,days});
    console.log(`IBKR Flex: downloaded a ${report.format.toUpperCase()} report.`);
    if (isTrades) {
      if (report.format!=='csv') throw Error('Trades audit requires Flex CSV.');
      const observed=inspectFlexTradeReport(report.body);
      console.log('IBKR Flex Trades CSV columns recognized. Execution IDs '+(observed ? 'observed.' : 'unverified.'));
    } else if (report.format==='csv') {
      const evidence=inspectFlexCsv(report.body);
      logCoverage('IBKR Flex',evidence);
      const label=observed=>observed ? 'observed' : 'unverified';
      console.log(`IBKR Flex CSV sections: Open Positions ${label(evidence.openPositionsSection)}; Cash Report ${label(evidence.cashReportSection)}.`);
    } else console.log('IBKR Flex coverage: XML fields unverified.');
  }
}

main().catch(error=>{
  // Never surface provider payloads, response URLs, account records or CLI arguments.
  const safe=/^(StocksCafe (?:initialize|notifications\/initialized|tools\/(?:list|call)) (?:failed \((?:HTTP \d{3})\)\.|failed at the MCP layer\.|returned an unreadable response or connection failure\.)|Flex (?:SendRequest|GetStatement) failed \((?:\d{4}|HTTP \d{3}|network)\)\.|Set (?:STOCKSCAFE_MCP_READ_TOKEN|IBKR_FLEX_TOKEN and IBKR_FLEX_QUERY_ID) securely\.)$/;
  console.error(safe.test(error?.message) ? error.message : 'Portfolio source audit failed. Check the source, connection, or audit arguments.');
  process.exitCode=1;
});
