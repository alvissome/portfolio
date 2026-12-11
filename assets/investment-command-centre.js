import {activeWatchlist,isCashHolding} from './active-watchlist.js';
import {entryDraft} from './investment-plan-defaults.js';
import {akReferenceCost} from './ak-reference-cost.js?v=plan-research-20261115';
import {commandQueueState,companyCeiling} from './command-queue.js?v=redistribution-20261115';
import {planAction,previewActionPlan,potentialSale} from './investment-actions.js?v=hold-support-20261118';
import {cashAllowance,recordCashUse} from './cc-cash-allowance.js?v=redistribution-20261115';
import {categoryFor,normalizeStrategyCategories} from './strategy-categories.js?v=entry-sizing-20261114';
import {resolveWatchlistLevels} from './watchlist-levels.js';
import {RULE_VERSION,fundingSignature,strategyFunding,previewPurchase,remainingBuyStages,recordStageFill} from './investment-strategy.js?v=stage-history-20261118';
const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(id)&&!['constructor','prototype','__proto__'].includes(id);
const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value));
const positive=n=>Number.isFinite(Number(n))&&Number(n)>0;
export function resolvedCompany(state,research,symbol,plan){
  const rows=activeWatchlist(state.holdings,state.watchlist).filter(r=>r.symbol===symbol);
  if(rows.length>1)throw Error('Resolve duplicate watchlist rows for '+symbol+'.');
  const record=research?.records?.[symbol];
  const holding=(state.holdings||[]).find(h=>h.ticker===symbol&&h.accountType==='Cash'&&!h.exited);
  const original=rows[0]||{symbol};
  const {priceCurrency:ignoredCurrency,...researchOverrides}=plan?.researchOverrides||{};
  const row={...original,...researchOverrides};
  const quote=state.priceCache?.[symbol];
  const currency=holding?.currency||record?.instrument?.currency||(!record?.reference?.conflict&&record?.reference?.currency)||quote?.currency||original.priceCurrency||'';
  const manualCurrency=row.priceCurrency??'';
  row.priceCurrency=currency;
  const resolved=resolveWatchlistLevels(row,record).row;
  const referenceCost=akReferenceCost(record,planAction(plan),currency);const manualCost=plan?.researchOverrides?.refCost;
  return {symbol,shares:(state.holdings||[]).filter(h=>h.ticker===symbol&&h.accountType==='Cash'&&!h.exited).reduce((n,h)=>n+Number(h.shares||0),0),name:row.name||holding?.name||record?.instrument?.name||quote?.name||symbol,category:categoryFor(state.strategyCategories,symbol),
    refCost:Number(manualCost)>0?Number(manualCost):referenceCost.value,refCostLabel:Number(manualCost)>0?'Manual reference cost override':referenceCost.label,sources:resolveWatchlistLevels(row,record).sources,manualValues:Object.fromEntries(['iv','s1','s2','s3','s4','s5','refCost','priceCurrency'].map(k=>[k,k==='priceCurrency'?manualCurrency:k==='refCost'?manualCost??'':row[k]??''])),currency,lotSize:row.lotSize??holding?.lotSize??record?.instrument?.lotSize??null,iv:Number(resolved.iv),
    levels:['s1','s2','s3','s4','s5'].filter(k=>Number(resolved[k])>0).map(key=>({key,price:Number(resolved[key])})),fx:currency==='SGD'?1:state.fxRates?.[currency],quote};
}
export function currentUniverse(state){
  const map=new Map();
  for(const h of state.holdings||[])if(isCashHolding(h))map.set(h.ticker,{symbol:h.ticker,held:true,watchlisted:false});
  for(const w of activeWatchlist(state.holdings,state.watchlist))map.set(w.symbol,{symbol:w.symbol,held:false,watchlisted:true});
  return [...map.values()];
}
export function reservedCash(config){
  return Object.values(config.decisions||{}).filter(d=>d.status==='ordered').reduce((sum,d)=>{
    if(!positive(d.reserved))throw Error('A pending order has an invalid cash reservation. Review its record.');
    return sum+Number(d.reserved);
  },0);
}
function expectedLevels(company){
  return company.category==='anchor'?company.levels:company.category==='core'?company.levels.slice(-3):company.category==='selective'?company.levels.slice(-2):[];
}
export function buildCommandCentre(state,research,config,{today,now=Date.now()}={}){
  if(!date(today))throw Error('A valid Singapore date is required.');
  const universe=currentUniverse(state),active=new Set(universe.map(r=>r.symbol)),decisions=Object.values(config.decisions||{});
  let funding=null,displayFunding=null,fundingError='',reserved=0,allowance={spent:0,byCompany:{},entries:[],needsReconciliation:false};
  try{allowance=cashAllowance(config,state);}catch(e){fundingError=e.message;}
  try{displayFunding=strategyFunding(state,{...config.funding,pending:Number(config.funding?.pending||0)+reservedCash(config)},{displayOnly:true});}catch(e){fundingError=e.message;}
  try{
    reserved=reservedCash(config);
    for(const h of state.holdings||[])if(h.accountType==='Cash'&&!h.exited){const timestamp=Number(state.priceCache?.[h.ticker]?.timestamp);if(!(timestamp>0)||now-timestamp>4*86400000)throw Error('Sync current holding prices for '+h.ticker+' before sizing the portfolio.');}
    funding=strategyFunding(state,{...config.funding,pending:Number(config.funding?.pending||0)+reserved});
  }catch(e){fundingError=e.message;}
  for(const value of [funding,displayFunding])if(value){value.available=Math.max(0,value.available-allowance.spent);value.unreconciledByCompany=allowance.byCompany;if(allowance.needsReconciliation||allowance.legacyReviewRequired||fundingError)value.confirmed=false;}
  if(allowance.needsReconciliation)fundingError='New StocksCafe cash import: review which CC spending is already included before using another purchase preview.';
  if(allowance.legacyReviewRequired)fundingError='Review your opening CC cash allowance: earlier fill history has not been charged automatically. Include any unimported earlier spend in Other unavailable cash.';
  const rows=universe.map(item=>{
    const plan=config.plans?.[item.symbol];let company={symbol:item.symbol,name:item.symbol,levels:[]},result;
    const orders=decisions.filter(d=>d.symbol===item.symbol&&d.status==='ordered');
    try{
      company=resolvedCompany(state,research,item.symbol,plan);
      const stale=company.quote?.priceStale||!company.quote?.timestamp||!Number.isFinite(Number(company.quote.timestamp))||now-Number(company.quote.timestamp)>4*86400000;
      const levels=expectedLevels(company);
      const levelsChanged=!!plan&&(levels.length!==plan.stages.length||plan.stages.some((s,i)=>levels[i]?.key!==s.key||levels[i]?.price!==s.price)||company.currency!==plan.currency);
      result=plan&&planAction(plan)!=='buy'?previewActionPlan(plan,company,{today,quoteFresh:!stale&&(!company.quote.currency||company.quote.currency===company.currency)}):!plan?{status:'review',amount:null,reasons:[company.category?'No plan set. Set up Buy, Sell or Hold when you decide to act.':'Choose Anchor, Core or Selective in Holdings or Watchlist.']}
        :!funding?{status:'review',amount:null,reasons:[fundingError]}
        :previewPurchase(plan,funding,{close:company.quote?.close,priceStale:stale,fx:company.currency==='SGD'?1:state.fxRates?.[company.currency],iv:company.iv,category:company.category,today,lotSize:plan.lotSize,oddLots:plan.oddLots,rounding:plan.rounding,levelsChanged});
      if(result.status==='eligible'&&(!(result.amount>0)||!(result.units>0)))result={...result,status:'review',amount:null,reasons:[result.amount>0?'The budget cannot fund one order increment. Review the budget and share increment.':'No purchase capacity remains under the company ceiling or available cash.']};
    }catch(e){result={status:'review',amount:null,reasons:[e.message]};}
    const levels=expectedLevels(company),eligible=levels.filter(l=>company.quote?.close>0&&company.quote.close<=Math.min(l.price,plan?.stages?.find(s=>s.key===l.key)?.entryPrice??l.price)).at(-1);
    const next=plan?.stages?.find(s=>!s.completed&&s.spent<s.budget);
    const advanced=plan&&planAction(plan)==='buy'&&plan.stages.some(s=>s.completed&&s.spent>0);
    const remaining=plan&&planAction(plan)==='buy'?remainingBuyStages(plan):[];
    const reached=plan?remaining.filter(s=>company.quote?.close>0&&company.quote.close<=Math.min(s.price,s.entryPrice??s.price)).at(-1):eligible;
    const support=planAction(plan)==='hold'&&plan?.skipSupportKey?result.holdSupport:(plan&&planAction(plan)==='buy'?(reached||remaining.find(s=>s.key===plan.plannedEntryKey)||remaining[0]):(result.stage||result.next||eligible||next||levels[0]));
    const openStages=remaining;
    const entryStage=(!advanced&&openStages.find(s=>s.key===plan?.plannedEntryKey))
      ||openStages.find(s=>s.key===support?.key)||openStages[0];
    const nextEntry=entryStage?Math.min(entryStage.price,entryStage.entryPrice??entryStage.price,plan.iv,
      advanced&&company.quote?.close>0?company.quote.close:Infinity):null;
    const sizingFunding=funding||displayFunding;
    let nextUnits=null,quantityEstimate=false;
    if(entryStage&&nextEntry>0&&company.currency===plan.currency){
      if(result.stage?.id===entryStage.id&&result.maxEntry===nextEntry&&result.units!=null){
        nextUnits=result.units;
      }else{
        const room=sizingFunding?.complete?Math.max(0,sizingFunding.base*plan.ceilingPct/100
          -(sizingFunding.byCompany[item.symbol]||0)-(allowance.byCompany[item.symbol]||0)):Infinity;
        const draft={...plan,room};
        const sizing=entryDraft(draft,company,sizingFunding||{available:Infinity},{
          stageKey:entryStage.key,entryPrice:nextEntry,increment:plan.oddLots?1:plan.lotSize??1,
          quantity:entryStage.purchaseQuantity
        });
        nextUnits=sizing.units;
        quantityEstimate=nextUnits!==null;
      }
    }
    const supportIndex=levels.findIndex(l=>l.key===support?.key),followingSupport=supportIndex>=0?levels[supportIndex+1]??null:null;
    // Ordinary price ticks do not erase a decision. Holdings, plan/IV/SL/category
    // changes and a different eligible stage do; all earlier records remain.
    const context=JSON.stringify({symbol:item.symbol,category:company.category,levels:company.levels,iv:company.iv,currency:company.currency,
      funding:{source:fundingSignature(state),liabilities:config.funding?.liabilities||0,externalPending:config.funding?.pending||0},rule:RULE_VERSION,plan:plan||null,stage:result.stage?.id||null});
    const history=decisions.filter(d=>d.symbol===item.symbol).sort((a,b)=>(b.updatedAt||'').localeCompare(a.updatedAt||'')||(b.sequence||0)-(a.sequence||0));
    const decision=history.find(d=>d.context===context&&['deferred','dismissed','reviewed'].includes(d.status));
    let status=orders.length?'ordered':result.status;
    if(!orders.length&&decision?.status==='dismissed')status='dismissed';
    const notificationDeferred=decision?.status==='deferred'&&decision.until>today;
    if(!orders.length&&notificationDeferred&&!(planAction(plan)==='hold'&&result.status==='review'))status='deferred';
    const holdings=(state.holdings||[]).filter(h=>!h.exited&&h.accountType==='Cash'&&h.ticker===item.symbol);
    const shares=holdings.reduce((n,h)=>n+Number(h.shares||0),0);
    const currentHolding=displayFunding?(Object.hasOwn(displayFunding.byCompany,item.symbol)?displayFunding.byCompany[item.symbol]:0):null;
    const currentWeight=displayFunding?.complete&&currentHolding!==null?currentHolding/displayFunding.base*100:null;
    const ceiling=companyCeiling(plan,company.category);
    const concentration=currentWeight!==null&&ceiling>0&&currentWeight>ceiling;
    const averageCost=shares>0&&holdings.every(h=>Number.isFinite(Number(h.average_cost??h.averageCost)))?holdings.reduce((n,h)=>n+Number(h.shares||0)*Number(h.average_cost??h.averageCost),0)/shares:null;
    const sale=potentialSale(plan,company);
    const row={...item,...company,action:plan?planAction(plan):null,averageCost,sale,notes:plan?.remarks??(state.watchlist||[]).find(w=>w.symbol===item.symbol)?.notes??'',fx:company.currency==='SGD'?1:state.fxRates?.[company.currency],plan,result,context,decision,notificationDeferred,orders,status,support,followingSupport,currentWeight,valuationPending:!!fundingError,currentHolding,shares,ccSpent:allowance.byCompany[item.symbol]||0,portfolioBase:displayFunding?.complete?displayFunding.base:null,concentration,advanced,entryStage,nextEntry,nextUnits,quantityEstimate,priceMet:!!reached,history,
      changedDecision:history.some(d=>d.context!==context&&['deferred','dismissed','reviewed'].includes(d.status))};
    const queued={...row,...commandQueueState(row,{today,now})};
    const ladder=company.levels||[];
    if(ladder.some((l,i)=>i&&l.price>=ladder[i-1].price))queued.dataReasons.push({key:'ladder',label:'Support ladder is not descending',kind:'data'});
    queued.monitoringBuy=!!(plan&&planAction(plan)==='buy'&&entryStage);
    const holdReview=!!result.holdTrigger;
    const approaching=planAction(plan)==='hold'?result.holdTrigger==='approaching':queued.quoteFresh&&queued.distanceToEntry!==null&&queued.distanceToEntry>0&&queued.distanceToEntry<=5;
    if(holdReview){queued.holdTrigger=result.holdTrigger;queued.priceTriggered=result.holdTrigger==='reached';queued.distanceToEntry=result.holdDistance;}
    queued.lists=[...(holdReview||((queued.monitoringBuy||!plan&&item.held)&&queued.quoteFresh&&(row.priceMet||approaching))?['opportunities']:[]),...(item.watchlisted&&!item.held?['watchlist']:[]),...(item.held&&(queued.overIV||queued.concentration||state.rebalancingSymbols?.[item.symbol])?['balance']:[]),...(queued.dataReasons.length?['data']:[])];
    queued.manuallyRebalancing=!!state.rebalancingSymbols?.[item.symbol];queued.approaching=approaching;queued.openOpportunity=(!plan||queued.monitoringBuy||holdReview)&&!['dismissed','deferred'].includes(queued.status)&&queued.lists.includes('opportunities');
    return queued;
  });
  const archivedPlans=Object.values(config.plans||{}).filter(p=>!active.has(p.symbol));
  const history=decisions.sort((a,b)=>(b.updatedAt||'').localeCompare(a.updatedAt||'')||(b.sequence||0)-(a.sequence||0)).map(d=>({...d,active:active.has(d.symbol),contextCurrent:rows.some(r=>r.symbol===d.symbol&&r.context===d.context)}));
  const visible=rows.filter(r=>!['dismissed','deferred'].includes(r.status));
  const potentialSales=rows.reduce((n,r)=>n+(r.sale?.sgd||0),0);
  const incompleteSales=rows.filter(r=>r.sale&&r.sale.sgd===null).length;
  const inactiveCategories=Object.entries(normalizeStrategyCategories(state.strategyCategories)).filter(([symbol])=>!active.has(symbol)).map(([symbol])=>({symbol,category:'selective'}));
  return {notionExports:config.notionExports||{},decisionColumns:{...state.watchlistColumnVisibility,...config.decisionColumns},rows,visible,history,archivedPlans,inactiveCategories,potentialSales,incompleteSales,potentialCash:displayFunding?Math.max(0,displayFunding.committed-displayFunding.liabilities-displayFunding.pending-allowance.spent+potentialSales):null,funding,displayFunding,fundingError,reserved,allowance,
    stats:{attention:visible.filter(r=>!r.plan&&r.lists.includes('balance')).length,opportunities:rows.filter(r=>r.openOpportunity).length,setup:visible.filter(r=>!r.plan&&r.lists.includes('data')).length,planSet:rows.filter(r=>r.plan).length,
      pendingOrders:decisions.filter(d=>d.status==='ordered').length,decisions:decisions.length},
    totalSuggested:visible.filter(r=>r.status==='eligible').reduce((n,r)=>n+r.result.amount,0)};
}
export function addDecision(config,row,{kind,id,now,until,amount,note='',brokerOrderRef='',today=String(now||'').slice(0,10)}={}){
  if(!validId(id))throw Error('Invalid decision identity.');
  if(config.decisions?.[id])throw Error('This decision already exists.');
  if(!row?.symbol||!row.context||!['reviewed','deferred','dismissed','ordered'].includes(kind))throw Error('Invalid decision action.');
  if(row.orders?.length)throw Error('Reconcile the pending order before recording another action for this company.');
  if(!date(today))throw Error('Invalid decision date.');
  if(kind==='deferred'&&(!date(until)||until<=today))throw Error('Choose a defer date after today.');
  const sequence=(config.decisionSequence||0)+1;
  const record={id,sequence,symbol:row.symbol,planId:row.plan?.id||null,stageId:row.result.stage?.id||null,context:row.context,status:kind,updatedAt:now,note:String(note).slice(0,1000),
    category:row.category||'',stageKey:row.result.stage?.key||null,suggested:row.result.amount??null};
  if(kind==='deferred')record.until=until;
  if(kind==='ordered'){
    if(planAction(row.plan)!=='buy'||row.status!=='eligible'||!positive(amount)||Number(amount)>row.result.amount)throw Error('The pending order must fit the currently eligible purchase amount.');
    const reference=String(brokerOrderRef).trim();
    if(reference){
      if(!/^[A-Za-z0-9_.:-]{1,64}$/.test(reference)||Object.values(config.decisions||{}).some(d=>d.brokerOrderRef===reference)){
        throw Error('Use a unique IBKR Order Reference with up to 64 letters, digits or . _ : - characters.');
      }
      record.brokerOrderRef=reference;
    }
    record.reserved=Number(amount);record.originalReserved=Number(amount);
    record.unitEstimate=Math.floor(Number(amount)/(row.result.maxEntry*(row.currency==='SGD'?1:row.fx)*row.result.lot)+1e-10)*row.result.lot;record.entryLimit=row.result.maxEntry;record.currency=row.currency;
  }
  return {...config,decisionSequence:sequence,decisions:{...config.decisions,[id]:record}};
}
export function settleOrder(config,id,{kind,spent,execution,completed=false,date:fillDate,now,today=String(now||'').slice(0,10),cashBasis,cashId}={}){
  const order=config.decisions?.[id];if(!order||order.status!=='ordered')throw Error('This pending order has already been reconciled.');
  if(!['cancelled','filled'].includes(kind))throw Error('Choose cancel or record final fill.');
  const next={...order,status:kind,reserved:0,updatedAt:now};
  let plans=config.plans,funding=config.funding;
  if(kind==='filled'){
    if(!positive(spent)||!date(fillDate)||fillDate>today)throw Error('Enter positive actual spend and a valid fill date.');
    const plan=plans?.[order.symbol];if(!plan||plan.id!==order.planId)throw Error('The original purchase plan must be recovered before recording this fill.');
    const active=plan.stages.find(s=>s.id===order.stageId),archived=plan.archivedStages?.find(s=>s.id===order.stageId),stage=active||archived;
    if(!stage)throw Error('The original purchase stage must be recovered before recording this fill.');
    const updated=recordStageFill({...plan,stages:[stage]},stage.id,{spent:stage.spent+Number(spent),execution:execution&&cashBasis?{...execution,cashUseId:cashId}:execution,completed:stage.completed||completed,date:fillDate}).stages[0];
    const changed={...plan,...(active?{stages:plan.stages.map(s=>s.id===stage.id?updated:s)}:{archivedStages:plan.archivedStages.map(s=>s.id===stage.id?updated:s)})};
    plans={...plans,[order.symbol]:changed};funding=cashBasis?funding:{...funding,confirmed:false};
    next.actualSpend=Number(spent);next.fillDate=fillDate;next.stageCompleted=updated.completed;
  }
  const settled={...config,plans,funding,decisions:{...config.decisions,[id]:next}};
  return kind==='filled'&&cashBasis?recordCashUse(settled,{id:cashId,symbol:order.symbol,amount:Number(spent),date:fillDate,now,basis:cashBasis,stageId:order.stageId,orderId:id}):settled;
}
