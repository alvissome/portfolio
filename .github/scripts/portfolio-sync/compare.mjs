import {ACCOUNT_TYPES,parseAccountFile} from '../../../assets/account-portfolio.js';
import {readPortfolioTSV} from '../../../assets/stockscafe-cash.js';

const fields = ['Exchange','Symbol','Name','Currency','Shares','AveragePrice','Close',
  'ProfitAndLossPlusDividendInBaseCurrency','CostInBaseCurrency','ValueInBaseCurrency','DividendPercent'];
const numeric = new Set(fields.slice(4));
const accounts = Object.keys(ACCOUNT_TYPES);
const key = row => JSON.stringify([row.Exchange,row.Symbol]);

function comparable(field,value) {
  if (!numeric.has(field)) return value ?? '';
  if (value===undefined || value==='' || value==='NA') return null;
  return Number(value.replaceAll(',','').replace(/%$/,''));
}

// Inputs are account-keyed TSV texts from the same valuation date. The returned
// detail contains private listing identifiers and must stay out of public CI.
export function compareAccountExports(baseline,candidate) {
  for (const batch of [baseline,candidate]) {
    if (!batch || Object.keys(batch).length!==accounts.length || accounts.some(account=>typeof batch[account]!=='string')) {
      throw Error('Supply Investment, SRS and CPF account TSVs for both sides.');
    }
  }
  const results={};
  for (const account of accounts) {
    const expected=parseAccountFile(baseline[account],account);
    const actual=parseAccountFile(candidate[account],account);
    const sourceRows = text => new Map(readPortfolioTSV(text).filter(row=>row.Symbol!=='CASH').map(row=>[key(row),row]));
    const before=sourceRows(baseline[account]), after=sourceRows(candidate[account]);
    const missing=[...before.keys()].filter(id=>!after.has(id));
    const extra=[...after.keys()].filter(id=>!before.has(id));
    const changed=[];
    for (const [id,row] of before) {
      if (!after.has(id)) continue;
      const differences=fields.filter(field=>comparable(field,row[field])!==comparable(field,after.get(id)[field]));
      if (differences.length) changed.push({listing:JSON.parse(id),fields:differences});
    }
    const cash=expected.cash===null || actual.cash===null ? 'unverified' : expected.cash===actual.cash ? 'matched' : 'different';
    results[account]={missing:missing.map(id=>JSON.parse(id)),extra:extra.map(id=>JSON.parse(id)),changed,cash};
  }
  return {accounts:results,equivalent:accounts.every(account=>{
    const row=results[account];
    return row.cash==='matched' && !row.missing.length && !row.extra.length && !row.changed.length;
  })};
}
