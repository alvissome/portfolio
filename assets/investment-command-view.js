import {remainingBuyStages} from './investment-strategy.js?v=stage-history-20261118';
import {planAction} from './investment-actions.js?v=plan-research-20261115';
import {renderMarketCallout} from './market-context.js?v=dashboard-overview-20261118';
import {money} from './investment-format.js?v=compact-price-20261114';
import {selectCategoryRows} from './strategy-categories.js?v=entry-sizing-20261114';
import {STRATEGY_CATEGORIES} from './strategy-categories.js?v=entry-sizing-20261114';
export const escapeHTML=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const esc=escapeHTML;
function notionStatus(request){
  if(request?.status==='Notion HTTP 404')return 'Database unavailable · connect Stock plans by ticker to your portfolio integration';
  if(request?.status==='Notion HTTP 403')return 'Access denied · check Notion connection permissions';
  if(request?.status==='Notion HTTP 401')return 'Check Notion connection token';
  if(request?.status==='queued'&&request.queuedAt)return 'Queued since '+new Date(request.queuedAt).toLocaleTimeString('en-SG',{timeZone:'Asia/Singapore',hour:'2-digit',minute:'2-digit'})+' SGT';
  return request?.status??'';
}
const priceChartButton=symbol=>`<button class="ic-chart-button" type="button" data-price-chart="${esc(symbol)}" aria-label="View price chart for ${esc(symbol)}" title="Price chart"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2 2v15h16M4 13l4-5 4 2 5-7"/></svg></button>`;
const journalDate=value=>Number.isFinite(Date.parse(value))?new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Singapore',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value)):'';
const pct=n=>Number.isFinite(n)?n.toFixed(2)+'%':'—';
const price=(n,c)=>Number.isFinite(n)&&n>0?esc(money(n,c)):'—';
const statusLabel={eligible:'Entry level reached',review:'Plan/data review',hold:'Monitoring',paused:'Additions paused',deferred:'Deferred',dismissed:'Dismissed',ordered:'Pending order recorded',sell:'Sell plan'};
const nextDate=today=>new Date(Date.parse(today+'T12:00:00Z')+86400000).toISOString().slice(0,10);
function fillFields(currency,fx,spent,budget){
 return `<label>Fill quantity<input type="number" name="quantity" step="any" min="0" required></label><label>Fill price (${esc(currency)})<input type="number" name="price" step="any" min="0" required></label><output data-fill-preview data-currency="${esc(currency)}" data-spent="${esc(spent||0)}" data-budget="${esc(budget??'')}"></output>`;
}
function stageSummary(stage,label,show){
 const status=label==='Next stage'?'Open · Next stage':label;
 return `<strong>${esc(stage.key.toUpperCase())} · budget ${show(stage.budget)} · ${status} <span class="ic-stage-spent">· Spent ${show(stage.spent)} of ${show(stage.budget)}</span></strong>`;
}
function savedFills(stage,show){
 return (stage.fills||[]).map(f=>`<small class="ic-saved-fill">${esc(f.date)} · ${esc(f.quantity)} × ${esc(f.price)} ${esc(f.currency)} · ${show(f.amount)}</small>`).join('');
}
function stageFillForm(plan,stage,today){
 return `<form data-fill="${esc(plan.symbol)}" data-stage="${esc(stage.id)}">${fillFields(plan.currency,null,stage.spent,stage.budget)}<label>Fill date<input name="date" type="date" max="${today}" value="${today}" required></label><label class="ic-finish-stage"><input type="checkbox" name="completeStage"> Complete stage</label><button>Save fill</button></form>`;
}
function stageCorrection(plan,stage,today){
 return `<details class="ic-stage-edit"><summary>Edit</summary>${stage.fills.map((fill,index)=>`<form data-correct-fill="${esc(plan.symbol)}" data-stage="${esc(stage.id)}" data-index="${index}"><label>Fill quantity<input name="quantity" type="number" min="0" step="any" value="${esc(fill.quantity)}" required></label><label>Fill price (${esc(fill.currency)})<input name="price" type="number" min="0" step="any" value="${esc(fill.price)}" required></label><label>Fill date<input name="date" type="date" max="${today}" value="${esc(fill.date)}" required></label><button>Save correction</button><p data-correction-feedback role="status"></p></form>`).join('')}</details>`;
}
function stageHistory(row,show,today,{inline=false}={}){
 const plan=row.plan;
 if(!plan||planAction(plan)!=='buy')return '';
 const active=remainingBuyStages(plan);
 const next=active.find(stage=>stage.id===row.entryStage?.id)||active[0];
 const lastCompleted=plan.stages.findLastIndex(stage=>stage.completed&&stage.spent>0);
 const later=active.filter(stage=>stage!==next);
 const past=plan.stages.filter(stage=>!active.includes(stage));
 const openStage=(stage,isNext)=>`<div class="ic-stage-card${isNext?' ic-next-stage':''}">${stageSummary(stage,isNext?'Next stage':'Open',show)}${savedFills(stage,show)}${isNext?stageFillForm(plan,stage,today):`<details><summary>Record fill</summary>${stageFillForm(plan,stage,today)}</details>`}</div>`;
 const pastStage=stage=>{
  const label=stage.completed?'Completed':stage.skipped||plan.stages.indexOf(stage)<lastCompleted?'Skipped':'No budget remaining';
  const edit=stage.fills?.length?stageCorrection(plan,stage,today):!stage.completed?`<button type="button" class="ic-secondary ic-edit-stage" data-review-plan="${esc(plan.symbol)}" data-review-stage="${esc(stage.key)}">Edit plan</button>`:'';
  return `<div class="ic-stage-card ic-past-stage">${stageSummary(stage,label,show)}${savedFills(stage,show)}${edit}</div>`;
 };
 const body=(next?openStage(next,true):'')+later.map(stage=>openStage(stage,false)).join('')+past.map(pastStage).join('');
 return `${inline?'<div class="ic-stage-history">':'<details class="ic-stage-history"><summary>Purchase stages and actual fills</summary>'}${body}${plan.archivedStages?.length?`<p>Earlier stages retained: ${plan.archivedStages.map(s=>`${esc(s.key.toUpperCase())} · ${show(s.spent)} spent · ${s.completed?'completed':s.skipped?'skipped':'inactive'}`).join('; ')}.</p>`:''}${inline?'</div>':'</details>'}`;
}
export function renderOpportunityCard(row,{show,today,chart=true}){
 const r=row.result,ready=row.status==='eligible',order=row.orders[0];
 const native=n=>row.fx>0?money(n/row.fx,row.currency):show(n);
 const action=planAction(row.plan);
 const holdHeading=row.holdTrigger==='date'?'Hold revisit due':row.holdTrigger?(row.priceTriggered?'Support reached':'Approaching support')+' · '+row.support.key.toUpperCase():null;
 const heading=order?'Pending order · '+show(row.orders.reduce((n,d)=>n+d.reserved,0)):holdHeading??(row.monitoringBuy?(row.quoteFresh?(row.priceTriggered?'Entry reached':row.approaching?'Approaching entry':'Watching next entry'):'Refresh quote to check entry')+' · '+row.entryStage.key.toUpperCase()+(ready?' · up to '+native(r.amount):''):row.concentration?'Review company allocation':row.overIV?'Review price against IV':!row.plan&&row.openOpportunity?(row.priceTriggered?'Price reached · set up plan':'Approaching support · set up plan'):!row.plan&&!row.priceTriggered?((row.dataReasons?.length)?'Setup / data pending':'Monitoring · entry not reached'):row.planSet&&action==='buy'?'Buy plan set'+(ready?' · up to '+native(r.amount):''):row.plan&&action==='hold'?'Hold · revisit '+(row.plan.revisitOn||'date required'):row.plan&&action==='sell'?(row.plan.sale?.completed?'Sale completed · awaiting import':'Sell '+(row.plan.sale?.quantity??'—')+' shares at '+money(row.plan.sale?.price,row.currency)):order?'Recorded order · '+show(row.orders.reduce((n,d)=>n+d.reserved,0)):ready?'Review buy '+(row.category==='selective'?native(r.minimumAmount)+'–':'up to ')+native(r.amount)+' ('+pct(r.portfolioPct)+' max)':row.status==='hold'?'Hold · monitor next unused support':row.status==='paused'?'Pause additions':'Review first · amount pending');
 const badge=order?'Pending order':holdHeading?'Hold review':row.monitoringBuy?(row.quoteFresh?(row.priceTriggered?'Entry reached':row.approaching?'Approaching entry':'Watching next entry'):'Quote needs refreshing'):row.manuallyRebalancing?'Rebalancing review':row.planSet?'Plan set':!row.plan&&row.approaching&&!row.reviewReasons?.length?(row.dataReasons?.length?'Approaching support · review data':'Approaching support'):!row.plan&&!row.reviewReasons?.length&&!row.priceTriggered?(row.dataReasons?.length?'Setup / data pending':'Monitoring · no plan'):row.reviewReasons?.[0]?.label||(row.status==='review'&&row.priceTriggered?'Price reached · review first':statusLabel[row.status]||'Review');
 const explanation=holdHeading?r.reasons.join(' '):row.reviewReasons?.length?row.reviewReasons.map(c=>c.label).join(' · '):row.concentration?'Current company weight exceeds its purchase ceiling. Review concentration before adding.':r.reasons.join(' ');
 return `<article class="ic-opportunity" data-opportunity="${esc(row.symbol)}"><header><div><h3>${esc(row.symbol)} ${chart?priceChartButton(row.symbol):''} <span>${esc(row.name===row.symbol?'':row.name)}</span></h3><p>${esc(STRATEGY_CATEGORIES[row.category]||'Unassigned')}${row.plan?' · '+esc(action[0].toUpperCase()+action.slice(1)):''} · ${row.held?'Holding':'Potential investment'}</p></div><span class="ic-badge ic-${esc(row.status)}">${esc(badge)}</span></header>
 ${row.dataReasons?.length?`<p class="ic-data-first"><strong>Review data before setting a plan:</strong> ${row.dataReasons.map(c=>esc(c.label)).join(' · ')}</p>`:''}
 <div class="ic-reason-tags">${row.manuallyRebalancing?'<span>Manually flagged for rebalancing</span>':''}${(row.lists||[]).map(list=>`<span>${esc({opportunities:'Opportunities',watchlist:'Watchlist',balance:'Rebalancing',data:'Data review'}[list])}</span>`).join('')}${row.approaching?'<span>Approaching support · within 5%</span>':''}${row.priceTriggered?'<span class="ic-tag-price">Price reached</span>':''}${(row.reviewReasons||[]).map(c=>`<span class="ic-tag-review">${esc(c.label)}</span>`).join('')}</div>
 <dl class="ic-grid"><div><dt>Current price</dt><dd>${price(row.quote?.close,row.currency)}</dd></div><div><dt>${action==='sell'?'Sale price':action==='hold'?'Current support':row.result.stage?'Entry price':'Planned entry'}</dt><dd>${price(action==='sell'?row.plan?.sale?.price:row.nextEntry??r.maxEntry??row.plan?.stages?.find(s=>s.key===row.support?.key)?.entryPrice??row.support?.price,row.currency)}${row.support&&action!=='sell'?` <small>${esc(row.support.key.toUpperCase())}</small>`:''}</dd></div><div><dt>Allocation / ceiling</dt><dd>${pct(row.currentWeight)} <small>/</small> ${pct(row.ceiling??row.plan?.ceilingPct??{anchor:10,core:6,selective:4}[row.category])}</dd><small>${row.shares??0} shares · ${show(row.currentHolding)}${row.ccSpent?` · ${show(row.ccSpent)} CC spend pending import`:""}</small></div><div><dt>Following support</dt><dd>${price(row.followingSupport?.price,row.currency)}${row.followingSupport?` <small>${esc(row.followingSupport.key.toUpperCase())}</small>`:row.support?' <small>Final support</small>':''}</dd></div></dl>
 ${row.monitoringBuy?`<p class="ic-meta">${row.plan.stages.filter(s=>s.completed&&s.spent>0).map(s=>esc(s.key.toUpperCase())+' completed').join(' · ')}${row.advanced?' · ':''}Watching ${esc(row.entryStage.key.toUpperCase())} · ${row.nextUnits==null?'Quantity awaiting inputs':(row.quantityEstimate?'≈ ':'')+esc(row.nextUnits)+' shares'} · Remaining stage budget ${show(Math.max(0,Math.min(row.entryStage.budget,row.entryStage.purchaseBudget??row.entryStage.budget)-row.entryStage.spent))}</p>`:''}
 ${row.watchlisted&&!row.held?`<div class="ic-card-category"><label>Category<select data-card-category="${esc(row.symbol)}">${[['','Unassigned'],...Object.entries(STRATEGY_CATEGORIES)].map(([v,label])=>`<option value="${v}" ${row.category===v?'selected':''}>${label}</option>`).join('')}</select></label><button type="button" class="ic-secondary" data-remove-watchlist="${esc(row.symbol)}">Remove</button></div>`:''}
 ${row.sale?`<p class="ic-meta">Potential sale proceeds ${price(row.sale.native,row.currency)}${row.sale.sgd!==null&&row.currency!=='SGD'?' (≈ '+show(row.sale.sgd)+')':''}; conditional, before fees.</p>`:''}
 ${row.plan?.remarks?`<details class="ic-plan-remarks"><summary>Plan remarks</summary><p>${esc(row.plan.remarks)}</p></details>`:''}
 ${row.valuationPending?'<p class="ic-meta">Last known portfolio values · refresh required before sizing.</p>':''}
 <div class="ic-suggestion"><h4>${esc(heading)}</h4><p>${esc(explanation)}</p>${ready?`<p>${r.units} estimated shares · ${price(r.units*r.maxEntry,row.currency)}${row.currency!=='SGD'?` (≈ ${show(r.estimatedSpend)})`:''} · maximum entry ${price(r.maxEntry,row.currency)}${r.strictIV?' (strictly below IV)':''} · projected allocation <strong>${pct(r.projectedWeight)}</strong>. Capped by ${esc(r.limitedBy.join(', '))}.</p>`:''}${order?'<p>This order was recorded by you. The Command Centre does not place broker orders.</p>':''}
 <p class="ic-meta">IV ${price(row.iv,row.currency)} · ${row.plan?'reviewed '+esc(row.plan.reviewedAt):'plan not set'}${row.changedDecision?' · earlier decision needs rechecking after input changes':''}</p></div>
 <div class="ic-actions"><button type="button" data-review-plan="${esc(row.symbol)}">${row.plan?'Review plan':'Set up plan'}</button>${!order?`<button type="button" class="ic-secondary" data-open-decision="deferred" data-symbol="${esc(row.symbol)}">Defer alerts</button><button type="button" class="ic-secondary" data-open-decision="dismissed" data-symbol="${esc(row.symbol)}">Dismiss</button>${ready?`<button type="button" data-open-decision="ordered" data-symbol="${esc(row.symbol)}">Record pending order</button>`:''}`:''}</div>
 ${!order?`<form class="ic-decision-form" data-decision-form="${esc(row.symbol)}" hidden><input type="hidden" name="kind"><label data-defer-field>Resume checks on<input type="date" name="until" min="${nextDate(today)}" value="${nextDate(today)}"></label><label data-order-field>Amount reserved including fees (SGD)<input type="number" name="amount" min="0.01" step="0.01" max="${r.amount||0}" value="${r.amount||''}"></label><label>Reason / note<input name="note" maxlength="1000" placeholder="Optional"></label><p class="ic-meta">Defer changes timing; your Buy, Sell or Hold plan stays unchanged. Notifications are not sent by this version.</p><label data-order-field>IBKR Order Reference (optional)<input name="brokerOrderRef" maxlength="64"></label><p data-order-field>Record an order you have placed yourself. This does not send an order to your broker.</p><button type="submit">Save decision</button><button type="button" class="ic-secondary" data-close-decision>Cancel</button></form>`:''}
 ${stageHistory(row,show,today)}${order?renderDecisionHistory({rows:[row],history:row.orders.map(d=>({...d,active:true,contextCurrent:true})),archivedPlans:[]},{show,today}):''}</article>`;
}
export function renderDecisionHistory(model,{show,today}){
 if(!model.history.length&&!model.archivedPlans.length)return '<p class="ic-empty">No decisions or orders recorded yet.</p>';
 return `<div class="ic-history">${model.history.map(d=>{const row=model.rows?.find(r=>r.symbol===d.symbol),plan=row?.plan||model.archivedPlans?.find(p=>p.symbol===d.symbol),stage=[...(plan?.stages||[]),...(plan?.archivedStages||[])].find(s=>s.id===d.stageId);return `<article><header><strong>${esc(d.symbol)}</strong><span>${esc(d.status==='ordered'?'Pending order':d.status==='plan-reviewed'?'Plan reviewed':d.status)}</span><time>${esc(journalDate(d.updatedAt))}</time></header><p>${d.status==='ordered'?'Reserved '+show(d.reserved):d.status==='filled'?'Actual spend '+show(d.actualSpend):d.status==='plan-reviewed'?'Reviewed '+esc(d.action||'buy')+' · '+esc(STRATEGY_CATEGORIES[d.category]||d.category)+' plan'+(d.action&&d.action!=='buy'?'':' · ceiling '+pct(d.ceilingPct)):d.suggested!=null?'Original suggested amount '+show(d.suggested):'Amount was pending'}${d.stageKey?' · '+esc(d.stageKey.toUpperCase()):''}${d.until?' · revisit '+esc(d.until):''}</p>${d.note?`<p>${esc(d.note)}</p>`:''}${!d.active?'<p>Outside the current cash holdings and watchlist. History retained.</p>':!d.contextCurrent&&['deferred','dismissed','reviewed'].includes(d.status)?'<p>Inputs changed; this earlier decision no longer hides the current opportunity.</p>':''}
 ${d.status==='ordered'?`<p>Cash remains reserved until you record cancellation or final fill, including after watchlist changes. If any shares executed, record the final fill and actual cash used; use cancellation only when nothing filled.</p><button type="button" class="ic-secondary" data-cancel-order="${esc(d.id)}">Record cancellation</button><details><summary>Record final fill (order closed)</summary><form data-settle-order="${esc(d.id)}">${fillFields(plan?.currency||row?.currency,row?.fx,stage?.spent,stage?.budget)}<label>Fill date<input type="date" name="date" max="${today}" value="${today}" required></label><p>The order reservation is replaced by actual cash used for CC planning. Holdings and imported balances stay unchanged until your StocksCafe import.</p><button>Save final fill</button></form></details>`:''}</article>`}).join('')}
 ${model.archivedPlans.length?`<details><summary>${model.archivedPlans.length} inactive company plan(s) retained</summary><p>Removing a ticker does not erase stage budgets or fills. Adding it back restores its saved plan for review.</p>${model.archivedPlans.map(p=>`<p>${esc(p.symbol)} · ${'Selective archive · prior '+esc(STRATEGY_CATEGORIES[p.category]||'Unassigned')+' plan'} · ${p.stages.filter(s=>s.completed).length} completed stage(s)</p>`).join('')}</details>`:''}</div>`;
}
function decisionExecution(row,{show,today,model}){
 const r=row.result;
 return `<section class="ic-company-execution" data-opportunity="${esc(row.symbol)}"><header><h4>${esc(row.symbol)} · ${planAction(row.plan)==='buy'?'Stages, fills & orders':'Decision history & orders'}</h4><button type="button" class="ic-secondary" data-close-company-details="${esc(row.symbol)}">Close</button></header>${planAction(row.plan)==='buy'?`<p class="ic-meta">${row.plan.stages.filter(s=>s.completed).length}/${row.plan.stages.length} stages completed${row.plan.stages.some(s=>s.skipped&&!s.completed)?` · ${row.plan.stages.filter(s=>s.skipped&&!s.completed).length} skipped`:""}${row.orders.length?` · ${row.orders.length} pending order(s)`:""}</p>`:''}${row.notes?`<p class="ic-plan-remarks">${esc(row.notes)}</p>`:''}${row.status==='eligible'&&!row.orders.length?`<button type="button" data-open-decision="ordered" data-symbol="${esc(row.symbol)}">Record pending order</button><form data-decision-form="${esc(row.symbol)}" hidden><input type="hidden" name="kind" value="ordered"><input type="hidden" name="until" value="${nextDate(today)}" disabled><label data-order-field>Cash reserved (SGD)<input name="amount" type="number" min="0.01" step="0.01" max="${r.amount}" value="${r.amount}" required></label><label>Note<input name="note" maxlength="1000"></label><label data-order-field>IBKR Order Reference (optional)<input name="brokerOrderRef" maxlength="64"></label><p data-order-field>Record an order already placed by you; this application sends no broker order.</p><button>Save order</button><button type="button" class="ic-secondary" data-close-decision>Cancel</button></form>`:row.orders.length?'<p class="ic-meta">Pending order: record cancellation or final fill below.</p>':''}${stageHistory(row,show,today,{inline:true})}${planAction(row.plan)==='buy'?'<h5>Decision history & orders</h5>':''}${renderDecisionHistory({...model,history:(model.history||[]).filter(d=>d.symbol===row.symbol),archivedPlans:[]},{show,today})}</section>`;
}
export const DECISION_COLUMNS=[['name','Company'],['action','Action'],['close','Close'],['avgPrice','Avg Price'],['bValue','BValue'],['iv','IV'],['refCost','Ref cost'],['currentSL','Current SL'],['nextSL','Next SL'],['quantity','Quantity'],['plannedPrice','Entry / sale price'],['notes','Notes']];
function decisionActionLabel(row){
 const action=row.action||planAction(row.plan);
 if(action!=='buy')return {label:action.toUpperCase()};
 const remaining=remainingBuyStages(row.plan);
 const approved=remaining.find(stage=>stage.key===row.plan.plannedEntryKey);
 if(approved)return {label:'Buy '+approved.key.toUpperCase()};
 const completed=row.plan.stages.findLast(stage=>stage.completed&&stage.spent>0);
 if(!completed)return {label:'BUY'};
 if(!remaining.length)return {label:'Plan done',detail:completed.key.toUpperCase()+' done'};
 const next=(remaining.find(stage=>stage.id===row.entryStage?.id)||remaining[0]).key.toUpperCase();
 return {label:completed.key.toUpperCase()+' done',detail:row.openOpportunity?next+' ready for review':'Watching '+next};
}
export function renderDecisionTable(model,{show,today,rows=model.rows,expandedSymbol=''}={}){
 const visibility=model.decisionColumns||{};
 const columns=DECISION_COLUMNS.filter(([key])=>visibility[key]!==false);
 const latest=rows.filter(r=>r.plan);
 const represented=new Set((model.rows||[]).filter(r=>r.plan).map(r=>r.symbol));
 const otherHistory=(model.history||[]).filter(d=>!represented.has(d.symbol));
 const copyIcon='<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></svg>';
 const cell=(r,key)=>{
  const c=r.currency;
  const planned=r.plan?.stages?.find(s=>s.key===r.plan.plannedEntryKey)||r.result.stage;
  if(key==='quantity')return r.action==='hold'?'—':r.action==='sell'?esc(r.plan.sale?.quantity??'—'):r.quantityEstimate?`<span title="Estimated shares at the displayed entry price, using the remaining stage budget and available portfolio limits.">≈ ${esc(r.nextUnits)}</span>`:esc(r.nextUnits??'—');
  if(key==='plannedPrice')return r.action==='hold'?'—':price(r.action==='sell'?r.plan.sale?.price:r.nextEntry,c);
  if(key==='nextSL'){const key=r.advanced?r.support?.key:r.support?.key??planned?.key,index=r.levels.findIndex(l=>l.key===key),next=index>=0?r.levels[index+1]:null;return next?esc(next.key.toUpperCase())+' · '+price(next.price,c):'—';}
  if(key==='name')return esc(r.name);
  if(key==='action'){
   const {label,detail}=decisionActionLabel(r);
   return `<strong>${esc(label)}</strong>${detail?`<small>${esc(detail)}</small>`:''}${r.action==='hold'?`<small>Revisit ${esc(r.plan.revisitOn||'—')}${r.plan.revisitOn<=today?' · due':''}</small>${r.plan.skipSupportKey?`<small>Skipped ${esc(r.plan.skipSupportKey.toUpperCase())}${r.support?' · watching '+esc(r.support.key.toUpperCase()):''}</small>`:''}`:r.action==='sell'?`<small>${r.plan.sale?.quantity??'—'} shares · ${price(r.plan.sale?.price,c)}${r.plan.sale?.completed?' · completed':''}</small>`:''}${r.dataReasons?.length?'<small>Data review: '+r.dataReasons.map(c=>esc(c.label)).join('; ')+'</small>':''}${r.reviewReasons?.length?'<small>'+r.reviewReasons.map(c=>esc(c.label)).join('; ')+'</small>':''}${r.notificationDeferred?'<small>Notifications deferred</small>':''}`;
  }
  if(key==='close')return price(r.quote?.close,c);
  if(key==='avgPrice')return r.held?price(r.averageCost,c):'—';
  if(key==='bValue')return r.sale?`${price(r.sale.native,c)}${r.sale.sgd!==null&&c!=='SGD'?`<small>≈ ${show(r.sale.sgd)}</small>`:''}`:'—';
  if(key==='iv')return price(r.iv,c);
  if(key==='refCost')return '<span title="'+esc(r.refCostLabel)+'">'+price(r.refCost,c)+'</span>';
  if(key==='currentSL')return r.support?`<span class="${r.quote?.close<=r.support.price?'ic-sl-reached':'ic-sl-next'}">${esc(r.support.key.toUpperCase())} · ${price(r.support.price,c)}</span>`:'—';
  return `<span class="ic-table-notes" title="${esc(r.notes)}">${esc(r.notes)}</span>`;
 };
 return `<div class="ic-decision-heading"><p class="ic-meta">Latest saved plan per ticker. BValue is estimated proceeds from the planned sale quantity at its sale price, before fees. Open a ticker to edit its plan.</p><details><summary>Show/hide columns</summary><div class="ic-column-settings">${DECISION_COLUMNS.map(([key,label])=>`<label><input type="checkbox" data-decision-column="${key}" ${visibility[key]!==false?'checked':''}>${label}</label>`).join('')}</div></details></div><div class="ic-decision-table-wrap" tabindex="0" role="region" aria-label="My decisions table"><table class="ic-decision-table"><thead><tr><th>Ticker</th>${columns.map(([key,label])=>`<th title="${key==='bValue'?'Conditional sale proceeds, not spendable cash':label}">${label}</th>`).join('')}<th>Manage</th><th>Notion</th></tr></thead><tbody>${latest.map(r=>`<tr data-decision-row="${esc(r.symbol)}"><td><button type="button" class="ic-ticker-link" data-review-plan="${esc(r.symbol)}">${esc(r.symbol)}</button> ${priceChartButton(r.symbol)}<small>${esc(STRATEGY_CATEGORIES[r.category]||'Unassigned')}</small></td>${columns.map(([key])=>`<td>${cell(r,key)}</td>`).join('')}<td><button type="button" class="ic-secondary ic-company-manage" title="Open stages, fills and order history" data-company-details="${esc(r.symbol)}" aria-expanded="${expandedSymbol===r.symbol}" aria-controls="ic-details-${esc(r.symbol)}">${planAction(r.plan)==='buy'?'Stages & fills':'History & orders'}</button></td><td><button type="button" class="ic-secondary ic-copy-notion" data-sync-company="${esc(r.symbol)}" title="Sync ${esc(r.symbol)} to Notion" aria-label="Sync ${esc(r.symbol)} to Notion">${copyIcon}</button><small>${esc(notionStatus(model.notionExports?.[r.symbol]))}</small></td></tr><tr class="ic-company-detail-row" id="ic-details-${esc(r.symbol)}" data-company-detail-row="${esc(r.symbol)}" ${expandedSymbol===r.symbol?'':'hidden'}><td colspan="${columns.length+3}">${decisionExecution(r,{show,today,model})}</td></tr>`).join('')||`<tr><td colspan="${columns.length+3}">No saved plans yet. Set up a Buy, Sell or Hold plan from a card.</td></tr>`}</tbody></table></div>${otherHistory.length||model.archivedPlans?.length?`<details class="ic-decision-journal" data-section="decision-history"><summary>Other saved decisions & orders</summary>${renderDecisionHistory({...model,history:otherHistory},{show,today})}</details>`:''}`;
}
function selectOverview(model,categoryFilter){
 const rows=model.rows||[];
 const categories=Object.fromEntries(rows.filter(row=>row.category).map(row=>[row.symbol,row.category]));
 const matching=selectCategoryRows(rows,categories,'symbol',categoryFilter);
 const active=row=>!['dismissed','deferred'].includes(row.status);
 return {
  opportunities:matching.filter(row=>active(row)&&(!row.plan&&row.lists?.includes('opportunities')||(row.monitoringBuy||row.holdTrigger)&&row.openOpportunity)),
  attentionCount:matching.filter(row=>!row.plan&&(active(row)||row.manuallyRebalancing)&&row.lists?.includes('balance')).length,
 };
}
export function renderCommandOverview(model,{show,categoryFilter='all',marketContext=null,marketState,privacyMode=false}={}){
 const market=renderMarketCallout(marketContext,marketState);
 if(privacyMode)return market;
 const {opportunities,attentionCount}=selectOverview(model,categoryFilter);
 const opportunityCount=opportunities.length;
 const reached=opportunities.filter(row=>row.priceTriggered).length;
 const approaching=opportunities.filter(row=>!row.priceTriggered&&row.approaching).length;
 const revisit=opportunities.filter(row=>row.holdTrigger==='date').length;
 const f=model.displayFunding||model.funding;
 return `${market}<div class="ic-summary"><button type="button" data-command-filter="balance"><span>Actions requiring review</span><strong>${attentionCount}</strong><small>Allocation and valuation flags</small></button><button type="button" data-command-filter="opportunities"><span>Open opportunities</span><strong>${opportunityCount}</strong><small>${reached} price reached · ${approaching} approaching support${revisit?' · '+revisit+' revisit due':''}</small></button><div><span>Cash available now</span><strong>${show(f?.available)}</strong><small>After spending, reservations and liabilities</small></div><div><span>Potential cash incl. sales</span><strong>${show(model.potentialCash??f?.available)}</strong><small>Includes ${show(model.potentialSales??0)} planned selling BValue</small></div></div>`;
}
export function renderCommandCentre(model,{show,today,filter='opportunities',categoryFilter='all',categorySort='none',actionFilter=['buy','hold','sell'],expandedSymbol='',marketContext=null,includeOverview=true}={}){
 const all=model.rows||[];
 const subset=rows=>selectCategoryRows(rows,Object.fromEntries(all.filter(r=>r.category).map(r=>[r.symbol,r.category])),'symbol',categoryFilter);
 const sort=rows=>{
  if(filter==='decisions'&&categorySort==='none'){
   return [...rows].sort((a,b)=>String(b.plan.reviewedAt??'').localeCompare(String(a.plan.reviewedAt??''))||a.symbol.localeCompare(b.symbol));
  }
  const ranked=[...rows].sort((a,b)=>(b.reviewPriority||0)-(a.reviewPriority||0)||Number(!!b.priceTriggered)-Number(!!a.priceTriggered)||a.symbol.localeCompare(b.symbol));
  if(['asc','desc'].includes(categorySort))return selectCategoryRows(ranked,Object.fromEntries(all.filter(r=>r.category).map(r=>[r.symbol,r.category])),'symbol','all',categorySort);
  if(categorySort==='price')ranked.sort((a,b)=>Number(!!b.priceTriggered)-Number(!!a.priceTriggered));
  if(categorySort==='distance')ranked.sort((a,b)=>(Math.abs(a.distanceToEntry??Infinity))-(Math.abs(b.distanceToEntry??Infinity)));
  return ranked;
 };
 const pending=all.filter(r=>!r.plan&&((filter==='balance'&&r.manuallyRebalancing)||!['dismissed','deferred'].includes(r.status)));
 const monitored=all.filter(r=>r.monitoringBuy&&!['dismissed','deferred'].includes(r.status));
 const {opportunities:opportunityRows}=selectOverview(model,categoryFilter);
 const watching=sort(subset(monitored.filter(r=>!r.openOpportunity)));
 const selected=filter==='all'?all:filter==='opportunities'?opportunityRows:filter==='decisions'?all.filter(r=>r.plan&&actionFilter.includes(r.action||'buy')):pending.filter(r=>r.lists?.includes(filter));
 const sorted=sort(subset(selected));
 const cards=rows=>`<div class="ic-card-list">${rows.map(r=>renderOpportunityCard(r,{show,today,chart:filter!=='data'})).join('')}</div>`;
 return `${includeOverview?renderCommandOverview(model,{show,categoryFilter,marketContext}):''}
 <div class="ic-command-toolbar"><nav class="ic-tabs" aria-label="Command Centre view">${[['opportunities','Opportunities'],['watchlist','Watchlist'],['balance','Rebalancing'],['data','Data review'],['decisions','My decisions']].map(([key,label])=>`<button type="button" data-command-filter="${key}" aria-pressed="${filter===key}" class="${filter===key?'ic-active':'ic-secondary'}">${label}</button>`).join('')}</nav>
 <div class="category-controls"><label>Category<select data-opportunity-category aria-label="Opportunities category filter">${[['all','All'],...Object.entries(STRATEGY_CATEGORIES),['unassigned','Unassigned']].map(([value,label])=>`<option value="${value}" ${categoryFilter===value?'selected':''}>${label}</option>`).join('')}</select></label><label>Sort<select data-opportunity-sort aria-label="Opportunities category sort">${[['none',filter==='decisions'?'Latest reviewed first':'Review priority'],['price','Price reached first'],['distance','Nearest entry'],['asc','Anchor first'],['desc','Selective first']].map(([value,label])=>`<option value="${value}" ${categorySort===value?'selected':''}>${label}</option>`).join('')}</select></label></div></div>
 ${filter==='watchlist'?`<div class="ic-watchlist-toolbar"><button type="button" data-open-watchlist>Add ticker</button><p class="ic-meta">AK IV/supports by default · independent fallback · edit values in Plan settings.</p></div><dialog class="ic-add-dialog" data-watchlist-dialog aria-label="Add Watchlist ticker"><form data-add-watchlist><h3>Add to Watchlist</h3><label>Ticker<input name="ticker" required maxlength="40" placeholder="e.g. AAPL" autocapitalize="characters" autocomplete="off"></label><label>Category<select name="category" required><option value="">Choose category</option>${Object.entries(STRATEGY_CATEGORIES).map(([v,label])=>`<option value="${v}">${label}</option>`).join('')}</select></label><p class="ic-meta">Use Holdings for tickers you already own in your Cash portfolio. Other values are automatic.</p><div class="ic-actions"><button>Add ticker</button><button type="button" class="ic-secondary" data-close-watchlist>Cancel</button></div></form></dialog>`:''}
 ${filter==='opportunities'?'<p class="ic-meta">Holdings and saved buy plans at an entry or within 5% above it. Completed buys advance to the next support. Hold plans with a skipped level return at the next support or revisit date.</p>':filter==='balance'?'<p class="ic-meta">Holdings above IV or the company ceiling, for your rebalancing review.</p>':filter==='data'?'<p class="ic-meta">Missing, stale or inconsistent inputs only. A distant support or an unmade plan is not a data error.</p>':''}
 ${filter==='decisions'?`<div class="ic-action-filters" aria-label="Plan action filters">${['buy','hold','sell'].map(action=>`<label><input type="checkbox" data-plan-action-filter="${action}" ${actionFilter.includes(action)?'checked':''}>${action[0].toUpperCase()+action.slice(1)}</label>`).join('')}</div>`:''}
 ${filter==='decisions'?renderDecisionTable(model,{show,today,rows:sorted,expandedSymbol}):sorted.length?cards(sorted):'<p class="ic-empty">No tickers in this view. Saved plans are in My decisions.</p>'}
 ${filter==='opportunities'&&watching.length?`<details data-section="watching-entry"><summary>Watching next entry · ${watching.length}</summary>${cards(watching)}</details>`:''}
 ${model.funding&&model.totalSuggested>model.funding.available?`<p class="pf-error">Purchase previews total ${show(model.totalSuggested)} against cash available now of ${show(model.funding.available)}. Choose which orders to fund; recorded orders reserve cash and recalculate the others. Planned sale proceeds are conditional.</p>`:''}
 <p class="ic-footnote">Potential cash = broker cash + strategy cash set aside − liabilities, other unavailable cash, CC spending and order reservations + planned selling BValue. Sale proceeds remain conditional until executed and imported. StocksCafe remains the master record. Rules-based planning; email alert status is shown below. No automatic business/moat analysis or broker orders.</p>`;
}
// Public research only: never insert portfolio balances, sizing, plans or notes.
export function renderPublicCommandCentre(model,{categoryFilter='all',categorySort='none'}={}){
 const map=Object.fromEntries(model.rows.filter(r=>r.category).map(r=>[r.symbol,r.category]));
 const rows=selectCategoryRows(model.rows,map,'symbol',categoryFilter,categorySort);
 return `<div class="category-controls"><label>Category<select data-opportunity-category aria-label="Opportunities category filter">${[['all','All'],...Object.entries(STRATEGY_CATEGORIES),['unassigned','Unassigned']].map(([value,label])=>`<option value="${value}" ${categoryFilter===value?'selected':''}>${label}</option>`).join('')}</select></label><label>Sort<select data-opportunity-sort aria-label="Opportunities category sort">${[['none','Current order'],['asc','Anchor first'],['desc','Selective first']].map(([value,label])=>`<option value="${value}" ${categorySort===value?'selected':''}>${label}</option>`).join('')}</select></label></div><div class="ic-card-list">${rows.map(row=>{
 const supports=row.category==='core'?row.levels.slice(-3):row.category==='selective'?row.levels.slice(-2):row.levels;
 const reached=supports.filter(s=>row.quote?.close>0&&row.quote.close<=s.price).at(-1),entry=reached||supports[0],next=supports[supports.findIndex(s=>s.key===entry?.key)+1];
 return `<article class="ic-opportunity" data-public-opportunity="${esc(row.symbol)}"><header><div><h3>${esc(row.symbol)} <span>${esc(row.name===row.symbol?'':row.name)}</span></h3><p>${esc(STRATEGY_CATEGORIES[row.category]||'Unassigned')}</p></div><span class="ic-badge">${reached?'Support reached':'Monitoring'}</span></header><dl class="ic-grid"><div><dt>Current price</dt><dd>${price(row.quote?.close,row.currency)}</dd></div><div><dt>IV</dt><dd>${price(row.iv,row.currency)}</dd></div><div><dt>Support ${esc(entry?.key?.toUpperCase()||'')}</dt><dd>${price(entry?.price,row.currency)}</dd></div><div><dt>Following support</dt><dd>${price(next?.price,row.currency)}</dd></div></dl></article>`;
 }).join('')}</div><p class="ic-meta">Privacy mode: public quotes, IV and support levels remain visible. Holdings, allocations, cash, purchase sizing, plans and decision notes are hidden. A support being reached is a price observation, not a company-health assessment.</p>`;
}
