import {createHash} from 'node:crypto';

const investmentMain='Investment Main';

export function describePilotCreate(preview) {
  const row=preview?.candidate;
  if (preview?.status!=='candidate-for-review' || preview.portfolio!==investmentMain ||
      row?.currency!=='USD' || row.exchange!=='USX' || !['BUY','SELL'].includes(row.side) ||
      ![row.account,row.executionId,row.date,row.symbol,row.shares,row.price,row.ibkrCommission,
        row.ibkrTax,row.expectedBrokerCashEffect].every(value=>typeof value==='string' && value)) {
    throw Error('A verified Investment Main trade preview is required.');
  }
  const {account,executionId,date,exchange,symbol,side,shares,price,currency,ibkrCommission,ibkrTax,expectedBrokerCashEffect}=row;
  const executionKey=createHash('sha256').update(JSON.stringify([account,executionId])).digest('hex');
  const payload={portfolio:investmentMain,date,exchange,symbol,side,shares,price,currency,
    ibkrCommission,ibkrTax,expectedBrokerCashEffect,reference:`IBKR:${executionKey}`};
  const approvalDigest=createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return {executionKey,approvalDigest,payload};
}

// The caller supplies a private durable journal and a verified provider
// adapter. There is no live StocksCafe writer in the read-only client.
export async function runPilotCreate({preview,approvedDigest,journal,adapter}) {
  const {executionKey,approvalDigest,payload}=describePilotCreate(preview);
  if (approvedDigest!==approvalDigest) throw Error('Approval does not match this trade preview.');
  const claim=await journal.claim(executionKey,{approvalDigest,reference:payload.reference});
  if (!claim) return {status:'already-claimed'};
  try {
    const before=await adapter.preflight(payload);
    if (before?.status!=='ready') return {status:'preflight-review'};
    await adapter.create(payload);
    const verified=await adapter.verify(payload,before);
    if (!verified?.transactionId || verified.holdingsMatched!==true || verified.cashMatched!==true) {
      return {status:'reconciliation-required'};
    }
    await journal.complete(executionKey,verified.transactionId);
    return {status:'verified',transactionId:verified.transactionId};
  } catch {
    // A timeout or incomplete readback leaves the claim in place. The next
    // invocation cannot issue the same create against an uncertain outcome.
    return {status:'reconciliation-required'};
  }
}
