import assert from 'node:assert/strict';
import test from 'node:test';
import {integrationExpiryStatus,normalizeIntegrationExpiry} from '../assets/integration-expiry.js';

test('expiry alerts start 14 Singapore calendar days before renewal is due',()=>{
  const date={stockscafe:'2027-03-09',ibkr:'2027-12-09'};
  const before=new Date('2027-02-22T15:59:59Z');
  const onThreshold=new Date('2027-02-22T16:00:00Z');
  assert.equal(integrationExpiryStatus(date,before)[0].warning,'');
  assert.equal(integrationExpiryStatus(date,onThreshold)[0].warning,'Expires in 14 days');
  assert.equal(integrationExpiryStatus(date,onThreshold)[1].warning,'');
  assert.equal(integrationExpiryStatus(date,new Date('2027-03-09T12:00:00Z'))[0].warning,'Expires today');
  assert.equal(integrationExpiryStatus(date,new Date('2027-03-09T16:00:00Z'))[0].warning,'Expired');
});

test('expiry settings accept only valid provider dates and preserve cleared fields',()=>{
  assert.deepEqual(normalizeIntegrationExpiry({stockscafe:'2027-02-29',ibkr:'',apiKey:'fixture'}),
    {stockscafe:'',ibkr:''});
  assert.deepEqual(normalizeIntegrationExpiry({stockscafe:'2028-02-29',ibkr:'fixture-token'}),
    {stockscafe:'2028-02-29',ibkr:''});
});
