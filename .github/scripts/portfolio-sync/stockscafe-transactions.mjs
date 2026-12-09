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
