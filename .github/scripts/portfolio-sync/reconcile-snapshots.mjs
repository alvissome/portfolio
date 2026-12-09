import {parseDelimited} from '../../../assets/performance-core.js';

const exchanges=new Map(Object.entries({
  USX:'US',XUSX:'US',NASDAQ:'US',NASDAQOM:'US',NASDAQGM:'US',NASDAQCM:'US',ISLAND:'US',NYSE:'US',ARCA:'US',
  NYSEARCA:'US',AMEX:'US',NYSEAMERICAN:'US',BATS:'US',CBOE:'US',IEX:'US',EDGEA:'US',PINK:'US',
  HKEX:'HK',SEHK:'HK',HKSE:'HK',SGX:'SG',SGXST:'SG',LSE:'UK',LSEETF:'UK'
}));
const key=value=>String(value??'').trim().toUpperCase().replace(/[^A-Z0-9]/g,'');
const normalized=value=>String(value??'').trim().toUpperCase();
function amount(value) {
  const input=String(value??'').trim();
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(input)) return null;
  const parsed=Number(input.replaceAll(',',''));
  return Number.isFinite(parsed) ? parsed : null;
}
export function snapshotListing(symbol,exchange,currency) {
  const market=exchanges.get(key(exchange));
  const CCY=normalized(currency);
  let ticker=normalized(symbol);
  if (!market || !/^[A-Z]{3}$/.test(CCY) || !ticker) return null;
  if (market==='HK' && /^\d+$/.test(ticker)) ticker=String(Number(ticker));
  return {key:[market,ticker,CCY].join(':'),market,ticker,currency:CCY};
}
function date(value) {
  const iso=/^\d{8}$/.test(value??'') ? value.replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3') : value;
  return /^\d{4}-\d{2}-\d{2}$/.test(iso??'') && new Date(iso).toJSON()?.slice(0,10)===iso ? iso : null;
}
export function parseFlexSnapshot(csv) {
  let fields=[],kind;
  const holdings=[],cash=[],dates=new Set(),issues=[];
  let positionsHeader=false,cashHeader=false;
  for (const cells of parseDelimited(csv)) {
    const columns=cells.map(value=>{
      const normalizedKey=key(value);
      return normalizedKey==='CURRENCYPRIMARY' ? 'CURRENCY' : normalizedKey;
    });
    if (columns.includes('ENDINGCASH') && columns.includes('CURRENCY')) {
      kind='cash'; fields=columns; cashHeader=true; continue;
    }
    if (['SYMBOL','QUANTITY','LISTINGEXCHANGE','CURRENCY'].every(column=>columns.includes(column))
      && (columns.includes('POSITIONVALUE') || columns.includes('MARKPRICE') || columns.includes('OPENPOSITIONS'))
      && !['TRADEID','TRADEPRICE','BUYSELL'].some(column=>columns.includes(column))) {
      kind='holdings'; fields=columns; positionsHeader=true; continue;
    }
    if (columns.includes('HEADER') || columns.includes('EOF') || columns.includes('BOF')
      || columns.includes('TRAILER')) {kind=undefined; continue;}
    if (!kind) continue;
    if (cells.length!==fields.length) {
      issues.push({reason:'malformed-broker-snapshot-row',section:kind});
      continue;
    }
    const field=name=>cells[fields.indexOf(name)]?.trim();
    const account=field('ACCOUNTID')||field('CLIENTACCOUNTID')||'';
    const asOf=date(field(kind==='holdings'?'REPORTDATE':'TODATE'));
    if (asOf) dates.add(asOf);
    else issues.push({reason:'missing-broker-report-date',section:kind});
    if (!account) issues.push({reason:'missing-broker-account',section:kind});
    if (kind==='cash') {
      const currency=normalized(field('CURRENCY')), detail=key(field('LEVELOFDETAIL'));
      if (currency==='BASE SUMMARY' || currency==='BASE CURRENCY SUMMARY' || detail.includes('BASECURRENCYSUMMARY')) continue;
      const balance=amount(field('ENDINGCASH')), settled=amount(field('ENDINGSETTLEDCASH'));
      if (!/^[A-Z]{3}$/.test(currency) || balance===null) {
        issues.push({reason:'unusable-broker-cash-row',currency}); continue;
      }
      cash.push({account,currency,balance,settled});
      continue;
    }
    const symbol=field('SYMBOL'), asset=normalized(field('ASSETCLASS')), qty=amount(field('QUANTITY'));
    const instrument=snapshotListing(symbol,field('LISTINGEXCHANGE'),field('CURRENCY'));
    if (!instrument || qty===null || (asset && !['STK','ETF','FUND','STOCK','STOCKS'].includes(asset))) {
      issues.push({reason:'unmatched-broker-instrument',symbol,asset});continue;
    }
    if (qty!==0) holdings.push({...instrument,account,qty,conid:field('CONID')||null});
  }
  if (!positionsHeader || !cashHeader) throw Error('The Flex CSV must contain Open Positions and Cash Report with column headers.');
  if (dates.size>1) issues.push({reason:'multiple-broker-report-dates',dates:[...dates]});
  return {holdings,cash,asOf:dates.size===1?[...dates][0]:null,issues};
}

