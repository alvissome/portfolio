import {initializeApp,cert} from 'firebase-admin/app';
import {getAuth} from 'firebase-admin/auth';
import {getFirestore} from 'firebase-admin/firestore';
import {connectStocksCafe} from './stockscafe.mjs';
import {readRetirementDraft} from './retirement-source.mjs';

const project='alvissome-portfolio';

async function main() {
  const serviceAccount=JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT||'null');
  const uid=process.env.RETIREMENT_OWNER_UID?.trim();
  const email=process.env.RETIREMENT_OWNER_EMAIL?.trim().toLowerCase();
  if (serviceAccount?.project_id!==project || !/^[A-Za-z0-9_-]{1,128}$/.test(uid||'') || !email) throw Error('Owner configuration');
  const app=initializeApp({credential:cert(serviceAccount),projectId:project});
  const owner=await getAuth(app).getUser(uid);
  if (owner.disabled || owner.email?.toLowerCase()!==email) throw Error('Owner identity');
  const client=await connectStocksCafe({token:process.env.STOCKSCAFE_MCP_READ_TOKEN});
  try {
    const draft=await readRetirementDraft(client);
    if (Buffer.byteLength(JSON.stringify(draft))>100000) throw Error('Preview size');
    await getFirestore(app).collection('users').doc(uid).collection('portfolio').doc('data')
      .update({retirementStocksCafeDraft:draft});
    console.log('Retirement preview refreshed. Accounts ready for review: '+draft.entries.filter(entry=>entry.text).length+'/2.');
  } finally {
    await client.close();
  }
}

main().catch(()=>{
  console.error('StocksCafe retirement preview failed. Check the connection and personal worker configuration.');
  process.exitCode=1;
});
