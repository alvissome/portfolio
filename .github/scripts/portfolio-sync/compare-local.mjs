import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {previewDashboardState} from './dashboard-state-preview.mjs';
import {brokerCashByCurrency,previewBrokerDashboard} from './broker-dashboard.mjs';
import {parseFlexSnapshot} from './reconcile-snapshots.mjs';
import {compareCapturedNativeCash} from './native-cash.mjs';
import {compareAccountExports} from './compare.mjs';
import {reconcileExecutions} from './reconcile.mjs';
import {dryRunTrades} from './trade-dry-run.mjs';

async function main() {
  if (process.env.GITHUB_ACTIONS) throw Error();
  const {values}=parseArgs({options:{
    baseline:{type:'string'},candidate:{type:'string'},executions:{type:'string'},output:{type:'string'},
    'flex-trades':{type:'string'},'stockscafe-trades':{type:'string'},
    'broker-snapshot':{type:'string'},'holdings-preview':{type:'string'},through:{type:'string'},
    'dashboard-backup':{type:'string'},'account-cash':{type:'string'},'broker-cash-evidence':{type:'string'},
    'stockscafe-cash-snapshot':{type:'string'},
    from:{type:'string'},to:{type:'string'},account:{type:'string'},portfolio:{type:'string'}
  }});
  const dashboardMode=Boolean(values['broker-snapshot']||values['holdings-preview']||values.through);
  const tradeMode=Boolean((!dashboardMode && values['flex-trades'])||values['stockscafe-trades']||
    values.from||values.to||values.account||values.portfolio);
  const selected=[dashboardMode,tradeMode,Boolean(values.executions),Boolean(values.baseline||values.candidate)];
  if (!values.output || selected.filter(Boolean).length!==1 || (!dashboardMode &&
    (values['dashboard-backup']||values['account-cash']||values['broker-cash-evidence']||values['stockscafe-cash-snapshot']))) throw Error();
  const cashOnly=!values['holdings-preview'] && values['broker-snapshot'] && values['stockscafe-cash-snapshot'] &&
    !values.through && !values['flex-trades'] && !values['dashboard-backup'] && !values['account-cash'] &&
    !values['broker-cash-evidence'];
  let report;
  if (cashOnly) {
    const [snapshot,cash]=await Promise.all([
      readFile(values['broker-snapshot'],'utf8').then(parseFlexSnapshot),
      readFile(values['stockscafe-cash-snapshot'],'utf8').then(JSON.parse)
    ]);
    if (!snapshot.asOf || snapshot.issues.length || !snapshot.cash.length) throw Error();
    const brokerCash=Object.fromEntries([...brokerCashByCurrency(snapshot.cash)].map(([code,amount])=>[code,amount.toFixed(2)]));
    report={status:'preview-only',nativeCash:compareCapturedNativeCash(cash,brokerCash,snapshot.asOf)};
  } else if (dashboardMode) {
    const [snapshotCsv,holdingsCsv,tradeCsv]=await Promise.all([
      readFile(values['broker-snapshot'],'utf8'),readFile(values['holdings-preview'],'utf8'),
      values['flex-trades'] ? readFile(values['flex-trades'],'utf8') : undefined
    ]);
    report=previewBrokerDashboard({snapshotCsv,holdingsCsv,tradeCsv,through:values.through});
    const nativeCash=values['stockscafe-cash-snapshot'] ? compareCapturedNativeCash(
      JSON.parse(await readFile(values['stockscafe-cash-snapshot'],'utf8')),report.brokerNativeCash,report.brokerThrough) : null;
    if (values['dashboard-backup']) {
      const [backupText,cashEvidence,brokerCashEvidence]=await Promise.all([
        readFile(values['dashboard-backup'],'utf8'),
        values['account-cash'] ? readFile(values['account-cash'],'utf8').then(JSON.parse) : undefined,
        values['broker-cash-evidence'] ? readFile(values['broker-cash-evidence'],'utf8').then(JSON.parse) : undefined
      ]);
      report=previewDashboardState({backupText,source:report,cashEvidence,brokerCashEvidence,nativeCash});
    }
    if (nativeCash) report.nativeCash=nativeCash;
  } else if (tradeMode) {
    const [flexCsv,stocksCafeCsv]=await Promise.all([
      readFile(values['flex-trades'],'utf8'),readFile(values['stockscafe-trades'],'utf8')
    ]);
    report=dryRunTrades({flexCsv,stocksCafeCsv,from:values.from,to:values.to,account:values.account,portfolio:values.portfolio});
  } else if (values.executions) {
    report=reconcileExecutions(JSON.parse(await readFile(values.executions,'utf8')));
  } else {
    if (!values.baseline || !values.candidate) throw Error();
    const load=async dir=>Object.fromEntries(await Promise.all(['cash','srs','cpf'].map(async account=>
      [account,await readFile(join(dir,account+'.tsv'),'utf8')])));
    const [baseline,candidate]=await Promise.all([load(values.baseline),load(values.candidate)]);
    report=compareAccountExports(baseline,candidate);
  }
  await writeFile(values.output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
  if (report.equivalent===false) process.exitCode=2;
  console.log('Private comparison report saved.');
}

main().catch(()=>{
  console.error('Comparison failed. Check the input files, flags and that the output path is new.');
  process.exitCode=1;
});
