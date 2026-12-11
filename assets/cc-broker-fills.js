import {parseFlexTrades} from './ibkr-flex-trades.js';
import {cashImportBasis, recordStageCashFill} from './cc-cash-allowance.js?v=ibkr-fills-20261211';
import {settleOrder} from './investment-command-centre.js?v=stage-history-20261118';
import {pricedFill} from './investment-strategy.js?v=stage-history-20261118';

const reference = trade => JSON.stringify([trade.account, trade.executionId]);
const reportNumber = value => /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : NaN;
const planStages = plan => [...(plan?.stages || []), ...(plan?.archivedStages || [])];
// Prior manual entries may use Singapore dates while Flex uses the exchange date.
const adjacentTradeDate = (first, second) => Math.abs(Date.parse(first) - Date.parse(second)) <= 86400000;

export function readBrokerFills(csv) {
  const trades = parseFlexTrades(csv);
  const counts = new Map();
  const corrections = new Set();
  const unresolvedCorrections = new Set();
  for (const trade of trades) {
    const key = reference(trade);
    counts.set(key, (counts.get(key) || 0) + 1);
    if (trade.originalTradeId) corrections.add(JSON.stringify([trade.account, trade.originalTradeId]));
    else if (trade.needsReview) unresolvedCorrections.add(JSON.stringify([trade.account, trade.symbol]));
  }
  return trades.flatMap(trade => {
    if (trade.side !== 'BUY' || trade.detail !== 'EXECUTION' || trade.transactionType !== 'ExchTrade'
        || trade.assetClass !== 'STK' || trade.currency !== 'USD'
        || !['NASDAQ', 'NYSE'].includes(trade.listingExchange) || trade.commissionCurrency !== 'USD'
        || !trade.executionId || counts.get(reference(trade)) !== 1 || trade.needsReview
        || corrections.has(JSON.stringify([trade.account, trade.tradeId]))
        || unresolvedCorrections.has(JSON.stringify([trade.account, trade.symbol]))) return [];
    const quantity = reportNumber(trade.quantity);
    const price = reportNumber(trade.price);
    const commission = -reportNumber(trade.commission);
    const tax = -reportNumber(trade.tax);
    const debit = -reportNumber(trade.net);
    if (![quantity, price, debit].every(value => Number.isFinite(value) && value > 0)
        || ![commission, tax].every(Number.isFinite) || commission + tax < 0
        || Math.abs(quantity * price + commission + tax - debit) > 0.005) return [];
    return [{...trade, quantity, price, commission, tax, debit, fees: commission + tax}];
  }).sort((a, b) => a.date.localeCompare(b.date) || a.executionId.localeCompare(b.executionId));
}

export function brokerStageChoices(config, fill) {
  const plan = config.plans?.[fill.symbol];
  if (!plan || (plan.action && plan.action !== 'buy') || plan.currency !== fill.currency) return [];
  if (brokerFillAlreadyRecorded(config, fill)) return [];
  const pending = Object.values(config.decisions || {}).filter(order => order.status === 'ordered' && order.symbol === fill.symbol);
  const nearbyLegacyFill = planStages(plan).some(stage => adjacentTradeDate(stage.fillDate, fill.date) && stage.spent > 0
    && !(stage.fills || []).some(entry => entry.date === stage.fillDate));
  if (nearbyLegacyFill) return [];
  return (plan.stages || []).filter(stage => !stage.skipped && !stage.completed
    && (!pending.length || pending.length === 1 && pending[0].planId === plan.id && pending[0].stageId === stage.id));
}

export function brokerFillAlreadyRecorded(config, fill) {
  const plans = Object.values(config.plans || {});
  return plans.some(other => planStages(other).some(stage => (stage.fills || []).some(entry =>
    entry.brokerReference === reference(fill) || (!entry.brokerReference && other.symbol === fill.symbol && adjacentTradeDate(entry.date, fill.date)
      && Number(entry.quantity) === fill.quantity && Number(entry.price) === fill.price))));
}

export function previewBrokerStageFill(config, state, fill, options) {
  const {stageId, fx, included, completed, finalOrder, now, today, cashId} = options;
  const stage = brokerStageChoices(config, fill).find(candidate => candidate.id === stageId);
  if (!stage || fill.date > today) throw Error('This fill no longer has an eligible purchase stage.');
  const plan = config.plans[fill.symbol];
  const order = Object.values(config.decisions || {}).find(entry => entry.status === 'ordered' && entry.stageId === stageId
    && entry.symbol === fill.symbol && entry.planId === plan.id);
  if (order && (!finalOrder || fill.quantity !== order.unitEstimate || fill.price > order.entryLimit
      || fill.date < String(order.updatedAt || '').slice(0, 10))) {
    throw Error('A pending order needs a confirmed final execution matching its recorded quantity and limit. Review partial fills in My decisions.');
  }
  const execution = {...pricedFill({quantity:fill.quantity, price:fill.price, fees:fill.fees, fx, currency:fill.currency}),
    brokerReference:reference(fill)};
  const basis = cashImportBasis(state);
  let next = order
    ? settleOrder(config, order.id, {kind:'filled', spent:execution.amount, execution, completed, date:fill.date, now, today, cashBasis:basis, cashId})
    : recordStageCashFill(config, fill.symbol, stageId, {execution, completed, date:fill.date}, {id:cashId, now, state});
  if (included) {
    next = {...next, cashUsage:{...next.cashUsage, [cashId]:{...next.cashUsage[cashId], status:'reflected', reconciledAt:now}}};
  }
  const proposedStage = next.plans[fill.symbol].stages.find(entry => entry.id === stageId);
  return {next, stageKey:stage.key, stageCompleted:proposedStage.completed, execution, allowanceDebit:included ? 0 : execution.amount};
}
