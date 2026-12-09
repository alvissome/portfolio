import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {compareAccountExports} from './compare.mjs';
import {reconcileExecutions} from './reconcile.mjs';
import {dryRunTrades} from './trade-dry-run.mjs';

async function main() {
  if (process.env.GITHUB_ACTIONS) throw Error();
  const {values}=parseArgs({options:{
    baseline:{type:'string'},candidate:{type:'string'},executions:{type:'string'},output:{type:'string'},
    'flex-trades':{type:'string'},'stockscafe-trades':{type:'string'},
    from:{type:'string'},to:{type:'string'},account:{type:'string'},portfolio:{type:'string'}
  }});
  const tradeMode=Boolean(values['flex-trades']||values['stockscafe-trades']||
    values.from||values.to||values.account||values.portfolio);
  const selected=[tradeMode,Boolean(values.executions),Boolean(values.baseline||values.candidate)];
  if (!values.output || selected.filter(Boolean).length!==1) throw Error();
  let report;
  if (tradeMode) {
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
