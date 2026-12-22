import {parseAccountFile} from '../../../assets/account-portfolio.js';
import {dataPayloads,portfolioLabels,partitionByPortfolio,scopeCandidates} from './coverage.mjs';
import {moneyCents,formatCents} from './dashboard-readiness.mjs';

const accounts={'CPF-SRS':'srs','CPF-IS':'cpf'};
const columns={
  Symbol:['symbol','ticker','stocksymbol'],
  Exchange:['exchange','listingexchange','market'],
  Name:['name','stockname'],
  Currency:['currency','nativecurrency','tradecurrency'],
  Shares:['shares','quantity','units'],
  AveragePrice:['averageprice','averagecost','averagebuyprice'],
  Close:['close','closeprice','lastprice','currentprice'],
  CostInBaseCurrency:['costinbasecurrency','totalcostinbasecurrency'],
  ValueInBaseCurrency:['valueinbasecurrency','marketvalueinbasecurrency'],
  ProfitAndLossPlusDividendInBaseCurrency:['profitandlossplusdividendinbasecurrency','profitlossplusdividendinbasecurrency'],
  DividendPercent:['dividendpercent']
};
const normalize=row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key.toLowerCase().replace(/[^a-z0-9]/g,''),value]));
const labelName=label=>label.trim().replace(/^\|\s*/,'');
const quote=value=>'"'+String(value??'').replaceAll('"','""')+'"';
const tickerOf=row=>columns.Symbol.map(key=>row[key]).find(value=>typeof value==='string'&&value.trim());

function isPartial(value) {
  if (!value || typeof value!=='object') return false;
  const fields=normalize(value);
  return fields.hasmore===true || Boolean(fields.nextcursor)
    || Object.values(value).some(isPartial);
}

async function scopedRows(client,tools,name,portfolio) {
  for (const {args} of scopeCandidates(tools.get(name),portfolio)) {
    const response=await client.read(name,args).catch(()=>null);
    const payload=response?.structuredContent ? {structuredContent:response.structuredContent} : response;
    if (name==='get_holdings' && dataPayloads(payload).some(isPartial)) continue;
    const rows=partitionByPortfolio(payload,[portfolio]).get(portfolio).map(normalize);
    if (name==='get_holdings' && !rows.some(tickerOf)) continue;
    if (rows.length) return rows;
  }
  return [];
}

function cashAmount(holdings,summary) {
  const values=[];
  for (const row of holdings) {
    if (columns.Symbol.some(key=>String(row[key]??'').toUpperCase()==='CASH') && row.currency==='SGD') {
      values.push(row.shares??row.quantity??row.units);
    }
  }
  for (const row of summary) {
    if (String(row.basecurrency??row.reportingcurrency??row.currency??'').trim().toUpperCase()==='SGD') {
      const balance=row.cashbalanceinbasecurrency??row.cashbalance??row.endingcash;
      if (typeof balance==='number'||typeof balance==='string') values.push(balance);
    }
    for (const source of [row.nativecashbalances,row.cashbalances,row.cashbalance]) {
      if (source && !Array.isArray(source) && typeof source==='object' && Object.hasOwn(source,'SGD')) values.push(source.SGD);
      if (Array.isArray(source)) for (const entry of source.filter(item=>item?.currency==='SGD')) values.push(entry.balance??entry.amount);
    }
  }
  const cents=values.map(value=>moneyCents(typeof value==='number'?String(value):value));
  if (!cents.length || cents.includes(null)) throw Error('StocksCafe did not provide a verified SGD cash balance.');
  if (new Set(cents).size!==1) throw Error('StocksCafe returned conflicting SGD cash balances.');
  return formatCents(cents[0]);
}

export async function readRetirementDraft(client,now=new Date().toISOString()) {
  const tools=new Map((await client.listTools()).map(tool=>[tool.name,tool]));
  const labels=portfolioLabels(await client.read('list_portfolio_labels'));
  const entries=[];
  for (const [label,account] of Object.entries(accounts)) {
    const matches=labels.filter(item=>labelName(item.label)===label);
    if (matches.length!==1) {
      entries.push({label,account,issue:'The StocksCafe account could not be identified.'});
      continue;
    }
    const [portfolio]=matches;
    let issue='StocksCafe holdings could not be verified.';
    try {
      const holdings=await scopedRows(client,tools,'get_holdings',portfolio);
      const summary=await scopedRows(client,tools,'get_portfolio_summary',portfolio);
      const positions=holdings.map(row=>Object.fromEntries(Object.entries(columns).map(([column,aliases])=>
        [column,aliases.map(alias=>row[alias]).find(value=>value!==undefined&&value!==null&&value!=='')])))
        .filter(row=>row.Symbol&&row.Symbol.toUpperCase()!=='CASH');
      const counts=summary.map(row=>row.holdingscount??row.positioncount??row.numberofholdings).filter(value=>value!=null);
      if (!positions.length && (!counts.length || counts.some(count=>Number(count)!==0))) throw Error(issue);
      const baseCurrencies=new Set([...holdings,...summary].map(row=>row.basecurrency??row.reportingcurrency)
        .filter(value=>typeof value==='string'&&/^[A-Z]{3}$/i.test(value.trim())).map(value=>value.trim().toUpperCase()));
      if (baseCurrencies.size && (baseCurrencies.size!==1 || !baseCurrencies.has('SGD'))) {
        issue='StocksCafe reported a conflicting base currency.';
        throw Error(issue);
      }
      issue='StocksCafe is missing required holding details or returned conflicting positions.';
      const keys=Object.keys(columns);
      const rows=positions.map(row=>keys.map(key=>key==='Exchange' && row[key]==='XUSX'?'USX':row[key]));
      // Validate holding data before considering the cash balance.
      const holdingsText=[keys,...rows].map(row=>row.map(quote).join('\t')).join('\n');
      parseAccountFile(holdingsText,account,{allowMissingDividends:true});
      let cash;
      try {cash=cashAmount(holdings,summary);} catch(error) {issue=error.message;throw error;}
      if (!baseCurrencies.size && positions.some(row=>row.Currency!=='SGD')) {
        issue='StocksCafe did not verify the SGD reporting currency for non-SGD holdings.';
        throw Error(issue);
      }
      const cashRow=keys.map(key=>({Symbol:'CASH',Currency:'SGD',Shares:cash})[key]);
      const text=holdingsText+'\n'+cashRow.map(quote).join('\t');
      entries.push({label,account,text});
    } catch {
      entries.push({label,account,issue});
    }
  }
  return {capturedAt:now,entries};
}
