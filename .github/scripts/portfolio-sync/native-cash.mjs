import {portfolioLabels,partitionByPortfolio,scopeCandidates} from './coverage.mjs';
import {dashboardSourceLabels,formatCents,moneyCents} from './dashboard-readiness.mjs';
import {validDate} from './trade-dry-run.mjs';

const investmentLabels=dashboardSourceLabels.filter(label=>label.startsWith('Investment '));
const currencyCode=/^[A-Z]{3}$/;
const normalized=key=>key.toLowerCase().replace(/[^a-z0-9]/g,'');

export function compareCapturedNativeCash(evidence,brokerCash,brokerThrough) {
  const {capturedOn,asOf,labels}=evidence;
  if (!validDate(brokerThrough) || !validDate(capturedOn) || capturedOn<brokerThrough ||
      (asOf!==undefined && (!validDate(asOf)||asOf>capturedOn)) || !Array.isArray(labels)) {
    throw Error('Invalid cash capture dates or scope.');
  }
  const byLabel=new Map(labels.map(row=>[row.label,row]));
  if (byLabel.size!==labels.length) throw Error('Duplicate cash capture scope.');
  const totals=new Map();
  for (const label of investmentLabels) {
    const row=byLabel.get(label);
    if (!row || !row.nativeCashView || typeof row.nativeCashView!=='object' || Array.isArray(row.nativeCashView)) {
      throw Error('Missing native cash capture scope.');
    }
    const entries=Object.entries(row.nativeCashView);
    if (!entries.length&&moneyCents(row.cashViewSgd)!==0n) throw Error('Empty scope needs explicit zero cash evidence.');
    for (const [currency,raw] of entries) {
      const amount=moneyCents(raw);
      if (!currencyCode.test(currency)||amount===null) throw Error('Invalid captured cash balance.');
      totals.set(currency,(totals.get(currency)??0n)+amount);
    }
  }
  const broker=new Map(Object.entries(brokerCash).map(([currency,amount])=>[currency,moneyCents(amount)]));
  if (!broker.size || [...broker].some(([currency,amount])=>!currencyCode.test(currency)||amount===null)) {
    throw Error('Invalid broker cash evidence.');
  }
  const rows=[...new Set([...broker.keys(),...totals.keys()])].sort().map(currency=>{
    const ibkr=broker.get(currency)??0n, stocksCafe=totals.get(currency)??0n;
    return {currency,ibkr:formatCents(ibkr),stocksCafe:formatCents(stocksCafe),difference:formatCents(stocksCafe-ibkr)};
  });
  const amountsAgree=rows.every(row=>row.difference==='0.00'), reportDatesAgree=asOf===brokerThrough;
  return {status:amountsAgree?(reportDatesAgree?'matched':'amounts-agree-date-unverified'):'different',
    brokerThrough,capturedOn,reportDatesAgree,rows};
}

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
