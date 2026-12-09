import {parseDelimited} from '../../../assets/performance-core.js';
import {decimal, group} from './reconcile.mjs';

const flexFields = [
  'ClientAccountID','CurrencyPrimary','AssetClass','Symbol','ListingExchange','TradeID','TradeDate',
  'TransactionType','Quantity','TradePrice','Proceeds','Taxes','IBCommission','IBCommissionCurrency',
  'NetCash','Notes/Codes','OrigTradeID','OrigTransactionID','Buy/Sell','IBExecID','LevelOfDetail'
];
const exportFields = [
  'Sell (-1) Buy (1) Fees (0)','Exchange','Symbol','Units Purchased or Sold','Price Paid or Received',
  'Date of transaction (YYYY-MM-DD)','Currency','Total before fees','Total after fees','Label Name'
];
const usListings = new Set(['NASDAQ','NYSE']);

export function validDate(date) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(date).toJSON()?.slice(0,10) === date;
}

function magnitude(value) {
  return decimal(value).replace(/^-/,'');
}

function cents(value) {
  const [whole, fraction=''] = magnitude(value).split('.');
  const padded = fraction.padEnd(3,'0');
  return (BigInt(whole)*100n + BigInt(padded.slice(0,2)) + (padded[2] >= '5' ? 1n : 0n)).toString();
}

function fingerprint(trade) {
  return JSON.stringify([trade.date,trade.symbol,trade.side,trade.currency,
    magnitude(trade.quantity),magnitude(trade.price),cents(trade.gross),cents(trade.net)]);
}

export function parseFlexTrades(csv) {
  let header, tradeHeader = false;
  const trades = [];
  for (const cells of parseDelimited(csv)) {
    if (cells[0] === flexFields[0]) {
      header = null;
      if (cells.includes('TradeDate') || cells.includes('IBExecID')) {
        if (!flexFields.every(field => cells.filter(cell => cell === field).length === 1)) {
          throw Error('IBKR Trades section is missing required columns.');
        }
        header = cells;
        tradeHeader = true;
      }
      continue;
    }
    if (!header) continue;
    if (cells.length !== header.length) throw Error('Unexpected IBKR Trades row.');
    const row = Object.fromEntries(header.map((field,index) => [field,cells[index]]));
    const notes = row['Notes/Codes'].split(/[;,\s]+/).filter(Boolean);
    const originalTrade = !/^0*$/.test(row.OrigTradeID);
    const originalTransaction = !/^0*$/.test(row.OrigTransactionID);
    const needsReview = originalTrade || originalTransaction || notes.some(code => code !== 'P');
    if (row.LevelOfDetail !== 'EXECUTION' && !needsReview) continue;
    const date = row.TradeDate.replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3');
    if (!validDate(date) || !row.ClientAccountID) throw Error('Invalid IBKR trade account or date.');
    trades.push({
      account:row.ClientAccountID, executionId:row.IBExecID, tradeId:row.TradeID,
      originalTradeId:originalTrade ? row.OrigTradeID : '', needsReview,
      detail:row.LevelOfDetail, transactionType:row.TransactionType, assetClass:row.AssetClass,
      listingExchange:row.ListingExchange, symbol:row.Symbol, currency:row.CurrencyPrimary,
      date, side:row['Buy/Sell'], quantity:row.Quantity, price:row.TradePrice, gross:row.Proceeds,
      net:row.NetCash, commission:row.IBCommission, commissionCurrency:row.IBCommissionCurrency, tax:row.Taxes
    });
  }
  if (!tradeHeader) throw Error('IBKR Trades section was not found.');
  return trades;
}

export function inspectFlexTradeReport(csv) {
  return parseFlexTrades(csv).some(row => row.detail === 'EXECUTION' && Boolean(row.executionId));
}

function stockscafeEvidence(csv, portfolio, inWindow) {
  const [header,...rows] = parseDelimited(csv);
  if (!exportFields.every((field,index) => header?.[index] === field)) {
    throw Error('Expected StocksCafe Export as Above transaction CSV.');
  }
  const trades = [];
  for (const row of rows) {
    if (row.length !== header.length) throw Error('Unexpected StocksCafe export row.');
    const [action,exchange,symbol,quantity,price,date,currency,gross,net,label] = row;
    if (label !== portfolio || exchange !== 'USX' || currency !== 'USD' || action === '0') continue;
    if (!['1','-1'].includes(action) || !validDate(date)) throw Error('Invalid StocksCafe trade action or date.');
    if (inWindow(date)) trades.push({date,symbol,side:action === '1' ? 'BUY' : 'SELL',currency,quantity,price,gross,net});
  }
  return group(trades,fingerprint);
}

export function dryRunTrades({flexCsv,stocksCafeCsv,from,to,account,portfolio}) {
  if (!validDate(from) || !validDate(to) || from > to || !account || !portfolio) {
    throw Error('Supply the review window, broker account and StocksCafe label.');
  }
  const inWindow = date => date >= from && date <= to;
  const source = parseFlexTrades(flexCsv);
  const targets = stockscafeEvidence(stocksCafeCsv,portfolio,inWindow);
  const scoped = source.filter(row => row.account === account);
  const sourceIds = group(scoped.filter(row => row.executionId),row => row.executionId);
  const originals = new Set(scoped.map(row => row.originalTradeId).filter(Boolean));
  const review = source.filter(row => inWindow(row.date)).map(trade => {
    let status;
    let evidenceKey;
    if (trade.account !== account) status = 'unmapped-account';
    else if (trade.needsReview || (trade.tradeId && originals.has(trade.tradeId))) status = 'trade-review';
    else if (!trade.executionId) status = 'missing-execution-id';
    else if (sourceIds.get(trade.executionId).length !== 1) status = 'duplicate-execution-id';
    else if (trade.detail !== 'EXECUTION' || trade.transactionType !== 'ExchTrade' || trade.assetClass !== 'STK'
      || !usListings.has(trade.listingExchange) || trade.currency !== 'USD' || trade.commissionCurrency !== 'USD'
      || !trade.symbol || !['BUY','SELL'].includes(trade.side)) status = 'unsupported-trade';
    else {
      if (magnitude(trade.price) === '0' || magnitude(trade.quantity) === '0' || trade.price.startsWith('-')) {
        throw Error('Invalid IBKR trade price or quantity.');
      }
      decimal(trade.commission);
      decimal(trade.tax);
      evidenceKey = fingerprint(trade);
    }
    return {trade,status,evidenceKey};
  });
  const fingerprints = group(review.filter(row => row.evidenceKey),row => row.evidenceKey);
  return {from,to,portfolio,records:review.map(({trade,status,evidenceKey}) => {
    if (status) return {...trade,status};
    const matchingRows = targets.get(evidenceKey)?.length ?? 0;
    const matchingFills = fingerprints.get(evidenceKey).length;
    // The export has no stable transaction ID. A numerical match is review
    // evidence only, and an absent row never authorizes an insert.
    const result = matchingRows === 0 ? 'no-match-review'
      : matchingRows === 1 && matchingFills === 1 ? 'unique-looking-match-review' : 'ambiguous-match-review';
    return {...trade,status:result,matchingRows,matchingFills};
  })};
}

function tradeFeeEvidence(trade) {
  const side=trade.side==='BUY' ? 1n : -1n;
  return trade.fee===undefined
    ? String(side*(BigInt(cents(trade.net))-BigInt(cents(trade.gross))))
    : cents(trade.fee);
}

export function compareLiveTradeEvidence({flexCsv,transactions,from,to,collectMissing=false}) {
  if (!validDate(from) || !validDate(to) || from>to) throw Error('Invalid trade comparison window.');
  const inWindow=row=>row.date>=from && row.date<=to;
  const source=parseFlexTrades(flexCsv);
  const sourceIds=group(source,row=>JSON.stringify([row.account,row.executionId]));
  const corrections=new Set(source.filter(row=>row.originalTradeId)
    .map(row=>JSON.stringify([row.account,row.originalTradeId])));
  const pilot=source.filter(trade=>inWindow(trade) && usListings.has(trade.listingExchange)
    && trade.assetClass==='STK' && trade.currency==='USD');
  const review=pilot.filter(trade=>!trade.executionId ||
    sourceIds.get(JSON.stringify([trade.account,trade.executionId])).length!==1 ||
    trade.needsReview || corrections.has(JSON.stringify([trade.account,trade.tradeId])) ||
    trade.detail!=='EXECUTION' || trade.transactionType!=='ExchTrade' ||
    trade.commissionCurrency!=='USD' || !['BUY','SELL'].includes(trade.side));
  const onHold=new Set(review);
  const eligible=pilot.filter(trade=>!onHold.has(trade));
  const key=trade=>JSON.stringify([trade.date,trade.symbol,trade.side,trade.currency,
    magnitude(trade.quantity),magnitude(trade.price),tradeFeeEvidence(trade)]);
  const sourceGroups=group(eligible,key);
  const targetGroups=group(transactions,key);
  const links=[], missing=[];
  let unresolved=review.length;
  const totalDestination=new Set(transactions.map(row=>row.id));
  if (totalDestination.has(undefined) || totalDestination.size!==transactions.length) {
    throw Error('StocksCafe transaction IDs were not unique.');
  }
  for (const [evidence,fills] of sourceGroups) {
    const matches=targetGroups.get(evidence)??[];
    if (fills.length!==1 || matches.length!==1) {
      unresolved+=fills.length;
      if (collectMissing && fills.length===1 && matches.length===0) missing.push(fills[0]);
      continue;
    }
    // These are candidate links. Legacy rows have no broker execution reference.
    const [trade]=fills;
    links.push({account:trade.account,executionId:trade.executionId,destinationId:matches[0].id});
  }
  return {links,unresolved,unlinkedDestination:transactions.length-links.length,...(collectMissing ? {missing} : {})};
}
