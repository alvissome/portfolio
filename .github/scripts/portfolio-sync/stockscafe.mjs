import {portfolioLabels,schemaAllows} from './coverage.mjs';
import {runPilotCreate} from './stockscafe-create-pilot.mjs';
const endpoint = 'https://mcp.stocks.cafe/mcp';
const protocol = '2025-03-26';

export const readTools = Object.freeze([
  'list_portfolio_labels','get_holdings','get_portfolio_summary','get_holding',
  'get_transactions','list_custom_assets','get_custom_asset_prices','get_custom_asset_dividends','get_access_info'
]);

export async function connectStocksCafe(options) {
  return openStocksCafeSession(options);
}

export async function connectStocksCafePilot(options) {
  if (process.env.GITHUB_ACTIONS) throw Error('StocksCafe create pilot requires a private runtime.');
  return openStocksCafeSession(options,true);
}

async function openStocksCafeSession({token, fetcher=fetch},pilot=false) {
  if (typeof token !== 'string' || !/^sc_mcp_[A-Za-z0-9_-]+$/.test(token)) {
    throw Error('Set STOCKSCAFE_MCP_READ_TOKEN securely.');
  }
  let nextId=0, session, version=protocol;
  async function send(method,params) {
    const id = method==='notifications/initialized' ? undefined : ++nextId;
    const headers = {
      Authorization:`Bearer ${token}`, Accept:'application/json, text/event-stream',
      'Content-Type':'application/json','MCP-Protocol-Version':version,
      ...(session ? {'Mcp-Session-Id':session} : {})
    };
    let response, body;
    try {
      response = await fetcher(endpoint,{
        method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id,method,params}),
        signal:AbortSignal.timeout(25000),redirect:'error'
      });
      if (response.ok && id!==undefined) {
        if (response.headers.get('content-type')?.startsWith('text/event-stream')) {
          body = await readEventResult(response,id);
        } else {
          body = await response.json();
        }
      }
    } catch {
      throw Error(`StocksCafe ${method} returned an unreadable response or connection failure.`);
    }
    if (!response.ok) throw Error(`StocksCafe ${method} failed (HTTP ${response.status}).`);
    if (id===undefined) return undefined;
    if (body?.id!==id || body.jsonrpc!=='2.0' || body.error || !body.result || body.result.isError) {
      throw Error(`StocksCafe ${method} failed at the MCP layer.`);
    }
    if (method==='initialize') session=response.headers.get('Mcp-Session-Id');
    return body.result;
  }

  const initialized = await send('initialize',{
    protocolVersion:protocol,capabilities:{},clientInfo:{name:'personal-portfolio-sync',version:'0.1'}
  });
  if (![protocol,'2025-06-18','2025-11-25'].includes(initialized.protocolVersion) || !initialized.capabilities?.tools) {
    throw Error('StocksCafe returned unsupported MCP capabilities.');
  }
  version = initialized.protocolVersion;
  await send('notifications/initialized');
  const client={
    async listTools() {
      const tools=[], seen=new Set(), cursors=new Set();
      let cursor;
      do {
        const page=await send('tools/list',cursor ? {cursor} : {});
        if (!Array.isArray(page.tools) || page.tools.some(tool=>typeof tool.name!=='string' || !tool.inputSchema)) {
          throw Error('StocksCafe returned an invalid tool catalog.');
        }
        for (const tool of page.tools) {
          if (seen.has(tool.name)) throw Error('StocksCafe repeated a tool in its catalog.');
          seen.add(tool.name);
          tools.push(tool);
        }
        cursor=page.nextCursor;
        if (cursor && (typeof cursor!=='string' || cursors.has(cursor) || cursors.size>=25)) {
          throw Error('StocksCafe tool pagination is invalid.');
        }
        if (cursor) cursors.add(cursor);
      } while (cursor);
      return tools;
    },
    async read(name,args={}) {
      if (!readTools.includes(name)) throw Error('StocksCafe tool is outside the read-only allowlist.');
      return send('tools/call',{name,arguments:args});
    },
    async close() {
      if (!session) return;
      try {
        await fetcher(endpoint,{method:'DELETE',headers:{Authorization:`Bearer ${token}`,'Mcp-Session-Id':session,
          'MCP-Protocol-Version':version},redirect:'error',signal:AbortSignal.timeout(5000)});
      } catch {
        // Session cleanup is best-effort and holds no financial state.
      }
    }
  };
  if (!pilot) return client;
  return {
    ...client,
    async runCreate({preview,approvedDigest,journal,preflight,verify}) {
      const labels=portfolioLabels(await client.read('list_portfolio_labels'));
      if (labels.length!==1 || labels[0].label!=='Investment Main') {
        throw Error('The create token must be restricted to Investment Main.');
      }
      const tool=(await client.listTools()).find(item=>item.name==='add_transaction');
      const schema=tool?.inputSchema;
      if (!schema || typeof preflight!=='function' || typeof verify!=='function') {
        throw Error('The create schema and readback checks are required.');
      }
      return runPilotCreate({preview,approvedDigest,journal,adapter:{
        preflight,verify,
        async create(request) {
          if (!(schema.required??[]).every(key=>Object.hasOwn(request,key)) ||
              !Object.entries(request).every(([key,value])=>schemaAllows(schema.properties?.[key],value,schema))) {
            throw Error('StocksCafe schema no longer matches the approved request.');
          }
          await send('tools/call',{name:'add_transaction',arguments:request});
        }
      }});
    }
  };
}

async function readEventResult(response,id) {
  const reader=response.body.getReader(), decoder=new TextDecoder();
  let buffer='';
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) return undefined;
      buffer+=decoder.decode(value,{stream:true});
      if (buffer.length>8_000_000) throw Error('MCP event exceeded the response limit.');
      let boundary;
      while ((boundary=/\r?\n\r?\n/.exec(buffer))) {
        const event=buffer.slice(0,boundary.index);
        buffer=buffer.slice(boundary.index+boundary[0].length);
        const data=event.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).replace(/^ /,'')).join('\n');
        if (!data) continue;
        const message=JSON.parse(data);
        if (message.id===id) return message;
      }
    }
  } finally {
    await reader.cancel();
  }
}
