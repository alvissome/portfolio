import {portfolioLabels} from './coverage.mjs';
import {connectStocksCafe} from './stockscafe.mjs';

const createNames=new Set(['add_transaction','create_transaction','add_stock_transaction','create_stock_transaction']);
const knownInputs=new Set(['portfolio','portfolioid','label','labelid','exchange','market','symbol','ticker',
  'side','type','action','date','transactiondate','quantity','shares','price','currency','fees','commission',
  'notes','reference','externalid','addtocashtransactions','updatecash','cash']);
const types=new Set(['string','integer','number','boolean','object','array','null']);
const normalize=key=>key.toLowerCase().replace(/[^a-z0-9]/g,'');

export function summarizeCreateSchema(catalog) {
  return catalog.filter(tool=>createNames.has(tool.name)).map(({name,inputSchema})=>{
    const required=new Set(inputSchema.required??[]);
    const properties=Object.entries(inputSchema.properties??{});
    const inputs=properties.filter(([key])=>knownInputs.has(normalize(key))).map(([key,schema])=>({
      field:normalize(key),required:required.has(key),type:types.has(schema?.type)?schema.type:'unverified'
    }));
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
