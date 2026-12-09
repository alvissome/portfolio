import {createHash} from 'node:crypto';
import {decimal} from './reconcile.mjs';
import {validDate} from './trade-dry-run.mjs';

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
  const request=stocksCafeCreateRequest(payload);
  const approvalDigest=createHash('sha256').update(JSON.stringify([payload,request])).digest('hex');
  return {executionKey,approvalDigest,payload,request};
}

function toScale(amount,scale,round=false) {
  const normalized=decimal(amount);
  const [whole,fraction='']=normalized.replace(/^-/,'').split('.');
  const padded=fraction.padEnd(scale+1,'0');
  if (!round && fraction.length>scale) throw Error('Position precision exceeds pilot support.');
  const units=BigInt(whole+padded.slice(0,scale))+
    (round && padded[scale]>='5'?1n:0n);
  return normalized.startsWith('-')?-units:units;
}

function roundUnits(units, divisor) {
  const sign=units<0n?-1n:1n;
  const magnitude=sign*units;
  return sign*((magnitude+divisor/2n)/divisor);
}

function asExactNumber(value) {
  const number=Number(value);
  if (!Number.isFinite(number) || toScale(number.toFixed(8),8)!==toScale(value,8)) {
    throw Error('The StocksCafe numeric field cannot represent the trade value.');
  }
  return number;
}

function stocksCafeCreateRequest(payload) {
  if (!validDate(payload.date)) throw Error('A valid trade date is required.');
  const shares=toScale(payload.shares,8),price=toScale(payload.price,8);
  const commission=toScale(payload.ibkrCommission,8),tax=toScale(payload.ibkrTax,8);
  if (shares<=0n || price<=0n || commission>0n || tax>0n) {
    throw Error('Trade amount or fee sign requires review.');
  }
  const sign=payload.side==='BUY'?-1n:1n;
  const gross=shares*price;
  const fees=-(commission+tax);
  const expected=roundUnits(sign*gross-fees*100_000_000n,100_000_000_000_000n);
  if (expected===0n || (expected<0n)!==(sign<0n) ||
      expected!==toScale(payload.expectedBrokerCashEffect,2,true)) {
    throw Error('IBKR net cash does not match quantity, price, commission and tax.');
  }
  const feeNumber=Number(fees)/100_000_000;
  if (toScale(feeNumber.toFixed(8),8)!==fees) throw Error('The fee amount cannot be represented.');
  return {
    portfolio:payload.portfolio,action:payload.side,date:payload.date,exchange:payload.exchange,
    symbol:payload.symbol,shares:asExactNumber(payload.shares),price:asExactNumber(payload.price),
    fees:feeNumber,currency:payload.currency,notes:payload.reference,addtocash:true
  };
}

export function checkPilotSideEffects(payload,before,after) {
  if ([before,after].some(row=>row?.portfolio!==payload.portfolio || row.symbol!==payload.symbol ||
    row.exchange!==payload.exchange || row.currency!==payload.currency)) {
    return {holdingsMatched:false,cashMatched:false};
  }
  function matches(field,target,scale,round) {
    try {
      return toScale(after[field],scale,round)-toScale(before[field],scale,round)===toScale(target,scale,round);
    } catch {
      return false;
    }
  }
  const quantity=payload.side==='BUY'?payload.shares:'-'+payload.shares;
  return {holdingsMatched:matches('shares',quantity,8,false),
    cashMatched:matches('cash',payload.expectedBrokerCashEffect,2,true)};
}

// The caller supplies a private durable journal and a verified provider
// adapter. There is no live StocksCafe writer in the read-only client.
export async function runPilotCreate({preview,approvedDigest,journal,adapter}) {
  const {executionKey,approvalDigest,payload,request}=describePilotCreate(preview);
  if (approvedDigest!==approvalDigest) throw Error('Approval does not match this trade preview.');
  const claim=await journal.claim(executionKey,{approvalDigest,reference:payload.reference});
  if (!claim) return {status:'already-claimed'};
  try {
    const before=await adapter.preflight(payload);
    if (before?.status!=='ready') return {status:'preflight-review'};
    await adapter.create(request,payload);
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
