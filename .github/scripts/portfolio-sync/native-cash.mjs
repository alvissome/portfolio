import {portfolioLabels,partitionByPortfolio,scopeCandidates} from './coverage.mjs';
import {dashboardSourceLabels,moneyCents} from './dashboard-readiness.mjs';
import {validDate} from './trade-dry-run.mjs';

const investmentLabels=dashboardSourceLabels.filter(label=>label.startsWith('Investment '));
const currencyCode=/^[A-Z]{3}$/;
const normalized=key=>key.toLowerCase().replace(/[^a-z0-9]/g,'');

function cashBalances(row) {
  const fields=new Map(Object.entries(row).map(([key,value])=>[normalized(key),value]));
  const cash=fields.get('nativecashbalances')??fields.get('cashbalances');
  if (!cash || typeof cash!=='object') return;
  const entries=Array.isArray(cash) ? cash.map(item=>[item?.currency,item?.balance??item?.amount]) : Object.entries(cash);
  const balances=new Map();
  for (const [currency,value] of entries) {
    const amount=moneyCents(value);
    if (!currencyCode.test(currency) || amount===null || balances.has(currency)) return;
    balances.set(currency,amount);
  }
  return balances.size ? {balances,asOf:fields.get('asofdate')??fields.get('reportdate')} : undefined;
}

export async function reconcileNativeCash(client,tools,labelsResult,brokerCash,brokerDate) {
  const labels=portfolioLabels(labelsResult);
  const totals=new Map(), dates=new Set();
  const toolName='get_portfolio_summary';
  let nativeScopesObserved=0;
  for (const label of investmentLabels) {
    const portfolio=labels.find(scope=>scope.label===label);
    if (!portfolio) continue;
    let evidence;
    for (const {args} of scopeCandidates(tools.get(toolName),portfolio)) {
      const response=await client.read(toolName,args).catch(()=>null);
      const payload=response?.structuredContent ? {structuredContent:response.structuredContent} : response;
      const balances=partitionByPortfolio(payload,[portfolio]).get(portfolio).map(cashBalances).filter(Boolean);
      if (balances.length!==1) continue;
      [evidence]=balances;
      break;
    }
    if (!evidence) continue;
    nativeScopesObserved++;
    dates.add(evidence.asOf);
    for (const [currency,amount] of evidence.balances) {
      totals.set(currency,(totals.get(currency)??0n)+amount);
    }
  }
  const unverified={status:'unverified',reportDatesAgree:false,nativeScopesObserved};
  if (nativeScopesObserved!==investmentLabels.length) return unverified;
  const broker=new Map(Object.entries(brokerCash).map(([currency,amount])=>[currency,moneyCents(amount)]));
  if (!broker.size || [...broker].some(([currency,amount])=>!currencyCode.test(currency)||amount===null)) return unverified;
  const currencies=new Set([...broker.keys(),...totals.keys()]);
  const different=[...currencies].some(currency=>(broker.get(currency)??0n)!==(totals.get(currency)??0n));
  const reportDatesAgree=validDate(brokerDate)&&dates.size===1&&dates.has(brokerDate);
  return {status:different?'different':reportDatesAgree?'matched':'amounts-agree-date-unverified',reportDatesAgree,nativeScopesObserved};
}
