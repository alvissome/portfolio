import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {readDashboardBackup} from '../../../assets/dashboard-backup.js';
import {ACCOUNT_TYPES} from '../../../assets/account-portfolio.js';
import {dashboardRefreshReadiness} from './dashboard-readiness.mjs';
import {snapshotListing} from './reconcile-snapshots.mjs';

const marketExchanges={US:'USX',HK:'HKEX',SG:'SGX',UK:'LSE'};
const suffixes={'.HK':'HKEX','.SI':'SGX','.L':'LSE'};
const cashFields=['brokers','srs','cpfIs'];

function existingKey(holding) {
  const suffix=Object.keys(suffixes).find(key=>holding.ticker?.endsWith(key));
  const symbol=suffix?holding.ticker.slice(0,-suffix.length):holding.ticker;
  const listing=snapshotListing(symbol,suffix?suffixes[suffix]:'USX',holding.currency);
  return listing ? JSON.stringify([holding.accountType,listing.key]) : null;
}

function sourceKey(row,account) {
  const listing=snapshotListing(row.ticker,marketExchanges[row.market],row.currency);
  if (!listing) throw Error('Invalid listing in source preview.');
  return JSON.stringify([ACCOUNT_TYPES[account],listing.key]);
}

function keepProperties(value,...keys) {
  return Object.fromEntries(Object.entries(value).filter(([key])=>!keys.includes(key)));
}

export function previewDashboardState({backupText,source,cashEvidence,brokerCashEvidence,nativeCash}) {
  const backup=readDashboardBackup(backupText);
  if (backup.kind!=='dashboard' || backup.state.accountImportVersion!==1 || source.status!=='preview-only') {
    throw Error('Use an account-scoped dashboard backup and a read-only broker preview.');
  }
  const before=backup.state;
  const after=structuredClone(before);
  const changes=[],review=[],planned=new Map();
  function plan(row,account,shares) {
    const key=sourceKey(row,account);
    if (planned.has(key)) throw Error('Duplicate account holding in source preview.');
    planned.set(key,{row,account,shares});
  }
  for (const row of source.investment) plan(row,'cash',row.brokerShares);
  for (const row of source.retirement) {
    if (!['CPF-SRS','CPF-IS'].includes(row.portfolio)) throw Error('Unknown retirement scope.');
    plan(row,row.portfolio==='CPF-SRS'?'srs':'cpf',row.shares);
  }
  const seen=new Set();
  for (const row of after.holdings) {
    if (row.exited) continue;
    const key=existingKey(row);
    if (!key || !Object.values(ACCOUNT_TYPES).includes(row.accountType) || seen.has(key)) {
      throw Error('Dashboard contains an ambiguous active holding.');
    }
    seen.add(key);
    const item=planned.get(key);
    if (!item || item.row.status==='review' || !Number.isFinite(item.shares) || item.shares<=0) {
      review.push({ticker:row.ticker,accountType:row.accountType,reason:'quantity-or-scope-review'});
      continue;
    }
    if (row.shares!==item.shares) {
      changes.push({ticker:row.ticker,accountType:row.accountType,from:row.shares,to:item.shares,costBasis:'verify-before-apply'});
      row.shares=item.shares;
    }
  }
  for (const [key,{row,account}] of planned) {
    if (!seen.has(key)) review.push({ticker:row.ticker,accountType:ACCOUNT_TYPES[account],reason:'holding-not-active-in-dashboard'});
  }
  const cash=dashCash(source,cashEvidence,brokerCashEvidence,nativeCash);
  for (const proposed of cash) {
    if (proposed.status!=='candidate') continue;
    proposed.previousSgd=before.cash[proposed.field]??null;
    after.cash[proposed.field]=Number(proposed.cashSgd);
    if (typeof proposed.previousSgd==='number' && Number.isFinite(proposed.previousSgd)) {
      proposed.differenceSgd=((Math.round(after.cash[proposed.field]*100)-
        Math.round(proposed.previousSgd*100))/100).toFixed(2);
    }
  }
  if (!isDeepStrictEqual(keepProperties(before,'holdings','cash'),keepProperties(after,'holdings','cash')) ||
      !isDeepStrictEqual(keepProperties(before.cash,...cashFields),keepProperties(after.cash,...cashFields)) ||
      !isDeepStrictEqual(before.holdings.map(row=>keepProperties(row,'shares')),
                         after.holdings.map(row=>keepProperties(row,'shares')))) {
    throw Error('The preview touched dashboard metadata.');
  }
  return {status:'preview-only',brokerThrough:source.brokerThrough,
    backupDigest:createHash('sha256').update(backupText).digest('hex'),
    activeHoldings:seen.size,historySnapshots:Object.keys(backup.performance.snapshots??{}).length,
    portfolioSettingsPreserved:true,holdingsMetadataPreserved:true,performanceHistoryPreserved:true,
    separateReserves:keepProperties(before.cash,...cashFields),
    quantities:{changes,review},cash};
}

function dashCash(source,cashEvidence,brokerCashEvidence,nativeCash) {
  const staleBridge=brokerCashEvidence && brokerCashEvidence.through!==source.brokerThrough;
  const readiness=dashboardRefreshReadiness({portfolios:[],capturedOn:source.stocksCafeCapturedOn},
    cashEvidence,staleBridge ? undefined : brokerCashEvidence);
  return readiness.accounts.map((row,index)=>{
    const entry={field:cashFields[index],account:row.account};
    if (index===0 && staleBridge) return {...entry,status:'held-for-review',reason:'broker-cash-cutoff-mismatch'};
    if (index===0 && nativeCash && (nativeCash.brokerThrough!==source.brokerThrough ||
        !nativeCash.reportDatesAgree || nativeCash.status!=='matched')) {
      return {...entry,status:'held-for-review',reason:'native-cash-needs-same-cutoff-match'};
    }
    return {...entry,...row.cashPreview};
  });
}
