import assert from 'node:assert/strict';
import test from 'node:test';
import {auditDashboardHoldings} from '../.github/scripts/portfolio-sync/dashboard-audit.mjs';
import {describePilotCreate,runPilotCreate} from '../.github/scripts/portfolio-sync/stockscafe-create-pilot.mjs';

const preview={
  status:'candidate-for-review',portfolio:'Investment Main',
  candidate:{account:'demo',executionId:'exec-1',date:'2026-12-09',exchange:'USX',
    symbol:'DEMO',side:'BUY',shares:'2',price:'150',currency:'USD',ibkrCommission:'-1',
    ibkrTax:'-0.09',expectedBrokerCashEffect:'-301.09'}
};
const approval=describePilotCreate(preview).approvalDigest;

function journalFixture() {
  const entries=new Map();
  return {
    entries,
    async claim(key,state) {
      if (entries.has(key)) return false;
      entries.set(key,state);
      return true;
    },
    async complete(key,id) { entries.set(key,id); }
  };
}

test('simulated create verifies the approved payload and allows only one call per execution',async()=>{
  const journal=journalFixture();
  let writes=0;
  const adapter={
    preflight:async()=>({status:'ready'}),
    create:async payload=>{
      assert.equal(payload.symbol,'DEMO');
      assert.equal(payload.expectedBrokerCashEffect,'-301.09');
      writes++;
    },
    verify:async()=>({transactionId:'demo-id',holdingsMatched:true,cashMatched:true})
  };
  await assert.rejects(runPilotCreate({preview:{...preview,candidate:{...preview.candidate,shares:'3'}},
    approvedDigest:approval,journal,adapter}),/Approval does not match/);
  assert.equal(journal.entries.size,0);
  const outcomes=await Promise.all([1,2].map(()=>runPilotCreate({preview,approvedDigest:approval,journal,adapter})));
  assert.deepEqual(outcomes.map(x=>x.status).sort(),['already-claimed','verified']);
  assert.equal(writes,1);
});

test('a simulated unknown create outcome stays pending and suppresses retries',async()=>{
  const journal=journalFixture();
  let writes=0;
  const adapter={preflight:async()=>({status:'ready'}),
    create:async()=>{writes++;throw Error('timeout');}};
  const invocation={preview,approvedDigest:approval,journal,adapter};
  assert.equal((await runPilotCreate(invocation)).status,'reconciliation-required');
  assert.equal((await runPilotCreate(invocation)).status,'already-claimed');
  assert.equal(writes,1);
});

test('dashboard field audit reports only scoped coverage and preserves missing fields',async()=>{
  const labels={structuredContent:{labels:[{labelName:'Demo',labelId:1},{labelName:'Other',labelId:2}]}};
  const tools=new Map([['get_holdings',{inputSchema:{properties:{portfolio:{type:'integer'}}}}]]);
  const result=await auditDashboardHoldings({read:async()=>({structuredContent:{holdings:[
    {labelIds:[1],symbol:'SECRET_A',shares:3,exchange:'USX',currency:'USD',averagePrice:100,
      close:105,valueInBaseCurrency:414}
  ]}})},tools,labels);
  assert.equal(result.recognizedLabels,2);
  assert.equal(result.scopedHoldings,1);
  assert.equal(result.fields.quantity,1);
  assert.equal(result.fields.baseValue,1);
  assert.equal(result.fields.baseCost,0);
  assert.equal(result.fields.valuationDate,0);
  assert.doesNotMatch(JSON.stringify(result),/SECRET|USD|414|Demo/);
});
