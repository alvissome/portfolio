import {parseDelimited} from '../../../assets/performance-core.js';
import {dashboardSourceLabels} from './dashboard-readiness.mjs';
import {parseFlexSnapshot,snapshotListing} from './reconcile-snapshots.mjs';
import {parseFlexTrades,validDate} from './trade-dry-run.mjs';

const investment=new Set(dashboardSourceLabels.filter(label=>label.startsWith('Investment ')));
const positionTypes=new Set(['STK','ETF','FUND']);

export function brokerCashByCurrency(rows) {
  const totals=new Map(), seen=new Set();
  for (const {account,currency,balance} of rows) {
    const key=JSON.stringify([account,currency]);
    if (seen.has(key)) throw Error('Ambiguous broker cash breakout.');
    seen.add(key);
    totals.set(currency,(totals.get(currency)??0)+balance);
  }
  return totals;
}

export function previewBrokerDashboard({snapshotCsv,tradeCsv,holdingsCsv,through}) {
  const source=parseFlexSnapshot(snapshotCsv);
  if (source.issues.length || !source.asOf || !validDate(through) || through<source.asOf ||
      !source.holdings.length || !source.cash.length) {
    throw Error('The broker snapshot or report window requires review.');
  }
  if (through!==source.asOf && !tradeCsv) throw Error('Fill evidence is required after the broker snapshot.');
  const broker=new Map();
  const accounts=new Set(source.cash.map(row=>row.account));
  const positions=new Set();
  for (const row of source.holdings) {
    const identity=JSON.stringify([row.account,row.key]);
    const previous=broker.get(row.key);
    if (positions.has(identity) || !accounts.has(row.account) ||
        (previous?.conid && row.conid && previous.conid!==row.conid)) {
      throw Error('Broker account or listing evidence is ambiguous.');
    }
    positions.add(identity);
    broker.set(row.key,{...row,qty:(previous?.qty??0)+row.qty});
  }
  const currencies=brokerCashByCurrency(source.cash);
  const appliedIds=new Set();
  if (tradeCsv) {
    for (const trade of parseFlexTrades(tradeCsv)) {
      if (trade.date<=source.asOf || trade.date>through) continue;
      const listing=snapshotListing(trade.symbol,trade.listingExchange,trade.currency);
      const identity=JSON.stringify([trade.account,trade.executionId]);
      const quantity=Number(trade.quantity),net=Number(trade.net);
      if (!listing || !accounts.has(trade.account) || !currencies.has(trade.currency) ||
          !trade.executionId || appliedIds.has(identity) || trade.needsReview || trade.detail!=='EXECUTION' ||
          !positionTypes.has(trade.assetClass) || !['BUY','SELL'].includes(trade.side) ||
          !Number.isFinite(quantity) || !quantity || !trade.net || !Number.isFinite(net)) {
        throw Error('Broker roll-forward contains an unsupported or ambiguous execution.');
      }
      appliedIds.add(identity);
      const previous=broker.get(listing.key);
      const amount=trade.side==='BUY'?Math.abs(quantity):-Math.abs(quantity);
      broker.set(listing.key,{...listing,qty:(previous?.qty??0)+amount});
      currencies.set(trade.currency,currencies.get(trade.currency)+net);
    }
  }
  const [header,...rows]=parseDelimited(holdingsCsv);
  const columns=['Portfolio','ExportCapturedSGT','Exchange','Symbol','Currency','Shares'];
  if (!columns.every(name=>header?.filter(key=>name===key).length===1)) {
    throw Error('The private six-portfolio holdings preview is required.');
  }
  const recorder=new Map(), retirement=[], labels=new Set(), captured=new Set(), scopedHoldings=new Set();
  for (const cells of rows) {
    if (cells.length!==header.length) throw Error('Incomplete StocksCafe holding row.');
    const row=Object.fromEntries(header.map((key,index)=>[key,cells[index]]));
    const label=row.Portfolio;
    const listing=snapshotListing(row.Symbol,row.Exchange,row.Currency);
    const qty=Number(row.Shares.replaceAll(',',''));
    if (!dashboardSourceLabels.includes(label) || !validDate(row.ExportCapturedSGT) ||
        !listing || !Number.isFinite(qty) || !qty) throw Error('Invalid scoped StocksCafe holding.');
    const identity=JSON.stringify([label,listing.key]);
    if (scopedHoldings.has(identity)) throw Error('Duplicate listing in a StocksCafe scope.');
    scopedHoldings.add(identity);
    labels.add(label);
    captured.add(row.ExportCapturedSGT);
    if (!investment.has(label)) {
      retirement.push({portfolio:label,market:listing.market,ticker:listing.ticker,currency:listing.currency,shares:qty});
      continue;
    }
    const group=recorder.get(listing.key)??new Map();
    group.set(label,qty);
    recorder.set(listing.key,group);
  }
  if (captured.size!==1 || labels.size!==dashboardSourceLabels.length || [...captured][0]<through) {
    throw Error('StocksCafe capture date or full six-label scope is unverified.');
  }
  const positionsPreview=[];
  for (const key of new Set([...broker.keys(),...recorder.keys()])) {
    const [market,ticker,currency]=key.split(':');
    const brokerShares=broker.get(key)?.qty??0;
    const labels=Object.fromEntries(recorder.get(key)??[]);
    const recordedShares=Object.values(labels).reduce((total,shares)=>total+shares,0);
    if (Math.abs(brokerShares)<1e-8 && !recordedShares) continue;
    positionsPreview.push({market,ticker,currency,brokerShares,recordedShares,recordedBy:labels,
      status:Math.abs(brokerShares-recordedShares)<1e-8 ? 'matched':'review'});
  }
  return {status:'preview-only',snapshotDate:source.asOf,brokerThrough:through,stocksCafeCapturedOn:[...captured][0],
    appliedExecutions:appliedIds.size,brokerNativeCash:Object.fromEntries([...currencies].map(([key,balance])=>[key,balance.toFixed(2)])),
    investment:positionsPreview,retirement,reviewRequired:positionsPreview.some(row=>row.status==='review')};
}
