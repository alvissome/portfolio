import {setTimeout as delay} from 'node:timers/promises';

const base = 'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/';
const retryCodes = new Set(['1001','1004','1005','1006','1007','1008','1009','1018','1019','1021']);

function flexControl(body) {
  const xml = body.trim().replace(/^<\?xml[^?]*\?>\s*/, '');
  const envelope = /^<(FlexStatementResponse|FlexStatementRetrieveAck)\b[^>]*>([\s\S]*)<\/\1>\s*$/.exec(xml);
  if (!envelope) return null;
  const tag = (name) => new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`).exec(envelope[2])?.[1];
  return {status:tag('Status'), code:tag('ErrorCode'), reference:tag('ReferenceCode')};
}

function dateParameter(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)
      || new Date(value).toJSON()?.slice(0,10) !== value) throw Error('Invalid Flex date.');
  return value.replaceAll('-', '');
}

export async function retrieveFlexTrades({from,to,lookbackOnUnavailable=false,...options}) {
  try {
    return await retrieveFlex({...options,from,to});
  } catch (error) {
    if (!lookbackOnUnavailable || error.message!=='Flex SendRequest failed (1001).') throw error;
    const report=await retrieveFlex({...options,days:45});
    return {...report,usedLookback:true};
  }
}

export async function retrieveFlex({token, queryId, from, to, days, fetcher=fetch, sleep=delay}) {
  if (typeof token !== 'string' || !/^\d+$/.test(token) || typeof queryId !== 'string' || !/^\d+$/.test(queryId)) {
    throw Error('Set IBKR_FLEX_TOKEN and IBKR_FLEX_QUERY_ID securely.');
  }
  const hasDates = from !== undefined || to !== undefined;
  if (days !== undefined && (hasDates || !Number.isInteger(days) || days < 1 || days > 365)) {
    throw Error('Invalid Flex lookback.');
  }
  const range = hasDates ? {fd:dateParameter(from),td:dateParameter(to)} : {};
  if (days !== undefined) range.p = String(days);
  if (range.fd > range.td) throw Error('Invalid Flex date range.');

  async function request(operation, query, params={}) {
    const url = new URL(operation, base);
    url.search = new URLSearchParams({t:token,q:query,v:'3',...params});
    for (let attempt=0; attempt<7; attempt++) {
      const result = await (async () => {
        try {
          const response = await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(25000),headers:{'User-Agent':'PersonalPortfolioSync/0.1'}});
          return {status:response.status, body:response.ok ? await response.text() : ''};
        } catch {
          return {status:0,body:''};
        }
      })();
      const control = flexControl(result.body);
      const retry = result.status===0 || result.status===429 || result.status>=500 || retryCodes.has(control?.code);
      if (retry && attempt<6) {
        await sleep(control?.code==='1018' || result.status===429 ? 60000 : 5000*(attempt+1));
        continue;
      }
      if (retry || result.status!==200 || (control && control.status!=='Success')) {
        const code = /^\d{4}$/.test(control?.code) ? control.code : null;
        throw Error(`Flex ${operation} failed (${code || (result.status ? 'HTTP '+result.status : 'network')}).`);
      }
      return {control,body:result.body};
    }
    throw Error('Flex retry budget exhausted.');
  }

  const {control} = await request('SendRequest',queryId,range);
  if (!/^\d+$/.test(control?.reference)) throw Error('Flex returned no valid reference code.');
  await sleep(1000);
  const result = await request('GetStatement',control.reference);
  const body = result.body.trim();
  const xml = body.replace(/^<\?xml[^?]*\?>\s*/, '');
  if (/^<FlexQueryResponse(?:\s|>)/.test(xml) && /<\/FlexQueryResponse>\s*$/.test(xml)) return {format:'xml',body};
  // Flex CSV layout depends on the configured template. Keep the report opaque until its columns are validated.
  if (body.startsWith('"') || /^[^<\r\n,]+,/.test(body)) return {format:'csv',body};
  throw Error('Flex returned an unexpected report format.');
}
