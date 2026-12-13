import {previewBrokerDashboard} from './broker-dashboard.mjs';
import {parseFlexSnapshot} from './reconcile-snapshots.mjs';
import {reconcileNativeCash} from './native-cash.mjs';
import {appendFile,readFile,writeFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {dashboardRefreshReadiness} from './dashboard-readiness.mjs';
import {auditDashboardHoldings,previewDashboardRefresh,readDashboardHoldingsBaseline,reconcileDashboardHoldings} from './dashboard-audit.mjs';
import {describePilotCreate} from './stockscafe-create-pilot.mjs';
import {previewPilotTrade} from './pilot-preview.mjs';
import {retrieveFlex,retrieveFlexTrades} from './flex.mjs';
import {inspectStocksCafeTransactions,readStocksCafePilotTrades} from './stockscafe-transactions.mjs';
import {compareLiveTradeEvidence,inspectFlexTradeReport,validDate} from './trade-dry-run.mjs';
import {scheduledTradeCutoff} from './trading-day.mjs';
import {connectStocksCafe,readTools} from './stockscafe.mjs';
import {describeStocksCafeScope,inspectFlexCsv,inspectStocksCafeResults,inspectStocksCafePortfolioCoverage} from './coverage.mjs';

const comparisonFailures=new Map([
  ['The broker snapshot or report window requires review.','broker-snapshot-validation'],
  ['Broker account or listing evidence is ambiguous.','broker-account-or-listing'],
  ['Ambiguous broker cash breakout.','broker-cash-breakout'],
  ['The private six-portfolio holdings preview is required.','recorder-holdings-header'],
  ['Incomplete StocksCafe holding row.','recorder-holding-row'],
  ['Invalid scoped StocksCafe holding.','recorder-holding-validation'],
  ['Duplicate listing in a StocksCafe scope.','recorder-duplicate-listing'],
  ['StocksCafe capture date or full six-label scope is unverified.','recorder-date-or-scope']
]);

function singaporeCaptureDate() {
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Singapore',year:'numeric',month:'2-digit',day:'2-digit'})
    .formatToParts(new Date());
  const fields=Object.fromEntries(parts.map(({type,value})=>[type,value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function logCoverage(source,coverage) {
  const status = present => present ? 'observed' : 'unverified';
  console.log(`${source} coverage: holdings ${status(coverage.holdings)}; cash balance ${status(coverage.cash)}.`);
}

async function main() {
  const {values} = parseArgs({options:{
    source:{type:'string',default:'both'}, from:{type:'string'}, to:{type:'string'}, 'catalog-file':{type:'string'},
    'mappings-file':{type:'string'}, 'preview-file':{type:'string'},
    'holdings-baseline':{type:'string'}, 'holdings-diff':{type:'string'}, 'holdings-cash':{type:'string'}, 'holdings-broker-cash':{type:'string'}
  }});
  if (!['both','stockscafe','ibkr','ibkr-trades','stockscafe-trades','trade-reconcile','dashboard-holdings','dashboard-continuity','stockscafe-create-schema'].includes(values.source)) throw Error('Unknown audit source.');
  const compareHoldings=Boolean(values['holdings-baseline']||values['holdings-diff']||values['holdings-cash']||values['holdings-broker-cash']);
  if (compareHoldings && (process.env.GITHUB_ACTIONS || values.source!=='dashboard-holdings' ||
    !values['holdings-baseline'] || !values['holdings-diff'])) throw Error('Use both private holdings comparison paths.');
  const createSchema=values.source==='stockscafe-create-schema';
  if (createSchema && (process.env.GITHUB_ACTIONS || !values['catalog-file'])) {
    throw Error('Use a private runtime and catalog path for the StocksCafe write-grant schema.');
  }
  const privatePreview=Boolean(values['mappings-file']||values['preview-file']);
  if (privatePreview && (process.env.GITHUB_ACTIONS || values.source!=='trade-reconcile' ||
    !values['mappings-file'] || !values['preview-file'] || values.from!==undefined)) {
    throw Error('Use both private preview flags and the ledger start date in a private runtime.');
  }
  const ledger=privatePreview ? JSON.parse(await readFile(values['mappings-file'],'utf8')) : null;
  const readStocksCafe=['both','stockscafe','stockscafe-trades','trade-reconcile','dashboard-holdings','dashboard-continuity','stockscafe-create-schema'].includes(values.source);
  if (values['catalog-file'] && (process.env.GITHUB_ACTIONS || !readStocksCafe || values.source==='trade-reconcile')) {
    throw Error('Schema files are supported only for a private local StocksCafe audit.');
  }
  if (readStocksCafe) {
    const token=createSchema ? process.env.STOCKSCAFE_MCP_PILOT_TOKEN : process.env.STOCKSCAFE_MCP_READ_TOKEN;
    const client=await connectStocksCafe({token});
    try {
      const catalog=await client.listTools();
      if (createSchema) {
        await writeFile(values['catalog-file'],JSON.stringify(catalog,null,2)+'\n',{flag:'wx',mode:0o600});
        console.log('Private StocksCafe tool schema saved.');
        return;
      }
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
      if (values.source==='dashboard-continuity') {
        let stage='IBKR Flex snapshot';
        let broker;
        try {
          const snapshot=await retrieveFlex({token:process.env.IBKR_FLEX_TOKEN,queryId:process.env.IBKR_FLEX_QUERY_ID});
          if (snapshot.format!=='csv') throw Error('The broker dashboard check requires a Flex CSV.');
          broker=parseFlexSnapshot(snapshot.body);
          if (process.env.GITHUB_OUTPUT) {
            await appendFile(process.env.GITHUB_OUTPUT,`broker_report_date=${broker.asOf??''}\n`);
          }
          stage='StocksCafe scoped holdings';
          const capturedOn=singaporeCaptureDate();
          const holdingsCsv=await readDashboardHoldingsBaseline(client,tools,labels,capturedOn);
          stage='holdings and cash comparison';
          const report=previewBrokerDashboard({snapshotCsv:snapshot.body,holdingsCsv,through:broker.asOf});
          const nativeCash=await reconcileNativeCash(client,tools,labels,report.brokerNativeCash,broker.asOf);
          console.log('Dashboard continuity audit: '+JSON.stringify({
            fullHoldingsScope:true,investmentQuantitiesAgree:!report.reviewRequired,
            retirementHoldingsObserved:report.retirement.length>0,
            brokerNativeCashObserved:Object.keys(report.brokerNativeCash).length>0,
            nativeCash
          }));
        } catch (error) {
          console.error('Dashboard continuity audit stopped: '+JSON.stringify({
            stage,validation:comparisonFailures.get(error?.message)??'unclassified',
            ...(broker&&{brokerReportDateObserved:!!broker.asOf,brokerPositionRowsObserved:broker.holdings.length>0,
              brokerCashRowsObserved:broker.cash.length>0,brokerValidationIssuesObserved:broker.issues.length>0})
          }));
          throw error;
        }
        return;
      }
      if (values.source==='dashboard-holdings') {
        if (compareHoldings) {
          const capturedOn=singaporeCaptureDate();
          const csv=await readFile(values['holdings-baseline'],'utf8');
          const report=await reconcileDashboardHoldings(client,tools,labels,csv,{capturedOn});
          const preview=previewDashboardRefresh(report);
          const cashEvidence=values['holdings-cash'] ? JSON.parse(await readFile(values['holdings-cash'],'utf8')) : undefined;
          const brokerCashEvidence=values['holdings-broker-cash']
            ? JSON.parse(await readFile(values['holdings-broker-cash'],'utf8')) : undefined;
          const readiness=dashboardRefreshReadiness(report,cashEvidence,brokerCashEvidence);
          await writeFile(values['holdings-diff'],JSON.stringify({...report,preview,readiness},null,2)+'\n',{flag:'wx',mode:0o600});
          console.log('Private holdings comparison saved.');
          return;
        }
        const coverage=await auditDashboardHoldings(client,tools,labels);
        console.log('Dashboard holdings field audit: '+JSON.stringify(coverage));
        return;
      }
      if (values.source==='trade-reconcile') {
        const today=Date.now();
        const from=(privatePreview ? ledger?.window?.from : values.from??new Date(today-45*86_400_000).toISOString().slice(0,10));
        const to=values.to??(process.env.CC_STAGE_SYNC==='true' && process.env.GITHUB_ACTIONS
          ? scheduledTradeCutoff(process.env.IBKR_BROKER_REPORT_DATE,new Date(today))
          : new Date(today-86_400_000).toISOString().slice(0,10));
        if (!validDate(from) || !validDate(to) || from>to) throw Error('Invalid trade comparison window.');
        if (process.env.CC_STAGE_SYNC==='true' && process.env.GITHUB_ACTIONS) {
          console.log(`Scheduled IBKR trade cutoff: ${to}.`);
        }
        const syncStages=process.env.CC_STAGE_SYNC==='true' && !privatePreview;
        const report=await retrieveFlexTrades({
          token:process.env.IBKR_FLEX_TOKEN,queryId:process.env.IBKR_FLEX_TRADES_QUERY_ID,from,to,
          lookbackOnUnavailable:!syncStages && !privatePreview && values.from===undefined && values.to===undefined
        });
        if (report.format!=='csv') throw Error('Trade reconciliation requires a Flex CSV.');
        console.log('Live trade reconciliation: IBKR Flex CSV retrieved.');
        if (report.usedLookback) console.log('Live trade reconciliation: IBKR used the rolling 45-day lookback.');
        let stageSyncFailed=false;
        if (syncStages) {
          try {
            const {syncPersonalStages}=await import('./run-cc-stage-sync.mjs');
            await syncPersonalStages({csv:report.body,from,through:to,now:new Date(today).toISOString()});
            console.log('Command Centre stage sync completed.');
          } catch {
            // Never include account, broker, or private portfolio details in Actions.
            console.error('Command Centre stage sync did not complete. Check the personal worker configuration and private queue.');
            stageSyncFailed=true;
          }
        }
        const transactions=await readStocksCafePilotTrades(client,tools,labels,{from,to});
        if (privatePreview) {
          const preview=previewPilotTrade({ledger,flexCsv:report.body,transactions,to});
          const report=preview.candidate ? {...preview, proposedStocksCafeCreate:describePilotCreate(preview)} : preview;
          await writeFile(values['preview-file'],JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
          console.log('Private StocksCafe pilot preview saved.');
          return;
        }
        const result=compareLiveTradeEvidence({flexCsv:report.body,transactions,from,to,collectMissing:true});
        console.log('Live trade reconciliation: '+JSON.stringify({
          oneToOneMatchesObserved:result.links.length>0,
          unresolvedBrokerEvidence:result.unresolved>0,
          unmatchedFillCandidateObserved:result.missing.length>0,
          unmatchedStocksCafeEvidence:result.unlinkedDestination>0
        }));
        if (stageSyncFailed) process.exitCode=1;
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
      if (scoped.scopeConfirmed) console.log(`StocksCafe scoped evidence: holdings ${scoped.holdings}/${scoped.labelsRecognized}; cash balance ${scoped.cash}/${scoped.labelsRecognized}.`);
      else console.log(`StocksCafe scoped evidence: recognized ${scoped.labelsRecognized} portfolio labels; expected five or six.`);
      if (scoped.scopeConfirmed) console.log(`StocksCafe scoped requests: ${scoped.successfulReads}/${scoped.scopedCalls} succeeded.`);
      if (scoped.scopeConfirmed && (scoped.holdings!==scoped.labelsRecognized || scoped.cash!==scoped.labelsRecognized)) {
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
  const cutoffErrors=['IBKR report date is unavailable or in the future.','NYSE holiday calendar needs updating.'];
  console.error(safe.test(error?.message) || cutoffErrors.includes(error?.message) ? error.message : 'Portfolio source audit failed. Check the source, connection, or audit arguments.');
  process.exitCode=1;
});
