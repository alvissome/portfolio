import {parseDelimited} from './performance-core.js';

const flexFields = [
  'ClientAccountID','CurrencyPrimary','AssetClass','Symbol','ListingExchange','TradeID','TradeDate',
  'TransactionType','Quantity','TradePrice','Proceeds','Taxes','IBCommission','IBCommissionCurrency',
  'NetCash','Notes/Codes','OrigTradeID','OrigTransactionID','Buy/Sell','IBExecID','LevelOfDetail'
];

export function validDate(date) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(date).toJSON()?.slice(0,10) === date;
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
      orderReference:row.OrderReference ?? '', brokerOrderId:row.IBOrderID ?? '',
      originalTradeId:originalTrade ? row.OrigTradeID : '', needsReview,
      detail:row.LevelOfDetail, transactionType:row.TransactionType, assetClass:row.AssetClass,
      listingExchange:row.ListingExchange, symbol:row.Symbol, currency:row.CurrencyPrimary,
      date, side:row['Buy/Sell'], quantity:row.Quantity, price:row.TradePrice, gross:row.Proceeds,
      net:row.NetCash, fxRateToBase:row.FXRateToBase, commission:row.IBCommission, commissionCurrency:row.IBCommissionCurrency, tax:row.Taxes
    });
  }
  if (!tradeHeader) throw Error('IBKR Trades section was not found.');
  return trades;
}

