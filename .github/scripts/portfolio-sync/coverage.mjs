import {parseDelimited} from '../../../assets/performance-core.js';

const normalize = key => String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
const isAmount = value => typeof value === 'number' ? Number.isFinite(value)
  : typeof value === 'string' && /^[-+]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value.trim());
const cashKeys = new Set(['cashbalance', 'cashbalanceinbasecurrency', 'cashbalances', 'endingcash']);
function isCashAmount(value) {
  if (isAmount(value)) return true;
  if (Array.isArray(value)) return value.some(isCashAmount);
  return !!value && typeof value === 'object' && Object.entries(value).some(([key, amount]) =>
    (/^[A-Z]{3}$/.test(key) || ['amount', 'balance', 'value'].includes(key)) && isAmount(amount));
}

export function inspectStocksCafeResults(holdings, summary) {
  const coverage = {holdings:false,cash:false};
  function inspect(value, includeHoldings, depth=0) {
    if (!value || typeof value !== 'object' || depth>15) return;
    if (!Array.isArray(value)) {
      const row = new Map(Object.entries(value).map(([key, item]) => [normalize(key),item]));
      const symbol = row.get('symbol') ?? row.get('ticker') ?? row.get('stocksymbol');
      const quantity = row.get('shares') ?? row.get('quantity');
      if (includeHoldings && typeof symbol==='string' && symbol.trim() && isAmount(quantity)) {
        if (symbol.trim().toUpperCase()==='CASH') coverage.cash=true;
        else coverage.holdings=true;
      }
      for (const [key, amount] of row) {
        if (cashKeys.has(key) && isCashAmount(amount)) coverage.cash=true;
      }
    }
    for (const item of Object.values(value)) inspect(item,includeHoldings,depth+1);
  }

  for (const value of dataPayloads(holdings)) inspect(value,true);
  for (const value of dataPayloads(summary)) inspect(value,false);
  return coverage;
}

function dataPayloads(result) {
  const payloads=[result?.structuredContent];
  for (const block of Array.isArray(result?.content) ? result.content : []) {
    if (block?.type!=='text' || typeof block.text!=='string') continue;
    try {
      const raw=block.text.trim();
      const fenced=/^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw);
      payloads.push(JSON.parse(fenced?.[1]??raw));
    } catch {
      // An opaque text response is insufficient evidence of field coverage.
    }
  }
  return payloads.filter(value=>value && typeof value==='object');
}

function portfolioLabels(result) {
  const unique=new Map();
  function labelLists(payload,depth=0) {
    if (!payload || typeof payload!=='object' || depth>6) return [];
    if (Array.isArray(payload)) return [payload];
    return Object.entries(payload).flatMap(([key,value])=>
      ['labels','portfolios','portfoliolabels','allowedportfolios','allowedportfoliolabels','data','result','items']
        .includes(normalize(key)) ? labelLists(value,depth+1) : []);
  }
  for (const payload of dataPayloads(result)) {
    for (const list of labelLists(payload)) {
      for (const entry of list) {
        const fields=new Map(Object.entries(typeof entry==='string' ? {label:entry} : entry||{})
          .map(([key,value])=>[normalize(key),value]));
        const label=fields.get('label') ?? fields.get('name') ?? fields.get('portfoliolabel') ?? fields.get('portfolioname') ?? fields.get('labelname') ?? fields.get('displayname');
        const id=fields.get('id') ?? fields.get('portfolioid') ?? fields.get('labelid') ?? fields.get('portfoliolabelid');
        if (typeof label==='string' && label.trim()) {
          const existing=unique.get(label);
          if (existing?.id!=null && id!=null && existing.id!==id) return [];
          unique.set(label,{label,id:id??existing?.id});
        }
      }
    }
  }
  const labels=[...unique.values()];
  const ids=labels.map(({id})=>id).filter(id=>id!=null);
  return new Set(ids).size===ids.length ? labels : [];
}

function scopeArguments(tool, {label,id}) {
  const schema=tool?.inputSchema;
  for (const [key,property] of Object.entries(schema?.properties||{})) {
    const name=normalize(key);
    const value=['portfolioid','portfoliolabelid','portfolioids','portfoliolabelids','labelid','labelids'].includes(name) ? id
      : ['portfoliolabel','portfoliolabels','portfolioname','portfolionames','label','labels'].includes(name) ? label : undefined;
    if (value==null || (schema.required||[]).some(required=>required!==key)) continue;
    if (property.type==='array' && property.items?.type===typeof value) return {[key]:[value]};
    if (property.type===typeof value && !['portfolioids','portfoliolabelids','labelids','portfoliolabels','portfolionames','labels'].includes(name)) return {[key]:value};
  }
  return null;
}

export async function inspectStocksCafePortfolioCoverage(client,tools,labelsResult) {
  const portfolios=portfolioLabels(labelsResult);
  const totals={labelsRecognized:portfolios.length,scopeConfirmed:portfolios.length===5,holdings:0,cash:0};
  if (!totals.scopeConfirmed) return totals;
  for (const portfolio of portfolios) {
    const results=[];
    for (const name of ['get_holdings','get_portfolio_summary']) {
      const args=scopeArguments(tools.get(name),portfolio);
      const data=args ? await client.read(name,args).catch(()=>null) : null;
      results.push(data);
    }
    const {holdings,cash}=inspectStocksCafeResults(...results);
    if (holdings) totals.holdings++;
    if (cash) totals.cash++;
  }
  return totals;
}

export function inspectFlexCsv(csv) {
  const coverage = {holdings:false,cash:false,openPositionsSection:false,cashReportSection:false};
  let holdingsColumn=-1, symbolColumn=-1, cashColumn=-1, width=0;
  for (const cells of parseDelimited(csv)) {
    const columns = cells.map(normalize);
    const section = columns[0]==='header' || columns[0]==='data' ? columns[1] : columns[0];
    if (section==='openpositions') coverage.openPositionsSection=true;
    if (section==='cashreport') coverage.cashReportSection=true;
    const holdingsHeader = columns.indexOf('quantity');
    const cashHeader = columns.indexOf('endingcash');
    const listingHeader = columns.indexOf('symbol');
    if (cashHeader>=0 || (listingHeader>=0 && holdingsHeader>=0)) {
      // Position-only markers keep a trade's Symbol and Quantity from counting as holdings.
      const position = columns.some(key=>['openpositions','markprice','positionvalue','percentofnav'].includes(key))
        && !columns.some(key=>['tradeid','tradeprice','buysell'].includes(key));
      if (position && listingHeader>=0 && holdingsHeader>=0) coverage.openPositionsSection=true;
      if (cashHeader>=0) coverage.cashReportSection=true;
      holdingsColumn=position ? holdingsHeader : -1;
      cashColumn=cashHeader;
      symbolColumn=listingHeader;
      width=cells.length;
      continue;
    }
    if (columns.some(cell=>cell==='header' || cell==='eof') || columns.every(cell=>!cell)) {
      holdingsColumn=-1;
      cashColumn=-1;
      continue;
    }
    if (cells.length!==width) continue;
    if (holdingsColumn>=0 && cells[symbolColumn]?.trim() && isAmount(cells[holdingsColumn])) coverage.holdings=true;
    if (cashColumn>=0 && isAmount(cells[cashColumn])) coverage.cash=true;
  }
  return coverage;
}
