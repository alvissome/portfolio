import {decimal} from './reconcile.mjs';
import {compareLiveTradeEvidence,validDate} from './trade-dry-run.mjs';

const portfolio='Investment Main';
const identity=({account,executionId})=>JSON.stringify([account,executionId]);

export function previewPilotTrade({ledger,flexCsv,transactions,to}) {
  const from=ledger?.window?.from;
  const cutoff=ledger?.window?.to;
  if (ledger?.version!==1 || !validDate(from) || !validDate(cutoff) || !validDate(to) ||
      from>cutoff || cutoff>to || !Array.isArray(ledger.links) || !ledger.links.length ||
      ledger.links.some(link=>!link?.account || !link.executionId || !link.destinationId ||
        link.portfolio!==portfolio || !validDate(link.date) || link.date<from || link.date>cutoff)) {
    throw Error('Invalid verified trade ledger or comparison dates.');
  }
  const brokerIds=new Set(ledger.links.map(identity));
  const targetIds=new Set(ledger.links.map(row=>row.destinationId));
  const accounts=new Set(ledger.links.map(row=>row.account));
  if (brokerIds.size!==ledger.links.length || targetIds.size!==ledger.links.length || accounts.size!==1) {
    throw Error('Verified ledger identities or account scope are ambiguous.');
  }
  const result=compareLiveTradeEvidence({flexCsv,transactions,from,to,collectMissing:true});
  const found=new Map(result.links.map(row=>[identity(row),row.destinationId]));
  const report={portfolio,window:{from,to},candidate:null};
  if (ledger.links.some(row=>found.get(identity(row))!==row.destinationId)) {
    return {...report,status:'verified-mapping-needs-review'};
  }
  if (result.unlinkedDestination || result.unresolved!==result.missing.length) {
    return {...report,status:'ambiguous-trade-evidence'};
  }
  if (!result.missing.length) return {...report,status:'no-unmatched-fill'};
  if (result.missing.some(row=>row.date<=cutoff || !accounts.has(row.account))) {
    return {...report,status:'out-of-scope-unmatched-fill'};
  }
  const earliest=result.missing.reduce((date,row)=>row.date<date ? row.date : date,to);
  const fills=result.missing.filter(row=>row.date===earliest);
  if (fills.length!==1) return {...report,status:'multiple-fills-on-earliest-date',candidateDate:earliest};
  const {account,executionId,date,symbol,side,quantity,price,currency,commission,tax,net}=fills[0];
  const shares=decimal(quantity).replace(/^-/,'');
  const netCash=decimal(net);
  if (shares==='0' || decimal(price)==='0' || price.startsWith('-') ||
      netCash==='0' || netCash.startsWith('-')!==(side==='BUY')) {
    return {...report,status:'cash-or-execution-evidence-needs-review'};
  }
  return {...report,status:'candidate-for-review',
    candidate:{account,executionId,date,symbol,exchange:'USX',side,shares,
      price,currency,ibkrCommission:commission,ibkrTax:tax,expectedBrokerCashEffect:netCash,
      stocksCafeCashEffectVerified:false}};
}
