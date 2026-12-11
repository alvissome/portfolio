import {createHash} from 'node:crypto';
import {brokerFillAlreadyRecorded, brokerStageChoices, previewBrokerStageFill, readBrokerFills} from '../../../assets/cc-broker-fills.js';
import {parseFlexTrades, validDate} from '../../../assets/ibkr-flex-trades.js';
import {sourceSignature} from '../../../assets/performance-core.js';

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
    if (brokerFillAlreadyRecorded(config,fill)) { review.delete(id); continue; }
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
  return {...config,brokerSync:{checkedAt:now,through,review:ranked.slice(0,40),omitted:Math.max(0,ranked.length-40)}};
}
