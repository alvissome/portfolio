import {ACCOUNT_TYPES,ACCOUNT_NAMES,parseAccountFile,planAccountImports} from './account-portfolio.js';
import {confirmationSnapshot,todaySG} from './performance-core.js';

const cashField={srs:'srs',cpf:'cpfIs'};
const metrics=['shares','currency','average_cost','bDiv'];
const values=holding=>holding ? metrics.map(key=>holding[key]??null) : null;
const signature=(state,account)=>JSON.stringify({
  holdings:state.holdings.filter(row=>row.accountType===ACCOUNT_TYPES[account]&&!row.exited)
    .map(row=>[row.ticker,values(row)]).sort(([a],[b])=>a.localeCompare(b)),
  cash:state.cash[cashField[account]]
});

export function planRetirementReview(draft,state,now=Date.now()) {
  if (!draft) return {accounts:[],message:'No StocksCafe retirement preview is available yet.'};
  const age=now-Date.parse(draft.capturedAt);
  if (!Number.isFinite(age)||age<0||age>4*86400000) return {accounts:[],message:'The StocksCafe preview has expired. Wait for the next sync.'};
  if (state.accountImportVersion!==1) return {accounts:[],message:'Complete the first account-specific import before syncing retirement accounts.'};
  const accounts=Object.keys(cashField).map(account=>{
    const entries=draft.entries?.filter(entry=>entry.account===account)??[];
    const entry=entries.length===1?entries[0]:null;
    if (!entry?.text) return {account,issue:entry?.issue??'No verified StocksCafe account data.'};
    try {
      const file={account,text:entry.text,name:'StocksCafe scheduled sync',source:'stockscafe-retirement-sync'};
      const {holdings,cash}=parseAccountFile(file.text,account,{allowMissingDividends:true});
      const {patch}=planAccountImports(state,[file]);
      const existing=new Map(state.holdings.filter(row=>row.accountType===ACCOUNT_TYPES[account]&&!row.exited).map(row=>[row.ticker,row]));
      const incoming=new Map(patch.holdings.filter(row=>row.importAccount===account&&!row.exited).map(row=>[row.ticker,row]));
      const changes=[...new Set([...existing.keys(),...incoming.keys()])].sort().flatMap(ticker=>{
        const before=values(existing.get(ticker)), after=values(incoming.get(ticker));
        return JSON.stringify(before)===JSON.stringify(after)?[]:[{ticker,before,after}];
      });
      const previousCash=state.cash[cashField[account]];
      return {account,changes,previousCash,cash,file,baseline:signature(state,account),
        dividendsUnavailable:holdings.some(row=>!Object.hasOwn(row,'bDiv'))};
    } catch (error) {
      return {account,issue:error.message};
    }
  });
  return {accounts,capturedAt:draft.capturedAt};
}

export function retirementReviewPending(review,seen) {
  return Boolean(review.capturedAt && review.capturedAt!==seen &&
    review.accounts.some(row=>row.issue||row.changes.length>0||row.previousCash!==row.cash));
}

export function confirmRetirementReview({review,latest,current,saved,selected}) {
  if (!review.capturedAt || latest?.capturedAt!==review.capturedAt || planRetirementReview(latest,current).message) {
    throw Error('The StocksCafe preview has changed. Open a new review.');
  }
  const approved=review.accounts.filter(row=>selected.includes(row.account)&&row.file);
  if (!approved.length || approved.some(row=>signature(current,row.account)!==row.baseline || signature(saved,row.account)!==row.baseline)) {
    throw Error('The dashboard balances or holdings changed. Refresh and review again.');
  }
  const files=approved.map(row=>row.file);
  planAccountImports(current,files);
  return files;
}

export function retirementMovements(history,account,date=todaySG()) {
  const start=history.settings?.capture?.[account]?.reconciledOn;
  const flows=Object.values(history.flows??{}).filter(row=>!row.voided&&row.account===account
    && row.date<=date&&(!start||row.date>=start)&&Number(row.total)!==0)
    .sort((a,b)=>a.date.localeCompare(b.date)||String(a.id).localeCompare(String(b.id)));
  return {start,flows};
}

export function planRetirementConfirmation(history,state,files,date=todaySG()) {
  const {patch}=planAccountImports(state,files);
  const next={...state,...patch};
  const accounts={},settings={dailyEnabled:true,checks:{},capture:{}},coverage={};
  for(const {account} of files){
    const {start}=retirementMovements(history,account,date);
    const prior=history.coverage?.[account]?.broker??history.coverage?.[account]?.total;
    const continuous=start&&prior&&prior.start<=start&&prior.end>=start;
    const options=continuous?{start:prior.start,basis:'broker'}:!prior?{start:start??date,basis:'broker'}:null;
    const result=confirmationSnapshot(history,next,{account,date,cash:next.cash[cashField[account]],coverage:options});
    Object.assign(accounts,result.snapshots[date].accounts);
    Object.assign(settings.checks,result.settings.checks);
    Object.assign(settings.capture,result.settings.capture);
    Object.assign(coverage,result.coverage);
  }
  return {next,performance:{snapshots:{[date]:{accounts,recordedAt:new Date().toISOString()}},settings,...(Object.keys(coverage).length?{coverage}:{})}};
}

export function showRetirementReview(review,privacy,{history,commit,signal,onMoneyMovements}) {
  return new Promise(resolve=>{
    const dialog=document.createElement('dialog');
    dialog.className='sc-cash-dialog';
    dialog.innerHTML='<form><h2>Review StocksCafe retirement sync</h2><p data-status></p><div data-accounts></div><div data-movements hidden></div><p role="alert"></p><div class="sc-cash-actions"><button type="button" data-close>Close</button><button type="button" data-money hidden>Record a missing movement</button><button type="submit" disabled>Review money movements</button></div></form>';
    const form=dialog.querySelector('form'), accounts=dialog.querySelector('[data-accounts]');
    const submit=form.querySelector('[type=submit]');
    dialog.querySelector('[data-status]').textContent=review.message??'StocksCafe data checked '+new Date(review.capturedAt).toLocaleString('en-SG',{timeZone:'Asia/Singapore'})+'. Compare proposed balances with your account records before applying.';
    const cash=value=>privacy?'S$•••':value==null?'Unavailable':'S$'+Number(value).toFixed(2);
    const position=value=>!value?'No holding':privacy?'•••':value[0]+' shares · '+value[1]+' '+value[2]+' average cost · '+cash(value[3])+' dividends';
    for(const row of review.accounts){
      const field=document.createElement('fieldset'), title=document.createElement('legend');
      title.textContent=ACCOUNT_NAMES[row.account];
      field.append(title);
      const status=document.createElement('p');
      const changed=row.file&&(row.changes.length||row.previousCash!==row.cash);
      status.textContent=row.issue??(changed?'Cash '+cash(row.previousCash)+' → '+cash(row.cash):'Holdings and cash match the dashboard.');
      field.append(status);
      if(row.dividendsUnavailable){
        const note=document.createElement('p');
        note.textContent='StocksCafe did not supply all dividend figures. Saved dividend amounts will be kept.';
        field.append(note);
      }
      if(changed){
        const list=document.createElement('ul');
        for(const change of row.changes){
          const item=document.createElement('li');
          item.textContent=change.ticker+' · '+position(change.before)+' → '+position(change.after);
          list.append(item);
        }
        field.append(list);
        const label=document.createElement('label'), checkbox=document.createElement('input');
        checkbox.type='checkbox';checkbox.name='account';checkbox.value=row.account;
        label.append(checkbox,' Apply this account');
        field.append(label);
      }
      accounts.append(field);
    }
    const movements=dialog.querySelector('[data-movements]'), money=dialog.querySelector('[data-money]');
    const warning=dialog.querySelector('[role=alert]');
    let selected=null,saving=false,closed=false;
    form.onchange=()=>{submit.disabled=saving||(selected?!form.elements.attest.checked:!accounts.querySelector('input:checked'));};
    const finish=value=>{
      if(closed)return;closed=true;
      signal?.removeEventListener('abort',cancel);
      dialog.close();dialog.remove();resolve(value);
    };
    const cancel=()=>finish(false);
    form.onsubmit=async event=>{
      event.preventDefault();
      if(saving)return;
      if(!selected){
        selected=new FormData(form).getAll('account');
        if(!selected.length){selected=null;return;}
        accounts.hidden=true;movements.hidden=false;money.hidden=false;
        const intro=document.createElement('p');
        intro.textContent='Compare recorded contributions and withdrawals with your statements. Purchases and sales using cash already in the account are internal trades.';
        movements.append(intro);
        for(const account of selected){
          const {start,flows}=retirementMovements(history,account);
          const field=document.createElement('fieldset'), legend=document.createElement('legend');
          legend.textContent=ACCOUNT_NAMES[account]+(start?' · since '+start:' · recorded movements');
          field.append(legend);
          const list=document.createElement('ul');
          for(const flow of flows){
            const item=document.createElement('li');
            item.textContent=flow.date+' · '+String(flow.kind).replaceAll('_',' ')+' · '+cash(flow.total);
            list.append(item);
          }
          if(!flows.length){const item=document.createElement('li');item.textContent='No external movements recorded for this period.';list.append(item);}
          field.append(list);movements.append(field);
        }
        const label=document.createElement('label'), attest=document.createElement('input');
        attest.type='checkbox';attest.name='attest';attest.required=true;
        label.append(attest,' I checked actual balances and confirmed all contributions, withdrawals and transfers are recorded.');
        movements.append(label);submit.textContent='Apply and confirm reconciliation';submit.disabled=true;
        return;
      }
      if(!form.elements.attest.checked)return;
      saving=true;submit.disabled=true;money.disabled=true;warning.textContent='';
      try{await commit(selected);finish(true);}
      catch(error){if(!closed){warning.textContent=error.message;saving=false;money.disabled=false;form.onchange();}}
    };
    dialog.querySelector('[data-close]').onclick=()=>{if(!saving)cancel();};
    money.onclick=()=>{if(!saving){cancel();onMoneyMovements();}};
    dialog.oncancel=event=>{event.preventDefault();if(!saving)cancel();};
    signal?.addEventListener('abort',cancel,{once:true});
    document.body.append(dialog);dialog.showModal();
  });
}
