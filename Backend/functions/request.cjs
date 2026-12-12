'use strict';
const {SECTIONS,decodeCursor}=require('./pagination.cjs');
const MAX_BODY=16000;
class RequestError extends Error {
 constructor(message,status=400,retryAfter){super(message);this.status=status;this.retryAfter=retryAfter;}
}
function deny(message,status){throw new RequestError(message,status);}
const uid=x=>typeof x==='string'&&/^[0-9A-Za-z_-]{1,128}$/.test(x);
const txt=max=>x=>typeof x==='string'&&x.length<=max&&Boolean(x.trim());
const bool=x=>typeof x==='boolean';
const int=x=>Number.isSafeInteger(x)&&x>=0;
const level=x=>Number.isSafeInteger(x)&&x>=1&&x<=3;
const scope={userId:uid,groupId:uid};
const routes=Object.freeze(Object.assign(Object.create(null),{
 'verified-game-status':{},
 'verified-play-start':{gameId:uid,operationId:uid},
 'verified-play-input':{gameId:uid,sessionId:uid,index:n=>Number.isSafeInteger(n)&&n>=0&&n<160},
 'verified-play-finish':{gameId:uid,sessionId:uid,proof:x=>Boolean(x)&&Object.getPrototypeOf(x)===Object.prototype},
 'verified-points-claim':{},
 'game-unpublish':{gameId:uid},'game-draft':{gameId:uid},'game-delete':{gameId:uid},'game-republish':{gameId:uid},'game-drafts':{},
 'wallet-summary':{},'referral-register':{code:uid},'referral-qualify':{},'math-start':{difficulty:x=>['easy','medium','hard'].includes(x)},'math-claim':{sessionId:uid,answers:x=>Array.isArray(x)&&x.length===10&&x.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=625)},'mog-status':{},'mog-diagnostics':{},'mog-list':{},'mog-version':{projectId:uid,version:x=>Number.isSafeInteger(x)&&x>0&&x<=10000},'mog-recover':{},'mog-build':{operationId:uid,projectId:uid,expectedVersion:x=>Number.isSafeInteger(x)&&x>=0&&x<10000,mode:x=>['generate','refine','major'].includes(x),provider:x=>['gemini','janus-fast','janus-pro'].includes(x),prompt:txt(2400)},'mog-template-draft':{operationId:uid,declaration:x=>Boolean(x)&&Object.getPrototypeOf(x)===Object.prototype},'mog-submit':{coverJpeg:x=>typeof x==='string'&&x.length<=12000,projectId:uid,version:x=>Number.isSafeInteger(x)&&x>0&&x<=10000,title:txt(80),description:txt(300),categoryId:x=>['arcade','puzzle','strategy','hidden','numbers','word'].includes(x)},'mog-submissions':{},'mog-review-list':{},'mog-review-source':{id:uid},'mog-review':{id:uid,status:x=>['Under Review','Approved','Rejected'].includes(x),feedback:x=>typeof x==='string'&&x.length<=400},'mog-publications':{},'mog-publication-source':{id:uid},
 'session-bootstrap':{includeCatalog:bool,compact:bool}, 'onboarding-status':{}, 'home-data':{withCatalog:bool,compact:bool}, 'onboarding-complete':{username:txt(24),firstName:txt(60),lastName:txt(60),bio:x=>typeof x==='string'&&x.length<=300},
 me:{friendNames:bool,compact:bool}, 'account-page':{section:x=>SECTIONS.includes(x),limit:x=>Number.isSafeInteger(x)&&x>=1&&x<=50,cursor:x=>typeof x==='string'&&x.length<=256,friendNames:bool}, profile:{name:txt(36)}, 'profile-edit':{username:txt(24),firstName:txt(60),lastName:txt(60),bio:x=>typeof x==='string'&&x.length<=300}, 'catalog-page':{ownerUid:uid,limit:x=>Number.isSafeInteger(x)&&x>=1&&x<=25,cursor:x=>typeof x==='string'&&x.length<=512}, 'catalog-detail':{gameId:uid,knownVersionId:uid}, 'catalog-by-ids':{gameIds:x=>Array.isArray(x)&&x.length>=1&&x.length<=25&&x.every(uid)}, 'profile-overview':{userId:uid}, 'profile-follow-page':{userId:uid,section:x=>['followers','following'].includes(x),limit:x=>Number.isSafeInteger(x)&&x>=1&&x<=50,cursor:x=>typeof x==='string'&&x.length<=256}, 'profile-avatar-set':{jpeg:x=>typeof x==='string'&&x.length<=12000}, 'saved-set':{gameId:uid,saved:bool}, search:{userId:uid}, 'search-username':{username:txt(25)}, 'follow-page':{section:x=>['followers','following'].includes(x),limit:x=>Number.isSafeInteger(x)&&x>=1&&x<=50,cursor:x=>typeof x==='string'&&x.length<=256}, 'follow-status':{userId:uid}, 'follow-set':{userId:uid,following:bool}, 'friend-request':{userId:uid}, 'friend-decision':{id:uid,accept:bool}, 'friend-change':{id:uid,action:x=>['cancel','remove'].includes(x)},
 'call-current':{},'call-history':{userId:uid},'call-start':{userId:uid,operationId:uid,type:x=>['audio','video'].includes(x)},'call-answer':{userId:uid,callId:uid,accept:bool},'call-end':{userId:uid,callId:uid,failed:bool},'call-media-ready':{userId:uid,callId:uid},'call-token':{userId:uid,callId:uid},
 'dm-inbox':{cursor:uid},'dm-list':{userId:uid,direction:x=>['latest','before','after'].includes(x),cursor:x=>typeof x==='string'&&x.length<=256},'dm-send':{userId:uid,operationId:uid,type:x=>['text','game_card'].includes(x),text:txt(500),gameId:uid},'dm-read':{userId:uid,messageId:uid},
 'group-create':{title:txt(45),members:x=>Array.isArray(x)&&x.length<=4&&x.every(uid)}, 'chat-send':{...scope,text:txt(500)}, 'chat-list':scope,
 'meeting-list':scope,'meeting-create':{...scope,title:txt(60),when:int}, 'meeting-rsvp':{...scope,id:uid,attend:bool}, 'story-post':{text:txt(150),gameId:uid},stories:{},
 'apply-creator':{note:txt(400),portfolioUrl:x=>typeof x==='string'&&x.length<=2048},'creator-status':{},'admin-list':{},'admin-creator':{userId:uid,approve:bool,reviewNotes:x=>typeof x==='string'&&x.length<=400}, 'draft-generate':{groupId:uid,prompt:txt(400),revision:int},'draft-submit':{groupId:uid},
 'draft-review':{id:uid,status:x=>['Under Review','Approved','Rejected'].includes(x)},'my-games':{},published:{},'puzzle-start':{level},
 'puzzle-claim':{level,session:x=>typeof x==='string'&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(x),moves:x=>Array.isArray(x)&&x.length>0&&x.length<=200&&x.every(Number.isSafeInteger)}
}));
const optional=new Set(['withCatalog','failed','bio','groupId','level','revision','accept','approve','members','friendNames','compact','limit','cursor','portfolioUrl','reviewNotes','feedback']);
const adminRoutes=new Set(['admin-list','admin-creator','draft-review','mog-review-list','mog-review-source','mog-review']);
function requiresAdmin(path){return adminRoutes.has(path);}
function parsePath(value){return typeof value==='string'&&value.match(/^\/(?:api\/online\/)?([a-z-]{1,44})\/?$/)?.[1]||'';}
function parseRequest(req,path){
 if(!Object.hasOwn(routes,path))deny('Not found',404);
 if(req.rawBody?.length>MAX_BODY)deny('Request too large',413);
 if(!/^application\/json(?:\s*;|\s*$)/i.test(req.get('content-type')||''))deny('Send application/json',415);
 const body=req.body;
 if(!body||Object.getPrototypeOf(body)!==Object.prototype)deny('Send an object');
 if(!req.rawBody&&Buffer.byteLength(JSON.stringify(body))>MAX_BODY)deny('Request too large',413);
 const fields=routes[path];
 for(const key of Object.keys(body))if(!Object.hasOwn(fields,key)||!fields[key](body[key]))deny('Invalid request fields');
 const isConversation=Object.hasOwn(fields,'groupId')&&Object.hasOwn(fields,'userId');
 if(isConversation&&(Number(Object.hasOwn(body,'groupId'))+Number(Object.hasOwn(body,'userId'))!==1))deny('Choose one conversation');
 for(const key of Object.keys(fields))if(!optional.has(key)&&!(path==='profile-edit'&&key==='username')&&!(path==='catalog-page'&&key==='ownerUid')&&!(path==='catalog-detail'&&key==='knownVersionId')&&!(path==='mog-build'&&key==='projectId')&&!(path==='mog-submit'&&key==='coverJpeg')&&!(path==='dm-send'&&['text','gameId'].includes(key))&&!(isConversation&&key==='userId')&&!Object.hasOwn(body,key))deny('Missing request fields');
 if(path==='call-answer'&&!Object.hasOwn(body,'accept'))deny('Missing call decision');
 if(path==='dm-list'&&((body.direction==='latest')===Object.hasOwn(body,'cursor')))deny('Invalid message page');
 if(path==='dm-send'&&((body.type==='text')!==Object.hasOwn(body,'text')||(body.type==='game_card')!==Object.hasOwn(body,'gameId')))deny('Invalid message payload');
 if((path==='account-page'||path==='follow-page'||path==='profile-follow-page')&&Object.hasOwn(body,'cursor')&&!decodeCursor(body.section,body.cursor))deny('Invalid page cursor');
 return body;
}
function readToken(header){return typeof header==='string'&&header.length<=8200?header.match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*)$/i)?.[1]:undefined;}
const quotas=Object.freeze({read:90,summary:20,mutate:50,studio:12,providercheck:2,callstatus:12,verifiedplay:65});
const heavy=new Set(['game-drafts','account-page','my-games','published','search','search-username','follow-status','follow-page','creator-status','profile-overview','profile-follow-page','profile-avatar','catalog-page','catalog-detail','catalog-by-ids','chat-list','dm-inbox','dm-list','call-history','meeting-list','mog-submissions','mog-publications','mog-publication-source','mog-review-list','mog-review-source']);
const summary=new Set(['me','session-bootstrap','home-data','stories','admin-list']);
function quotaScope(path){return path.startsWith('verified-play-')?'verifiedplay':path==='call-current'?'callstatus':path==='mog-diagnostics'?'providercheck':['draft-generate','mog-build','mog-template-draft'].includes(path)?'studio':summary.has(path)?'summary':heavy.has(path)?'read':'mutate';}
function errorResponse(err){
 if(!(err instanceof RequestError))return {status:500,message:'Server error'};
 return {status:err.status,message:err.message,retryAfter:err.retryAfter};
}
module.exports={deny,RequestError,errorResponse,parsePath,parseRequest,readToken,requiresAdmin,quotaScope,quotas};
