import {validDate} from './trade-dry-run.mjs';
import {decimal} from './reconcile.mjs';
import {ACCOUNT_NAMES} from '../../../assets/account-portfolio.js';

const accountLabels={
  cash:['Investment Main','Investment HK','Investment SG','Investment (TOS)'],
  srs:['CPF-SRS'],
  cpf:['CPF-IS']
};
const inventoryFields=['nativeCurrency','quantity','nativeCost','nativeClose'];
const baseFields=['baseCost','baseValue','baseProfitWithDividends'];

export const dashboardSourceLabels=Object.freeze(Object.values(accountLabels).flat());

export function moneyCents(raw) {
  try {
    const fixed=decimal(raw);
    const [whole,fraction='']=fixed.replace(/^-/,'').split('.');
    if (fraction.length>2) return null;
    const cents=BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
    return fixed.startsWith('-')?-cents:cents;
  } catch {
    return null;
  }
}

export function formatCents(cents) {
  const sign=cents<0n?'-':'';
  const digits=(cents<0n?-cents:cents).toString().padStart(3,'0');
  return sign+digits.slice(0,-2)+'.'+digits.slice(-2);
}

export function compareDashboardCash(cashEvidence,labels,capturedOn) {
  if (!cashEvidence) return 'not-compared';
  if (cashEvidence.capturedOn!==capturedOn || !Array.isArray(cashEvidence.labels) ||
      new Set(cashEvidence.labels.map(row=>row.label)).size!==cashEvidence.labels.length) {
    throw Error('Cash comparison date or scope is invalid.');
  }
  const rows=[];
  for (const label of labels) {
    const row=cashEvidence.labels.find(item=>item.label===label);
    const exportCents=moneyCents(row?.exportSgd),currentCents=moneyCents(row?.cashViewSgd);
    if (exportCents===null || currentCents===null) return {status:'unverified',label};
    rows.push({label,exportCents,currentCents});
  }
  const exportCents=rows.reduce((total,row)=>total+row.exportCents,0n);
  const currentCents=rows.reduce((total,row)=>total+row.currentCents,0n);
  return {status:rows.every(row=>row.exportCents===row.currentCents)?'matched':'different',
    exportSgd:formatCents(exportCents),cashViewSgd:formatCents(currentCents),
    differenceSgd:formatCents(currentCents-exportCents)};
}

export function compareBrokerCashEvidence(cashEvidence,bridge,capturedOn) {
  if (!bridge) return 'not-compared';
  if (!cashEvidence || cashEvidence.capturedOn!==capturedOn || bridge.capturedOn!==capturedOn ||
      !validDate(bridge.openingReportDate) || !validDate(bridge.through) ||
      bridge.openingReportDate>=bridge.through || bridge.through>capturedOn) {
    throw Error('Independent broker cash evidence has inconsistent dates.');
  }
  const stocksCafe=new Map();
  for (const label of accountLabels.cash) {
    const source=cashEvidence.labels.find(row=>row.label===label);
    const balances=Object.entries(source?.nativeCashView??{});
    if (!source || (!balances.length && moneyCents(source.cashViewSgd)!==0n)) {
      return {status:'unverified',label};
    }
    for (const [currency,amount] of balances) {
      const cents=moneyCents(amount);
      if (!/^[A-Z]{3}$/.test(currency) || cents===null) return {status:'unverified',label};
      stocksCafe.set(currency,(stocksCafe.get(currency)??0n)+cents);
    }
  }
  const currencies=Object.entries(bridge.currencies??{});
  if (!currencies.length || stocksCafe.size!==currencies.length) return {status:'unverified'};
  const mismatches=[];
  for (const [currency,values] of currencies) {
    const closing=moneyCents(values?.ibkrClosingCash);
    if (closing===null || !stocksCafe.has(currency) || closing!==stocksCafe.get(currency)) mismatches.push(currency);
  }
  return {status:mismatches.length?'different':'matched',through:bridge.through,mismatches};
}

function selectCash(account,cash,nativeBrokerCash,capturedOn) {
  if (account==='cash') {
    if (nativeBrokerCash?.status!=='matched' || !['matched','different'].includes(cash?.status)) {
      return {status:'held-for-review'};
    }
    return {status:'candidate',cashSgd:cash.cashViewSgd,capturedOn,brokerThrough:nativeBrokerCash.through,
      source:'StocksCafe cash view corroborated in native currency by IBKR',
      exportDifferenceSgd:cash.differenceSgd};
  }
  if (cash?.status!=='matched') return {status:'held-for-review'};
  return {status:'candidate',cashSgd:cash.cashViewSgd,capturedOn,
    source:'StocksCafe cash view and holdings export agree'};
}

export function dashboardRefreshReadiness(report,cashEvidence,brokerCashEvidence) {
  const portfolios=new Map(report.portfolios.map(row=>[row.label,row]));
  if (portfolios.size!==report.portfolios.length) throw Error('Duplicate dashboard source portfolio.');
  const accounts=Object.entries(accountLabels).map(([account,labels])=>{
    const missingScopes=labels.filter(label=>portfolios.get(label)?.status!=='observed');
    const sources=labels.flatMap(label=>{
      const row=portfolios.get(label);
      return row?.status==='observed'?[row]:[];
    });
    const holdings=sources.flatMap(source=>source.holdings);
    const hasCompleteInventory=!missingScopes.length && holdings.length>0 &&
      sources.every(source=>!source.extra?.length) &&
      holdings.every(holding=>holding.status==='observed' &&
        inventoryFields.every(key=>holding.fields[key]?.status==='matched'));
    const hasVerifiedBaseValues=hasCompleteInventory && holdings.every(holding=>
      baseFields.every(key=>holding.fields[key]?.status==='matched'));
    const hasVerifiedValuationTime=hasCompleteInventory && holdings.every(holding=>
      holding.fields.valuationDate?.status==='matched');
    const cash=compareDashboardCash(cashEvidence,labels,report.capturedOn);
    const nativeBrokerCash=account==='cash' ? compareBrokerCashEvidence(cashEvidence,brokerCashEvidence,report.capturedOn) : undefined;
    const cashPreview=selectCash(account,cash,nativeBrokerCash,report.capturedOn);
    return {account:ACCOUNT_NAMES[account],missingScopes,hasCompleteInventory,hasVerifiedBaseValues,
      hasVerifiedValuationTime,cash,cashPreview,...(account==='cash'?{nativeBrokerCash}:{})};
  });
  return {status:'preview-only',accounts};
}
