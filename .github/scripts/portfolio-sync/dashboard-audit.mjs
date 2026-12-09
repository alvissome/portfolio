import {parseDelimited} from '../../../assets/performance-core.js';
import {dashboardSourceLabels} from './dashboard-readiness.mjs';
import {decimal} from './reconcile.mjs';
import {portfolioLabels,scopeCandidates,partitionByPortfolio} from './coverage.mjs';

const positionFields={
  listing:['exchange','listingexchange','market'],
  nativeCurrency:['currency','nativecurrency','tradecurrency'],
  quantity:['shares','quantity','units'],
  nativeCost:['averageprice','averagecost','averagebuyprice'],
  nativeClose:['close','closeprice','lastprice','currentprice'],
  baseCost:['costinbasecurrency','totalcostinbasecurrency'],
  baseValue:['valueinbasecurrency','marketvalueinbasecurrency'],
  baseProfitWithDividends:['profitandlossplusdividendinbasecurrency','profitlossplusdividendinbasecurrency'],
  dividendPercent:['dividendpercent'],
  valuationDate:['valuationdate','pricedate','lastpricedate','asofdate']
};

const normalize=key=>key.toLowerCase().replace(/[^a-z0-9]/g,'');
const observed=value=>(typeof value==='string' && value.trim()!=='') ||
  (typeof value==='number' && Number.isFinite(value));

function rowsWithPositions(group) {
  return (group??[]).map(row=>new Map(Object.entries(row).map(([key,value])=>[normalize(key),value])))
    .filter(row=>{
      const symbol=row.get('symbol')??row.get('ticker')??row.get('stocksymbol');
      return typeof symbol==='string' && symbol.trim() && symbol.toUpperCase()!=='CASH'
        && positionFields.quantity.some(key=>observed(row.get(key)));
    });
}

async function scopedDashboardHoldings(client,tools,portfolios) {
  const groups=new Map();
  for (const portfolio of portfolios) {
    for (const {args} of scopeCandidates(tools.get('get_holdings'),portfolio)) {
      const payload=await client.read('get_holdings',args).catch(()=>null);
      // MCP can return the same holdings as structured data and JSON text.
      const structured=payload?.structuredContent;
      const response=structured && typeof structured==='object' ? {structuredContent:structured} : payload;
      const rows=rowsWithPositions(partitionByPortfolio(response,[portfolio]).get(portfolio));
      if (!rows.length) continue;
      groups.set(portfolio.label,rows);
      break;
    }
  }
  return groups;
}

export async function auditDashboardHoldings(client,tools,labelsResult) {
  const portfolios=portfolioLabels(labelsResult);
  const groups=await scopedDashboardHoldings(client,tools,portfolios);
  const fields=Object.fromEntries(Object.keys(positionFields).map(key=>[key,0]));
  for (const rows of groups.values()) {
    for (const [field,keys] of Object.entries(positionFields)) {
      if (rows.every(row=>keys.some(key=>observed(row.get(key))))) fields[field]++;
    }
  }
  return {recognizedLabels:portfolios.length,scopedHoldings:groups.size,fields};
}

const exportFields={
  nativeCurrency:'Currency',quantity:'Shares',nativeCost:'AveragePrice',nativeClose:'Close',
  baseCost:'CostInBaseCurrency',baseValue:'ValueInBaseCurrency',
  baseProfitWithDividends:'ProfitAndLossPlusDividendInBaseCurrency',dividendPercent:'DividendPercent',
  valuationDate:'ValuationTimestamp'
};

function value(key,raw) {
  const text=String(raw??'').trim();
  if (!text || ['NA','N/A','-'].includes(text.toUpperCase())) return null;
  if (key==='nativeCurrency') return /^[A-Z]{3}$/i.test(text) ? text.toUpperCase() : null;
  if (key==='valuationDate') return text;
  try {
    return decimal(text.replaceAll(',','').replace(/%$/,''));
  } catch {
    return null;
  }
}

function mcpValue(row,key) {
  const values=new Set(positionFields[key].map(alias=>value(key,row.get(alias))).filter(x=>x!==null));
  return values.size===1 ? values.values().next().value : null;
}

const labelKey=label=>label.trim().replace(/^\|\s*/,'');
function listing(exchange,symbol) {
  const market=String(exchange??'').trim().toUpperCase();
  const ticker=String(symbol??'').trim().toUpperCase();
  if (!market || !ticker) throw Error('Holding listing identity is incomplete.');
  return JSON.stringify([market==='XUSX'?'USX':market,ticker]);
}

export async function reconcileDashboardHoldings(client,tools,labelsResult,csv,{capturedOn}) {
  const [header,...rows]=parseDelimited(csv);
  if (!['Portfolio','ExportCapturedSGT','Exchange','Symbol',...Object.values(exportFields)].every(key=>
    header?.filter(column=>column===key).length===1) || !rows.length) throw Error('The dashboard holdings export preview is required.');
  const expected=new Map();
  for (const cells of rows) {
    if (cells.length!==header.length) throw Error('Incomplete export row.');
    const row=Object.fromEntries(header.map((name,i)=>[name,cells[i]]));
    if (row.ExportCapturedSGT!==capturedOn) throw Error('Holdings export was captured on a different date.');
    const label=labelKey(row.Portfolio);
    if (!expected.has(label)) expected.set(label,new Map());
    const positions=expected.get(label), id=listing(row.Exchange,row.Symbol);
    if (positions.has(id)) throw Error('Duplicate listing in holdings export.');
    positions.set(id,row);
  }
  const portfolios=portfolioLabels(labelsResult).filter(({label})=>expected.has(labelKey(label)));
  const required=dashboardSourceLabels.filter(label=>label!=='Investment (TOS)');
  if (!required.every(label=>expected.has(label)) ||
      [...expected.keys()].some(label=>!dashboardSourceLabels.includes(label)) ||
      new Set(portfolios.map(({label})=>labelKey(label))).size!==portfolios.length) {
    throw Error('The dashboard holdings export labels could not be matched safely.');
  }
  const groups=await scopedDashboardHoldings(client,tools,portfolios);
  const report={capturedOn,portfolios:[]};
  for (const [label,positions] of expected) {
    const portfolio=portfolios.find(item=>labelKey(item.label)===label);
    const group=portfolio && groups.get(portfolio.label);
    if (!group) {
      report.portfolios.push({label,status:'scope-unverified'});
      continue;
    }
    const found=new Map();
    for (const row of group) {
      const id=listing(positionFields.listing.map(key=>row.get(key)).find(observed),
        row.get('symbol')??row.get('ticker')??row.get('stocksymbol'));
      if (found.has(id)) throw Error('Duplicate scoped listing in StocksCafe MCP.');
      found.set(id,row);
    }
    const holdings=[];
    for (const [id,expectedRow] of positions) {
      const actual=found.get(id);
      const fields={};
      if (actual) {
        for (const [key,column] of Object.entries(exportFields)) {
          const before=value(key,expectedRow[column]), after=mcpValue(actual,key);
          const status=before===null ? 'export-unverified' : after===null ? 'mcp-unverified' : before===after ? 'matched' : 'different';
          fields[key]={export:before,mcp:after,status};
        }
      }
      holdings.push({listing:JSON.parse(id),status:actual?'observed':'missing-from-mcp',fields});
    }
    const extra=[...found.keys()].filter(id=>!positions.has(id)).map(id=>JSON.parse(id));
    report.portfolios.push({label,status:'observed',holdings,extra});
  }
  return report;
}

export function previewDashboardRefresh(report) {
  const rows=[], scopeIssues=[];
  for (const portfolio of report.portfolios) {
    if (portfolio.status!=='observed') {
      scopeIssues.push({portfolio:portfolio.label,status:portfolio.status});
      continue;
    }
    for (const listing of portfolio.extra??[]) {
      scopeIssues.push({portfolio:portfolio.label,listing,status:'missing-from-export'});
    }
    for (const holding of portfolio.holdings) {
      if (holding.status!=='observed') {
        scopeIssues.push({portfolio:portfolio.label,listing:holding.listing,status:holding.status});
        continue;
      }
      const inventory={};
      for (const field of ['nativeCurrency','quantity','nativeCost','nativeClose']) {
        const item=holding.fields[field];
        if (item?.status==='matched') inventory[field]=item.mcp;
      }
      const exportEvidence={};
      for (const field of ['baseCost','baseValue','baseProfitWithDividends','dividendPercent']) {
        const item=holding.fields[field];
        if (item?.export!==null && item?.export!==undefined) exportEvidence[field]=item.export;
      }
      rows.push({portfolio:portfolio.label,listing:holding.listing,inventory,exportEvidence,
        review:Object.entries(holding.fields).filter(([,item])=>item.status!=='matched').map(([field])=>field)});
    }
  }
  return {capturedOn:report.capturedOn,status:'preview-only',rows,scopeIssues,
    requiresReview:scopeIssues.length>0||rows.some(row=>row.review.length>0)};
}

export async function readDashboardHoldingsBaseline(client,tools,labelsResult,capturedOn) {
  const portfolios=portfolioLabels(labelsResult)
    .filter(({label})=>dashboardSourceLabels.includes(labelKey(label)));
  const groups=await scopedDashboardHoldings(client,tools,portfolios);
  if (groups.size!==dashboardSourceLabels.length) throw Error('Dashboard holdings scope is incomplete.');
  const rows=[['Portfolio','ExportCapturedSGT','Exchange','Symbol','Currency','Shares']];
  for (const [label,holdings] of groups) {
    for (const row of holdings) {
      const exchange=positionFields.listing.map(key=>row.get(key)).find(observed);
      const symbol=row.get('symbol')??row.get('ticker')??row.get('stocksymbol');
      const currency=mcpValue(row,'nativeCurrency'),shares=mcpValue(row,'quantity');
      if (!exchange || !symbol || !currency || shares===null) throw Error('Incomplete dashboard holding.');
      rows.push([labelKey(label),capturedOn,exchange,symbol,currency,shares]);
    }
  }
  return rows.map(row=>row.map(value=>'"'+String(value).replaceAll('"','""')+'"').join(',')).join('\n');
}
