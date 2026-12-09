// Accept normalized executions only after provider fields and account mappings
// have been verified. Match legacy records by an explicit reviewed link.
export function decimal(value) {
  if (typeof value!=='string' || !/^-?\d+(\.\d+)?$/.test(value)) throw Error('Invalid execution decimal.');
  const [integer,fraction='']=value.replace(/^-/,'').split('.');
  const digits=integer.replace(/^0+(?=\d)/,'');
  const remainder=fraction.replace(/0+$/,'');
  const sign=value.startsWith('-')&&(digits!=='0'||remainder) ? '-' : '';
  return sign+digits+(remainder ? '.'+remainder : '');
}
function evidence(trade) {
  if (![trade.portfolio,trade.listing,trade.date,trade.currency,trade.commissionCurrency].every(v=>typeof v==='string'&&v)
      || !['BUY','SELL'].includes(trade.side)
      || !/^\d{4}-\d\d-\d\d$/.test(trade.date) || new Date(trade.date).toJSON()?.slice(0,10)!==trade.date) {
    throw Error('Incomplete execution evidence.');
  }
  const quantity=decimal(trade.quantity), price=decimal(trade.price);
  if (quantity==='0'||quantity.startsWith('-')||price==='0'||price.startsWith('-')) throw Error('Invalid price or quantity.');
  return JSON.stringify([trade.portfolio,trade.listing,trade.date,trade.side,trade.currency,quantity,price,
    trade.commissionCurrency,decimal(trade.commission)]);
}
const identity=(account,id)=>JSON.stringify([account,id]);
export function group(items,key) {
  const result=new Map();
  for (const item of items) {
    const value=key(item);
    const existing=result.get(value)||[];
    existing.push(item);
    result.set(value,existing);
  }
  return result;
}

export function reconcileExecutions({broker,destination,links=[],unsupported=[],complete=false}) {
  if (!broker.every(row=>typeof row.account==='string'&&row.account&&typeof row.executionId==='string'&&row.executionId)
      || !destination.every(row=>typeof row.id==='string'&&row.id)
      || !links.every(row=>typeof row.account==='string'&&row.account&&typeof row.executionId==='string'&&row.executionId
        &&typeof row.destinationId==='string'&&row.destinationId)) throw Error('Missing stable execution identity.');
  const sourceKey=row=>identity(row.account,row.executionId);
  const source=group(broker,sourceKey), targets=group(destination,row=>row.id);
  const sourceLinks=group(links,sourceKey), targetLinks=group(links,row=>row.destinationId);
  if ([...targets.values(),...sourceLinks.values(),...targetLinks.values()].some(rows=>rows.length!==1)) {
    throw Error('Destination executions and reviewed links must be unique.');
  }
  const corrections=new Set(broker.filter(row=>row.originalExecutionId)
    .map(row=>identity(row.account,row.originalExecutionId)));
  const destinationEvidence=group(destination,evidence);
  const records=[];
  for (const [id,rows] of source) {
    const trade=rows[0];
    const row={account:trade.account,executionId:trade.executionId};
    const targetId=sourceLinks.get(id)?.[0].destinationId;
    let status;
    if (rows.length!==1) status='duplicate-source-id';
    else if (trade.originalExecutionId || corrections.has(id) || trade.corrected || trade.cancelled) status='correction-review';
    else if (complete!==true) status='coverage-unverified';
    else if (targetId!==undefined) {
      const target=targets.get(targetId)?.[0];
      status=!target ? 'linked-record-missing' : evidence(trade)===evidence(target) ? 'matched' : 'linked-record-differs';
    } else {
      // A same-looking record might be a genuine second fill. Never bind it
      // automatically or declare a trade absent based only on a fingerprint.
      status=destinationEvidence.has(evidence(trade)) ? 'ambiguous-legacy-match' : 'unmatched-review';
    }
    records.push({...row,status,...(targetId===undefined ? {} : {destinationId:targetId})});
  }
  return {records,unsupported,unlinkedDestination:destination.filter(row=>!targetLinks.has(row.id)).map(row=>row.id)};
}
