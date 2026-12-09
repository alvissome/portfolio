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

export async function auditDashboardHoldings(client,tools,labelsResult) {
  const portfolios=portfolioLabels(labelsResult);
  const fields=Object.fromEntries(Object.keys(positionFields).map(key=>[key,0]));
  const result={recognizedLabels:portfolios.length,scopedHoldings:0,fields};
  for (const portfolio of portfolios) {
    const tool=tools.get('get_holdings');
    for (const {args} of scopeCandidates(tool,portfolio)) {
      const payload=await client.read('get_holdings',args).catch(()=>null);
      const rows=rowsWithPositions(partitionByPortfolio(payload,[portfolio]).get(portfolio));
      if (!rows.length) continue;
      result.scopedHoldings++;
      for (const [field,keys] of Object.entries(positionFields)) {
        if (rows.every(row=>keys.some(key=>observed(row.get(key))))) fields[field]++;
      }
      break;
    }
  }
  return result;
}
