import {parseDelimited} from '../../../assets/performance-core.js';

const normalize = key => String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
const isAmount = value => typeof value === 'number' ? Number.isFinite(value)
  : typeof value === 'string' && /^[-+]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value.trim());
const cashKeys = new Set(['cashbalance', 'cashbalanceinbasecurrency', 'cashbalances', 'nativecashbalances', 'endingcash']);
function isCashAmount(value) {
  if (isAmount(value)) return true;
  if (Array.isArray(value)) return value.some(isCashAmount);
  return !!value && typeof value === 'object' && Object.entries(value).some(([key, amount]) =>
    (/^[A-Z]{3}$/.test(key) || ['amount', 'balance', 'value'].includes(key)) && isAmount(amount));
}

function inspectStocksCafePayloads(holdingPayloads, summaryPayloads) {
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

  for (const value of holdingPayloads) inspect(value,true);
  for (const value of summaryPayloads) inspect(value,false);
  return coverage;
}

export function inspectStocksCafeResults(holdings, summary) {
  return inspectStocksCafePayloads(dataPayloads(holdings),dataPayloads(summary));
}

export function dataPayloads(result) {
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

export function portfolioLabels(result) {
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

const diagnosticKeys=new Set([
  'data','result','results','items','type','count','total','summary','holdings','positions','rows','portfolio',
  'portfolios','portfoliolabel','portfoliolabels','portfolioname','portfolionames','label','labels','labelname',
  'labelnames','id','ids','labelid','labelids','portfolioid','portfolioids','portfoliolabelid','portfoliolabelids',
  'filter','filters','query','input','symbol','ticker','exchange','currency','cash','cashbalance','cashbalances',
  'shares','quantity','byportfolio','groupby','groupbyportfolio','includecash','includeclosed','limit',
  'offset','page','group','groupbylabel','allowedscope','allowedportfolios','allowedportfoliolabels',
  'portfoliofilter','portfoliolabelfilter','includedportfolios','includelabels','includetags','tags','tag',
  'market','labelnamefilter','portfoliolabelname','portfoliolabelnames','portfoliokey','portfoliokeys',
  'labelkey','labelkeys','accounts','account','portfolioholdings','portfoliosummary','bylabel'
]);

export function describeStocksCafeScope(tools,labelsResult,combined) {
  function describePayload(result) {
    const observed=new Set();
    function visit(value,depth=0) {
      if (!value || typeof value!=='object' || depth>10) return;
      for (const [key,child] of Object.entries(value)) {
        const normalized=normalize(key);
        if (diagnosticKeys.has(normalized)) observed.add(normalized);
        visit(child,depth+1);
      }
    }
    const payloads=dataPayloads(result);
    for (const value of payloads) visit(value);
    return {objects:payloads.length,keys:[...observed].sort()};
  }
  const labels=portfolioLabels(labelsResult);
  const schemas=['get_holdings','get_portfolio_summary'].map(name=>{
    const entries=Object.entries(tools.get(name)?.inputSchema?.properties||{});
    return {
      parameters:entries.length,
      named:entries.map(([key])=>normalize(key)).filter(key=>diagnosticKeys.has(key)).sort()
    };
  });
  return {
    labelsWithId:labels.filter(row=>row.id!=null).length,
    labels:describePayload(labelsResult),
    schemas, holdings:describePayload(combined[0]), summary:describePayload(combined[1])
  };
}

const idFilters=new Set(['portfolioid','portfoliolabelid','portfolioids','portfoliolabelids','labelid','labelids']);
const nameFilters=new Set(['portfoliolabel','portfoliolabels','portfolioname','portfolionames','label','labels']);

export function schemaAllows(schema,value,root,depth=0) {
  if (!schema || depth>8) return false;
  if (schema.$ref?.startsWith('#/$defs/')) {
    return schemaAllows(root.$defs?.[schema.$ref.slice(8)],value,root,depth+1);
  }
  const variants=schema.anyOf || schema.oneOf;
  if (Array.isArray(variants)) return variants.some(option=>schemaAllows(option,value,root,depth+1));
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false;
  if (Object.hasOwn(schema,'const')) return schema.const===value;
  if (Array.isArray(value)) {
    return (schema.type==='array' || schema.type?.includes?.('array')) &&
      value.every(item=>schemaAllows(schema.items,item,root,depth+1));
  }
  if (!schema.type) return Array.isArray(schema.enum);
  const type=typeof value;
  return schema.type===type || (Array.isArray(schema.type) && schema.type.includes(type))
    || (schema.type==='integer' && Number.isInteger(value));
}

export function scopeCandidates(tool, {label,id}) {
  const schema=tool?.inputSchema;
  for (const [key,property] of Object.entries(schema?.properties||{})) {
    const name=normalize(key);
    if ((schema.required||[]).some(required=>required!==key)) continue;
    const typedId=typeof id==='string' && /^\d+$/.test(id) && Number.isSafeInteger(Number(id))
      ? Number(id) : id;
    // StocksCafe exposes a generic 'portfolio' rather than naming the ID
    // or display label. Validate its type and require a scoped response.
    const confirmIdentity=name==='portfolio';
    const values=confirmIdentity ? [id,typedId,label,id==null ? undefined : String(id)]
      : idFilters.has(name) ? [id] : nameFilters.has(name) ? [label] : [];
    const args=[...new Set(values.filter(value=>value!=null))]
      .flatMap(value=>[value,[value]])
      .filter(argument=>schemaAllows(property,argument,schema))
      .map(argument=>({args:{[key]:argument},confirmIdentity}));
    if (args.length) return args;
  }
  return [];
}

function portfolioFromRow(row,portfolios) {
  const fields=new Map(Object.entries(row).map(([key,value])=>[normalize(key),value]));
  const ids=fields.get('labelids') ?? fields.get('portfoliolabelids') ?? fields.get('portfolioids');
  const id=fields.get('portfolioid') ?? fields.get('portfoliolabelid') ?? fields.get('labelid');
  const label=fields.get('portfoliolabel') ?? fields.get('portfolioname') ?? fields.get('portfolio');
  if (ids!==undefined) {
    if (!Array.isArray(ids) || ids.length!==1) return null;
    if (id!=null && String(id)!==String(ids[0])) return null;
    return portfolios.find(portfolio=>portfolio.id!=null && String(portfolio.id)===String(ids[0])
      && (typeof label!=='string'||portfolio.label===label)) ?? null;
  }
  if (id==null && typeof label!=='string') return undefined;
  const matching=portfolios.filter(portfolio=>(id==null || (portfolio.id!=null && String(portfolio.id)===String(id)))
    && (typeof label!=='string'||portfolio.label===label));
  return matching.length===1 ? matching[0] : null;
}

export function partitionByPortfolio(result,portfolios) {
  const groups=new Map(portfolios.map(portfolio=>[portfolio,[]]));
  function visit(node,inherited,depth=0) {
    if (!node || typeof node!=='object' || depth>15) return;
    const scope=Array.isArray(node) ? inherited : portfolioFromRow(node,portfolios);
    const owner=scope===undefined ? inherited : scope;
    if (owner && !Array.isArray(node)) {
      // Keep only this row's scalar fields and cash amount fields. A nested
      // portfolio must be checked under its own label, not the parent's.
      const row=Object.fromEntries(Object.entries(node).filter(([key,value])=>
        !value || typeof value!=='object' || cashKeys.has(normalize(key))));
      groups.get(owner).push(row);
    }
    for (const item of Object.values(node)) visit(item,owner,depth+1);
  }
  for (const payload of dataPayloads(result)) visit(payload);
  return groups;
}

export async function inspectStocksCafePortfolioCoverage(client,tools,labelsResult,combined=[]) {
  const portfolios=portfolioLabels(labelsResult);
  const totals={labelsRecognized:portfolios.length,scopeConfirmed:[5,6].includes(portfolios.length),holdings:0,cash:0,
    scopedCalls:0,successfulReads:0};
  if (!totals.scopeConfirmed) return totals;
  const [holdingsByPortfolio,summaryByPortfolio]=[0,1].map(index=>partitionByPortfolio(combined[index],portfolios));
  const toolNames=['get_holdings','get_portfolio_summary'];
  for (const portfolio of portfolios) {
    const direct=inspectStocksCafePayloads(holdingsByPortfolio.get(portfolio),summaryByPortfolio.get(portfolio));
    for (const name of toolNames) {
      if (direct.holdings && direct.cash) break;
      if (name==='get_portfolio_summary' && direct.cash) continue;
      for (const {args,confirmIdentity} of scopeCandidates(tools.get(name),portfolio)) {
        totals.scopedCalls++;
        const result=await client.read(name,args).catch(()=>null);
        if (!result) continue;
        totals.successfulReads++;
        const payloads=confirmIdentity ? partitionByPortfolio(result,portfolios).get(portfolio) : dataPayloads(result);
        if (!payloads.length) continue;
        const coverage=name==='get_holdings' ? inspectStocksCafePayloads(payloads,[]) : inspectStocksCafePayloads([],payloads);
        direct.holdings ||= coverage.holdings;
        direct.cash ||= coverage.cash;
        break;
      }
    }
    if (direct.holdings) totals.holdings++;
    if (direct.cash) totals.cash++;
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
