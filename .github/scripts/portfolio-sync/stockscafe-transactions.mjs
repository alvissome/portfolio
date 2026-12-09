import {validDate} from './trade-dry-run.mjs';
import {dataPayloads,portfolioLabels,schemaAllows,scopeCandidates} from './coverage.mjs';

const normalize = key => key.toLowerCase().replace(/[^a-z0-9]/g,'');
const recognizedFields = new Set([
  'id','transactionid','tradeid','reference','externalid','externalreference','brokerreference','brokertradeid',
  'executionid','memo','note','notes','details','transactiondetails','remarks','comment','description',
  'symbol','ticker','stocksymbol','exchange','market','date','tradedate','transactiondate','datetime',
  'quantity','shares','units','price','tradeprice','transactionprice','buyorsell','side','action',
  'type','transactiontype','tradetype','currency','fees','fee','commission','labelid','labelids','portfolioid'
]);
const explicitIds = ['transactionid','tradeid'];
const referenceFields = ['reference','externalid','externalreference','brokerreference','brokertradeid','executionid'];
const noteFields = ['memo','note','notes','details','transactiondetails','remarks','comment'];
const inputFields = new Set([
  'portfolio','portfolioid','portfoliolabel','portfoliolabelid','portfoliolabels','portfolioname',
  'portfolioids','portfoliolabelids','label','labels','labelid','labelids','limit','offset','page','pagesize',
  'symbol','ticker','exchange','from','to','startdate','enddate','fromdate','todate'
]);

function transactionRows(result) {
  const structured = result?.structuredContent;
  // MCP servers can return the same payload as both text and structured content.
  const payloads = structured && typeof structured === 'object' ? [structured] : dataPayloads(result);
  const rows=[];
  function visit(value,depth=0) {
    if (!value || typeof value!=='object' || depth>12) return;
    const fields=new Map(Object.entries(value).map(([key,item])=>[normalize(key),item]));
    const symbol=fields.get('symbol') ?? fields.get('ticker') ?? fields.get('stocksymbol');
    const date=fields.get('transactiondate') ?? fields.get('tradedate') ?? fields.get('date') ?? fields.get('datetime');
    const quantity=fields.get('quantity') ?? fields.get('shares') ?? fields.get('units');
    if (typeof symbol==='string' && symbol.trim() && typeof date==='string' && date.trim() &&
      ((typeof quantity==='number' && Number.isFinite(quantity)) ||
       (typeof quantity==='string' && /^[-+]?\d+(?:\.\d+)?$/.test(quantity.trim())))) {
      rows.push(fields);
      return;
    }
    for (const child of Object.values(value)) visit(child,depth+1);
  }
  for (const payload of payloads) visit(payload);
  return rows;
}

function identifier(value) {
  if (Number.isSafeInteger(value) && value>0) return String(value);
  if (typeof value==='string' && value.trim() && value.trim()!=='0') return value.trim();
  return undefined;
}

function repeatableColumn(first,second,keys) {
  function index(rows,key) {
    const identified=new Map();
    for (const row of rows) {
      const id=identifier(row.get(key));
      if (!id || identified.has(id)) return null;
      // Compare trade fields as well as IDs. Reused row numbers can otherwise
      // look like stable trade IDs when successive responses differ.
      identified.set(id,JSON.stringify([...row].filter(([field,value])=>
        recognizedFields.has(field) && !['id',...explicitIds,...referenceFields,...noteFields].includes(field)
        && (typeof value==='string' || typeof value==='number')).sort(([a],[b])=>a.localeCompare(b))));
    }
    return identified;
  }
  if (!first.length || first.length!==second.length) return undefined;
  return keys.find(key=>{
    const baseline=index(first,key), repeat=index(second,key);
    return baseline && repeat && [...baseline].every(([id,evidence])=>repeat.get(id)===evidence);
  });
}

export async function inspectStocksCafeTransactions(client,tools,labelsResult) {
  const tool=tools.get('get_transactions');
  const schema=tool?.inputSchema;
  const properties=Object.entries(schema?.properties||{});
  const required=schema?.required||[];
  const schemaFields=properties.map(([key])=>normalize(key)).filter(key=>inputFields.has(key)).sort();
  const evidence={schemaFields,unrecognizedInputs:properties.length-schemaFields.length,
    unrecognizedRequired:required.filter(key=>!inputFields.has(normalize(key))).length,
    scope:'unverified',status:'no-usable-inputs'};
  if (!schema) return {...evidence,status:'tool-unavailable'};
  const limit=properties.find(([key,property])=>['limit','pagesize'].includes(normalize(key)) &&
    (property.minimum??1)<=20 && (property.maximum??20)>=20 && schemaAllows(property,20,schema));
  const bounds=limit ? {[limit[0]]:20} : {};
  const pilot=portfolioLabels(labelsResult).find(({label})=>label==='Investment Main');
  const scopeOptions=pilot ? scopeCandidates({...tool,inputSchema:{...schema,
    required:required.filter(key=>!Object.hasOwn(bounds,key))}},pilot) : [];
  const requests=scopeOptions.map(({args})=>({...bounds,...args}));
  if (required.every(key=>Object.hasOwn(bounds,key))) requests.push(bounds);
  for (const args of requests) {
    const first=await client.read('get_transactions',args).catch(()=>null);
    if (!first) continue;
    const rows=transactionRows(first);
    const scoped=Object.keys(args).some(key=>!Object.hasOwn(bounds,key));
    const scope=scoped ? 'portfolio-filter-requested' : 'token-scope';
    if (!rows.length) {
      evidence.status='no-recognized-rows';
      evidence.scope=scope;
      continue;
    }
    const readAgain=await client.read('get_transactions',args).catch(()=>null);
    const repeat=transactionRows(readAgain);
    const fields=[...new Set(rows.flatMap(row=>[...row.keys()].filter(key=>recognizedFields.has(key))))].sort();
    return {...evidence,scope,status:'transaction-rows-observed',fields,
      repeatableTransactionId:repeatableColumn(rows,repeat,explicitIds)??null,
      repeatableGenericId:repeatableColumn(rows,repeat,['id'])??null,
      repeatableReference:repeatableColumn(rows,repeat,referenceFields)??null,
      noteFieldReturned:noteFields.some(key=>rows.some(row=>row.has(key)))};
  }
  return requests.length && evidence.status==='no-usable-inputs' ? {...evidence,status:'transaction-read-failed'} : evidence;
}

function transactionList(result) {
  const payload=dataPayloads(result)[0];
  function select(value,depth=0) {
    if (Array.isArray(value)) return value;
    if (!value || typeof value!=='object' || depth>=4) return undefined;
    for (const key of ['transactions','items','rows','data','result']) {
      const list=select(value[key],depth+1);
      if (list) return list;
    }
    return undefined;
  }
  return select(payload);
}

export async function readStocksCafePilotTrades(client,tools,labelsResult,{from,to}) {
  const pilot=portfolioLabels(labelsResult).find(({label})=>label==='Investment Main');
  if (!pilot || !identifier(pilot.id)) throw Error('StocksCafe pilot portfolio ID unavailable.');
  const tool=tools.get('get_transactions');
  const schema=tool?.inputSchema;
  const fields=new Map(Object.keys(schema?.properties??{}).map(key=>[normalize(key),key]));
  const start=fields.get('startdate'),end=fields.get('enddate');
  const limit=fields.get('limit'),offset=fields.get('offset');
  if (![start,end,limit,offset].every(Boolean)) throw Error('StocksCafe trade pagination schema unavailable.');
  const argsForPage=(offsetValue)=>({[start]:from,[end]:to,[limit]:20,[offset]:offsetValue});
  const args=argsForPage(0);
  if (!Object.entries(args).every(([key,value])=>schemaAllows(schema.properties[key],value,schema))) {
    throw Error('StocksCafe transaction filters unavailable.');
  }
  const scopedTool={...tool,inputSchema:{...schema,required:(schema.required??[])
    .filter(key=>!Object.hasOwn(args,key))}};
  const scopes=scopeCandidates(scopedTool,pilot);
  for (const {args:scope} of scopes) {
    const result=await client.read('get_transactions',{...args,...scope}).catch(()=>null);
    if (!result) continue;
    const rows=[];
    const ids=new Set();
    let page=result;
    for (let pageNumber=0;pageNumber<20;pageNumber++) {
      const parsed=transactionRows(page);
      // An explicit empty transaction list ends paging. An unreadable payload
      // or partially parsed page cannot establish coverage.
      const list=transactionList(page);
      if (!Array.isArray(list) || list.length!==parsed.length) break;
      if (!parsed.length) {
        if (ids.size) return rows;
        break;
      }
      if (parsed.some(row=>String(row.get('labelid'))!==String(pilot.id))) break;
      let invalid=false;
      for (const row of parsed) {
        const id=identifier(row.get('transactionid'));
        if (!id || ids.has(id)) {invalid=true;break;}
        ids.add(id);
        const date=row.get('date');
        if (!validDate(date) || date<from || date>to) {invalid=true;break;}
        if (row.get('exchange')!=='USX' || row.get('currency')!=='USD') continue;
        const type=String(row.get('type')).toUpperCase();
        if (type==='0' || type==='FEES') continue;
        const side=['BUY','1'].includes(type) ? 'BUY' : ['SELL','-1'].includes(type) ? 'SELL' : null;
        if (!side || row.get('fees')==null || row.get('shares')==null || row.get('price')==null) {
          invalid=true;
          break;
        }
        rows.push({id,date,symbol:row.get('symbol'),side,currency:'USD',
          quantity:String(row.get('shares')),price:String(row.get('price')),fee:String(row.get('fees'))});
      }
      if (invalid || pageNumber===19) break;
      page=await client.read('get_transactions',{...argsForPage(ids.size),...scope});
    }
  }
  throw Error('StocksCafe transaction coverage could not be verified.');
}
