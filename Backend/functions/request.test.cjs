'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {parsePath,parseRequest,readToken,requiresAdmin,quotaScope,quotas,RequestError,errorResponse}=require('./request.cjs');
const req=(body,format='application/json; charset=utf-8',rawBody)=>({body,rawBody,get:key=>key==='content-type'?format:undefined});
const reject=(f,status)=>assert.throws(f,e=>e instanceof RequestError&&e.status===status);
test('canonical API routes and short direct function routes',()=>{
 assert.equal(parsePath('/api/online/draft-generate'),'draft-generate');
 assert.equal(parsePath('/draft-generate'),'draft-generate');
 assert.equal(parsePath('/api/online'),'');
});
test('settings, approved group draft and a single chat scope are typed',()=>{
 const draft={groupId:'example_group',prompt:'Make the runner faster',revision:0};
 assert.deepEqual(parseRequest(req(draft),'draft-generate'),draft);
 assert.deepEqual(parseRequest(req({friendNames:true}),'me'),{friendNames:true});
 assert.deepEqual(parseRequest(req({userId:'peer',text:'Ready?'}),'chat-send'),{userId:'peer',text:'Ready?'});
 reject(()=>parseRequest(req({text:'Ready?'}),'chat-send'),400);
 reject(()=>parseRequest(req({userId:'peer',groupId:'group'}),'chat-list'),400);
 reject(()=>parseRequest(req({revision:'0',prompt:'Make the runner faster'}),'draft-generate'),400);
 reject(()=>parseRequest(req({name:'   '}),'profile'),400);
});
test('request format and known field limits are explicit',()=>{
 reject(()=>parseRequest(req({name:'Player'},'text/plain'),'profile'),415);
 reject(()=>parseRequest(req([],undefined),'me'),400);
 reject(()=>parseRequest(req({name:'Player'},undefined,Buffer.alloc(16001)),'profile'),413);
 reject(()=>parseRequest(req({name:'Player',extra:1}),'profile'),400);
 reject(()=>parseRequest(req({}),'unknown'),404);
});
test('recognizes bounded bearer format without authenticating',()=>{
 assert.equal(readToken('Bearer abc.def.ghi'),'abc.def.ghi');
 assert.equal(readToken('Bearer abc.def.'),'abc.def.');
 assert.equal(readToken('Token abc.def.ghi'),undefined);
 assert.equal(readToken('Bearer '+ 'a'.repeat(8201)+'.def.ghi'),undefined);
});
test('startup hydration is opt-in and preserves legacy request shapes',()=>{
 for(const body of [{includeCatalog:true},{includeCatalog:false,compact:true}])
  assert.deepEqual(parseRequest(req(body),'session-bootstrap'),body);
 for(const body of [{withCatalog:true},{compact:true},{compact:true,withCatalog:true}])
  assert.deepEqual(parseRequest(req(body),'home-data'),body);
 reject(()=>parseRequest(req({withCatalog:'yes'}),'home-data'),400);
 reject(()=>parseRequest(req({}),'session-bootstrap'),400);
});
test('distinguishes internal errors and cost buckets',()=>{
 const upstream=new Error('Private details from upstream');upstream.status=404;
 assert.deepEqual(errorResponse(upstream),{status:500,message:'Server error'});
 assert.deepEqual(errorResponse(new RequestError('Try again',429,5)),{status:429,message:'Try again',retryAfter:5});
 assert.deepEqual(parseRequest(req({}),'home-data'),{});
 reject(()=>parseRequest(req({uid:'other'}),'home-data'),400);
 assert.equal(quotaScope('home-data'),'summary');
 assert.equal(quotaScope('me'),'summary');assert.equal(quotaScope('draft-generate'),'studio');assert.equal(quotaScope('chat-send'),'mutate');
 assert.ok(quotas.studio<quotas.summary&&quotas.summary<quotas.read);
});

test('MOG publication and admin review fields are explicit',()=>{
 const submit={projectId:'project_1',version:2,title:'Board game',description:'A game for two players',categoryId:'strategy'};assert.deepEqual(parseRequest(req(submit),'mog-submit'),submit);
 reject(()=>parseRequest(req({...submit,version:0}),'mog-submit'),400);
 reject(()=>parseRequest(req({projectId:'project_1',version:2}),'mog-submit'),400);
 reject(()=>parseRequest(req({...submit,categoryId:'unknown'}),'mog-submit'),400);
 reject(()=>parseRequest(req({...submit,title:'x'.repeat(81)}),'mog-submit'),400);
 reject(()=>parseRequest(req({...submit,description:'x'.repeat(301)}),'mog-submit'),400);
 reject(()=>parseRequest(req({...submit,ownerUid:'other'}),'mog-submit'),400);
 const review={id:'submission_1',status:'Under Review'};assert.deepEqual(parseRequest(req(review),'mog-review'),review);
 assert.deepEqual(parseRequest(req({...review,status:'Rejected',feedback:'Not ready'}),'mog-review'),{...review,status:'Rejected',feedback:'Not ready'});
 reject(()=>parseRequest(req({...review,status:'Published'}),'mog-review'),400);
 reject(()=>parseRequest(req({...review,feedback:'x'.repeat(401)}),'mog-review'),400);
 assert.equal(requiresAdmin('mog-review'),true);assert.equal(requiresAdmin('mog-review-list'),true);assert.equal(requiresAdmin('mog-review-source'),true);
 assert.equal(quotaScope('mog-publications'),'read');assert.equal(quotaScope('mog-submit'),'mutate');assert.equal(quotaScope('mog-review'),'mutate');
});

test('initial saved page preserves time ordering and cursor',async()=>{
 const {readPage,decodeCursor}=require('./pagination.cjs');const operations=[];const rows=Array.from({length:21},(_,i)=>({id:'game'+i,get:key=>key==='time'?100-i:undefined}));const q={orderBy(...args){operations.push(args);return this},limit(n){assert.equal(n,21);return this},async get(){return {docs:rows}}};const result=await readPage(q,{section:'saved',limit:20},'docId');assert.deepEqual(operations,[['time','desc'],['docId','desc']]);assert.equal(result.docs.length,20);assert.deepEqual(decodeCursor('saved',result.nextCursor),{id:'game19',time:81});
});

test('profile mutation fields are allowlisted and identity is server controlled',()=>{assert.deepEqual(parseRequest(req({firstName:'A',lastName:'B',username:'alice'}),'profile-edit'),{firstName:'A',lastName:'B',username:'alice'});reject(()=>parseRequest(req({firstName:'A',lastName:'B',uid:'other'}),'profile-edit'),400);reject(()=>parseRequest(req({jpeg:'',userId:'other'}),'profile-avatar-set'),400);reject(()=>parseRequest(req({jpeg:'A'.repeat(12001)}),'profile-avatar-set'),400);assert.deepEqual(parseRequest(req({userId:'a'}),'profile-overview'),{userId:'a'});});

test('direct message routes constrain payloads and reject injected sender identity',()=>{const base={userId:'peer',operationId:'op',type:'text',text:'hello'};assert.deepEqual(parseRequest(req(base),'dm-send'),base);reject(()=>parseRequest(req({...base,senderUid:'other'}),'dm-send'),400);reject(()=>parseRequest(req({...base,gameId:'sudoku'}),'dm-send'),400);reject(()=>parseRequest(req({...base,type:'game_card'}),'dm-send'),400);assert.deepEqual(parseRequest(req({userId:'peer',operationId:'share',type:'game_card',gameId:'sudoku'}),'dm-send').gameId,'sudoku');assert.deepEqual(parseRequest(req({userId:'peer',direction:'latest'}),'dm-list').direction,'latest');reject(()=>parseRequest(req({userId:'peer',direction:'after'}),'dm-list'),400);reject(()=>parseRequest(req({userId:'peer',direction:'latest',cursor:'x'}),'dm-list'),400);assert.equal(quotaScope('dm-list'),'read');});

test('call API accepts only server-recognized fields and explicit call answer',()=>{const start={userId:'peer',operationId:'op',type:'video'};assert.deepEqual(parseRequest(req(start),'call-start'),start);reject(()=>parseRequest(req({...start,room:'custom'}),'call-start'),400);reject(()=>parseRequest(req({userId:'peer',callId:'id'}),'call-answer'),400);assert.equal(quotaScope('call-current'),'callstatus');});

test('catalog launch version is optional for legacy clients and creator games, but remains validated when present',()=>{
 const req=body=>({get:()=> 'application/json',body});
 const gameId='mog-'+ 'f'.repeat(64);
 assert.deepEqual(parseRequest(req({gameId}),'catalog-detail'),{gameId});
 assert.deepEqual(parseRequest(req({gameId:'chess',knownVersionId:'1'}),'catalog-detail'),{gameId:'chess',knownVersionId:'1'});
 assert.throws(()=>parseRequest(req({gameId,knownVersionId:'../other'}),'catalog-detail'),{status:400});
 assert.throws(()=>parseRequest(req({knownVersionId:'1'}),'catalog-detail'),{status:400});
});
