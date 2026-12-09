import {ACCOUNT_NAMES} from '../../../assets/account-portfolio.js';

const accountLabels={
  cash:['Investment Main','Investment HK','Investment SG','Investment (TOS)'],
  srs:['CPF-SRS'],
  cpf:['CPF-IS']
};
const inventoryFields=['nativeCurrency','quantity','nativeCost','nativeClose'];
const baseFields=['baseCost','baseValue','baseProfitWithDividends'];

export function dashboardRefreshReadiness(report) {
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
    return {account:ACCOUNT_NAMES[account],missingScopes,hasCompleteInventory,hasVerifiedBaseValues,
      hasVerifiedValuationTime,cash:'not-compared'};
  });
  // Holdings comparison has no account-cash input. A dashboard import plan
  // requires verified account cash even when all holdings fields match.
  return {status:'preview-only',accounts};
}
