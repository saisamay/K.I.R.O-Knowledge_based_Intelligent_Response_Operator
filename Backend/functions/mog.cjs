'use strict';
const {deny}=require('./request.cjs');
const {coverJpeg}=require('./game-cover.cjs');
const {balance,active,hash,day}=require('./economy.cjs');
const {createCreatorRewardGate}=require('./creator-reward-pilot.cjs');
const {createDinoCreatorTemplate}=require('./mog-dino-template.cjs');
const {CONTRACT_VERSION}=require('./mog-game-contract.cjs');
const {PRICES,configured,cap,fallbackGeminiModel,generate,validateGeneratedSource,validatePublicationSource,validateNewPublicationSource,gameQualityDiagnostics,probeProviders}=require('./mog-provider.cjs');
const MOG_ATTEMPTS_PER_DAY=6,MOG_SUCCESS_PER_DAY=3;
function createMog(db,economy,{clock=Date.now,env=process.env,provider=generate,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),wallClock=Date.now}={}){
 const {user,state,credit,row}=economy;
 const verifiedCreator=createCreatorRewardGate(env);
 let creatorTemplate,creatorVerifiedTemplate;

 const app=uid=>db.collection('creatorApplications').doc(uid);
 const project=(uid,id)=>user(uid).collection('mogProjects').doc(id);
 const op=(uid,id)=>user(uid).collection('mogOperations').doc(id);
 const budgets=(name,date)=>db.collection('mogBudgets').doc(name+'_'+date);
 const submission=id=>db.collection('mogSubmissions').doc(id);
 const publication=id=>db.collection('mogPublications').doc(id);
 const gameId=(uid,projectId)=>'mog-'+hash(uid,projectId);
 const game=id=>db.collection('games').doc(id);
 const canonicalReview=(id,n)=>db.collection('gameSubmissions').doc(hash(id,String(n)));
 const canonicalVersion=(id,n)=>game(id).collection('versions').doc(String(n));
 const text=(value,n)=>typeof value==='string'?value.trim().slice(0,n):'';
 const publicationEnabled=()=>env.MOG_PUBLICATION_ENABLED==='1';
 const categories=Object.freeze({arcade:'Arcade',puzzle:'Puzzle',strategy:'Strategy',hidden:'Hidden Object',numbers:'Numbers',word:'Word'});
 const publicOp=o=>({status:o.status,projectId:o.projectId,version:o.version,cost:o.cost,operationId:o.operationId,provider:o.provider,expiresAt:o.expiresAt,providerAttempts:o.providerAttempts||1,...(o.actualModel?{model:o.actualModel}:{}),...(o.providerHttpStatus?{providerHttpStatus:o.providerHttpStatus}:{}),...(o.failure?{failure:o.failure}:{})});
 const publicSubmission=s=>({id:s.id,gameId:s.gameId,projectId:s.projectId,version:s.version,title:s.title,description:s.description||'AI-created game',categoryId:s.categoryId||'arcade',status:s.status,submittedAt:s.submittedAt,reviewedAt:s.reviewedAt??null,feedback:s.feedback??null,publishedId:s.publishedId??null});
 const publicPublication=p=>({id:p.id,gameId:p.gameId,title:p.title,description:p.description||'AI-created game',categoryId:p.categoryId||'arcade',creatorName:p.creatorName,ownerUid:p.ownerUid,version:p.version,publishedAt:p.publishedAt});
 const byNewest=(a,b)=>(b.submittedAt||b.publishedAt||0)-(a.submittedAt||a.publishedAt||0);
 // Global private-creation switch; authenticated active accounts only. Publication is separately gated.
 const generationEnabled=()=>env.MOG_SOURCE_PILOT_ENABLED==='1';
 const mayPublish=admin=>admin===true&&publicationEnabled();
 async function ready(uid,admin=false){const today=day(clock());const [u,a,s,g,j]=await Promise.all([user(uid).get(),app(uid).get(),state(uid).get(),budgets('gemini',today).get(),budgets('janus',today).get()]);const limits={gemini:Math.max(0,cap('gemini',env)-(g.data()?.used||0)),janus:Math.max(0,cap('janus-fast',env)-(j.data()?.used||0))},attempts=Math.max(0,MOG_ATTEMPTS_PER_DAY-(s.data()?.mogDay===today?s.data()?.mogAttempts||0:0)),successes=Math.max(0,MOG_SUCCESS_PER_DAY-(s.data()?.mogDay===today?s.data()?.mogCompleted||0:0));return {providers:configured(env),prices:PRICES,coins:balance(u.data()),creator:a.data()?.status==='approved',previewEnabled:false,sourcePilotEnabled:generationEnabled()&&active(u.data()),generationEnabled:generationEnabled()&&active(u.data()),publicationEnabled:publicationEnabled(),verifiedCreatorEnabled:verifiedCreator(uid)&&active(u.data()),publicationCategories:Object.entries(categories).map(([id,name])=>({id,name})),remaining:limits,attemptsRemaining:attempts,successesRemaining:successes,resetAt:(today+1)*86400000}}
 async function list(uid){const docs=(await user(uid).collection('mogProjects').orderBy('updatedAt','desc').limit(20).get()).docs;return {projects:docs.filter(d=>d.data().status!=='deleted').map(d=>({id:d.id,...d.data()}))}}
 async function version(uid,projectId,n){const p=(await project(uid,projectId).get()).data();if(!p||p.status==='deleted'||n>p.version)deny('Project unavailable',404);const v=(await project(uid,projectId).collection('versions').doc(String(n)).get()).data();if(!v)deny('Version unavailable',404);return {projectId,version:n,html:v.html,prompt:v.prompt,provider:v.provider,quality:{contract:v.sourceContract||null,...gameQualityDiagnostics(v.html)}}}
 async function settle(uid,operationId,output,failure='Reservation expired or project changed',providerHttpStatus=null){
  const time=clock(),opRef=op(uid,operationId);
  return db.runTransaction(async t=>{
   const [o,u,s]=await Promise.all([row(t,opRef),row(t,user(uid)),row(t,state(uid))]);
   if(!o)deny('Operation unavailable',404);if(o.status!=='pending')return publicOp(o);
   const p=project(uid,o.projectId),prior=await row(t,p);
   const success=output&&prior?.status!=='deleted'&&time<=o.expiresAt&&(prior?.version||0)===o.version-1&&active(u);
   if(success){
    t.create(p.collection('versions').doc(String(o.version)),{html:output.html,prompt:o.prompt,provider:o.provider,model:output.model,createdAt:time,validation:'quarantined',sourceContract:CONTRACT_VERSION});
    t.set(p,{title:prior?.title||o.prompt.slice(0,80),version:o.version,updatedAt:time,createdAt:prior?.createdAt||time,status:'draft'},{merge:true});
   }else credit(t,uid,u,'mog-refund-'+hash(operationId),o.cost,'AI generation refund','mog_refund',operationId,time);
   const status=success?'completed':'refunded';t.set(opRef,{status,settledAt:time,...(success?{actualModel:output.model}:{}),...(!success?{failure,...(providerHttpStatus?{providerHttpStatus}:{})}:{})},{merge:true});
   if(s?.pendingMog===operationId)t.set(state(uid),{pendingMog:null,...(success&&s?.mogDay===day(o.createdAt)?{mogCompleted:(s.mogCompleted||0)+1}:{})},{merge:true});return publicOp({...o,status,...(success?{actualModel:output.model}:{}),...(!success?{failure,providerHttpStatus}:{})});
  });
 }
 async function recover(uid){const s=(await state(uid).get()).data();const operationId=s?.pendingMog||s?.lastMog;if(!operationId)return null;const o=(await op(uid,operationId).get()).data();if(o?.status==='pending'&&o.expiresAt<=clock())return settle(uid,operationId,null);return o?publicOp(o):null}
 async function build(uid,b,admin=false){
  if(!generationEnabled())deny('Private AI generation is temporarily unavailable',403);
  await recover(uid);
  const priorOp=(await op(uid,b.operationId).get()).data();if(priorOp){if(priorOp.requestHash!==hash(b))deny('Operation ID already used',409);return publicOp(priorOp)}
  const price=PRICES[b.provider];if(!price||!configured(env)[b.provider])deny('AI provider is not configured',503);
  const time=clock(),today=day(time),projectId=b.projectId||b.operationId,versionNumber=b.expectedVersion+1,mode=b.expectedVersion===0?'generate':b.mode;
  if(!['generate','refine','major'].includes(mode)||b.expectedVersion>0&&mode==='generate'||b.expectedVersion===0&&(b.projectId||b.mode!=='generate')||b.expectedVersion>0&&!b.projectId)deny('Invalid project operation');
  const cost=price[mode],bucket=budgets(b.provider==='gemini'?'gemini':'janus',today),p=project(uid,projectId),oRef=op(uid,b.operationId);
  const reservation=await db.runTransaction(async t=>{
   const [u,s,o,old,budget]=await Promise.all([row(t,user(uid)),row(t,state(uid)),row(t,oRef),row(t,p),row(t,bucket)]);
   if(!active(u))deny('Active account required',403);
   if(o){if(o.requestHash!==hash(b))deny('Operation ID already used',409);return {existing:publicOp(o)}}
   if(s?.pendingMog)deny('Generation already in progress',409);
   const attempts=s?.mogDay===today?s.mogAttempts||0:0,completed=s?.mogDay===today?s.mogCompleted||0:0;
   if(attempts>=MOG_ATTEMPTS_PER_DAY)deny('Daily attempt limit reached; resets at midnight UTC',429);
   if(completed>=MOG_SUCCESS_PER_DAY)deny('Daily successful generation limit reached; resets at midnight UTC',429);
   if((budget?.used||0)+price.units>cap(b.provider,env))deny('Shared AI provider budget exhausted; resets at midnight UTC',429);
   if(old?.status==='deleted')deny('Project unavailable',404);
   if((old?.version||0)!==b.expectedVersion||(!b.expectedVersion&&old))deny('Project changed',409);
   if(balance(u)<cost)deny('Not enough Kiro Coins',409);
   let current=null;if(old){const v=await row(t,p.collection('versions').doc(String(old.version)));if(!v?.html)deny('Prior version unavailable',409);current=v.html}
   const oData={operationId:b.operationId,projectId,version:versionNumber,provider:b.provider,prompt:b.prompt,cost,status:'pending',providerAttempts:1,requestHash:hash(b),createdAt:time,expiresAt:time+120000};
   credit(t,uid,u,'mog-charge-'+hash(b.operationId),-cost,'AI game '+mode,'mog_spend',b.operationId,time);
   t.create(oRef,oData);t.set(state(uid),{pendingMog:b.operationId,lastMog:b.operationId,mogDay:today,mogAttempts:attempts+1,mogCompleted:completed},{merge:true});t.set(bucket,{used:(budget?.used||0)+price.units,day:today},{merge:true});return {current};
  });
  if(reservation.existing)return reservation.existing;
  // One bounded retry for a Gemini timeout or transient server failure. Every provider call
  // consumes a separate global budget unit; the user's original coin reservation is unchanged.
  const started=wallClock();
  let output;
  const attempt=async(attemptEnv={...env,MOG_GEMINI_REQUEST_TIMEOUT_MS:26000})=>{const r=await provider(b.provider,b.prompt,reservation.current,attemptEnv);return {html:validateGeneratedSource(r.html),model:String(r.model||b.provider).slice(0,100)}};
  const fail=e=>{const status=Number.isInteger(e?.providerHttpStatus)&&e.providerHttpStatus>=400&&e.providerHttpStatus<=599?e.providerHttpStatus:null;console.warn('Kiro MOG provider failure',{provider:b.provider,httpStatus:status,kind:e?.providerFailureKind==='timeout'?'timeout':'upstream_or_invalid_output',elapsedMs:wallClock()-started});return settle(uid,b.operationId,null,e?.status===502?String(e.message).slice(0,160):'Generation failed',status)};
  try{output=await attempt()}catch(e){
   if(b.provider!=='gemini'||!(e?.providerFailureKind==='timeout'||[408,500,502,503,504].includes(e?.providerHttpStatus))||wallClock()-started>29000)return fail(e);
   const retry=await db.runTransaction(async t=>{
    const [o,s,currentBudget]=await Promise.all([row(t,oRef),row(t,state(uid)),row(t,bucket)]);
    if(o?.status!=='pending'||s?.pendingMog!==b.operationId||(o.providerAttempts||1)!==1||day(clock())!==today||clock()>=o.expiresAt||(currentBudget?.used||0)+price.units>cap(b.provider,env)||!generationEnabled())return false;
    t.set(bucket,{used:(currentBudget?.used||0)+price.units,day:today},{merge:true});
    t.set(oRef,{providerAttempts:2},{merge:true});return true;
   });
   if(!retry)return fail(e);
   if(wallClock()-started>33000)return fail(e);
   await sleep(1000+Math.floor(Math.random()*500));
   const alternative=fallbackGeminiModel(env),remaining=Math.min(20000,48000-(wallClock()-started));
   if(remaining<8000)return fail(e);
   try{output=await attempt({...env,...(alternative?{MOG_GEMINI_MODEL:alternative}:{}),MOG_GEMINI_REQUEST_TIMEOUT_MS:remaining})}catch(second){return fail(second)}
  }
  return settle(uid,b.operationId,output);
 }
 async function templateDraft(uid,b){
  if(!verifiedCreator(uid))deny('Verified creator templates are unavailable',404);
  const id=b.operationId,p=project(uid,id),v=p.collection('versions').doc('1');
  const identity={ownerUid:uid,projectId:id,gameId:gameId(uid,id),versionId:'1'};
  if(!creatorTemplate)creatorTemplate=createDinoCreatorTemplate();
  let compiled;
  try{compiled=creatorTemplate.build(identity,b.declaration);}
  catch(error){if(error.code==='invalid-creator-reward-spec')deny('Invalid verified game customization',400);throw error;}
  const signature=compiled.registration.bindingHash,time=clock(),today=day(time);
  return db.runTransaction(async t=>{
   const s=state(uid),[account,existing,previous,limit]=await Promise.all([row(t,user(uid)),row(t,p),row(t,v),row(t,s)]);
   if(!active(account))deny('Active account required',403);
   if(existing){if(existing.status==='deleted'||previous?.creatorDinoInputHash!==signature)deny('Template operation already used',409);}
   else {
    const count=limit?.creatorTemplatesDay===today?limit.creatorTemplatesCount||0:0;
    if(count>=3)deny('Daily verified template limit reached',429);
    const spec=compiled.registration.spec;
    t.create(p,{title:spec.title,version:1,createdAt:time,updatedAt:time,status:'draft',creatorTemplate:compiled.templateId});
    t.create(v,{html:compiled.artifact.html,prompt:spec.instructions,provider:'kiro-template',model:compiled.templateId,
     createdAt:time,validation:'quarantined',sourceContract:CONTRACT_VERSION,creatorDinoInput:spec,creatorDinoInputHash:signature});
    t.set(s,{creatorTemplatesDay:today,creatorTemplatesCount:count+1},{merge:true});
   }
   return {projectId:id,version:1,status:'completed',templateId:compiled.templateId};
  });
 }
 // Direct posting by the owner: source validation and canonical activation are atomic.
 async function submit(uid,b){
  if(!publicationEnabled())deny('AI publishing is not enabled in this environment',403);
  const {projectId,version:number}=b,p=project(uid,projectId),id=hash('mog-submission',uid,projectId,number);
  const title=text(b.title,80),description=text(b.description,300),categoryId=b.categoryId;
  const cover=b.coverJpeg===undefined?null:coverJpeg(b.coverJpeg),coverHash=cover===null?null:hash(cover);
  if(!title||!description||!Object.hasOwn(categories,categoryId)||b.title.length>80||b.description.length>300)deny('Enter a game title, description and category');
  return db.runTransaction(async t=>{
   const gid=gameId(uid,projectId),gRef=game(gid),vRef=canonicalVersion(gid,number),rRef=canonicalReview(gid,number),pubRef=publication(id),subRef=submission(id);
   const [pRow,vRow,existing,u,g,cv,cr,category,prior]=await Promise.all([row(t,p),row(t,p.collection('versions').doc(String(number))),row(t,subRef),row(t,user(uid)),row(t,gRef),row(t,vRef),row(t,rRef),row(t,db.collection('gameCategories').doc(categoryId)),row(t,pubRef)]);
   if(!active(u))deny('Active account required',403);
   if(!pRow||pRow.status==='deleted'||!vRow||number>pRow.version)deny('Generated version unavailable',404);
   if(!category||g&&(g.ownerUid!==uid||g.source!=='creator'||['archived','deleted'].includes(g.status)))deny('Catalogue record conflict',409);
   const typed=Boolean(vRow.creatorDinoInput);
   let metadata;
   let body=vRow.html;
   if(typed){
    if(!verifiedCreator(uid))deny('Publish this verified template in the Kiro test environment',403);
    const {createVerifiedDinoCreatorFrame}=require('./mog-dino-verified-frame.cjs');
    const {creatorDinoVersionMetadata}=require('./mog-dino-verifier-adapter.cjs');
    if(!creatorVerifiedTemplate)creatorVerifiedTemplate=createVerifiedDinoCreatorFrame();
    const candidate=creatorVerifiedTemplate.build({ownerUid:uid,projectId,gameId:gid,versionId:String(number)},vRow.creatorDinoInput);
    if(candidate.registration.bindingHash!==vRow.creatorDinoInputHash)deny('Verified draft no longer matches its reviewed definition',409);
    body=candidate.artifact.html;
    metadata={...creatorDinoVersionMetadata(candidate),approval:'server-approved-v1'};
   }else if(verifiedCreator(uid)&&!existing){
    deny('Choose a verified game template to publish. Freeform games can stay as practice drafts.',409);
   }
   const html=(vRow.sourceContract===CONTRACT_VERSION?validateNewPublicationSource:validatePublicationSource)(body),sourceHash=hash(html);
   const restoring=g?.status==='draft'&&g.ownerDraft===true&&g.activeVersionId===String(number)&&existing?.status==='draft'&&prior?.status==='draft';
   if(!cover&&!g?.thumbnailJpeg&&existing?.status!=='approved')deny('Choose a static game cover before publishing');
   if(existing){
    if(existing.ownerUid!==uid||existing.projectId!==projectId||existing.version!==number||existing.sourceHash!==sourceHash||!g||!cv||!cr||cv.authorUid!==uid||cv.gameId!==gid||String(cv.versionNumber)!==String(number)||cv.config?.publicationId!==id||cv.config?.sourceHash!==sourceHash||cv.runtimeEntry!=='isolated-mog:'+id||cr.gameId!==gid||cr.submittedByUid!==uid||cr.versionId!==String(number)||cr.status!==(restoring?'approved':existing.status))deny('Existing publication record conflict',409);
    if(existing.status==='approved'){
     if(existing.title!==title||existing.description!==description||existing.categoryId!==categoryId||(existing.coverHash??null)!==coverHash)deny('This version is already published; publish a new version to change details',409);
     if(!prior||prior.ownerUid!==uid||prior.sourceHash!==sourceHash||hash(prior.sourceHtml)!==sourceHash)deny('Publication source conflict',409);
     return publicSubmission(existing);
    }
    if(!restoring&&!['submitted','under_review'].includes(existing.status))deny('This version cannot be published; create a new version',409);
   }else if(cv||cr||prior)deny('Catalogue record conflict',409);
   if(prior&&!restoring)deny('Publication conflict',409);
   if(!restoring&&g?.activeVersionId&&Number(g.activeVersionId)>=number)deny('A newer version is already published',409);
   const time=clock(),data={id,gameId:gid,ownerUid:uid,projectId,version:number,title,description,categoryId,...(coverHash?{coverHash}:{}),prompt:text(vRow.prompt,2400),provider:text(vRow.provider,32),model:text(vRow.model,100),sourceHash,status:'approved',submittedAt:existing?.submittedAt??time,reviewedAt:null,reviewerAdminUid:null,feedback:null,publishedId:id};
   const publicData={id,gameId:gid,ownerUid:uid,creators:[uid],projectId,version:number,title,description,categoryId,creatorName:text(u.username,24)||'Kiro creator',provider:data.provider,model:data.model,sourceHtml:html,sourceHash,status:'published',publishedAt:time};
   if(!g)t.create(gRef,{ownerUid:uid,categoryId,parentGameId:null,title,description,thumbnailUrl:null,...(cover?{thumbnailJpeg:cover}:{}),isMultiplayer:false,maxPlayers:1,allowRemix:false,status:'approved',playCount:0,activeVersionId:String(number),createdAt:time,publishedAt:time,source:'creator',genre:categories[categoryId],icon:'✦',color:'#584f92'});
   else t.set(gRef,{status:'approved',ownerDraft:false,activeVersionId:String(number),publishedAt:time,title,description,categoryId,genre:categories[categoryId],...(cover?{thumbnailJpeg:cover}:{})},{merge:true});
   if(!cv)t.create(vRef,{...(metadata?{creatorDino:metadata}:{}),gameId:gid,versionNumber:number,promptText:data.prompt,authorUid:uid,aiModelName:data.model||data.provider,engineVersion:'kiro-mog-html-v1',sdkVersion:'kiro-sdk-v1',stylePresetId:null,bundleUrl:null,runtimeEntry:'isolated-mog:'+id,config:{engine:'mog-html-v1',publicationId:id,sourceHash},createdAt:time});
   const audit={gameId:gid,versionId:String(number),submittedByUid:uid,reviewerAdminUid:null,status:'approved',feedbackNotes:'Direct owner publication; automated source validation only',submittedAt:existing?.submittedAt??time,reviewedAt:null};
   if(cr)t.set(rRef,audit,{merge:true});else t.create(rRef,audit);
   if(existing)t.set(subRef,data,{merge:true});else t.create(subRef,data);
   if(restoring)t.set(pubRef,publicData);else t.create(pubRef,publicData);
   t.set(p,{status:'published',hasCover:Boolean(cover||g?.thumbnailJpeg)},{merge:true});
   return publicSubmission(data);
  });
 }
 async function submissions(uid){const docs=(await db.collection('mogSubmissions').where('ownerUid','==',uid).limit(50).get()).docs;return {submissions:docs.map(d=>publicSubmission(d.data())).sort(byNewest)}}
 async function reviewList(admin){if(!mayPublish(admin))deny('AI publishing is not enabled for this account',403);const docs=(await db.collection('mogSubmissions').where('status','in',['submitted','under_review']).limit(50).get()).docs;return {submissions:docs.map(d=>({...publicSubmission(d.data()),ownerUid:d.data().ownerUid})).sort(byNewest)}}
 async function reviewSource(id,admin){if(!mayPublish(admin))deny('AI publishing is not enabled for this account',403);const s=(await submission(id).get()).data();if(!s||s.status==='deleted'||(await project(s.ownerUid,s.projectId).get()).data()?.status==='deleted')deny('Submission unavailable',404);const v=(await project(s.ownerUid,s.projectId).collection('versions').doc(String(s.version)).get()).data();if(!v?.html)deny('Submitted source unavailable',404);if(hash(v.html)!==s.sourceHash)deny('Submitted source changed',409);return {...publicSubmission(s),sourceHtml:v.html,sourceHash:hash(v.html)}}
 async function review(adminUid,b,admin=false){
  if(!mayPublish(admin))deny('AI publishing is not enabled for this account',403);
  const id=b.id,next=b.status,feedback=text(b.feedback,400);
  if(!['Under Review','Approved','Rejected'].includes(next))deny('Invalid review state');
  return db.runTransaction(async t=>{
   const s=await row(t,submission(id));
   if(!s)deny('Submission unavailable',404);
   if(s.ownerUid===adminUid)deny('You cannot review your own submission',403);
   if(s.status==='approved'&&next==='Approved'){const p=await row(t,publication(id));return {status:'approved',publication:p?publicPublication(p):null}}
   if(s.status==='rejected'&&next==='Rejected')return {status:'rejected'};
   if(s.status==='under_review'&&next==='Under Review')return {status:'under_review'};
   if(s.status==='submitted'&&next==='Under Review'||s.status==='under_review'&&['Approved','Rejected'].includes(next)){
    const gid=gameId(s.ownerUid,s.projectId),gRef=game(gid),rRef=canonicalReview(gid,s.version),vRefCanonical=canonicalVersion(gid,s.version);
    const [g,cr,cv]=await Promise.all([row(t,gRef),row(t,rRef),row(t,vRefCanonical)]);
    if(!g||g.ownerUid!==s.ownerUid||g.source!=='creator'||['archived','deleted'].includes(g.status)||!cr||cr.status!==s.status||!cv||cv.authorUid!==s.ownerUid||cv.config?.sourceHash!==s.sourceHash||cv.config?.publicationId!==id)deny('Canonical submission mismatch',409);
    const time=clock();
    if(next==='Approved'){
     const p=project(s.ownerUid,s.projectId),vRef=p.collection('versions').doc(String(s.version));
     const categoryId=s.categoryId||'arcade',description=s.description||'AI-created game';
     const [v,u,prior,category]=await Promise.all([row(t,vRef),row(t,user(s.ownerUid)),row(t,publication(id)),row(t,db.collection('gameCategories').doc(categoryId))]);
     if(!active(u))deny('Creator no longer eligible',409);
     if(!category||!Object.hasOwn(categories,categoryId))deny('Game category unavailable',409);
     if(g.activeVersionId&&Number(g.activeVersionId)>=s.version)deny('A newer version is already published',409);
     if(!v?.html)deny('Submitted source unavailable',404);
     if(hash(v.html)!==s.sourceHash)deny('Submitted source changed',409);
     const html=(v.sourceContract===CONTRACT_VERSION?validateNewPublicationSource:validatePublicationSource)(v.html);
     const data={id,gameId:gid,ownerUid:s.ownerUid,creators:[s.ownerUid],projectId:s.projectId,version:s.version,title:s.title,description,categoryId,creatorName:text(u?.username,24)||'Kiro creator',provider:s.provider,model:s.model,sourceHtml:html,sourceHash:hash(html),status:'published',publishedAt:time};
     if(prior){if(prior.sourceHash!==data.sourceHash||prior.ownerUid!==data.ownerUid)deny('Publication conflict',409)}
     else t.create(publication(id),data);
     t.set(gRef,{status:'approved',activeVersionId:String(s.version),publishedAt:time,title:s.title,description,categoryId,genre:categories[categoryId]},{merge:true});
     t.set(rRef,{status:'approved',reviewerAdminUid:adminUid,feedbackNotes:feedback||null,reviewedAt:time},{merge:true});
     t.set(submission(id),{status:'approved',reviewedAt:time,reviewerAdminUid:adminUid,feedback:feedback||null,publishedId:id},{merge:true});
     return {status:'approved',publication:publicPublication({...(prior||{}),...data})};
    }
    t.set(rRef,{status:next==='Rejected'?'rejected':'under_review',reviewedAt:time,reviewerAdminUid:adminUid,feedbackNotes:feedback||null},{merge:true});
    t.set(submission(id),{status:next==='Rejected'?'rejected':'under_review',reviewedAt:time,reviewerAdminUid:adminUid,feedback:feedback||null},{merge:true});
    return {status:next==='Rejected'?'rejected':'under_review'};
   }
   deny('Invalid review transition',409);
  });
 }
 async function currentPublication(p){if(!p||p.status!=='published'||p.gameId!==gameId(p.ownerUid,p.projectId))return false;const [g,v,u]=await Promise.all([game(p.gameId).get(),canonicalVersion(p.gameId,p.version).get(),user(p.ownerUid).get()]);const row=g.data(),version=v.data();return active(u.data())&&row?.status==='approved'&&row.ownerUid===p.ownerUid&&row.activeVersionId===String(p.version)&&version?.config?.publicationId===p.id&&version.config.sourceHash===p.sourceHash;}
 async function publications(){if(!publicationEnabled())deny('AI publishing is not enabled in this environment',403);const docs=(await db.collection('mogPublications').where('status','==','published').limit(50).get()).docs;const activeRows=await Promise.all(docs.map(async d=>{const p=d.data();return await currentPublication(p)?publicPublication(p):null}));return {games:activeRows.filter(Boolean).sort(byNewest)}}
 async function publicationSource(id){if(!publicationEnabled())deny('AI publishing is not enabled in this environment',403);const p=(await publication(id).get()).data();if(!await currentPublication(p))deny('Published game unavailable',404);if(hash(p.sourceHtml)!==p.sourceHash)deny('Published source changed',409);return {...publicPublication(p),sourceHtml:validatePublicationSource(p.sourceHtml)}}
 async function diagnostics(uid,admin){if(!generationEnabled()||!active((await user(uid).get()).data()))deny('Active account required',403);const r=await probeProviders(env);if(admin===true)return r;const {credits,...janus}=r.janus;return {gemini:r.gemini,janus};}
 return {ready,list,version,build,templateDraft,recover,submit,submissions,reviewList,reviewSource,review,publications,publicationSource,diagnostics};
}
module.exports={createMog};
