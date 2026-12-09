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

  for (const [result, includeHoldings] of [[holdings,true],[summary,false]]) {
    inspect(result?.structuredContent,includeHoldings);
    if (!Array.isArray(result?.content)) continue;
    for (const block of result.content) {
      if (block?.type!=='text' || typeof block.text!=='string') continue;
      try {
        inspect(JSON.parse(block.text),includeHoldings);
      } catch {
        // An opaque text response is insufficient evidence of field coverage.
      }
    }
  }
  return coverage;
}

export function inspectFlexCsv(csv) {
  const coverage = {holdings:false,cash:false};
  let holdingsColumn=-1, symbolColumn=-1, cashColumn=-1, width=0;
  for (const cells of parseDelimited(csv)) {
    const columns = cells.map(normalize);
    const holdingsHeader = columns.indexOf('quantity');
    const cashHeader = columns.indexOf('endingcash');
    const listingHeader = columns.indexOf('symbol');
    if (cashHeader>=0 || (listingHeader>=0 && holdingsHeader>=0)) {
      // Position-only markers keep a trade's Symbol and Quantity from counting as holdings.
      const position = columns.some(key=>['openpositions','markprice','positionvalue','percentofnav'].includes(key))
        && !columns.some(key=>['tradeid','tradeprice','buysell'].includes(key));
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
