import {akReferenceCost} from './ak-reference-cost.js?v=plan-research-20261115';
import {createValuationEditor} from './valuation-editor.js';
import {researchColumns,visibleResearchColumns} from './research-columns.js?v=plan-research-20261115';
import {prioritizeUniverse, planTrackInWatchlist} from './research-core.js';
import {planAkLevelCopy} from './ak-sheet-sources.js?v=plan-research-20261115';

const numeric = value => typeof value === 'number' && Number.isFinite(value);
const price = value => numeric(value) ? value.toLocaleString('en-SG', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
}) : '—';
const date = value => typeof value === 'string' ? value.slice(0, 10) : '';
const output = (record, part) => record?.[part]?.result ?? record?.[part]?.previousResult;
const partValue = (record, part) => output(record, part)?.value;
const ready = (record, part) => record?.[part]?.processing === 'completed';

const workerDelayed = (record, part, now) => record?.requestId && !record.workerAcknowledged &&
  record.phase !== 'restored' && ['not_started','queued','processing'].includes(record?.[part]?.processing) &&
  Number.isFinite(Date.parse(record.requestedAt)) && now - Date.parse(record.requestedAt) >= 45 * 60 * 1000;

export function researchWaitReason(record, part, now = Date.now()) {
  return workerDelayed(record, part, now)
    ? 'The background worker has not picked up this request yet. Any previous result remains visible while it waits.' : '';
}

export function researchProcessingLabel(record, part, now = Date.now()) {
  const state = record?.[part]?.processing;
  if (!record?.requestId) return 'Not started';
  if (workerDelayed(record, part, now)) return 'Worker delayed';
  if (state === 'not_started' && !record.workerAcknowledged) return 'Requested';
  if (['queued', 'processing'].includes(state) && !record.workerAcknowledged) return 'Requested';
  return ({not_started:'Requested', queued:'Queued', processing:'Processing',
    completed:'Completed', unavailable:'Data unavailable', unsupported:'Not applicable',
    blocked:'Request blocked', failed:'Failed'}[state] ?? 'Not started');
}

export function researchComparisonLabel(record, part) {
  if (record?.[part]?.validation === 'not_applicable') return {text:'Not applicable', tone:'not-applicable'};
  const reference = record?.reference;
  if (reference?.present === false) return {text:'No benchmark', tone:'neutral'};
  if (reference?.present !== true) return {text:'Reference not loaded', tone:'neutral'};
  const published = part === 'iv' ? numeric(reference.iv?.value) || reference.iv?.variants?.some(item => numeric(item.value))
    : Array.isArray(reference.supports) && reference.supports.length > 0;
  if (!published) return {text:`No published ${part === 'iv' ? 'IV' : 'SL'}`, tone:'neutral'};
  if (!ready(record, part)) return {text:'Awaiting calculation', tone:'pending'};
  const comparison = record.comparison?.[part];
  if (reference.conflict) return {text:'Conflicting references',tone:'pending'};
  if (reference.snapshotId && (comparison?.snapshotId !== reference.snapshotId || comparison?.referenceAsOf !== reference.asOf)) {
    return {text:'Awaiting comparison',tone:'pending'};
  }
  const status = comparison?.status;
  if(part==='supports'&&status==='awaiting_comparable_vintage'&&numeric(comparison?.referenceCount)&&comparison.referenceCount>0&&numeric(comparison?.matchedCount)){
    return comparison.missingCount===0&&comparison.extraCount===0?{text:'Matches',tone:'match'}:{text:'Different',tone:'different'};
  }
  if(part==='iv'&&status==='awaiting_comparable_vintage'&&numeric(comparison?.errorPct)){
    const selected=comparison.variants?.find(v=>v.referenceKey===comparison.selectedKey);
    if(['matched','different'].includes(selected?.status))return selected.status==='matched'?{text:'Matches',tone:'match'}:{text:'Different',tone:'different'};
  }
  return ({matched:{text:'Matches',tone:'match'}, different:{text:'Different',tone:'different'},
    no_benchmark:{text:'No benchmark',tone:'neutral'}, no_reference_value:{text:`No published ${part === 'iv' ? 'IV' : 'SL'}`,tone:'neutral'},
    reference_unknown:{text:'Reference not loaded',tone:'neutral'},
    awaiting_comparable_vintage:{text:'Different data dates',tone:'pending'},
    method_mismatch:{text:'Different IV methods',tone:'pending'}, currency_mismatch:{text:'Different currencies',tone:'pending'},
    not_applicable:{text:'Not applicable',tone:'not-applicable'}, pending:{text:'Awaiting comparison',tone:'pending'}}[status]
    ?? {text:'Awaiting comparison',tone:'pending'});
}

/** The same records and calculation statuses serve both table views. Generated
 * values never become active/manual alert levels through rendering or imports.
 */
export function createResearchComponents(React) {
  const h = React.createElement;
  const ValuationEditor=createValuationEditor(React);
  function ResearchColumnSettings({scope='holdings',visibility={},onChange}){
    return h('div',{className:'research-column-settings','aria-label':scope==='holdings'?'Holdings research columns':'Watchlist research columns'},
      ...researchColumns(scope).map(column=>h('label',{key:column.key},h('input',{type:'checkbox',checked:column.key==='symbol'||visibility[column.key]!==false,disabled:column.key==='symbol'||!onChange,
        onChange:event=>onChange?.({...visibility,[column.key]:event.target.checked})}),column.label)),
      h('button',{type:'button',className:'research-track',disabled:!onChange,onClick:()=>onChange?.({})},'Reset columns'));
  }

  function ResearchViewSwitch({research, onChange, defaultLabel = 'Positions', label = 'Table view'}) {
    return h('div', {className: 'research-view-switch', role: 'group', 'aria-label': label},
      h('button', {type: 'button', 'aria-pressed': !research,
        onClick: () => onChange(false)}, defaultLabel),
      h('button', {type: 'button', 'aria-pressed': research,
        onClick: () => onChange(true)}, 'Research'));
  }

  function ResearchBadge({record,onOpen}){
    const statuses=['iv','supports'].map(part=>{
      if(record?.[part]?.validation==='not_applicable'||record?.[part]?.processing==='unsupported')return {text:'Not applicable',tone:'not-applicable'};
      const comparison=researchComparisonLabel(record,part);
      return ready(record,part)||comparison.text==='No benchmark'?comparison:{text:researchProcessingLabel(record,part),tone:'pending'};
    });
    const description=statuses.map((item,index)=>(index?'SL: ':'IV: ')+item.text).join(' · ');
    return h('button',{type:'button',className:'research-row-badge',onClick:onOpen,title:description,'aria-label':'Open research. '+description},
      ...statuses.map((item,index)=>h('span',{key:index,className:`research-comparison research-${item.tone}`,title:(index?'SL: ':'IV: ')+item.text},index?'SL':'IV')));
  }

  function PartStatus({record, part}) {
    const result = output(record, part);
    const label = researchComparisonLabel(record, part);
    const comparison = record?.comparison?.[part];
    const reference = record?.reference;
    const currentComparison = ready(record, part) && comparison?.status !== 'pending' && reference &&
      (comparison?.snapshotId ?? null) === (reference.snapshotId ?? null) &&
      (comparison?.referenceAsOf ?? null) === (reference.asOf ?? null);
    const detail = [record?.[part]?.reason, researchWaitReason(record,part),
      currentComparison&&comparison?.status==='awaiting_comparable_vintage'?'Numerical comparison with the monthly sheet; dates and method validation remain separate.':null,
      currentComparison ? comparison?.reason : null].filter(Boolean).join(' ');
    const error = currentComparison && numeric(comparison?.errorPct) ? `Difference ${comparison.errorPct.toFixed(1)}%.` : '';
    const supportMatches = currentComparison && numeric(comparison?.matchedCount) ? `${comparison.matchedCount}/${comparison.referenceCount} supports matched; ${comparison.missingCount ?? 0} missing, ${comparison.extraCount ?? 0} extra.` : '';
    const assessment=record?.backdatedSupportAssessment;
    const assessed=!!assessment&&assessment.modelVersion===record?.modelVersion&&assessment.referenceAsOf===record?.reference?.asOf&&assessment.studyMonth===record?.reference?.asOf?.slice(0,7)&&
      assessment.referenceKey===JSON.stringify([record.symbol,record.reference.asOf,record.reference.supports]);
    const confidence=assessed?({high:'High',mid:'Mid',low:'Low',excluded:'Excluded',not_assessed:'Not assessed'}[assessment.confidence]??'Not assessed'):'Not assessed';
    return h('div', {className:'research-part-status'},
      h('span', {className:'research-status'}, researchProcessingLabel(record, part)),
      h('span', {className:`research-comparison research-${label.tone}`, title:[detail,error,supportMatches].filter(Boolean).join(' ')}, label.text),
      result?.asOf ? h('small', null, `${ready(record,part) ? 'As of' : 'Previous result'} ${date(result.asOf)}`) : null,
      part==='supports'?h('small',{title:assessed?assessment.reason:'Confidence needs a backdated case assessment. It is separate from latest numerical comparison.'},`Backdated confidence: ${confidence}`):null,
      detail ? h('details', {className:'research-details research-reason'},
        h('summary', null, 'Details'), h('small', null, detail)) : null);
  }

  function ResearchDetails({record}) {
    const ref = record?.reference;
    const parts = ['iv', 'supports'].map(part => ({part, result:output(record,part)})).filter(item => item.result);
    if (!ref && !parts.length) return null;
    return h('details', {className:'research-details'}, h('summary', null, 'Methods / reference'),
      ...parts.map(({part,result}) => h('div', {key:part},
        h('strong', null, part === 'iv' ? 'Independent IV' : 'Independent supports'),
        h('p', null, [result.method, date(result.asOf), result.source].filter(Boolean).join(' · ')),
        result.settingsSource ? h('p',null,'Assumption source: '+result.settingsSource+' · '+date(result.settingsAsOf)) : null,
        result.inputs ? h('details',null,h('summary',null,'Calculation inputs'),h('pre',null,JSON.stringify(result.inputs,null,2))) : null,
        result.assumptions ? h('pre', null, typeof result.assumptions === 'string' ? result.assumptions : JSON.stringify(result.assumptions, null, 2)) : null,
        Array.isArray(result.variants) ? h('ul', null, ...result.variants.map((variant,index) => h('li', {key:index},
          `${variant.method ?? variant.label ?? variant.key}: ${price(variant.value)}`))) : null)),
      ref?.present === true ? h('div', null, h('strong', null, `Reference: ${ref.label ?? ref.source ?? 'reference'} · ${date(ref.asOf)}`),
        h('p', null, `Currency ${ref.currency ?? 'not supplied'}. ${ref.conflict ? 'Conflicting source entries — review needed.' : ''}`),
        ref.iv?.selectedKey ? h('p', null, `Headline IV method: ${ref.iv.method ?? ref.iv.selectedKey}. Alternative methods remain separate.`) : null,
        h('ul', null, ...(ref.iv?.variants ?? []).map((variant,index) => h('li', {key:index}, `${variant.label ?? variant.method}: ${price(variant.value)}`))),
        h('p', null, `Supports: ${(ref.supports ?? []).map(price).join(' / ') || 'not supplied'}`),
        ref.entries?.length > 1 ? h('p', null, `${ref.entries.length} source entries retained.`) : null)
        : h('p', null, ref?.present === false ? 'No exact benchmark in the imported snapshot. Independent calculation still runs.' : 'Import a dated reference snapshot to compare this security.'),
      h('p', {className:'research-footnote'}, 'Experimental reconstruction. Matching a reference is separate from method validation; current and historical data dates may differ.'));
  }

  function ResearchPanel({holdings = [], watchlist = [], scope = 'holdings',
    onTrack,onRebalance,rebalancingSymbols={},plans={},onApplyAkLevels, getHoldingMetrics, privacyMode = false, research,columnVisibility}) {
    const pending = React.useRef(new Map());
    const [tracked, setTracked] = React.useState(() => new Set());
    const [error, setError] = React.useState('');
    const [importBusy, setImportBusy] = React.useState(false);
    const [importMessage, setImportMessage] = React.useState('');
    const [pastedReference, setPastedReference] = React.useState('');
    const [levelSource,setLevelSource]=React.useState(scope==='holdings'?'ak':'independent');
    const [copyPreview,setCopyPreview]=React.useState(null);
    const [requestFeedback,setRequestFeedback]=React.useState({});
    const fromAk=levelSource==='ak';
    const importPending = React.useRef(false);
    const records = research?.records ?? {};
    const allRows = scope === 'watchlist' ? prioritizeUniverse([], watchlist)
      : prioritizeUniverse(holdings, watchlist).filter(row => row.held);

    React.useEffect(() => {
      const acknowledged = [...pending.current].filter(([, row]) =>
        planTrackInWatchlist(watchlist, row).kind === 'existing').map(([key]) => key);
      if (!acknowledged.length) return;
      for (const key of acknowledged) pending.current.delete(key);
      setTracked(previous => new Set([...previous].filter(key => !acknowledged.includes(key))));
    }, [watchlist]);

    const track = row => {
      const held = holdings.find(item => !item.exited && item.ticker === row.symbol);
      const plan = planTrackInWatchlist(watchlist, {...row,
        name: held?.name || records[row.symbol]?.instrument?.name || row.symbol});
      if (plan.kind === 'existing' || pending.current.has(row.securityId) || typeof onTrack !== 'function') return;
      pending.current.set(row.securityId, row);
      try {onTrack(plan.item); setTracked(previous => new Set([...previous, row.securityId])); setError('');}
      catch {pending.current.delete(row.securityId); setError('Could not add this symbol to the watchlist. Please try again.');}
    };
    const request = async (row, methodFamily) => {
      if(!research?.request)return;
      const symbol=row.symbol;
      const feedback=value=>setRequestFeedback(current=>({...current,[symbol]:value}));
      feedback({status:'saving'});
      try {
        const saved=await research.request(row, {force:true, ...(methodFamily ? {methodFamily} : {})});
        if(!saved?.requestId || saved.requestError)throw Error(saved?.requestError||'The calculation request was not saved.');
        feedback({status:'saved',requestId:saved.requestId});
        setError('');
      } catch (problem) {
        feedback({status:'error',message:problem.message||'Could not request research. Please try again.'});
      }
    };
    const importReference = async (text, clearPaste = false) => {
      if (importPending.current) return;
      importPending.current = true;
      setImportBusy(true); setImportMessage('');
      try {
        if (new TextEncoder().encode(text).byteLength > 3 * 1024 * 1024) throw new Error('Reference snapshot is too large.');
        const metadata = await research.importSnapshot(text);
        setImportMessage(`Reference imported: ${metadata.dates.join(', ')}. Calculations requested for comparison.`);
        if (clearPaste) setPastedReference('');
        setError('');
      } catch (problem) {setError(problem?.message || 'Reference import failed.');}
      finally {importPending.current = false; setImportBusy(false);}
    };
    const importFile = async event => {
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        if (file.size > 3 * 1024 * 1024) throw new Error('Reference file is too large.');
        await importReference(await file.text());
      } catch (problem) {setError(problem?.message || 'Reference import failed.');}
      finally {event.target.value = '';}
    };
    const columns=visibleResearchColumns(scope,fromAk,columnVisibility);
    const levelControl=h('label',{style:{fontSize:'11px'}},'Displayed levels ',h('select',{'aria-label':'Displayed level source',value:levelSource,onChange:e=>setLevelSource(e.target.value)},
        h('option',{value:'independent'},'Independent reconstruction'),h('option',{value:'ak'},'AK sheets')));
    const maintenance=scope === 'watchlist' && research ? h('div', {className:'research-controls'},
        h('button', {type:'button',className:'research-track',onClick:()=>research.refresh?.()}, 'Refresh status'),
        h('details',{className:'research-details'},h('summary',null,'Advanced research maintenance'),
        h('label', {className:'research-import'}, importBusy ? 'Importing reference…' : 'Import reference snapshot',
          h('input', {type:'file',accept:'.json,application/json',onChange:importFile,disabled:importBusy || !research.importSnapshot})),
        h('details', {className:'research-details'}, h('summary', null, 'Paste reference JSON'),
          h('label', {style:{display:'block',marginTop:'8px'}}, 'Reference JSON',
            h('textarea', {'aria-label':'Reference JSON',rows:5,value:pastedReference,
              onChange:event=>setPastedReference(event.target.value),disabled:importBusy,
              style:{display:'block',width:'100%',minWidth:'260px',maxWidth:'560px',fontFamily:'monospace',fontSize:'10px',margin:'5px 0'}})),
          h('button', {type:'button',className:'research-track',disabled:importBusy || !pastedReference.trim() || !research.importSnapshot,
            onClick:()=>importReference(pastedReference,true)}, 'Import pasted reference'))),
        research.referenceMeta ? h('small', null, `Reference dates: ${(research.referenceMeta.dates ?? []).join(', ')}`) : null,
        importMessage ? h('span', {role:'status'}, importMessage) : null) : null;
    const toolbar=h('div',{className:'research-toolbar-grid'},
      h('div',{className:'research-toolbar-primary'},levelControl),
      h('div',{className:'research-toolbar-secondary'},maintenance));


    return h('div', {className:'research-panel'},
      h('div', {className:'research-notice',role:'note'},
        h('strong', null, fromAk?'AK sheet levels':'Independent research'),
        h('strong', {className:'research-comparison research-different',style:{fontSize:'11px'}},fromAk?'Published monthly reference':'Experimental · validation in progress'),
        h('span', null, research ? 'Saving a symbol requests research. Requested means it is waiting for the background worker; completed values and benchmark comparisons have separate statuses.'
          : 'Research service is not connected.'),
        scope === 'holdings' ? h('span', null, 'Showing all active holdings across accounts.') : null),
      toolbar,
      error || research?.error ? h('p', {className:'research-error',role:'alert'}, error || research.error) : null,
      allRows.length ? h('div', {className:'research-table-scroll'},
        h('table', {className:'research-table','aria-label':scope === 'holdings' ? 'Holdings research' : 'Watchlist research'},
          h('thead', null, h('tr', null, ...columns.map(column=>h('th',{key:column.key,scope:'col','data-column':column.key},column.label)))),
          h('tbody', null, ...allRows.map(row => {
            const record = records[row.symbol];
            const feedback=requestFeedback[row.symbol];
            const saving=feedback?.status==='saving';
            const parts=['iv','supports'].map(part=>record?.[part]?.processing);
            const finished=feedback?.requestId===record?.requestId
              && parts.every(part=>['completed','unavailable','unsupported','blocked','failed'].includes(part));
            const running=feedback?.requestId===record?.requestId&&record?.workerAcknowledged;
            const pending=record?.requestId&&record.phase!=='restored'&&parts.some(part=>['not_started','queued','processing'].includes(part));
            const delayed=pending&&['iv','supports'].some(part=>workerDelayed(record,part,Date.now()));
            const requestMessage=saving?'Submitting calculation request…':feedback?.status==='error'?feedback.message
              :delayed?'Calculation saved. The research worker has not picked it up yet.'
              :running||pending&&record.workerAcknowledged?'Calculation is running.'
              :pending||feedback?.status==='saved'&&!finished?'Calculation queued. Results update when the worker finishes.'
              :finished?'Calculation finished.':'';

            const metrics = getHoldingMetrics?.(row.symbol) || {};
            const held = holdings.find(item => !item.exited && item.ticker === row.symbol);
            const watched = watchlist.find(item => item.symbol === row.symbol);
            const name = watched?.name || held?.name || record?.instrument?.name;
            const trackedNow = tracked.has(row.securityId) || planTrackInWatchlist(watchlist, row).kind === 'existing';
            const iv = fromAk?record?.reference?.iv:output(record,'iv');
            const supports = fromAk?record?.reference?.supports:partValue(record,'supports');
            const validClose = numeric(metrics.close) && metrics.close > 0;
            const levels = Array.from({length:5}, (_, i) => supports?.[i]);
            const nextSupport = Math.max(...levels.filter(value => numeric(value) && value > 0 && value <= metrics.close));
            const nextIndex = levels.indexOf(nextSupport);
            const akStatus=part=>h('div',{className:'research-part-status'},h('span',null,record?.reference?.present===false?'No benchmark':record?.reference?.present!==true?'Reference not loaded':
              part==='supports'&&!record.reference.supports?.length?'No published SL':part==='iv'&&!numeric(record.reference.iv?.value)?'No published IV':'AK sheet'),
              record?.reference?.asOf?h('small',null,`Sheet ${date(record.reference.asOf)} · ${record.reference.label??record.reference.source}`):null);
            const cells = [
              h('td', {key:'symbol',className:'research-symbol'}, row.symbol,
                name && name !== row.symbol ? h('small', null, name) : null),
              h('td', {key:'avg',className:'research-number'}, privacyMode?'•••':price(metrics.avgPrice)),
              h('td', {key:'close',className:'research-number'}, price(metrics.close)),
              h('td', {key:'iv',className:'research-number'}, price(iv?.value), iv?.method ? h('small', null, iv.method) : null,
                iv?.variants?.length > 1 ? h('small', null, 'Multiple methods — see details') : null),
              h('td', {key:'iv-status'},fromAk?akStatus('iv'):h(PartStatus,{record,part:'iv'})),
              ...levels.map((value,index) => {
                const comparable = validClose && numeric(value) && value > 0;
                const breached = comparable && value > metrics.close;
                const next = comparable && index === nextIndex;
                const color = breached ? ' bg-orange-100 text-red-600 font-semibold' : next ? ' bg-green-50 text-green-700 font-semibold' : '';
                const title = breached ? 'Support above current close' : next ? 'Nearest support at or below current close' : undefined;
                return h('td', {key:'sl'+(index+1),className:'research-number'+color,title}, price(value));
              }),
              h('td', {key:'sl-status'},fromAk?akStatus('supports'):h(PartStatus,{record,part:'supports'})),
              h('td', {key:'research'}, h('select',{'aria-label':`IV method family for ${row.symbol}`,className:'research-method-select',
                value:record?.methodFamilySource === 'user' ? record.methodFamily : 'auto', disabled:!research?.request||saving,
                onChange:event=>request(row,event.target.value)},
                ...[['auto','Auto method'],['stock','Company DCF'],['bank','Bank'],['reit','REIT'],['fund','Fund / ETF']].map(([value,label])=>h('option',{key:value,value},label))),
                h('button',{type:'button',className:'research-track',disabled:!research?.request||saving,
                onClick:()=>request(row)}, saving?'Submitting…':record?.requestId ? 'Recalculate' : 'Calculate'),
                requestMessage?h('p',{role:feedback?.status==='error'?'alert':'status',className:'research-part-status'},requestMessage):null,
                h(ResearchDetails,{record}), research?.request?h(ValuationEditor,{record,row,research}):null,
                fromAk&&scope==='watchlist'&&onApplyAkLevels&&record?.reference?.supports?.length?h('button',{type:'button',className:'research-track',
                  onClick:()=>setCopyPreview(row.symbol)},'Use AK SL in watchlist'):null,
                fromAk&&copyPreview===row.symbol?h('div',{className:'research-details'},
                  h('p',null,`Replace watchlist SL1–SL5 with sheet ${record?.reference?.asOf}: ${(record?.reference?.supports??[]).map(price).join(' / ')}. Unpublished levels will be cleared. Existing alert settings will use the new levels.`),
                  h('button',{type:'button',className:'research-track',onClick:()=>{try{const plan=planAkLevelCopy(watchlist,row.symbol,record.reference,{instrument:record.instrument});onApplyAkLevels(plan.id,plan.patch);setCopyPreview(null);setError('');}catch(e){setError(e.message);}}},'Apply AK levels'),
                  h('button',{type:'button',className:'research-track',onClick:()=>setCopyPreview(null)},'Cancel')):null),
            ];
            const refCost=akReferenceCost(record,plans[row.symbol]?.action||'buy',record?.instrument?.currency||record?.reference?.currency||holdings.find(h=>h.ticker===row.symbol)?.currency);cells.push(h('td',{key:'ref-cost',title:refCost.label,className:'research-number'},price(refCost.value)));
            if (scope === 'holdings'&&onRebalance)cells.push(h('td',{key:'track'},h('input',{type:'checkbox','aria-label':`Flag ${row.symbol} for CC Rebalancing`,title:'Show in CC Rebalancing; does not add to Watchlist',checked:!privacyMode&&!!rebalancingSymbols[row.symbol],disabled:privacyMode||!holdings.some(h=>h.ticker===row.symbol&&!h.exited&&h.accountType==='Cash'),onChange:async event=>{try{await onRebalance(row.symbol,event.target.checked);setError('');}catch(e){setError('Could not save rebalancing flag. '+e.message);}}})));
            if (scope === 'holdings'&&!onRebalance) cells.push(h('td', {key:'track'}, h('input', {type:'checkbox',
              'aria-label':`Track ${row.symbol} in watchlist`, title:trackedNow ? 'Tracked in watchlist' : 'Track in watchlist',
              checked:trackedNow, disabled:trackedNow || typeof onTrack !== 'function',
              onChange:event=>{if(event.target.checked) track(row);}})));
            const shown=new Set(columns.map(column=>column.key));
            return h('tr',{key:row.securityId},...cells.filter(cell=>shown.has(cell.key??cell.props?.key)));
          })))) : h('p', {className:'research-empty'}, scope === 'holdings' ? 'No active holdings to show.' : 'Add a symbol in the Watchlist view to include it here.'),
      h('p', {className:'research-footnote'}, 'Generated IV and support levels are experimental. Missing output stays blank; no generated levels are activated as alerts automatically. ',
        'IV and support comparisons are independent. A missing benchmark does not prevent calculation.'));
  }

  return {ResearchPanel, ResearchViewSwitch, ResearchBadge, ResearchColumnSettings};
}
