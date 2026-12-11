const providers = [
  ['stockscafe', 'StocksCafe MCP'],
  ['ibkr', 'IBKR Flex']
];
const dayMs = 86_400_000;
const singaporeDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit'
});

function dateValue(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0,10) === value ? timestamp : NaN;
}

export function normalizeIntegrationExpiry(input) {
  return Object.fromEntries(providers.map(([id]) => {
    const date = input?.[id];
    return [id, Number.isFinite(dateValue(date)) ? date : ''];
  }));
}

export function integrationExpiryStatus(input, now = new Date()) {
  const parts = Object.fromEntries(singaporeDate.formatToParts(now).map(({type,value}) => [type,value]));
  const today = dateValue(`${parts.year}-${parts.month}-${parts.day}`);
  const dates = normalizeIntegrationExpiry(input);
  return providers.map(([id,label]) => {
    const date = dates[id];
    const days = date ? (dateValue(date)-today)/dayMs : null;
    const warning = days === null || days > 14 ? '' : days < 0 ? 'Expired'
      : days === 0 ? 'Expires today' : `Expires in ${days} ${days === 1 ? 'day' : 'days'}`;
    return {id,label,date,warning};
  });
}

function connectEmailAlertSettings(element) {
  element?.dispatchEvent(new Event('cc-email-settings-mounted',{bubbles:true}));
}

export function createIntegrationExpirySettings(jsx) {
  return function IntegrationExpirySettings({value,onChange}) {
    const statuses = integrationExpiryStatus(value);
    return jsx.jsxs('section',{
      className:'space-y-4',
      'aria-label':'Integration expiry reminders',
      children:[
        jsx.jsx('div',{ref:connectEmailAlertSettings,'data-cc-email-settings':'',className:'border-b border-gray-200 pb-4'}),
        jsx.jsx('p',{className:'text-sm text-gray-600',children:'Enter the dates shown by StocksCafe and IBKR. Reminders appear in the portfolio 14 days before expiry.'}),
        ...statuses.map(({id,label,date,warning}) => jsx.jsxs('div',{
          className:'space-y-1',
          children:[
            jsx.jsx('label',{className:'block text-sm font-medium text-gray-800',htmlFor:'integration-expiry-'+id,children:label+' expiry date'}),
            jsx.jsx('input',{
              id:'integration-expiry-'+id,type:'date',value:date,
              className:'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm',
              onChange:event=>onChange(normalizeIntegrationExpiry({...value,[id]:event.target.value}))
            }),
            warning && jsx.jsx('p',{role:'status',className:'text-sm text-amber-900',children:warning})
          ]
        },id)),
        jsx.jsx('a',{
          href:'https://github.com/alvissome/portfolio/settings/environments',
          target:'_blank',rel:'noopener noreferrer',className:'text-sm text-sky-800 underline',
          children:'Renew secrets in GitHub'
        })
      ]
    });
  };
}
