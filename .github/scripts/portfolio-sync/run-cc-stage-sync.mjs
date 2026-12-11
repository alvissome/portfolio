import {planScheduledStageSync} from './cc-stage-sync.mjs';

const project = 'alvissome-portfolio';

export async function syncPersonalStages({csv, from, through, now}, env=process.env) {
  const serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT || 'null');
  const uid = env.CC_STAGE_OWNER_UID?.trim();
  const email = env.CC_STAGE_OWNER_EMAIL?.trim().toLowerCase();
  if (serviceAccount?.project_id !== project || (env.FIREBASE_PROJECT_ID && env.FIREBASE_PROJECT_ID!==project)
      || !/^[A-Za-z0-9_-]{1,128}$/.test(uid || '') || !email) throw Error('Personal stage sync identity is missing.');
  const [{initializeApp,cert},{getFirestore},{getAuth}] = await Promise.all([
    import('firebase-admin/app'), import('firebase-admin/firestore'), import('firebase-admin/auth')
  ]);
  const app = initializeApp({credential:cert(serviceAccount),projectId:project});
  const owner = await getAuth(app).getUser(uid);
  if (owner.disabled || owner.email?.toLowerCase()!==email) throw Error('Personal stage sync owner could not be verified.');
  const db = getFirestore(app);
  const portfolio = db.collection('users').doc(uid).collection('portfolio');
  const dataRef = portfolio.doc('data');
  const historyRef = portfolio.doc('performance');
  await db.runTransaction(async tx=>{
    const [data,history] = await Promise.all([tx.get(dataRef),tx.get(historyRef)]);
    if (!data.exists || !history.exists) throw Error('Personal portfolio was not found.');
    const snapshot = history.data();
    const next = planScheduledStageSync({csv,history:snapshot,data:data.data(),from,through,now});
    if (Buffer.byteLength(JSON.stringify(next))>300000) throw Error('Command Centre storage limit.');
    tx.update(historyRef,{'settings.investmentStrategy':next});
  });
}
