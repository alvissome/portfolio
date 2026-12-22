import {ACCOUNT_TYPES,ACCOUNT_NAMES,parseAccountFile,planAccountImports} from './account-portfolio.js';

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

export function showRetirementReview(review,privacy) {
  return new Promise(resolve=>{
    const dialog=document.createElement('dialog');
    dialog.className='sc-cash-dialog';
    dialog.innerHTML='<form><h2>Review StocksCafe retirement sync</h2><p data-status></p><div data-accounts></div><div class="sc-cash-actions"><button type="button">Close</button><button type="submit" disabled>Apply selected accounts</button></div></form>';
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
    form.onchange=()=>{submit.disabled=!form.querySelector('input:checked');};
    const finish=value=>{dialog.close();dialog.remove();resolve(value);};
    form.onsubmit=event=>{event.preventDefault();finish(new FormData(form).getAll('account'));};
    form.querySelector('[type=button]').onclick=()=>finish([]);
    dialog.oncancel=event=>{event.preventDefault();finish([]);};
    document.body.append(dialog);dialog.showModal();
  });
}
