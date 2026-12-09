import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {compareAccountExports} from './compare.mjs';
import {reconcileExecutions} from './reconcile.mjs';

async function main() {
  if (process.env.GITHUB_ACTIONS) throw Error();
  const {values}=parseArgs({options:{
    baseline:{type:'string'},candidate:{type:'string'},executions:{type:'string'},output:{type:'string'}
  }});
  if (!values.output || Boolean(values.executions)===Boolean(values.baseline||values.candidate)) throw Error();
  let report;
  if (values.executions) {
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
