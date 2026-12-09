import {portfolioLabels} from './coverage.mjs';
import {connectStocksCafe} from './stockscafe.mjs';

const createNames=new Set(['add_transaction','create_transaction','add_stock_transaction','create_stock_transaction']);
const knownInputs=new Set(['portfolio','portfolioid','label','labelid','exchange','market','symbol','ticker',
  'side','type','action','date','transactiondate','quantity','shares','price','currency','fees','commission',
  'notes','reference','externalid','addtocashtransactions','addtocash','includecash','updatecash',
  'cash','casheffect','cashimpact','trackcash','adjustcash','cashamount','cashcurrency','affectcash',
  'usecash','total','amount','recordcashtransaction','addcashtransaction','addtocashledger']);
const types=new Set(['string','integer','number','boolean','object','array','null']);
const normalize=key=>key.toLowerCase().replace(/[^a-z0-9]/g,'');

function schemaTypes(schema,root,depth=0) {
  if (!schema || typeof schema!=='object' || depth>=10) return [];
  const explicit=(Array.isArray(schema.type)?schema.type:[schema.type]).filter(type=>types.has(type));
  if (explicit.length) return explicit;
  const ref=typeof schema.$ref==='string' && /^#\/(\$defs|definitions)\/([^/]+)$/.exec(schema.$ref);
  if (ref) return schemaTypes(root[ref[1]]?.[ref[2].replaceAll('~1','/').replaceAll('~0','~')],root,depth+1);
  const union=schema.anyOf??schema.oneOf;
  if (Array.isArray(union)) {
    const branches=union.map(branch=>schemaTypes(branch,root,depth+1));
    return branches.every(branch=>branch.length) ? branches.flat() : [];
  }
  const inferred=new Set((schema.enum??(Object.hasOwn(schema,'const')?[schema.const]:[]))
    .map(value=>value===null?'null':typeof value));
  return [...inferred].every(type=>types.has(type)) ? [...inferred] : [];
}

export function summarizeCreateSchema(catalog) {
  return catalog.filter(tool=>createNames.has(tool.name)).map(({name,inputSchema})=>{
    const required=new Set(inputSchema.required??[]);
    const properties=Object.entries(inputSchema.properties??{});
    const inputs=properties.filter(([key])=>knownInputs.has(normalize(key))).map(([key,schema])=>{
      const field=normalize(key);
      const accepted=[...new Set(schemaTypes(schema,inputSchema))].sort();
      const input={field,required:required.has(key),type:accepted.join(' | ')||'unverified'};
      if (field.includes('cash') && typeof schema?.default==='boolean') input.default=schema.default;
      if (field==='action' && Array.isArray(schema?.enum)) {
        input.actions=schema.enum.filter(value=>typeof value==='string' && /^(buy|sell|fees?)$/i.test(value));
      }
      return input;
    });
    return {name,inputs,otherInputs:properties.length-inputs.length,
      otherRequired:[...required].filter(key=>!knownInputs.has(normalize(key))).length};
  });
}

async function main() {
  const client=await connectStocksCafe({token:process.env.STOCKSCAFE_MCP_PILOT_TOKEN});
  try {
    const labels=portfolioLabels(await client.read('list_portfolio_labels'));
    if (labels.length!==1 || labels[0].label!=='Investment Main') throw Error('Scope was not confirmed.');
    const create=summarizeCreateSchema(await client.listTools());
    console.log('StocksCafe create schema audit: '+JSON.stringify({pilotScopeVerified:true,create}));
    if (!create.length) process.exitCode=1;
  } finally {
    await client.close();
  }
}

if (process.env.STOCKSCAFE_SCHEMA_AUDIT==='1') {
  main().catch(()=>{
    console.error('StocksCafe create schema audit failed. Verify the separate token and Investment Main-only scope.');
    process.exitCode=1;
  });
}
