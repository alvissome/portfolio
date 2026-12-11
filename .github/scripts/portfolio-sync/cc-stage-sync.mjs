import {createHash} from 'node:crypto';
import {brokerFillAlreadyRecorded, brokerStageChoices, previewBrokerStageFill, readBrokerFills} from '../../../assets/cc-broker-fills.js';
import {parseFlexTrades, validDate} from '../../../assets/ibkr-flex-trades.js';
import {sourceSignature} from '../../../assets/performance-core.js';
import {cashImportBasis} from '../../../assets/cc-cash-allowance.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const references = config => Object.values(config.decisions || {}).filter(order => order.brokerOrderRef);
const strategyOf = history => history.settings?.investmentStrategy;

export function confirmedBrokerCashThrough(history, data) {
  const capture = history.settings?.capture?.cash;
  const brokerCash = data.cashPositions?.brokers;
  if (!capture || capture.needsReconciliation !== false || !validDate(capture.reconciledOn)
      || !Number.isFinite(brokerCash) || brokerCash !== capture.brokerCash
      || capture.sourceSignature !== sourceSignature(data, 'cash')) return null;
  const snapshot = history.snapshots?.[capture.reconciledOn]?.accounts?.cash;
  const confirmed = snapshot?.source === 'reconciliation confirmation' || snapshot?.source === 'unchanged confirmation';
  return confirmed && snapshot.cashVerified === true && snapshot.brokerCash === brokerCash ? capture.reconciledOn : null;
}

function reviewFill(fill) {
  const {account, executionId, symbol, currency, date, quantity, price, fees, debit, fxRateToBase} = fill;
  return {account, executionId, symbol, currency, date, quantity, price, fees, debit, fxRateToBase:fxRateToBase || ''};
}

// IBKR can report separate executions for one order that was saved as one
// manual stage fill. Suppress it only if the evidence maps both ways uniquely.
function recordedSplitOrders(config, rawTrades, acceptedTrades) {
  const scope = trade => hash([trade.account,trade.brokerOrderId]);
  const identity = trade => hash([trade.account,trade.executionId]);
  const orders = new Map();
  for (const row of rawTrades) {
    if (!row.brokerOrderId || row.brokerOrderId==='0' || row.detail!=='EXECUTION') continue;
    const key = scope(row);
    const rows = orders.get(key) || [];
    rows.push(row);
    orders.set(key,rows);
  }
  const accepted = new Map(acceptedTrades.map(fill=>[identity(fill),fill]));
  const manual = Object.values(config.plans || {}).flatMap(plan=>
    [...(plan.stages || []),...(plan.archivedStages || [])].flatMap(stage=>
      (stage.fills || []).filter(fill=>!fill.brokerReference).map(fill=>({fill,symbol:plan.symbol}))));
  const matches = [];
  for (const rows of orders.values()) {
    if (rows.length<2) continue;
    const fills = rows.map(trade=>accepted.get(identity(trade)));
    const [first] = fills;
    if (!first || fills.some(fill=>!fill || fill.symbol!==first.symbol || fill.currency!==first.currency || fill.date!==first.date)) continue;
    const total = fills.reduce((sum,fill)=>sum+fill.quantity,0);
    const average = fills.reduce((sum,fill)=>sum+fill.price*fill.quantity,0)/total;
    const matchesForOrder = manual.filter(row=>row.symbol===first.symbol && row.fill.currency===first.currency
      && Number(row.fill.quantity)===total && Math.abs(Number(row.fill.price)-average)<0.005
      && Math.abs(Date.parse(row.fill.date)-Date.parse(first.date))<=86400000);
    matches.push({fills,manual:matchesForOrder});
  }
  return new Set(matches.flatMap(match=>match.manual.length===1
    && matches.filter(other=>other.manual.includes(match.manual[0])).length===1 ? match.fills.map(identity) : []));
}

export function planScheduledStageSync({csv, history, data, from, through, now}) {
  if (!validDate(from) || !validDate(through) || through<from) throw Error('Invalid stage sync window.');
  const initial = strategyOf(history);
  if (!initial) throw Error('Missing personal investment strategy.');
  const planOrders = references(initial);
  const groupSizes = new Map();
  const rawTrades = parseFlexTrades(csv);
  for (const row of rawTrades) {
    if (row.orderReference && row.detail==='EXECUTION') {
      groupSizes.set(row.orderReference, (groupSizes.get(row.orderReference) || 0)+1);
    }
  }
  const acceptedTrades = readBrokerFills(csv);
  const acceptedKeys = new Set(acceptedTrades.map(fill=>hash([fill.account,fill.executionId])));
  const recordedSplits = recordedSplitOrders(initial,rawTrades,acceptedTrades);
  const cashThrough = confirmedBrokerCashThrough(history, data);
  const state = {cash:data.cashPositions || {}, cashImportInfo:data.settings?.cashImportInfo || data.cashImportInfo,
    lastImportDate:data.settings?.lastImportDate || data.lastImportDate};
  const priorRows = initial.brokerSync?.review || [];
  const review = new Map(priorRows.filter(row=>!row.fill || !brokerFillAlreadyRecorded(initial,row.fill))
    .map(row=>[row.id,{...row,reason:'not-in-latest-report',actionable:false}]));
  let config = initial;

  for (const trade of rawTrades) {
    const id = hash([trade.account,trade.executionId || trade.tradeId || trade.symbol,trade.executionId?'':'unsupported']);
    if (trade.date < from || trade.date > through || trade.side !== 'BUY'
        || acceptedKeys.has(hash([trade.account,trade.executionId]))
        || !(initial.plans?.[trade.symbol]?.stages || []).some(stage=>!stage.completed&&!stage.skipped)) continue;
    review.set(id,{id,symbol:trade.symbol,date:trade.date,reason:'broker-evidence',actionable:false});
  }

  for (const fill of acceptedTrades) {
    if (fill.date < from || fill.date > through) continue;
    const id = hash([fill.account,fill.executionId]);
    if (recordedSplits.has(id) || brokerFillAlreadyRecorded(config,fill)) { review.delete(id); continue; }
    const plan = config.plans?.[fill.symbol];
    const orders = fill.orderReference ? planOrders.filter(order=>order.brokerOrderRef===fill.orderReference) : [];
    if (!orders.length && !(plan?.stages || []).some(stage=>!stage.completed&&!stage.skipped)) continue;
    const choices = brokerStageChoices(config,fill);
    const order = orders.length===1 ? orders[0] : null;
    const reason = !order ? 'unlinked-order'
      : order.status!=='ordered' || order.symbol!==fill.symbol || !choices.some(stage=>stage.id===order.stageId) ? 'stage-conflict'
      : groupSizes.get(fill.orderReference)!==1 || fill.quantity!==order.unitEstimate ? 'partial-or-split'
      : !cashThrough || fill.date>=cashThrough ? 'cash-cutoff'
      : null;
    if (!reason) {
      try {
        const preview = previewBrokerStageFill(config,state,fill,{stageId:order.stageId,fx:fill.fxRateToBase,
          included:true,completed:false,finalOrder:true,now,today:through,cashId:'ibkr-'+id});
        config = preview.next;
        review.delete(id);
        continue;
      } catch {
        review.set(id,{id,fill:reviewFill(fill),symbol:fill.symbol,date:fill.date,reason:'stage-conflict',actionable:choices.length>0});
        continue;
      }
    }
    review.set(id,{id,fill:reviewFill(fill),symbol:fill.symbol,date:fill.date,reason,
      actionable:choices.length>0 && reason!=='partial-or-split'});
  }
  const ranked = [...review.values()].sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
  return {...config,brokerSync:{checkedAt:now,through,cashThrough,cashBasis:cashThrough?cashImportBasis(state):null,review:ranked.slice(0,40),omitted:Math.max(0,ranked.length-40)}};
}
