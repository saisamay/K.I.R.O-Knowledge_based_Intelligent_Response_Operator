'use strict';
(()=>{
// A missing backend-mode script must never fall through to offline sign-in.
if(document.getElementById('startup')?.dataset.failed||typeof window.KiroHosted!=='boolean')return;
const $=s=>document.querySelector(s), auth=window.KiroAuth, screen=$('#screen'), userDialog=$('#game-dialog'), engine=window.RunnerConfig, sdk=window.PreviewGameSDK;
const legacy=window.ARC_GAMES||[];
const built=window.ARC_GAMES_V2||legacy;
const staticPrefix=document.querySelector('meta[name="kiro-static"]')?.content||'';
const savedCatalog=new Map(), withdrawnGames=new Set();
const lookup=id=>withdrawnGames.has(id)?null:games.find(g=>g.id===id)||savedCatalog.get(id)||(!auth.hosted?legacy.find(g=>g.id===id):null)||null;
function catalogGame(row){if(row?.source==='creator'&&/^isolated-mog:[a-f0-9]{64}$/.test(row.runtimeEntry||''))return {id:row.id,title:row.title,description:row.description,genre:row.genre,icon:row.icon,color:row.color,categoryId:row.categoryId,creator:row.creatorUsername,ownerUid:row.ownerUid,publishedAt:row.publishedAt,playCount:row.playCount,activeVersionId:row.activeVersionId,thumbnailUrl:safeCoverUrl(row.thumbnailUrl),canonical:true,mogVerified:row.verifiedCreator===true,mogPublication:row.runtimeEntry.slice('isolated-mog:'.length)};const engine=built.find(g=>g.id===row?.id);if(!engine||row.runtimeEntry!=='bundled-v2:'+row.id||engine.engine!=='v2')return null;return {...engine,title:row.title,description:row.description,genre:row.genre,icon:row.icon,color:row.color,categoryId:row.categoryId,creator:row.creatorUsername,ownerUid:row.ownerUid,publishedAt:row.publishedAt,playCount:row.playCount,activeVersionId:row.activeVersionId,canonical:true};}
const catalogGames=rows=>(rows||[]).filter(row=>!withdrawnGames.has(row?.id)).map(catalogGame).filter(Boolean);
const mergeGames=(...lists)=>[...new Map(lists.flat().filter(g=>!withdrawnGames.has(g.id)).map(g=>[g.id,g])).values()];
const legacyCommunity=rows=>(rows||[]).map(row=>fromGame(row.config,row.id,row.creatorName||'Community'));
async function catalogPage(ownerUid,cursor){return api('catalog-page',{limit:20,...(ownerUid?{ownerUid}:{}),...(cursor?{cursor}:{})});}
let authPane=null, accessEpoch=0,homePromise=null,authBusy=false;
const loginMetrics={};window.KiroLoginMetrics=loginMetrics;
let debugStartup=false;
try{debugStartup=localStorage.getItem('kiro:debug:startup')==='1'}catch{}
if(debugStartup){
 performance.mark('kiro:js-ready');
 if(window.PerformanceObserver?.supportedEntryTypes?.includes('longtask')){
  new PerformanceObserver(list=>{
   for(const entry of list.getEntries())console.debug('Kiro long task ms',Math.round(entry.startTime),Math.round(entry.duration));
  }).observe({type:'longtask',buffered:true});
 }
}
function measure(name,start){
 loginMetrics[name]=Math.round(performance.now()-start);
 if(!debugStartup)return;
 try{
  performance.measure('kiro:'+name,{start,end:performance.now()});
  console.debug('Kiro timing',name,loginMetrics[name]);
  if(name==='interactiveHomeMs'||name==='restoreMs'){
   const resources=performance.getEntriesByType('resource');
   console.debug('Kiro resources [start ms, duration ms, bytes]',JSON.stringify(
    resources.map(r=>[Math.round(r.startTime),Math.round(r.duration),r.transferSize])));
  }
 }catch{}
}
const cache=window.KiroContentCache;
const deferStartupContent=true;
const compactHomeSync=true;
let authState='initializing',sessionUid=null,interactiveFrom=0;
function setStartupPresentation(mode){
 const startup=$('#startup'),welcome=mode==='welcome';
 startup.dataset.presentation=welcome?'welcome':'loading';
 startup.querySelector('.startup-tagline').textContent=welcome?'Welcome back':'Your world of play, getting ready.';
 startup.querySelector('.startup-message').textContent=welcome?'Getting your feed ready…':'Loading essentials…';
 startup.querySelector('.startup-detail').textContent=welcome?'Just a moment.':'Getting everything ready for you.';
}
function reportSystemBars(){
 try{
  if(typeof window.gameHost?.postMessage!=='function')return;
  window.gameHost.postMessage(JSON.stringify({type:'shell:system-bars',mode:authState==='authenticated'&&userDialog.hidden?'normal':'immersive'}));
  // MainActivity is the only host injecting gameHost. Keep older installed
  // shells on the same spacing when their hosted content updates.
  document.documentElement.dataset.kiroShellInsets='native';
 }catch{}
}
window.KiroSyncSystemBars=(nativeOwnsInsets=false)=>{
 if(nativeOwnsInsets===true)document.documentElement.dataset.kiroShellInsets='native';
 reportSystemBars();
};
function setAuthState(next){
 authState=next;document.documentElement.dataset.authState=next;
 const waiting=next==='initializing'||next==='restoring';
 if(!waiting)$('#startup-retry').hidden=true;
 $('#startup').hidden=!waiting;$('#login').hidden=waiting||next==='authenticated';$('#shell').hidden=next!=='authenticated';
 reportSystemBars();
}
const mfaChoice=new Set();
let games=auth.hosted?[]:[...built], user=null, verificationPane=null, d=null, route='home', authMode='login', selected='solo', group='', model=null, pending=null, liveView=0, playActive, playData, seq=0, playLeft=false, feedPos=0;
const el=(tag,txt,cls)=>{const x=document.createElement(tag);if(txt)x.textContent=txt;if(cls)x.className=cls;return x};
const b=(text,fn,cls)=>{const x=el('button',text,cls);x.type='button';x.onclick=async()=>{try{await fn()}catch(e){message(e.message,true)}};return x};
const a=(text,url)=>{const x=el('a',text,'link');x.href=url;return x};
const defaults=()=>({saved:[],liked:[],counts:{},played:{},best:{},coins:0,wins:[],drafts:{},made:[],groups:[],creator:'not_applied'});
const backing=()=> 'afterglow:profile:v2:'+user.uid;
const write=()=>{if(!user||!d)return;try{localStorage.setItem(backing(),JSON.stringify(auth.hosted?{liked:d.liked,counts:d.counts,played:d.played,best:d.best,wins:d.wins}:d))}catch{status('This device could not save your progress.')}};
function status(text=''){const bar=$('#app-status');bar.textContent=text;bar.hidden=!text}
function restore(){
 try{
  const raw=JSON.parse(localStorage.getItem(backing())||'{}'), clean=defaults();
  const allowed=auth.hosted?new Set(['liked','counts','played','best','wins']):null;
  for(const [k,v] of Object.entries(clean)){
   if(allowed&&!allowed.has(k))continue;
   const val=raw?.[k];
   if(Array.isArray(v)?Array.isArray(val):v!==null&&typeof v==='object'?val&&typeof val==='object'&&!Array.isArray(val):typeof v===typeof val)clean[k]=val;
  }
  if(!auth.hosted&&Array.isArray(raw?.ledger))clean.ledger=raw.ledger;
  return clean;
 }catch{return defaults()}
}
function reloadKiro(){
 if(typeof window.gameHost?.postMessage==='function'){
  try{window.gameHost.postMessage(JSON.stringify({type:'shell:reload'}));return;}catch{}
 }
 location.reload();
}
const api=(p,body)=>auth.api(p,body);
let verifiedStatusMemo=null;
// Eligibility only controls the UI. The server still rechecks the account,
// active game version and proof on every verified start/claim.
function getVerifiedGameStatus(){
 if(!auth.hosted||!user)return Promise.resolve(null);
 const uid=user.uid,epoch=accessEpoch,now=Date.now();
 const prior=verifiedStatusMemo;
 if(prior?.uid===uid&&prior.epoch===epoch){
  if(prior.task)return prior.task;
  if(prior.at&&now-prior.at<45000)return Promise.resolve(prior.value);
 }
 const memo={uid,epoch,task:null,at:0,value:null};
 verifiedStatusMemo=memo;
 memo.task=api('verified-game-status',{}).then(value=>{
  if(verifiedStatusMemo!==memo||accessEpoch!==epoch||user?.uid!==uid)return null;
  if(!Array.isArray(value?.games)){verifiedStatusMemo=null;return null;}
  memo.at=Date.now();memo.value=value;return value;
 },()=>{if(verifiedStatusMemo===memo)verifiedStatusMemo=null;return null;}).finally(()=>{memo.task=null});
 return memo.task;
}

const message=(text,err=false)=>{const n=!userDialog.hidden?$('#game-action-notice'):$('#notice');if(n){n.textContent=text;n.classList.toggle('error',err)}else status(text)};
const gameName=cfg=>({neon:'Neon',forest:'Forest',ice:'Ice',sunset:'Sunset'}[cfg?.theme]||'Creator')+' Run';
function wrap(...items){const n=el('div','','wrap');n.append(...items);screen.replaceChildren(n);return n}
function control(kind,label){const x=el(kind);x.setAttribute('aria-label',label);return x}
const routes=new Set(['home','scroll','discover','saved','profile','mog','inbox']);
const pageStack=[];
const pagePositions=new Map();
let nativeNavigation=false,nativeGameShare=false;
window.KiroUsesWebNavigation=true;
window.KiroEnableNativeGameShare=()=>{nativeGameShare=typeof window.gameHost?.postMessage==='function'};
const gameActionLocks=new Map();
let nativePhoto=false,photoResult=null;
window.KiroEnableNativePhoto=()=>{nativePhoto=true;};
window.KiroAvatarPhotoResult=(jpeg,error)=>{
 const callback=photoResult;photoResult=null;callback?.(jpeg,error);
};
let profilePanel='published',profilePeer=null,profileState=null,profileStateAt=0,profileTicket=0;
let profileActivityFrom='published',profileListReturn=null,profileListName=null;
const followPanels=['followers','following'];
function capturePage(){
 const scroll=route==='scroll'?($('.game-feed')?.scrollTop??feedPos):screen.scrollTop;
 return {route,scroll};
}
function showPage(next,position=0){
 route=next;
 if(next==='scroll')feedPos=position;
 if(next==='profile'){profileListReturn=null;if(profilePeer){profilePeer=null;profilePanel='published';profileTicket++;}}
 screen.scrollTop=0;
 render();
 if(next!=='scroll')screen.scrollTop=position;
}
function notifyNative(){
 if(nativeNavigation){try{window.gameHost.postMessage(JSON.stringify({type:'shell:route',route:user&&userDialog.hidden?route:''}));}catch{nativeNavigation=false;document.documentElement.classList.remove('kiro-native')}}
}
window.KiroEnableNativeNavigation=()=>{
 if(typeof window.gameHost?.postMessage!=='function')return;
 nativeNavigation=!window.KiroUsesWebNavigation;notifyNative();
};
window.KiroNavigate=next=>{
 if(routes.has(next)&&userDialog.hidden)go(next);
};
window.KiroBack=()=>{
 if(calls.back())return true;
 if(socialSheet){closeSocialSheet();return true;}
 if(route==='inbox'&&dmPeer&&userDialog.hidden){dmPeer=null;showDirectInbox();return true;}
 if(!userDialog.hidden){const chat=document.getElementById('kiro-game-chat');if(chat){chat.remove();return true;}return closeGame();}
 if(!user){
  if(authPane?.authBack){authPane.authBack();return true}
  if(authMode==='signup'){authMode='login';authForm();return true}
  return false;
 }
 if(route==='mog'&&studioPublishBack?.())return true;
 if(route==='profile'&&(profilePeer||profileListReturn||profilePanel!=='published')){backFromProfileDetail();return true;}
 const previous=pageStack.pop();
 if(!previous)return false;
 const here=capturePage();pagePositions.set(here.route,here.scroll);
 showPage(previous.route,previous.scroll);
 return true;
};
function visibility(){
 notifyNative();
 setAuthState(user?'authenticated':'signed-out');
 $('#auth-mode').textContent=auth.hosted?'':'Offline preview account. Use a test password, not one you use elsewhere.';
 $('#auth-mode').hidden=auth.hosted;
}
function sizeAuthViewport(){
 const login=$('#login');
 const height=window.visualViewport?.height||window.innerHeight;
 if(height>0){
  login.style.setProperty('--auth-viewport',height+'px');
  login.toggleAttribute('data-short',height<=600);
 }
}
window.visualViewport?.addEventListener('resize',sizeAuthViewport);
window.addEventListener('resize',sizeAuthViewport);
function setPasswordVisibility(visible){
 const password=$('#password'),toggle=$('#auth-visibility');
 password.type=visible?'text':'password';
 toggle.setAttribute('aria-pressed',String(visible));
 toggle.setAttribute('aria-label',visible?'Hide password':'Show password');
 toggle.replaceChildren(icon(visible?'eyeOff':'eye'));
 toggle.hidden=!password.value;
}
$('#password').addEventListener('input',()=>{
 if(!$('#password').value)setPasswordVisibility(false);
 else $('#auth-visibility').hidden=false;
});
$('#auth-visibility').onclick=()=>setPasswordVisibility($('#password').type==='password');
function authForm(){
 sizeAuthViewport();
 setPasswordVisibility(false);
 $('#auth-form').dataset.mode=authMode;
 $('#login-title').textContent=authMode==='signup'?'Create your account':'Log in';
 $('#auth-submit').textContent=authMode==='signup'?'Sign up':'Log in';
 $('#auth-toggle').textContent=authMode==='signup'?'Log in':'Sign up';
 $('#auth-switch-copy').textContent=authMode==='signup'?'Have an account?':'Don’t have an account?';
 $('#auth-tagline').hidden=authMode!=='signup';
 const show=authMode==='signup',showName=show&&!auth.hosted;
 $('#name-field').hidden=!showName;$('#account-name').required=showName;$('#auth-back').hidden=true;
 $('#password').autocomplete=show?'new-password':'current-password';
 $('#auth-error').textContent='';delete $('#auth-error').dataset.tone;
 $('#auth-reset').hidden=show||!auth.hosted;
}
$('#auth-back').onclick=()=>{if(authMode==='signup'){authMode='login';authForm()}};
$('#auth-reset').onclick=()=>recoveryPane($('#email').value);
$('#auth-toggle').onclick=()=>{authMode=authMode==='signup'?'login':'signup';authForm()};
$('#auth-form').onsubmit=async e=>{
 e.preventDefault();if(authBusy)return;authBusy=true;const start=performance.now();interactiveFrom=start;Object.keys(loginMetrics).forEach(k=>delete loginMetrics[k]);const submit=$('#auth-submit'),toggle=$('#auth-toggle'),reset=$('#auth-reset');submit.disabled=toggle.disabled=reset.disabled=true;submit.setAttribute('aria-busy','true');submit.textContent=authMode==='signup'?'Creating account…':'Signing in…';$('#auth-error').textContent='';delete $('#auth-error').dataset.tone;
 try{const next=await auth.open(authMode,$('#email').value,$('#password').value,$('#account-name').value);measure('firebaseMs',start);$('#password').value='';setPasswordVisibility(false);await access(next)}
 catch(err){ const s=err.code||'';$('#auth-error').dataset.tone='error';$('#auth-error').textContent=s.includes('invalid-credential')?'Email or password is incorrect.':s.includes('email-already')?'This email is already registered.':err.message; }
 finally{authBusy=false;submit.disabled=toggle.disabled=reset.disabled=false;submit.setAttribute('aria-busy','false');submit.textContent=authMode==='signup'?'Sign up':'Log in'}
};
function clearVerificationPane(){
 if(authPane){authPane.dispose?.();authPane.remove();authPane=null;$('#auth-form').hidden=false;$('#auth-form').style.removeProperty('display');}

 if(!verificationPane)return;
 verificationPane.dispose();verificationPane.element.remove();verificationPane=null;
 $('#auth-form').hidden=false;$('#login').setAttribute('aria-labelledby','login-title');
}
function verifyEmailPane(account){
 setAuthState('email-verification');
 const login=$('#login'), form=$('#auth-form');
 login.hidden=false;$('#shell').hidden=true;form.hidden=true;form.style.display='none';
 login.setAttribute('aria-labelledby','verify-title');
 verificationPane=window.KiroEmailVerificationUI.mount({
  titleId:'verify-title',email:account.email,initialStatus:account.verificationSent,delivery:account.verificationDelivery,
  async check(){const next=await auth.checkVerification();if(!next||next.verified){await access(next);return true}return false},
  resend:()=>auth.resendVerification(),change:async()=>{await auth.close();await access(null)}
 });
 login.append(verificationPane.element);
}
function authField(label,type='text',max=60){
 const box=el('label','','auth-field');
 const input=el('input');input.type=type;input.maxLength=max;input.placeholder=' ';input.required=true;input.setAttribute('aria-label',label);
 box.append(input,el('span',label));
 return {box,input};
}
function authFeedback(){
 const p=el('p','','auth-status');p.setAttribute('role','status');p.setAttribute('aria-live','polite');return p;
}
function setFeedback(p,text,tone=''){
 p.textContent=text;
 if(tone)p.dataset.tone=tone;else delete p.dataset.tone;
}
// Common locked Figma step header (21:46, 21:74, 21:105).
// Back never bypasses an account gate; each caller supplies its safe action.
function figmaAuthStep(pane,title,back){
 pane.classList.add('figma-auth-step');
 const header=el('header','','figma-step-header');
 back.className='figma-step-back';back.textContent='';back.setAttribute('aria-label','Go back');
 header.append(back,el('h1',title,'figma-step-title'));
 const body=el('div','','figma-step-body'),actions=el('div','','figma-step-actions');
 pane.replaceChildren(header,body,actions);
 return {body,actions};
}
function recoveryPane(prefill=''){
 setAuthState('password-recovery');
 clearVerificationPane();
 const form=$('#auth-form');form.hidden=true;form.style.display='none';$('#login').hidden=false;$('#shell').hidden=true;
 const pane=el('section','','auth-pane auth-recovery');authPane=pane;
 const back=el('button','←','auth-back');back.type='button';back.setAttribute('aria-label','Back to login');
 const goBack=()=>{if(authPane!==pane)return;clearVerificationPane();authMode='login';authForm()};
 back.onclick=goBack;
 const {body,actions}=figmaAuthStep(pane,'Reset password',back);
 body.append(el('h2','Find your account','figma-step-heading'),el('p','Enter the email associated with your Kiro account.','figma-step-description'));
 const {box,input}=authField('Email address','email',160);input.autocomplete='email';input.value=prefill||'';body.append(box);
 body.append(el('p','If the account exists, you will receive password reset instructions.','figma-step-note'));
 const feedback=authFeedback();body.append(feedback);
 const submit=el('button','Send reset link','auth-primary');submit.type='button';actions.append(submit);
 const cancel=el('button','Back to login','auth-secondary');cancel.type='button';cancel.onclick=goBack;actions.append(cancel);
 const send=async()=>{
  if(authPane!==pane)return;
  setFeedback(feedback,'');
  if(!input.value.trim()||!input.checkValidity()){setFeedback(feedback,'Enter the email address for your account.','error');input.focus();return}
  submit.disabled=cancel.disabled=true;submit.setAttribute('aria-busy','true');submit.textContent='Sending…';
  try{await auth.reset(input.value.trim());if(authPane!==pane)return;setFeedback(feedback,'If that address has a Kiro account, check its inbox for a reset link.','success');submit.textContent='Email sent'}
  catch(e){if(authPane!==pane)return;setFeedback(feedback,e.message||'Could not send the reset link. Check your connection and try again.','error');submit.textContent='Send reset link'}
  finally{submit.disabled=cancel.disabled=false;submit.setAttribute('aria-busy','false')}
 };
 submit.onclick=send;
 input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();send()}});
 $('#login').append(pane);
}
function gate(title,description){
 clearVerificationPane();
 const form=$('#auth-form');form.hidden=true;form.style.display='none';$('#login').hidden=false;$('#shell').hidden=true;
 const pane=el('section','','auth-pane auth-gate');authPane=pane;pane.append(el('p','Kiro','wordmark'),el('h1',title),el('p',description));$('#login').append(pane);
 const feedback=authFeedback();
 const input=(label,type='text',max=60)=>{const {box,input}=authField(label,type,max);pane.append(box);return input};
 const action=(label,fn,kind='primary',onError)=>{const btn=el('button',label,'auth-'+kind);btn.type='button';btn.onclick=async()=>{if(authPane!==pane||btn.disabled)return;const buttons=[...pane.querySelectorAll('button')];buttons.forEach(x=>x.disabled=true);btn.setAttribute('aria-busy','true');setFeedback(feedback,'');try{await fn()}catch(e){if(authPane===pane){setFeedback(feedback,e.message||'Try again.','error');onError?.(e)}}finally{buttons.forEach(x=>x.disabled=false);btn.setAttribute('aria-busy','false')}};pane.append(btn);return btn};
 const cancel=()=>action('Sign out / change account',async()=>{await auth.cancelTotp();await auth.close();await access(null)},'text');
 pane.append(feedback);return {pane,input,action,cancel,feedback};
}
function totpStep(g,kind,backAction){
 const back=el('button');back.type='button';
 const layout=figmaAuthStep(g.pane,'Two-factor authentication',back);
 g.pane.classList.add('totp-step','totp-'+kind);
 back.onclick=()=>{if(authPane===g.pane&&!g.pane.querySelector('[aria-busy=true]'))backAction()};
 g.pane.authBack=()=>back.click();
 return layout;
}
function totpIcon(name,alt=''){
 const img=el('img');img.src='ui/figma-totp-'+name+'.svg';img.alt=alt;return img;
}
function totpCode(helpId){
 const wrapper=el('div','','totp-code'),label=el('label','Authentication code');
 const input=el('input');input.id='totp-code';input.name='totp-code';input.type='text';input.inputMode='numeric';
 input.autocomplete='one-time-code';input.spellcheck=false;input.enterKeyHint='go';
 input.setAttribute('aria-describedby',helpId);label.htmlFor=input.id;
 const slots=el('div','','totp-slots');slots.setAttribute('aria-hidden','true');
 const digits=Array.from({length:6},()=>el('span','–'));
 slots.append(...digits);
 const field=el('div','','totp-code-field');field.append(slots,input);wrapper.append(label,field);
 const paint=()=>digits.forEach((slot,i)=>{slot.textContent=input.value[i]||'–';slot.classList.toggle('totp-slot-current',i===Math.min(input.value.length,5));slot.classList.toggle('totp-slot-filled',i<input.value.length)});
 input.addEventListener('input',()=>{
  const raw=input.value,caret=(raw.slice(0,input.selectionStart??raw.length).match(/[0-9]/g)||[]).length;
  const cleaned=raw.replace(/[^0-9]/g,'').slice(0,6);
  if(raw!==cleaned){input.value=cleaned;input.setSelectionRange(Math.min(caret,6),Math.min(caret,6))}
  input.removeAttribute('aria-invalid');paint();
 });
 const clear=()=>{input.value='';paint()};
 paint();return {wrapper,input,clear};
}
function totpCodeStep(g,{enrolling=false,submit,back,secondary}){
 const {body}=totpStep(g,enrolling?'enroll-code':'challenge',back);
 const ornament=el('div','','totp-shield');ornament.append(totpIcon('shield'));
 const heading=el('h2','Enter your code','figma-step-heading');
 const description=el('p',enrolling?'Enter the 6-digit code from the new Kiro entry in your authenticator app.':'Open your authenticator app and enter the 6-digit code for your Kiro account.','figma-step-description');
 const hint=el('p','Codes refresh automatically in your authenticator app.','figma-step-note totp-code-hint');hint.id='totp-code-hint';g.feedback.id='totp-code-status';
 const code=totpCode('totp-code-hint totp-code-status');
 const markInvalid=()=>{code.input.setAttribute('aria-invalid','true');code.input.focus()};
 const verify=g.action(enrolling?'Verify and enable':'Verify code',async()=>{
  if(!/^\d{6}$/.test(code.input.value)){setFeedback(g.feedback,'Enter all six digits.','error');markInvalid();return}
  await submit(code.input.value);code.clear();
 },'primary',markInvalid);
 code.input.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();verify.click()}});
 const controls=el('div','','totp-controls');controls.append(verify,secondary);
 const help=el('aside','','totp-note totp-code-help'),content=el('div');
 content.append(el('h3','Having trouble?'),el('p','Make sure your device time is set automatically, then try a new code.'));
 help.append(totpIcon('help'),content);
 body.append(ornament,heading,description,code.wrapper,hint,g.feedback,controls,help);
 g.pane.querySelector('.figma-step-actions').hidden=true;
 return {body,code,verify,help,heading};
}
function challengeGate(next){
 setAuthState('totp-challenge');
 const g=gate('Two-factor authentication','');
 const change=g.cancel();change.className='auth-secondary';
 const select=control('select','Authenticator');
 for(const f of next.factors){const o=el('option',f.name);o.value=f.uid;select.append(o)}
 const layout=totpCodeStep(g,{back:()=>change.click(),secondary:change,submit:async value=>{
  const started=performance.now();const result=await auth.resolveTotp(select.value,value);measure('totpMs',started);await access(result)
 }});
 if(next.factors.length>1){
  const box=el('label','','kiro-field totp-factor');box.append(el('small','Authenticator'),select);
  layout.body.insertBefore(box,layout.code.wrapper);
  select.addEventListener('change',()=>{layout.code.clear();layout.code.input.removeAttribute('aria-invalid');setFeedback(g.feedback,'')});
 }
}
function showTotpSetup(next,onboarding,data,qrSource,confirmCode=false){
 const g=gate('Two-factor authentication','');
 const deadline=Date.parse(data.deadline);
 let timer,clearPrivate=()=>{};
 const expired=()=>Number.isFinite(deadline)&&deadline<=Date.now();
 const restart=async()=>{await auth.cancelTotp();if(authPane===g.pane)enrollGate(next,onboarding)};
 const restartButton=g.action('Generate new QR code',restart,'secondary');
 const change=g.cancel();change.className='auth-secondary totp-extra';
 const update=()=>{
  if(authPane!==g.pane)return;
  if(expired()){
   clearPrivate();setFeedback(g.feedback,'This setup session expired. Generate a new QR code to continue.','error');
   const primary=g.pane.querySelector('.auth-primary');if(primary)primary.hidden=true;
   restartButton.hidden=false;
  }else if(Number.isFinite(deadline)){timer=setTimeout(update,Math.min(2147483647,deadline-Date.now()))}
 };
 g.pane.dispose=()=>{clearTimeout(timer);clearPrivate()};
 restartButton.hidden=true;
 if(confirmCode){
  const back=()=>expired()?restartButton.click():showTotpSetup(next,onboarding,data,qrSource);
  const backButton=g.action('Back to QR code',back,'secondary');
  const layout=totpCodeStep(g,{enrolling:true,back,secondary:backButton,submit:async value=>{
   if(expired()){update();return}
   const result=await auth.finishTotp(value);mfaChoice.add(result.uid);await access(result)
  }});
  layout.help.before(restartButton,change);
  clearPrivate=()=>{layout.code.clear();backButton.hidden=true};
  layout.heading.tabIndex=-1;layout.heading.focus();
 }else{
  const back=()=>restartButton.click();
  const {body,actions}=totpStep(g,'setup',back);
  const heading=el('h2','Set up authenticator','figma-step-heading');
  const description=el('p','Scan this QR code with your authenticator app to add your Kiro account.','figma-step-description');
  const figure=el('figure','','totp-figure'),image=el('img');image.alt='Private Kiro authenticator setup QR code';image.className='totp-qr';image.src=qrSource;
  figure.append(image,el('figcaption','Private QR code · generated for your account'));
  const manual=el('details','','totp-manual'),summary=el('summary','Enter a setup key instead');
  summary.append(totpIcon('key'));const secret=el('code');manual.append(summary,secret);
  manual.addEventListener('toggle',()=>{secret.textContent=manual.open&&!expired()?data.key:''});
  const note=el('aside','','totp-note totp-setup-note');
  note.append(el('h3','Finish setting up 2FA'),el('p','Continue and enter the 6-digit code from your app to enable two-factor authentication.'));
  const proceed=g.action('Continue to verification',()=>{if(!expired())showTotpSetup(next,onboarding,data,qrSource,true)},'primary');
  body.append(heading,description,figure,el('p','Can’t scan the QR code?','totp-manual-label'),manual,note,g.feedback);
  actions.append(proceed,restartButton,change);change.hidden=true;
  clearPrivate=()=>{image.removeAttribute('src');figure.hidden=true;secret.textContent='';manual.hidden=true};
  heading.tabIndex=-1;heading.focus();
 }
 update();
}
function enrollGate(next, onboarding=false){
 setAuthState('totp-enrollment');
 const g=gate('Secure your account','Optional: use an authenticator app for two-factor authentication.');
 const password=g.input('Confirm password','password',100);password.autocomplete='current-password';
 g.action('Set up authenticator',async()=>{
  await loadScript('qrcode.js');
  if(authPane!==g.pane)return;
  let data;try{data=await auth.beginTotp(password.value)}finally{password.value=''}
  if(authPane!==g.pane)return;
  try{
   const qr=window.qrcode(0,'M');qr.addData(data.uri,'Byte');qr.make();
   showTotpSetup(next,onboarding,data,qr.createDataURL(4,16));
  }catch(error){await auth.cancelTotp();throw error}
 },'primary');
 g.action('Skip for now',async()=>{
  const epoch=accessEpoch;
  await auth.cancelTotp();
  if(epoch!==accessEpoch||sessionUid!==next.uid||authPane!==g.pane)return;
  mfaChoice.add(next.uid);
  // Skipping changes no account data. Profile submission still validates on the server.
  if(onboarding)profileGate(next);
  else await access(next);
 },'secondary');g.cancel();
}
function profileGate(next){
 setAuthState('profile-onboarding');
 const g=gate('Complete your profile','Choose a unique username and enter your personal details.');
 g.pane.classList.add('kiro-onboarding-fields');
 const fields={};
 function field(key,label,max,help=''){
  const box=el('div','','kiro-field');
  const {box:fieldBox,input}=authField(label,'text',max);
  input.id='onboard-'+key;input.required=key!=='bio';
  const hint=el('small',help,'kiro-field-help'),error=el('small','','kiro-field-error');
  hint.id=input.id+'-help';error.id=input.id+'-error';error.setAttribute('aria-live','polite');error.hidden=true;
  input.setAttribute('aria-describedby',[help?hint.id:null,error.id].filter(Boolean).join(' '));
  box.append(fieldBox);if(help)box.append(hint);box.append(error);g.pane.append(box);
  fields[key]={input,error,box};return input;
 }
 const first=field('firstName','First name',60),last=field('lastName','Last name',60),username=field('username','Username',24,'3–24 characters: a–z, 0–9 or underscore (_).'),bio=field('bio','Bio (optional)',300);
 username.autocomplete='username';username.autocapitalize='none';username.spellcheck=false;first.autocomplete='given-name';last.autocomplete='family-name';
 const value=key=>key==='username'?fields[key].input.value.trim().toLowerCase():fields[key].input.value.trim();
 function validation(key){
  const v=value(key);
  if(key==='username')return /^[a-z0-9_]{3,24}$/.test(v)?'':(!v?'Enter a username.':'Use 3–24 letters, digits or underscores.');
  if(key==='bio')return v.length>300?'Keep your bio within 300 characters.':'';
  if(!v)return key==='firstName'?'Enter your first name.':'Enter your last name.';
  return v.length>60||/[\u0000-\u001f\u007f]/.test(v)?'Use 1–60 characters without control characters.':'';
 }
 function mark(key,text){const {input,error,box}=fields[key];error.textContent=text;error.hidden=!text;input.setAttribute('aria-invalid',String(Boolean(text)));box.classList.toggle('kiro-invalid',Boolean(text));}
 function focusField(key){
  const {input}=fields[key],viewport=window.visualViewport;
  const reveal=()=>{if(input.isConnected&&document.activeElement===input)input.scrollIntoView({block:'center',inline:'nearest'});};
  input.focus();requestAnimationFrame(reveal);
  if(viewport){viewport.addEventListener('resize',reveal,{once:true});setTimeout(()=>viewport.removeEventListener('resize',reveal),1000);}
 }
 for(const [key,{input}] of Object.entries(fields)){
  input.addEventListener('blur',()=>{if(key==='username')input.value=value(key);mark(key,validation(key));});
  input.addEventListener('input',()=>{if(key==='username'||input.getAttribute('aria-invalid')==='true')mark(key,validation(key));});
 }
 const submit=g.action('Continue',async()=>{
  let firstInvalid=null;for(const key of Object.keys(fields)){const error=validation(key);mark(key,error);if(error&&!firstInvalid)firstInvalid=key;}
  if(firstInvalid){g.feedback.textContent='Check the highlighted fields.';focusField(firstInvalid);return;}
  const body=Object.fromEntries(Object.keys(fields).map(key=>[key,value(key)]));username.value=body.username;
  try{await auth.api('onboarding-complete',body)}catch(e){
   if(/username/i.test(e.message||'')){mark('username',/unavailable/i.test(e.message)?'That username is already taken or unavailable. Choose another.':e.message);focusField('username');return;}
   if(e.message==='Invalid request fields')throw Error('Please check your name, username and bio, then try again. If the problem continues, contact support.');
   throw e;
  }
  await access(next);
 });
 const back=g.cancel();
 const {body,actions}=figmaAuthStep(g.pane,'Complete your profile',back);
 body.append(el('h2','Make it yours','figma-step-heading'),el('p','Choose your unique identity on Kiro.','figma-step-description'));
 for(const key of ['firstName','lastName','username'])body.append(fields[key].box);
 // Bio remains part of the existing submission contract, with an empty value
 // on this approved three-field onboarding form. It can be edited in Profile.
 fields.bio.box.hidden=true;body.append(fields.bio.box);
 body.append(el('p','Your username must be unique.','figma-step-note'),g.feedback);
 actions.append(submit);
}
function connectionGate(next){
 setAuthState('network-error');
 const g=gate('Connection unavailable','We could not verify your account with the Kiro backend. Your account and data have not been deleted.');
 g.action('Retry',()=>next?access(next):restoreSession());g.cancel();
}
async function access(next,{returning=false}={}){
 const started=performance.now(),epoch=++accessEpoch,prior=sessionUid;
 homePromise=null;
 if(auth.hosted&&(!next||prior&&prior!==next.uid)){
  auth.cancelReads?.();cache.clear();
  try{for(const key of Object.keys(localStorage))if(key.startsWith('afterglow:profile:v2:'))localStorage.removeItem(key)}catch{}
 }
 sessionUid=next?.uid||null;
 if(!next||prior!==sessionUid)mfaChoice.clear();
 clearVerificationPane();$('#auth-form').style.removeProperty('display');
 if(!auth.hosted||!next||user||model||(prior&&prior!==sessionUid))gateReset();
 user=null;model=null;d=null;pending=null;screen.replaceChildren();
 setStartupPresentation(returning&&auth.hosted&&next?.verified&&!next.challenge?'welcome':'loading');
 setAuthState('restoring');notifyNative();
 if(auth.hosted&&next?.challenge){challengeGate(next);return}
 if(auth.hosted&&next&&!next.verified){status();verifyEmailPane(next);return}
 if(auth.hosted&&next){
  cache.open(next.uid);
  try{for(const key of Object.keys(localStorage))if(key.startsWith('afterglow:profile:v2:')&&key!=='afterglow:profile:v2:'+next.uid)localStorage.removeItem(key)}catch{}
  const checkStarted=performance.now();
  let state;
  // Resolve current game visibility in the authorized bootstrap, including on warm starts.
  try{state=await api('session-bootstrap',{includeCatalog:true})}
  catch{if(epoch===accessEpoch)connectionGate(next);return}
  if(epoch!==accessEpoch)return;
  measure('accountCheckMs',checkStarted);
  if(!state.complete){cache.clear();if(!next.totp&&!mfaChoice.has(next.uid)){enrollGate(next,true);return}profileGate(next);return}
  if(state.uid!==next.uid){connectionGate(next);return}
  next={...next,name:state.profile.name};
  model={uid:next.uid,profile:state.profile,admin:state.admin,creator:state.creator,homeReady:false,mineReady:false,mine:[],cursors:{},loading:{},failed:{},saved:[],friends:[],groups:[],ledger:[]};
  const catalog=state.catalog;
  if(state.catalog)cache.put('catalog',state.catalog);
  model.catalog=catalog;model.catalogCursor=catalog?.nextCursor;
  games=catalogGames(catalog?.games);
  profileState=cache.get('profile')?.value||null;
 }
 user=next;
 if(!user){visibility();authMode='login';authForm();return}
 d=restore();
 const home=auth.hosted&&cache.get('home');
 if(home)applyHome(model,home.value);
 status();visibility();go('home');measure('verifiedToHomeMs',started);
 if(auth.hosted){
  const checkCatalog=cache.get('catalog');
  const syncHome=!home||home.age>60000||!model.catalog;
  const staleCatalog=checkCatalog&&checkCatalog.age>60000;
  const combine=compactHomeSync&&syncHome&&staleCatalog;
  if(staleCatalog&&!combine)refreshCatalog(model,epoch);
  const sync=syncHome?loadHome(combine):Promise.resolve();
  sync.catch(()=>{}).finally(()=>{if(epoch===accessEpoch)dailyReward(model,epoch)});
  // Give content sync first use of the connection while bounding the delay for incoming calls.
  const beginPolling=()=>{if(epoch===accessEpoch)calls.startPolling(epoch)};
  let settled=false;
  const startOnce=()=>{if(!settled){settled=true;clearTimeout(deadline);beginPolling()}};
  const deadline=setTimeout(startOnce,1000);
  sync.then(startOnce,startOnce);
  openSharedGame();
 }else openSharedGame();
}
async function openSharedGame(){const params=new URLSearchParams(location.hash.slice(1)),id=params.get('play'),username=params.get('player');
 if(!id&&auth.hosted&&/^[a-z0-9_]{3,24}$/.test(username||'')){
  const epoch=accessEpoch;
  try{
   const r=await api('search-username',{username});
   if(epoch!==accessEpoch||!user||route!=='home')return;
   history.replaceState(null,'',location.pathname+location.search);
   if(r.profile){go('profile');profilePeer=r.profile.uid===user.uid?null:r.profile.uid;showProfile();}
   else status('This player profile is unavailable.');
  }catch(e){if(epoch===accessEpoch)status(e.message);}
  return;
 }
 if(!id||!user||route!=='home'||!userDialog.hidden)return;
 history.replaceState(null,'',location.pathname+location.search);
 return launchGameById(id);
}
function gateReset(){publishedSources.clear();stopFeedWarmup();verifiedStatusMemo=null;withdrawnGames.clear();mathAttempt=null;calls.clear();closeSocialSheet();photoResult=null;dmPeer=null;dmInboxCache=null;dmDrafts.clear();dmPending.clear();dmUnread.clear();discoverState.query='';discoverState.genre='';discoverState.mode='games'; profileTicket++;profilePanel='published';profilePeer=null;profileListReturn=null;profileActivityFrom='published';profileListName=null;profileState=null;profileStateAt=0;pageStack.length=0;pagePositions.clear();route='home';selected='solo';group='';feedPos=0;games=auth.hosted?[]:[...built];savedCatalog.clear();gameActionLocks.clear();aiStudioSelection=null;legacyStudio=false;studioBuild=null;studioDrafts.clear();studioRetry=null;studioPublishBack=null;studioProvider=null;studioMode=null; if(!userDialog.hidden)closeGame();}
const accountSections=['saved','friends','groups','ledger'];
const sectionPage=(section,cursor)=>api('account-page',{section,limit:20,...(cursor?{cursor}:{})});
function redrawAfterSync(){if(!user||!userDialog.hidden||authPane)return;if(route==='scroll')feedPos=$('.game-feed')?.scrollTop??feedPos;const position=screen.scrollTop;render();if(route!=='scroll')screen.scrollTop=position}
function applyHome(current,value){
 current.homeReady=true;current.saved=value.saved.items;
 current.cursors.saved=value.saved.nextCursor;d.saved=[...current.saved];
 if(value.avatar!==undefined)profileState={...profileState,avatar:value.avatar};
 current.legacy=legacyCommunity(value.published);
 games=mergeGames(games,current.legacy,catalogGames(current.catalog?.games));
}
async function refreshCatalog(current,epoch){
 try{
  const page=await catalogPage();
  if(model!==current||epoch!==accessEpoch)return;
  cache.put('catalog',page);current.catalog=page;current.catalogCursor=page.nextCursor;
  games=mergeGames(current.legacy||[],catalogGames(page.games));
  if(['home','scroll','discover','saved'].includes(route))redrawAfterSync();
 }catch{if(model===current)status('Showing previously loaded games.')}
}
async function dailyReward(current,epoch){
 if(!current||cache.get('daily')?.value===Math.floor(Date.now()/86400000))return;
 try{
  const wallet=await api('wallet-summary',{});
  if(model!==current||epoch!==accessEpoch)return;
  current.profile.coins=wallet.coins;
  if(Number.isFinite(wallet.dayResetsAt))cache.put('daily',Math.floor(wallet.dayResetsAt/86400000)-1);
 }catch{}
}
function loadHome(refreshPage=false){
 if(homePromise)return homePromise;
 const current=model,epoch=accessEpoch,started=performance.now();if(!current||!user)return Promise.resolve();
 current.loading.home=true;delete current.failed.home;
 const savedRevision=current.savedRevision||0,avatarRevision=current.avatarRevision||0;
 const withCatalog=refreshPage||(deferStartupContent&&!current.catalog);
 const options=compactHomeSync?{compact:true}:{};
 if(withCatalog)options.withCatalog=true;
 const task=api('home-data',options).then(result=>{
  if(model!==current||epoch!==accessEpoch||result.uid!==user?.uid)return;
  if(withCatalog){
   if(!Array.isArray(result.catalog?.games))throw Error('Catalogue unavailable.');
   current.catalog=result.catalog;current.catalogCursor=result.catalog.nextCursor;
   games=catalogGames(result.catalog.games);
   cache.put('catalog',result.catalog);
  }
  if(result.creator)current.creator=result.creator;
  const saved=(current.savedRevision||0)===savedRevision?result.saved:{items:current.saved,nextCursor:current.cursors.saved};
  const display={saved,published:result.published,avatar:(current.avatarRevision||0)===avatarRevision?result.avatar:profileState?.avatar};
  cache.put('home',display);applyHome(current,display);measure('homeSyncMs',started);
  if(['home','scroll','saved','discover'].includes(route)||route==='profile'&&profilePanel==='published')redrawAfterSync();
 }).catch(error=>{
  if(model===current){current.failed.home=true;status('Could not refresh your saved games.');if(!current.homeReady)redrawAfterSync()}
  throw error;
 }).finally(()=>{current.loading.home=false;if(homePromise===task)homePromise=null});
 homePromise=task;return task;
}
function loadMine(){
 const current=model;if(!current?.homeReady||current.mineReady||current.loading.mine||current.failed.mine)return;
 current.loading.mine=true;const epoch=accessEpoch;
 Promise.all([api('my-games'),catalogPage(user.uid)]).then(([result,catalog])=>{if(model===current&&epoch===accessEpoch){current.mine=mergeGames(legacyCommunity(result.games),catalogGames(catalog.games));current.mineCursor=catalog.nextCursor;current.mineReady=true}},()=>{if(model===current&&epoch===accessEpoch)current.failed.mine=true}).finally(()=>{current.loading.mine=false;if(model===current&&route==='profile'&&!authPane&&profilePanel==='published')redrawAfterSync()});
}
function loadingScreen(label,failed,retry){
 const panel=wrap(el('h1',label),el('p',failed?'Could not load your account data. Try again.':'Loading your online data…','fine'));
 if(failed)panel.append(b('Retry',retry,'brand-button'));
 if(route==='profile')panel.append(b('Log out',async()=>{await auth.close();await access(null)}));
}
async function refresh(){
 if(homePromise)await homePromise.catch(()=>{});
 if(!user)return;
 const uid=user.uid, epoch=accessEpoch;
 cache.drop('home');cache.drop('catalog');
 const [me,mine,published,saved,catalog,ownCatalog]=await Promise.all([api('me',{compact:true}),api('my-games'),api('published'),sectionPage('saved'),catalogPage(),catalogPage(uid)]);
 if(user?.uid!==uid||epoch!==accessEpoch)return;
 cache.put('catalog',catalog);
 model={...me,catalog,homeReady:true,mineReady:true,mine:mergeGames(legacyCommunity(mine.games),catalogGames(ownCatalog.games)),mineCursor:ownCatalog.nextCursor,catalogCursor:catalog.nextCursor,cursors:{saved:saved.nextCursor},loading:{},failed:{}};
 accountSections.forEach(section=>{model[section]=section==='saved'?saved.items:[]});
 d.saved=[...model.saved];write();
 games=mergeGames(legacyCommunity(published.games),catalogGames(catalog.games));
}
async function loadAccountPage(section){
 const current=model, cursor=current?.cursors?.[section];if(!current||cursor===null||current.loading[section])return false;
 current.loading[section]=true;delete current.failed[section];let result;
 try{result=await sectionPage(section,cursor)}catch(error){current.failed[section]=true;throw error}finally{delete current.loading[section]}
 if(model!==current||current.cursors[section]!==cursor)return false;
 const seen=new Set(current[section].map(x=>x?.id??x));
 const newItems=result.items.filter(x=>!seen.has(x?.id??x));
 current[section].push(...newItems);current.cursors[section]=result.nextCursor;
 if(section==='saved'){d.saved=[...new Set([...d.saved,...newItems])];write()}
 return true;
}
function accountMore(section,label,redraw){
 return model&&(model.cursors[section]||model.failed[section])?b(label,async()=>{if(await loadAccountPage(section))redraw()}):null;
}
function hydrateAccountSection(section,expectedRoute){
 const current=model;if(!current||current.cursors[section]!==undefined||current.loading[section]||current.failed[section])return;
 const redraw=()=>{if(model===current&&route===expectedRoute)render()};
 loadAccountPage(section).then(redraw,redraw);
}
function fromGame(cfg,id,name){return {id,title:gameName(cfg),genre:'Runner',icon:'✦',color:'#433588',description:'Built with Make Your Own Game',rules:cfg,creator:name,custom:true}}
function go(next){
 if(!user||!routes.has(next))return;
 const here=capturePage();
 if(next===here.route){
  if(screen.firstElementChild&&['home','scroll','discover'].includes(next))return;
  showPage(next,here.scroll);return;
 }
 pagePositions.set(here.route,here.scroll);
 pageStack.push(here);
 if(pageStack.length>28)pageStack.shift();
 showPage(next,pagePositions.get(next)||0);
}
document.querySelectorAll('[data-route]').forEach(x=>{
 x.setAttribute('aria-label',x.textContent);x.replaceChildren(icon(x.dataset.icon));
 x.onclick=()=>go(x.dataset.route);
});
$('#inbox').append(icon('chat'));
function icon(name){return window.KiroUI.icon(name)}
function iconButton(name,label,action){
 const button=b('',action,'kiro-icon-button');button.setAttribute('aria-label',label);button.title=label;button.append(icon(name));return button;
}
function pageHeading(title,back,...actions){
 const row=el('header','','kiro-page-heading');
 row.append(back?iconButton('back','Back',back):el('span','','kiro-heading-spacer'),el('h1',title),...actions);
 return row;
}
function updateChrome(){
 const tabs=$('#tabs');
 const full=route==='inbox'&&dmPeer||route==='profile'&&['edit','settings','wallet','activity',...followPanels].includes(profilePanel)||['mog','saved'].includes(route);
 refreshUnread();
 tabs.hidden=Boolean(full);
 $('#shell').classList.toggle('kiro-full',Boolean(full));
 $('#shell .top').hidden=route!=='home';
 tabs.querySelectorAll('[data-route]').forEach(x=>{if(x.dataset.route===route)x.setAttribute('aria-current','page');else x.removeAttribute('aria-current')});
 const profile=tabs.querySelector('[data-route="profile"]');
 const name=model?.profile?.name||user?.name||'Player';
 const avatar=avatarNode(name,profileState?.avatar);avatar.setAttribute('aria-hidden','true');profile.firstChild.replaceWith(avatar);
}

$('#inbox').onclick=()=>go('inbox');
function render(){
 stopFeedWarmup();
 notifyNative();
 updateChrome();
 $('#screen-name').textContent='';

 const view=++liveView;
 try{
 if(auth.hosted&&route==='saved'&&!model?.homeReady){loadingScreen('Loading Kiro',model?.failed.home,()=>loadHome());return}
 if(auth.hosted&&route==='profile'&&!model.mineReady)loadMine();
 if(route==='home')showHome();
 else if(route==='scroll')showFeed();
 else if(route==='saved')showSaved();
 else if(route==='discover')showDiscover();
 else if(route==='profile')showProfile();
 else if(route==='mog')showMog();
 else if(auth.hosted)showDirectInbox();else {showExtras();screen.firstChild.append(el('p','Friends and messaging are available in the connected Firebase build.'))}
 if(pending&&view===liveView)message(pending);pending=null;
 }catch(err){
  const recovery=wrap(el('h1','Kiro could not open this screen'),el('p','Try reloading. Your account and saved games will not be cleared.'));
  recovery.append(b('Reload Kiro',reloadKiro,'brand-button'));
  console.error('Kiro render failed',err?.name||'Error');
 }
}
function ranked(){return [...games].sort((l,r)=>(d.counts[r.genre]||0)-(d.counts[l.genre]||0)||(r.publishedAt||0)-(l.publishedAt||0));}
async function loadMoreCatalog(own=false){const current=model,epoch=accessEpoch,key=own?'mineCursor':'catalogCursor',token=current?.[key];if(!token||current.loading[key])return;current.loading[key]=true;try{const page=await catalogPage(own?user.uid:undefined,token);if(model!==current||epoch!==accessEpoch)return;current[key]=page.nextCursor;if(own)current.mine=mergeGames(current.mine,catalogGames(page.games));else games=mergeGames(games,catalogGames(page.games));redrawAfterSync()}finally{current.loading[key]=false}}
function catalogueMore(own=false){return auth.hosted&&model?.[own?'mineCursor':'catalogCursor']?b('Load more games',()=>loadMoreCatalog(own),'brand-button'):null;}
async function resolveSaved(){const current=model,epoch=accessEpoch,ids=d.saved.filter(id=>!lookup(id)&&!current?.missingSaved?.has(id)).slice(0,25);if(!ids.length||current.loading.savedDetails)return;current.loading.savedDetails=true;try{const page=await api('catalog-by-ids',{gameIds:ids});if(model!==current||epoch!==accessEpoch)return;const found=catalogGames(page.games);for(const g of found)savedCatalog.set(g.id,g);current.missingSaved??=new Set();for(const id of ids)if(!savedCatalog.has(id))current.missingSaved.add(id);redrawAfterSync()}finally{current.loading.savedDetails=false}}

async function toggleSaved(id){if(auth.hosted&&!model?.homeReady)throw Error('Saved games are still syncing.');if(gameActionLocks.has(id))return;const current=d,epoch=accessEpoch,saved=!d.saved.includes(id),lock={};gameActionLocks.set(id,lock);syncGameActions(id);try{if(auth.hosted)await api('saved-set',{gameId:id,saved});if(epoch!==accessEpoch||d!==current)return;d.saved=saved?[...new Set([...d.saved,id])]:d.saved.filter(x=>x!==id);if(model){model.savedRevision=(model.savedRevision||0)+1;model.saved=[...d.saved];cache.drop('home')}write()}finally{if(gameActionLocks.get(id)===lock){gameActionLocks.delete(id);syncGameActions(id)}}}
function flip(xs,id){return xs.includes(id)?xs.filter(x=>x!==id):[...xs,id]}
function safeCoverUrl(value){
 return typeof value==='string'&&value.length<=12023&&/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)?value:null;
}
function gameArt(game,{lazy=true}={}){
 if(game.engine!=='v2'||!built.some(item=>item.id===game.id)){
  const art=el('span','','kiro-generated-cover');art.setAttribute('aria-hidden','true');
  const title=String(game.title||'Game').trim()||'Game';let hash=2166136261;
  for(const ch of String(game.id||title))hash=Math.imul(hash^ch.codePointAt(0),16777619)>>>0;
  const colors=['#244965','#4f376d','#215850','#683c46','#3d4c78','#674b27'];
  art.style.setProperty('--cover-tone',colors[hash%colors.length]);
  const initials=title.split(/\s+/u).slice(0,2).map(word=>Array.from(word)[0]).join('').toUpperCase();
  art.append(el('span',initials,'kiro-cover-initial'),el('span',String(game.genre||game.categoryId||'Community').slice(0,24),'kiro-cover-category'));
  const officialStarter=game.starter===true&&firstPartyStarterCovers.has(game.id);
  const url=officialStarter?staticPrefix+'covers/'+game.id+'.webp':game.mogPublication&&safeCoverUrl(game.thumbnailUrl);
  if(!url)return art;
  const image=el('img');image.alt='';image.decoding='async';if(lazy)image.loading='lazy';
  image.addEventListener('error',()=>image.replaceWith(art),{once:true});image.src=url;
  return image;
 }
 const image=el('img');image.src=staticPrefix+'covers/'+game.id+'.webp';image.alt='';image.decoding='async';
 if(lazy)image.loading='lazy';
 return image;
}
function tile(game,onPlay=()=>launch(game)){
 const t=b('',onPlay,'tile');t.setAttribute('aria-label',game.title);t.style.setProperty('--tone',game.color);
 t.append(gameArt(game),el('strong',game.title));return t;
}
function grid(list,actions=false){
 const g=el('div','','grid'+(actions?' kc-discover-grid':''));
 g.append(...list.map(game=>{if(!actions)return tile(game);const card=el('article','','kc-discover-card');card.append(tile(game),gameActions(game,'kc-card-actions'));return card}));return g;
}
function syncGameActions(id){if(!d)return;for(const button of document.querySelectorAll('[data-action-game]')){if(button.dataset.actionGame!==id)continue;const key=button.dataset.actionKey;if(key==='share')continue;const active=d[key].includes(id);button.setAttribute('aria-pressed',String(active));button.disabled=key==='saved'&&(gameActionLocks.has(id)||(auth.hosted&&!model?.homeReady));}}
function gameActions(g,cls,{save=true}={}){const controls=el('div','',cls);controls.setAttribute('role','group');controls.setAttribute('aria-label','Actions for '+g.title);for(const [key,label,symbol] of [['liked','Like','heart'],['saved','Save','bookmark'],['share','Share','send']]){if(key==='saved'&&!save)continue;const x=b('',async()=>{if(key==='share'){await share(g);return}if(key==='saved'){const epoch=accessEpoch;await toggleSaved(g.id);if(epoch===accessEpoch&&d)message(d.saved.includes(g.id)?'Game saved.':'Game removed from saved games.');}else{d.liked=flip(d.liked,g.id);d.counts[g.genre]=Math.max(0,(d.counts[g.genre]||0)+(d.liked.includes(g.id)?1:-1));write();syncGameActions(g.id);}});x.dataset.actionGame=g.id;x.dataset.actionKey=key;x.setAttribute('aria-label',label);x.title=label;x.append(icon(symbol),el('span',label));if(key!=='share')x.setAttribute('aria-pressed',String(d[key].includes(g.id)));if(key==='saved'&&(gameActionLocks.has(g.id)||(auth.hosted&&!model?.homeReady)))x.disabled=true;controls.append(x)}return controls}
function openCreatorProfile(ownerUid){
 if(!auth.hosted||!ownerUid)return;
 go('profile');
 profilePeer=ownerUid===user.uid?null:ownerUid;
 profilePanel='published';
 showProfile();
}
async function reloadGameCatalogue(){
 // Let any existing background profile/saved-game sync finish, then demand
 // fresh catalogue data even if the previous catalogue was a known empty page.
 const epoch=accessEpoch;
 if(homePromise)await homePromise.catch(()=>{});
 if(epoch===accessEpoch&&user)return loadHome(true);
}
function showHome(){
 const root=wrap(),feed=ranked(),warmCards=new Map();
 root.classList.add('home-feed');
 root.append(el('h1','Play something','kiro-visually-hidden'));
 for(const [index,game] of feed.entries()){
  const card=el('article','','home-game');
  const creator=game.creator||'kiro';
  const author=el('header','','home-creator');
  const attribution=[avatarNode(creator),el('strong','@'+creator)];
  if(auth.hosted&&game.ownerUid){
   const owner=b('',()=>openCreatorProfile(game.ownerUid),'kiro-home-owner');
   owner.setAttribute('aria-label','@'+creator);owner.append(...attribution);author.append(owner);
  }else author.append(...attribution);
  const cover=b('',()=>launch(game),'home-cover');
  cover.setAttribute('aria-label','Play '+game.title);
  cover.append(gameArt(game,{lazy:index!==0}));
  const caption=el('div','','home-caption');
  const play=b('Play '+game.title,()=>launch(game),'brand-button home-play');
  play.setAttribute('aria-label','Start '+game.title);
  caption.append(play,el('p',game.description));
  card.append(author,cover,gameActions(game,'home-actions',{save:false}),caption);
  root.append(card);warmCards.set(card,game);
 }
 warmVisibleGames(root,warmCards);
 const more=catalogueMore();if(more)root.append(more);
 if(feed.length&&loginMetrics.interactiveHomeMs===undefined){
  const epoch=accessEpoch;requestAnimationFrame(()=>{if(epoch===accessEpoch&&route==='home')measure('interactiveHomeMs',interactiveFrom)});
 }
 if(!feed.length){
  if(auth.hosted&&!model.catalog&&!model.failed.home)root.append(el('p','Loading games…'));
  else root.append(el('p',model?.failed.home?'Could not load games.':'No published games are available yet.'),b('Retry',reloadGameCatalogue));
 }
}
function showFeed(){
 const root=el('section','','game-feed');root.setAttribute('aria-label','Vertical Game Scroll');root.tabIndex=0;
 const masthead=el('header','','kiro-scroll-heading');
 masthead.append(el('h1','Game Scroll'),iconButton('plus','Create game',showCreateSheet));
 screen.replaceChildren(root,masthead);
 const warmCards=new Map();
 for(const g of ranked()){
  const row=el('article','','reel');row.style.setProperty('--tone',g.color);row.dataset.game=g.id;
  const play=b('Play game',()=>launch(g),'brand-button');
  const art=el('div','','reel-art');art.setAttribute('aria-hidden','true');art.append(gameArt(g));row.append(art);
  const label=el('div','','reel-meta');const creator=g.ownerUid&&auth.hosted?b('@'+g.creator,()=>openCreatorProfile(g.ownerUid),'kc-owner-link'):el('small','@'+(g.creator||'kiro'));label.append(creator,el('small',' · '+g.genre),el('h2',g.title),el('p',g.description),play);
  const actions=gameActions(g,'reel-actions');
  const discussion=iconButton('chat','Game discussion',()=>{
   const {panel}=openSheet('Game discussion');
   const pinned=el('article','','work-card');
   pinned.append(el('small','Pinned · @'+(g.creator||'kiro')),el('h3','How to play'),el('p',g.description));
   if(g.instructions&&g.instructions!==g.description)pinned.append(el('p',g.instructions));
   panel.append(pinned);
  });
  actions.children[0]?.after(discussion);
  row.append(label,actions);root.append(row);warmCards.set(row,g);
 }
 warmVisibleGames(root,warmCards,root);
 const more=catalogueMore();if(more){const tail=el('article','','kc-feed-more');tail.append(more);root.append(tail)}if(!games.length){const empty=el('div','','wrap');empty.append(el('p','No published games are available yet.'),b('Refresh',reloadGameCatalogue));root.append(empty)}
 root.scrollTop=feedPos;
 root.addEventListener('keydown',e=>{if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();root.scrollBy({top:e.key==='ArrowDown'?root.clientHeight:-root.clientHeight,behavior:'smooth'});}});
}
async function share(g){if(auth.hosted&&g.canonical){showGameShare(g);return;}return externalGameShare(g);}
async function externalGameShare(g){
 const shareURL=new URL(location.pathname,location.origin);shareURL.hash='play='+encodeURIComponent(g.id);
 if(!g.custom&&!g.mogPublication&&window.gameHost?.postMessage&&(location.hostname==='appassets.androidplatform.net'||nativeGameShare)){window.gameHost.postMessage(JSON.stringify({type:'share:game',gameId:g.id}));return;}
 if(navigator.share){try{await navigator.share({title:g.title,url:shareURL.href});return}catch(e){if(e.name==='AbortError')return}}
 if(navigator.clipboard){try{await navigator.clipboard.writeText(shareURL.href);message('Game link copied.');return}catch{}}
 const host=!userDialog.hidden?$('#game-action-notice'):$('#notice');
 if(host){const field=control('input','Shareable game link');field.readOnly=true;field.value=shareURL.href;host.replaceChildren(el('span','Copy this game link:'),field);field.focus();field.select();}else status('Game link: '+shareURL.href);
}
let nativeCalls=false,nativeSpeaker=false;
function callUnavailableReason(){
 if(!auth.hosted)return 'Calling requires a connected Kiro account.';
 if((nativeNavigation||typeof window.gameHost?.postMessage==='function')&&!nativeCalls)return 'Install the latest Kiro APK to enable calls.';
 if(!window.isSecureContext)return 'Calling requires a secure HTTPS connection.';
 if(typeof navigator.mediaDevices?.getUserMedia!=='function')return 'Microphone access is unavailable. Update Android System WebView or your browser.';
 return '';
}
function refreshCallAvailability(){const reason=callUnavailableReason();for(const node of document.querySelectorAll('.dm-call-availability')){node.textContent=reason;node.hidden=!reason;}}
window.KiroEnableNativeCalls=()=>{nativeCalls=true;refreshCallAvailability();};
const scriptLoads=new Map();
function loadScript(path, timeoutMs=15000){
 if(scriptLoads.has(path))return scriptLoads.get(path);
 const request=new Promise((resolve,reject)=>{
  const tag=document.createElement('script');tag.src=path;
  const timer=setTimeout(()=>finish(new DOMException('Script load timed out','TimeoutError')),timeoutMs);
  const finish=error=>{
   clearTimeout(timer);
   tag.onload=tag.onerror=null;
   if(error){tag.remove();reject(error)}else resolve();
  };
  tag.onload=()=>finish();tag.onerror=()=>finish(new Error('Could not load script'));
  document.head.append(tag);
 }).catch(error=>{scriptLoads.delete(path);throw error;});
 scriptLoads.set(path,request);
 return request;
}
function sdkForCall(){
 if(window.LivekitClient?.Room)return Promise.resolve(window.LivekitClient);
 return loadScript('livekit-client.umd.js').then(()=>{
  if(!window.LivekitClient?.Room)throw Error('RTC library unavailable');
  return window.LivekitClient;
 });
}
const calls=window.createKiroCallController({
 api,element:el,button:b,icon,avatar:avatarNode,gameDialog:userDialog,shell:$('#shell'),
 available:callUnavailableReason,loadSdk:sdkForCall,getAccount:()=>user,getEpoch:()=>accessEpoch,
 canRouteAudio:()=>nativeSpeaker&&!!window.gameHost,
 isCallScreen:()=>route==='inbox',
 onHistoryChanged:()=>{
  dmInboxCache=null;
  document.dispatchEvent(new Event('kiro-call-history-changed'));
 }
});
window.KiroEnableNativeSpeaker=()=>{nativeSpeaker=true;};
window.KiroNativeAudioRouteChanged=calls.updateSpeaker;
window.KiroEnableNativeCallLifecycle=calls.setNativeLifecycle;
window.KiroNativeCallBackgrounded=calls.nativeStopped;
const startCall=calls.start;

let dmPeer=null,socialSheet=null,dmInboxCache=null;
const dmDrafts=new Map(),dmPending=new Map(),dmUnread=new Set();
const dmTime=ms=>ms?new Date(ms).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):'';
function relativeTime(ms){
 const mins=Math.max(0,Math.floor((Date.now()-ms)/60000));
 return mins<1?'Now':mins<60?mins+'m':mins<1440?Math.floor(mins/60)+'h':Math.floor(mins/1440)+'d';
}
function refreshUnread(){
 const inbox=$('#inbox');inbox.toggleAttribute('data-unread',dmUnread.size>0);
 inbox.setAttribute('aria-label',dmUnread.size?'Open inbox and friends, unread messages':'Open inbox and friends');
}
function closeSocialSheet(){
 if(!socialSheet)return;
 const sheet=socialSheet;socialSheet=null;
 try{sheet.cleanup?.()}finally{
  sheet.remove();sheet.releaseModal?.();calls.place();
  const trigger=sheet.returnFocus;
  if(trigger?.isConnected&&!trigger.closest('[inert]'))trigger.focus({preventScroll:true});
 }
}
function openSheet(title){
 const previousFocus=socialSheet?.returnFocus||document.activeElement;
 closeSocialSheet();
 const sheet=el('div','','kiro-sheet kiro-sheet-fallback'),panel=el('section','','kiro-sheet-panel'),head=el('header','','kiro-sheet-head');
 sheet.setAttribute('role','dialog');sheet.setAttribute('aria-modal','true');sheet.setAttribute('open','');sheet.tabIndex=-1;sheet.returnFocus=previousFocus;
 const handle=b('',closeSocialSheet,'kiro-sheet-handle');handle.setAttribute('aria-label','Dismiss '+title);
 const heading=el('h2',title);heading.id='kiro-sheet-title';sheet.setAttribute('aria-labelledby',heading.id);
 head.append(heading,iconButton('close','Close',closeSocialSheet));panel.append(handle,head);sheet.append(panel);
 let drag=null;
 handle.onpointerdown=e=>{if(e.button!==0)return;drag={id:e.pointerId,y:e.clientY};handle.setPointerCapture(e.pointerId);};
 handle.onpointerup=e=>{if(drag?.id===e.pointerId&&e.clientY-drag.y>35){drag=null;closeSocialSheet();return}drag=null;};
 handle.onpointercancel=()=>{drag=null;};
 sheet.addEventListener('click',e=>{if(e.target===sheet)closeSocialSheet()});
 const focusable=()=>[...sheet.querySelectorAll('button:not(:disabled),input:not(:disabled):not([type="hidden"]),select:not(:disabled),textarea:not(:disabled),a[href],summary,[tabindex]:not([tabindex="-1"])')].filter(x=>x.tabIndex>=0&&!x.closest('[hidden],[inert]')&&x.getClientRects().length);
 const active=()=>socialSheet===sheet&&!sheet.inert;
 const keydown=e=>{
  if(!active())return;
  if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();closeSocialSheet();return;}
  if(e.key!=='Tab')return;
  const nodes=focusable(),first=nodes[0],last=nodes.at(-1),current=document.activeElement;
  if(!first){e.preventDefault();sheet.focus();return;}
  if(!nodes.includes(current)||(e.shiftKey&&current===first)||(!e.shiftKey&&current===last)){e.preventDefault();(e.shiftKey?last:first).focus();}
 };
 const focusin=e=>{if(active()&&!sheet.contains(e.target))(focusable()[0]||sheet).focus({preventScroll:true});};
 document.addEventListener('keydown',keydown,true);document.addEventListener('focusin',focusin,true);
 const viewport=window.visualViewport;
 const fitViewport=()=>{
  if(!viewport)return;
  sheet.style.setProperty('--kiro-sheet-height',viewport.height+'px');
  sheet.style.setProperty('--kiro-sheet-limit',Math.floor(viewport.height*.85)+'px');
  sheet.style.setProperty('--kiro-sheet-top',viewport.offsetTop+'px');
 };
 viewport?.addEventListener('resize',fitViewport);viewport?.addEventListener('scroll',fitViewport);
 sheet.releaseModal=()=>{document.removeEventListener('keydown',keydown,true);document.removeEventListener('focusin',focusin,true);viewport?.removeEventListener('resize',fitViewport);viewport?.removeEventListener('scroll',fitViewport);};
 socialSheet=sheet;document.body.append(sheet);fitViewport();calls.place();
 queueMicrotask(()=>{if(active()&&!sheet.contains(document.activeElement))sheet.focus({preventScroll:true});});
 return {sheet,panel};
}
let nativePermissionSettings=false,permissionSheetUpdate=null;
window.KiroEnableNativePermissionSettings=()=>{nativePermissionSettings=true;permissionSheetUpdate?.();};
window.KiroPermissionStateChanged=state=>permissionSheetUpdate?.(state);
function showPermissionSheet(){
 const {sheet,panel}=openSheet('Call permissions');
 const notice=el('p','','fine');notice.setAttribute('role','status');
 const help=el('p','Microphone is used for voice calls. Camera is used when you turn on video. You can change access in Android settings at any time.','fine');
 panel.append(help);
 const rows={};
 function send(type,kind){
  if(!nativePermissionSettings||!window.gameHost?.postMessage){notice.textContent='Permission controls require the updated Android app. You can manage access in Android Settings.';return;}
  try{window.gameHost.postMessage(JSON.stringify({type,...(kind?{kind}:{})}));}catch{notice.textContent='Could not reach Android permission settings.';}
 }
 for(const [kind,label,symbol] of [['microphone','Microphone','mic'],['camera','Camera','video']]){
  const row=el('div','','kiro-permission-row'),copy=el('div'),status=el('small','Checking…','fine');
  copy.append(el('strong',label),status);
  const action=b('Turn on',()=>send('permission:request',kind),'brand-button');action.disabled=true;
  row.append(icon(symbol),copy,action);panel.append(row);rows[kind]={status,action};
 }
 const settings=b('Open Android settings',()=>send('permission:settings'),'subtle');settings.disabled=!nativePermissionSettings;panel.append(settings,notice);
 const refresh=state=>{
  if(socialSheet!==sheet)return;
  settings.disabled=!nativePermissionSettings;
  if(!nativePermissionSettings){for(const {status,action} of Object.values(rows)){status.textContent='Unavailable in this build';action.disabled=true;}notice.textContent='Use the updated Android APK to manage permissions here.';return;}
  if(!state){send('permission:state');return;}
  notice.textContent=state.error||'';
  for(const [kind,{status,action}] of Object.entries(rows)){
   const value=state[kind];status.textContent=value==='granted'?'Allowed':value==='needs-settings'?'Not allowed · change in settings':value==='denied'?'Not allowed':'Unknown';
   action.textContent=value==='granted'||value==='needs-settings'?'Settings':'Turn on';
   action.disabled=Boolean(state.busy)||!['granted','needs-settings','denied'].includes(value);
   action.onclick=()=>send(value==='granted'||value==='needs-settings'?'permission:settings':'permission:request',kind);
  }
  settings.disabled=Boolean(state.busy);
 };
 permissionSheetUpdate=refresh;
 const visible=()=>{if(!document.hidden)refresh();};document.addEventListener('visibilitychange',visible);
 sheet.cleanup=()=>{document.removeEventListener('visibilitychange',visible);if(permissionSheetUpdate===refresh)permissionSheetUpdate=null;};
 refresh();
}
function actionRow(symbol,title,detail,action,extra=''){
 const row=b('',action,'kiro-settings-row '+extra),copy=el('span');
 copy.append(el('strong',title));if(detail)copy.append(el('small',detail));
 row.append(icon(symbol),copy,icon('chevron'));return row;
}
function showCreateSheet(){
 const {panel}=openSheet('Create');
 const open=(section=null)=>{closeSocialSheet();studioIntent=section;go('mog')};
 panel.append(actionRow('game','Make your own game','Generate a game in AI Studio',()=>{aiStudioSelection=null;open('prompt')}));
 if(nativeMogPreview)panel.append(actionRow('game','Kiro game starters','Preview Dino Run or Snakes & Ladders',showKiroStarters));
 if(auth.hosted){
  panel.append(actionRow('folder','Game projects','Open a saved project',()=>open('projects')),
   actionRow('edit','Refine a game','Select a project and describe your changes',()=>open('refine')),
   actionRow('share','Publish a game','Choose a project with an eligible version',()=>open('publish')));
 }
}
function dmRow(r,onClick){
 const btn=b('',()=>onClick(r,btn),'dm-row'),info=el('div','','dm-person');
 info.append(el('strong',r.peer.name),el('span',r.preview||'@'+r.peer.username,'fine'));
 btn.append(avatarNode(r.peer.name,r.peer.avatar),info);
 if(r.unread){const dot=el('span','','dm-unread');dot.setAttribute('aria-label',r.callEvent?'Unread call':'Unread message');btn.append(dot);}
 if(r.lastMessageAt){const time=el('time',relativeTime(r.lastMessageAt));time.dateTime=new Date(r.lastMessageAt).toISOString();btn.append(time);}
 return btn;
}
function dmPicker(host,valid,onSelect,{requests=false,quick=false,selected=null}={}){
 const rows=el('div','','dm-rows'),note=el('p','','fine'),shortcuts=el('div','','dm-quick');
 const {box,input:search}=searchBox('Search friends','Search friends');
 let all=[],cursor=null,busy=false,loaded=false,showRequests=false;
 const more=b('Load more',()=>load());more.hidden=true;
 const toggle=b('Requests',()=>{showRequests=!showRequests;toggle.textContent=showRequests?'Messages':'Requests';draw()});
 const heading=el('div','','dm-heading');heading.append(el('h2','Messages'),toggle);
 const draw=()=>{
  const q=search.value.trim().toLowerCase();
  const match=all.filter(r=>(r.peer.name+' '+r.peer.username).toLowerCase().includes(q)).sort((a,b)=>(b.lastMessageAt||0)-(a.lastMessageAt||0));
  const accepted=match.filter(r=>r.status==='accepted'),pending=match.filter(r=>r.status==='pending');
  rows.replaceChildren();shortcuts.replaceChildren();shortcuts.hidden=!quick||Boolean(q)||showRequests;
  if(!shortcuts.hidden){
   for(const r of accepted.slice(0,6)){
    const btn=b('',()=>onSelect(r));btn.append(avatarNode(r.peer.name,r.peer.avatar),el('span',r.peer.name));shortcuts.append(btn);
   }
   shortcuts.hidden=!shortcuts.children.length;
  }
  if(!showRequests){
   for(const r of accepted){
    const row=selected?b('',()=>onSelect(r,row),'kiro-recipient'):dmRow(r,onSelect);
    if(selected){
     row.append(avatarNode(r.peer.name,r.peer.avatar),el('strong',r.peer.name),el('small','@'+r.peer.username));
     row.setAttribute('aria-label',r.peer.name+' @'+r.peer.username);
     row.setAttribute('aria-pressed',String(selected.has(r.peer.uid)));
    }
    if(requests&&r.callEvent?.outcome==='missed'){
     const item=el('div','','dm-callback-row');
     row.classList.add('dm-missed-call');
     item.append(row,b('Call',()=>startCall(r.peer,r.callEvent.type),'dm-callback'));
     rows.append(item);
    }else rows.append(row);
   }
  }else{
   for(const r of pending){
    const line=el('div','','dm-request');line.append(avatarNode(r.peer.name,r.peer.avatar),el('span','@'+r.peer.username));
    if(r.received){
     const decide=async accept=>{await api('friend-decision',{id:r.id,accept});if(valid()){dmInboxCache=null;all=[];cursor=null;await load()}};
     line.append(b('Accept',()=>decide(true)),b('Decline',()=>decide(false)));
    }else line.append(el('small','Requested'));
    rows.append(line);
   }
  }
  if(!rows.children.length&&loaded)rows.append(el('p',q?'No matching friends.':showRequests?'No friend requests.':'Find a player in Discover and add them as a friend.','fine'));
 };
 async function load(){
  if(busy||!valid())return;
  busy=true;more.disabled=true;note.textContent='Loading friends…';
  try{
   const first=!cursor;
   const r=first&&dmInboxCache&&Date.now()-dmInboxCache.at<15000?dmInboxCache.data:await api('dm-inbox',cursor?{cursor}:{});
   if(!valid())return;
   if(first)dmInboxCache={at:Date.now(),data:r};
   for(const item of r.items){if(item.unread)dmUnread.add(item.peer.uid);else dmUnread.delete(item.peer.uid);}
   refreshUnread();
   all=[...new Map([...all,...r.items].map(x=>[x.id,x])).values()];cursor=r.nextCursor;loaded=true;
   draw();more.textContent='Load more';more.hidden=!cursor;note.textContent='';
  }catch(e){if(valid()){note.textContent=e.message;more.hidden=false;more.textContent='Retry'}}
  finally{busy=false;more.disabled=false;}
 }
 search.oninput=draw;host.append(box,shortcuts,...(requests?[heading]:[]),rows,note,more);load();
}
document.addEventListener('kiro-call-history-changed',()=>{
 if(route==='inbox'&&!dmPeer)showDirectInbox();
});
function showDirectInbox(){
 updateChrome();
 const epoch=accessEpoch,root=wrap();root.classList.add('dm-inbox');
 const valid=()=>root.isConnected&&route==='inbox'&&accessEpoch===epoch;
 if(dmPeer){
  root.classList.add('dm-conversation');
  renderDirectThread(root,dmPeer,valid,()=>{dmPeer=null;showDirectInbox()});return;
 }
 root.append(pageHeading('Chats',null,iconButton('people','Find friends',()=>{discoverState.mode='players';go('discover')})));
 dmPicker(root,valid,r=>{dmPeer=r.peer;showDirectInbox()},{requests:true,quick:true});
 root.append(b('Groups and meetings',()=>{location.href='club.html?from=scroll'},'subtle'));
}
async function directMessageId(uid,operationId){
 const bytes=new TextEncoder().encode(uid+':'+operationId);
 const hash=await crypto.subtle.digest('SHA-256',bytes);
 return [...new Uint8Array(hash)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
}
function showCallHistory(peer){
 const {sheet,panel}=openSheet('Call history'),note=el('p','Loading calls…','fine');
 panel.append(note);
 return api('call-history',{userId:peer.uid}).then(result=>{
  if(socialSheet!==sheet)return;
  note.textContent=result.calls.length?'':'No calls with '+peer.name+' yet.';
  for(const entry of result.calls){
   const item=el('div','','work-card');
   const type=entry.type==='video'?'Video call':'Voice call';
   const label=entry.status==='missed'?'Missed':entry.incoming?'Incoming':'Outgoing';
   item.append(el('strong',label+' · '+type),el('p',new Date(entry.createdAt).toLocaleString(),'fine'),b('Call again',()=>{closeSocialSheet();return startCall(peer,entry.type)}));
   panel.append(item);
  }
 }).catch(error=>{if(socialSheet===sheet)note.textContent=error.message;});
}
function renderDirectThread(host,peer,outerValid,onBack){
 const heading=el('div','','dm-heading'),identity=el('div','','dm-person');
 const profileLink=b(peer.name,()=>showCallHistory(peer),'dm-thread-name');
 profileLink.setAttribute('aria-label',peer.name+' · Call history');
 identity.append(profileLink,el('small','@'+peer.username,'fine'));
 heading.append(iconButton('back','Back to chats',onBack),avatarNode(peer.name,peer.avatar),identity);
 const callControls=el('div','','dm-call-controls'),availability=el('p','','dm-call-availability fine');availability.setAttribute('role','status');
 for(const [label,type] of [['Voice call','audio'],['Video call','video']]){
  const action=iconButton(type==='audio'?'phone':'video',label,async()=>{
   try{const reason=callUnavailableReason();if(reason)throw Error(reason);await startCall(peer,type);refreshCallAvailability()}
   catch(e){availability.hidden=false;availability.textContent=e.message;}
  });
  callControls.append(action);
 }
 heading.append(callControls);
 const list=el('div','','dm-thread'),note=el('p','','fine'),form=el('form','','dm-compose'),input=control('input','Message');
 const send=el('button','','kiro-icon-button'),older=b('Load older messages',()=>load('before'));older.hidden=true;
 send.type='submit';send.setAttribute('aria-label','Send message');send.append(icon('send'));
 const shareButton=iconButton('game','Share a game',()=>showConversationGamePicker(peer,()=>load()));
 input.placeholder='Message…';input.maxLength=500;input.value=dmDrafts.get(peer.uid)||'';
 input.oninput=()=>{if(input.value)dmDrafts.set(peer.uid,input.value);else dmDrafts.delete(peer.uid);};
 note.setAttribute('role','status');list.setAttribute('role','log');
 form.append(shareButton,input,send);host.replaceChildren(heading,availability,older,list,note,form);refreshCallAvailability();
 const valid=()=>outerValid()&&list.isConnected;
 const ordered=new Map(),nodes=new Map(),gameLookups=new Map();
 let first=null,last=null,loading=false,submitting=false,readId=null,peerReadId=null;
 const outbox=dmPending.get(peer.uid)||new Map();dmPending.set(peer.uid,outbox);
 function gameCard(message){
  const card=el('div','','dm-game-card'),title=el('strong',message.bodyText||'Kiro game'),credit=el('small','','fine');
  const catalog=()=>{
   const known=lookup(message.gameId);
   if(known)return Promise.resolve(known);
   if(!gameLookups.has(message.gameId)){
    const task=api('catalog-detail',{gameId:message.gameId}).then(x=>catalogGame(x.game)).catch(e=>{gameLookups.delete(message.gameId);throw e});
    gameLookups.set(message.gameId,task);
   }
   return gameLookups.get(message.gameId);
  };
  const art=el('div','','dm-game-card-art');
  const actions=el('div','','row');
  actions.append(b('Play',()=>{if(valid())return launchGameById(message.gameId,title.textContent)}),
   iconButton('share','Share this game',async()=>{const game=await catalog();if(valid()){if(!game)throw Error('Game is no longer available.');showGameShare(game)}}));
  card.append(art,title,credit,actions);
  catalog().then(game=>{if(game&&card.isConnected){art.append(gameArt(game));credit.textContent='@'+(game.creator||'kiro');}}).catch(()=>{});
  return card;
 }
 function draw(){
  const items=[...ordered.values(),...[...outbox.values()].filter(m=>!ordered.has(m.id))];
  items.sort((a,b)=>a.createdAt-b.createdAt||a.id.localeCompare(b.id));
  let previous=null,cursor=list.firstChild;
  for(const m of items){
   const mine=m.senderUid===user?.uid;
   let block=nodes.get(m.id);
   if(!block){
    block=el('div','','dm-bubble '+(mine?'mine':'theirs'));
    let content;
    if(m.type==='game_card')content=gameCard(m);
    else if(m.type==='call_event'&&m.callEvent){
     content=el('div','','dm-call-event');
     content.append(icon(m.callEvent.type==='video'?'video':'phone'),el('strong',m.bodyText));
     if(Number.isFinite(m.callEvent.durationMs)){
      const seconds=Math.floor(m.callEvent.durationMs/1000);
      content.append(el('span',Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'),'fine'));
     }
     if(m.callEvent.phase==='terminal')content.append(b('Call again',()=>startCall(peer,m.callEvent.type),'dm-callback'));
    }else content=el('div',m.bodyText||'');
    block.append(content,el('small','','dm-time'),b('Retry',()=>transmit(m),'subtle'));
    nodes.set(m.id,block);
   }
   block.classList.toggle('dm-grouped',previous?.senderUid===m.senderUid&&m.createdAt-previous.createdAt<120000);
   const stamp=block.querySelector('.dm-time'),retry=block.lastElementChild;
   stamp.textContent=m.type==='call_event'?dmTime(m.callEvent?.eventAt??m.createdAt):m.state==='sending'?'Sending…':m.state==='failed'?'Failed to send':dmTime(m.createdAt)+(mine?(m.id===peerReadId?' · Seen':' · Sent'):'');
   retry.hidden=m.state!=='failed';
   if(block!==cursor)list.insertBefore(block,cursor);else cursor=cursor.nextSibling;
   previous=m;
  }
 }
 async function load(direction='after'){
  if(loading||!valid()||document.hidden)return;
  loading=true;
  try{
   const request={userId:peer.uid,direction:direction==='after'&&!last?'latest':direction};
   if(request.direction!=='latest')request.cursor=request.direction==='before'?first:last;
   if(request.direction!=='latest'&&!request.cursor)return;
   const r=await api('dm-list',request);if(!valid())return;
   peerReadId=r.peerReadId??null;
   const wasBottom=list.scrollHeight-list.scrollTop-list.clientHeight<80,oldHeight=list.scrollHeight,oldTop=list.scrollTop;
   for(const m of r.messages){ordered.set(m.id,m);outbox.delete(m.id);}
   if(r.oldest&&(request.direction==='before'||!first))first=r.oldest;
   if(r.newest&&request.direction!=='before')last=r.newest;
   if(request.direction!=='after')older.hidden=!r.more;
   draw();
   if(r.messages.length){if(request.direction==='before')list.scrollTop=oldTop+list.scrollHeight-oldHeight;else if(wasBottom||request.direction==='latest')list.scrollTop=list.scrollHeight;}
   note.textContent=ordered.size||outbox.size?'':'Start the conversation.';
   const latest=[...ordered.values()].sort((a,b)=>a.createdAt-b.createdAt||a.id.localeCompare(b.id)).at(-1);
   if(latest&&latest.senderUid!==user?.uid&&readId!==latest.id&&!document.hidden&&!list.closest('[inert]')){
    try{await api('dm-read',{userId:peer.uid,messageId:latest.id});if(valid()){readId=latest.id;dmUnread.delete(peer.uid);dmInboxCache=null;refreshUnread();}}catch{}
   }
  }catch(e){if(valid())note.textContent=e.message;}
  finally{loading=false;}
 }
 async function transmit(item){
  if(item.inFlight||!valid())return;
  item.inFlight=true;item.state='sending';draw();
  try{
   const result=await api('dm-send',{userId:peer.uid,type:'text',operationId:item.operationId,text:item.bodyText});
   outbox.delete(item.id);
   if(!valid())return;
   ordered.set(result.message.id,result.message);dmInboxCache=null;draw();
  }catch(e){
   item.state='failed';
   if(valid()){note.textContent=e.message;draw();}
  }finally{item.inFlight=false;}
 }
 form.onsubmit=async e=>{
  e.preventDefault();const text=input.value.trim(),uid=user?.uid;
  if(!valid()||submitting||!text)return;
  submitting=true;
  try{
   const operationId=crypto.randomUUID(),id=await directMessageId(uid,operationId);
   if(!valid())return;
   const item={id,operationId,bodyText:text,createdAt:Date.now(),senderUid:uid,type:'text',state:'sending'};
   outbox.set(id,item);
   if(input.value.trim()===text){input.value='';dmDrafts.delete(peer.uid);}
   const pending=transmit(item);list.scrollTop=list.scrollHeight;await pending;
  }finally{submitting=false;}
 };
 const tick=async()=>{if(!valid())return;if(!document.hidden)await load();if(valid())setTimeout(tick,8000)};
 draw();load('latest').finally(()=>{if(valid())setTimeout(tick,8000)});
}
function showConversationGamePicker(peer,onSent){
 const {panel}=openSheet('Share a game');
 const {box,input}=searchBox('Search published games','Search published games'),result=el('div');
 const draw=()=>{
  const q=input.value.trim().toLowerCase(),available=games.filter(g=>g.canonical&&g.title.toLowerCase().includes(q));
  result.replaceChildren(...available.map(game=>actionRow('game',game.title,'@'+game.creator,()=>showGameShare(game,peer,onSent))));
  if(!available.length)result.append(el('p','No loaded published games match.','fine'));
 };
 input.oninput=draw;panel.append(box,result);draw();
}
function showGameShare(game,initialPeer=null,onSent){
 const {sheet,panel}=openSheet('Share game'),epoch=accessEpoch;
 panel.classList.add('kiro-game-share');
 const valid=()=>socialSheet===sheet&&sheet.isConnected&&epoch===accessEpoch;
 const selected=new Map(),operations=new Map(),notice=el('p','','fine');
 if(initialPeer)selected.set(initialPeer.uid,initialPeer);
 const card=el('div','','kiro-share-preview');card.append(gameArt(game),el('strong',game.title));panel.append(card);
 const send=b('Send',async()=>{
  if(!selected.size||send.disabled)return;
  send.disabled=true;notice.textContent='Sending…';
  let lastRequestAt=0;
  try{
   for(const [id,peer] of selected){
    if(!valid())break;
    let operation=operations.get(id);
    if(operation?.done)continue;
    if(!operation){operation={id:crypto.randomUUID(),done:false};operations.set(id,operation);}
    const wait=750-(performance.now()-lastRequestAt);
    if(wait>0&&lastRequestAt)await new Promise(resolve=>setTimeout(resolve,wait));
    if(!valid())break;
    lastRequestAt=performance.now();
    try{await api('dm-send',{userId:id,operationId:operation.id,type:'game_card',gameId:game.id});operation.done=true;dmInboxCache=null;}
    catch(e){if(valid())notice.textContent='Could not send to @'+peer.username+'. '+e.message;}
   }
   if(!valid())return;
   if([...selected.keys()].every(id=>operations.get(id)?.done)){notice.textContent='Game sent.';onSent?.();}
   else send.textContent='Retry sending';
  }finally{if(valid())sync();}
 },'brand-button');
 const sync=()=>{const remaining=[...selected.keys()].filter(id=>!operations.get(id)?.done).length;send.disabled=!remaining;if(send.textContent!=='Retry sending')send.textContent=remaining?'Send to '+remaining+' '+(remaining===1?'friend':'friends'):'Send';};
 dmPicker(panel,valid,(r,row)=>{
  const {peer}=r;if(send.disabled&&notice.textContent==='Sending…'||operations.get(peer.uid)?.done)return;
  if(selected.has(peer.uid))selected.delete(peer.uid);else selected.set(peer.uid,peer);
  row.setAttribute('aria-pressed',String(selected.has(peer.uid)));sync();
 },{selected});
 notice.setAttribute('role','status');panel.append(notice,send,b('Share outside Kiro',()=>externalGameShare(game),'subtle'));sync();
}
function openGameChat(){
 if(userDialog.hidden)return;const epoch=accessEpoch,launchSeq=seq,body=userDialog.querySelector('.playbody');let host=document.getElementById('kiro-game-chat');
 if(host){host.remove();return;}
 host=el('section','','dm-game-chat');host.id='kiro-game-chat';host.setAttribute('aria-label','Chat while playing');
 const toolbar=el('header','','dm-game-chat-toolbar'),content=el('div');
 toolbar.append(el('h3','Chat while playing'),iconButton('close','Hide chat',()=>host.remove()));
 host.append(toolbar,content);body.append(host);
 const valid=()=>host.isConnected&&!userDialog.hidden&&seq===launchSeq&&epoch===accessEpoch;
 const thread=peer=>renderDirectThread(content,peer,valid,choose);
 const choose=()=>{content.replaceChildren();dmPicker(content,valid,r=>{dmPeer=r.peer;thread(r.peer);});};
 if(dmPeer)thread(dmPeer);else choose();
}

function showExtras(){
 const root=wrap(el('h1','Friends & challenges'),el('p','Friend challenges and quick ways to play. No posts.'));
 const strip=el('div','','home-strip');
 const story=b('',()=>go('mog'));story.append(el('span','+','orb'),document.createTextNode('Your game'));strip.append(story);
 for(const g of games.slice(0,5)){
  const x=b('',()=>launch(g));x.append(el('span',g.icon,'orb'),document.createTextNode(g.title));strip.append(x);
 }
 root.append(strip,b('Open Game Scroll',()=>go('home'),'brand-button'),el('h2','Recommended for you'),grid(ranked().slice(0,9)));
 if(auth.hosted){const version=liveView;api('stories').then(r=>{
  if(version!==liveView||!r.stories?.length)return;
  const group=el('div','','row');group.append(el('h2','Friends’ challenges'));
  for(const s of r.stories){const g=games.find(g=>g.id===s.gameId);if(g)group.append(b(s.text||g.title,()=>launch(g)))}
  root.insertBefore(group,root.children[3]);
 }).catch(()=>{});}
}
const discoverState={query:'',genre:'',mode:'games'};
function searchBox(label,placeholder,value=''){
 const box=el('label','','kiro-search'),input=control('input',label);
 input.type='search';input.placeholder=placeholder;input.value=value;box.append(icon('search'),input);
 return {box,input};
}
function showDiscover(){
 const root=wrap(),body=el('div','','kiro-discover-results');root.classList.add('kiro-discover');
 const row=el('form','','kiro-search-row'),{box,input:q}=searchBox('Search games or players','Search games or @username',discoverState.query);
 const save=iconButton('bookmark','Saved games',()=>go('saved'));row.append(box,save);
 const modes=el('div','','profile-mode'),cats=control('select','Game category');
 for(const c of ['',...new Set(games.map(g=>g.genre))]){
  const option=el('option',c||'All genres');option.value=c;cats.append(option);
 }
 cats.value=discoverState.genre;
 const refresh=()=>{
  const players=discoverState.mode==='players';
  cats.hidden=players;
  if(players){
   body.replaceChildren(el('p','Enter an exact @username and select Search players.','fine'),b('Search players',findPlayer,'brand-button'));
   return;
  }
  const query=q.value.trim().toLowerCase();
  const list=ranked().filter(game=>(!cats.value||game.genre===cats.value)&&(game.title+' '+game.genre+' '+game.description).toLowerCase().includes(query));
  const starterTerms=text=>text.toLowerCase().replaceAll('&','and').replace(/[^a-z0-9 ]/g,' ').trim().split(/\s+/)
   .filter(Boolean).map(word=>word==='snakes'?'snake':word==='ladders'?'ladder':word);
  const terms=starterTerms(query);
  const starters=auth.hosted?kiroStarters.filter(game=>(!cats.value||game.genre===cats.value||game.genre==='Board game'&&cats.value==='Board')&&
   terms.every(term=>starterTerms([game.title,game.genre,game.description].join(' ')).some(word=>word.startsWith(term)))):[];
  body.replaceChildren();
  if(!query&&list.length)body.append(grid(list,true));
  if(starters.length){
   const reviewed=el('section','','kiro-reviewed-discover');
   reviewed.append(el('h2','Kiro starter editions'));
   for(const game of starters)reviewed.append(starterEditionRow(game,'Reviewed Kiro game',()=>openReviewedStarter(game)));
   body.append(reviewed);
  }
  if(query&&list.length)body.append(grid(list,true));
  if(!list.length&&!starters.length)body.append(el('p','No loaded games match.'));
  const more=catalogueMore();if(more)body.append(more);
 };
 const findPlayer=async()=>{
  const query=q.value.trim();
  if(!/^@?[a-zA-Z0-9_]{3,24}$/.test(query))throw Error('Enter a valid @username.');
  body.replaceChildren(el('p','Searching…','fine'));
  try{
   const r=await api('search-username',{username:query});
   if(!root.isConnected||discoverState.mode!=='players'||q.value.trim()!==query)return;
   body.replaceChildren(r.profile?playerRow(r.profile):el('p','No player found.'));
  }catch(e){if(root.isConnected&&discoverState.mode==='players')body.replaceChildren(el('p',e.message,'error'),b('Retry',findPlayer));}
 };
 for(const [mode,label] of auth.hosted?[['games','Games'],['players','Players']]:[]){
  const tab=b(label,()=>{discoverState.mode=mode;for(const node of modes.children)node.setAttribute('aria-pressed',String(node===tab));refresh()});
  tab.setAttribute('aria-pressed',String(discoverState.mode===mode));modes.append(tab);
 }
 q.oninput=()=>{discoverState.query=q.value;refresh()};
 cats.onchange=()=>{discoverState.genre=cats.value;refresh()};
 row.onsubmit=e=>{e.preventDefault();if(discoverState.mode==='players')findPlayer().catch(error=>message(error.message,true));};
 const notice=el('p','','fine');notice.id='notice';notice.setAttribute('role','status');
 const heading=el('h1','Discover','kiro-visually-hidden');
 const filters=el('div','','discover-filters');
 filters.append(...(auth.hosted?[modes]:[]),cats);
 filters.hidden=!discoverState.query&&!discoverState.genre&&discoverState.mode==='games';
 q.onfocus=()=>{filters.hidden=false;};
 root.append(heading,row,filters,notice,body);
 refresh();
}
function showSaved(){
 const root=wrap(pageHeading('Saved games',()=>window.KiroBack()||go('discover')));const notice=el('p');notice.id='notice';notice.setAttribute('role','status');root.append(notice);
 const entries=d.saved.map(lookup).filter(Boolean);if(auth.hosted)resolveSaved().catch(e=>message(e.message,true));
 if(!entries.length&&!d.saved.length)root.append(el('p','No games saved yet.'),b('Browse games',()=>go('home')));
 if(auth.hosted)for(const id of d.saved.filter(id=>model?.missingSaved?.has(id))){const unavailable=el('div','','row');unavailable.append(el('p','Unavailable or archived game · '+id),b('Remove',()=>toggleSaved(id).then(showSaved)));root.append(unavailable)}
 for(const g of entries){const row=el('div','','row kiro-saved-row');row.append(tile(g),b('Remove '+g.title,()=>{return toggleSaved(g.id).then(showSaved)}));root.append(row)}
 const more=accountMore('saved','Load more saved games',showSaved);if(more)root.append(more);
}
function profileSource(){return auth.hosted? (model?.mine||[]):d.made;}
function forgetGame(id){
 withdrawnGames.add(id);
 savedCatalog.delete(id);
 cache.drop('catalog');cache.drop('home');
 games=games.filter(item=>item.id!==id);
 if(model){
  model.mine=(model.mine||[]).filter(item=>item.id!==id);
  if(model.catalog)model.catalog={...model.catalog,games:model.catalog.games.filter(item=>item.id!==id)};
  model.missingSaved??=new Set();model.missingSaved.add(id);
 }
}

function ownerActionNotice(node,text){
 if(!node)return;
 node.textContent=text;
 setTimeout(()=>{if(node.isConnected&&node.textContent===text)node.textContent='';},3000);
}
function ownerDeleteButton(label,action){
 const x=b(label,action,'kiro-delete-action');
 x.prepend(icon('trash'));return x;
}
function confirmOwnerDelete(body,title,trigger,onDelete,isDraft=false){
 const previous=[...body.childNodes];
 const error=el('p','','error');error.setAttribute('role','alert');
 const cancel=b('Cancel',()=>{body.replaceChildren(...previous);trigger.focus({preventScroll:true});});
 const confirm=ownerDeleteButton('Delete permanently',async()=>{
  if(confirm.disabled)return;
  confirm.disabled=cancel.disabled=true;
  error.textContent='';
  try{await onDelete();}
  catch(e){if(error.isConnected)error.textContent=e.message;}
  finally{confirm.disabled=cancel.disabled=false;if(error.isConnected&&error.textContent)confirm.focus({preventScroll:true});}
 });
 body.replaceChildren(el('h3','Delete '+title+'?'),el('p',isDraft?
  'This permanently removes this private draft and its editable versions. This cannot be undone.':
  'This permanently removes the game and editable versions. This cannot be undone.'),cancel,confirm,error);
 cancel.focus({preventScroll:true});
}
function ownerGameActions(game,trigger,fromHold){
 if(game.ownerUid!==user?.uid)return;
 const {panel,sheet}=openSheet(game.title),epoch=accessEpoch;
 sheet.returnFocus=trigger;
 if(fromHold){
  // The tile becomes inert when the sheet opens. Some touch engines retarget
  // the opening finger's release click to the new sheet or its backdrop.
  const stopRelease=event=>{event.preventDefault();event.stopImmediatePropagation();unblock();};
  const unblock=()=>{
   sheet.removeEventListener('click',stopRelease,true);
   sheet.removeEventListener('pointerdown',unblock,true);
   sheet.removeEventListener('keydown',unblock,true);
  };
  sheet.addEventListener('click',stopRelease,true);
  sheet.addEventListener('pointerdown',unblock,true);
  sheet.addEventListener('keydown',unblock,true);
 }
 const body=el('div','','kiro-owner-actions'),error=el('p','','error');
 error.setAttribute('role','alert');panel.append(body);
 const active=()=>sheet.isConnected&&epoch===accessEpoch;
 const change=async action=>{
  await api('game-'+action,{gameId:game.id});
  if(epoch!==accessEpoch)return;
  forgetGame(game.id);
  const closed=active();
  if(closed){sheet.returnFocus=null;closeSocialSheet();}
  if(route==='profile'&&profilePanel==='published'&&!profilePeer){
   showProfile();
   if(closed)$('#screen [data-owner-drafts]')?.focus({preventScroll:true});
   ownerActionNotice($('#screen #notice'),action==='delete'?'Game deleted.':'Game moved to Draft games.');
  }
 };
 const save=b('Save to draft',async()=>{
  if(save.disabled)return;
  save.disabled=remove.disabled=true;error.textContent='';
  try{await change('draft');}
  catch(e){if(active()){error.textContent=e.message;}}
  finally{save.disabled=remove.disabled=false;if(active())save.focus({preventScroll:true});}
 });
 const remove=ownerDeleteButton('Delete',()=>confirmOwnerDelete(body,game.title,remove,()=>change('delete')));
 body.append(save,remove,error);
}

function ownerGameTile(game){
 if(game.ownerUid!==user?.uid)return tile(game);
 const wrap=el('div','','kiro-owner-tile');
 let timer,origin,handled=false;
 const button=tile(game,()=>{if(!handled)launch(game);handled=false});
 button.setAttribute('aria-keyshortcuts','Shift+F10 ContextMenu');
 button.setAttribute('aria-description','Press and hold for game options, or use Shift+F10 or the Menu key.');
 const cancel=()=>{clearTimeout(timer);origin=null;};
 const open=(fromHold=false)=>{cancel();if(!button.isConnected)return;handled=true;ownerGameActions(game,button,fromHold)};
 button.addEventListener('pointerdown',event=>{
  cancel();handled=false;
  if(!event.isPrimary||event.button!==0)return;
  origin={x:event.clientX,y:event.clientY,type:event.pointerType};
  timer=setTimeout(()=>open(true),550);
 });
 button.addEventListener('pointermove',event=>{
  if(origin&&Math.hypot(event.clientX-origin.x,event.clientY-origin.y)>8){handled=true;cancel();}
 });
 for(const type of ['pointerup','pointercancel','pointerleave','blur'])button.addEventListener(type,cancel);
 button.addEventListener('contextmenu',event=>{
  event.preventDefault();
  if(!handled&&origin?.type==='touch')open(true);
 });
 button.addEventListener('keydown',event=>{
  if(event.key==='ContextMenu'||(event.key==='F10'&&event.shiftKey)){
   event.preventDefault();event.stopPropagation();if(!event.repeat)open();
  }else handled=false;
 });
 wrap.append(button);return wrap;
}

function openOwnerDrafts(){
 const {panel,sheet}=openSheet('Draft games');
 const epoch=accessEpoch,notice=el('p','','fine'),body=el('div','','kiro-owner-actions');
 const active=()=>sheet.isConnected&&epoch===accessEpoch;
 notice.setAttribute('role','status');
 panel.append(el('p','Draft games are private. Only you can see them.','fine'),notice,body);
 const load=async feedback=>{
  if(!active())return;
  body.replaceChildren(el('p','Loading drafts…','fine'));
  if(feedback)ownerActionNotice(notice,feedback);
  try{
   const {games:drafts,truncated}=await api('game-drafts',{});
   if(!active())return;
   body.replaceChildren();
   if(!drafts.length)body.append(el('p','No draft games.'));
   if(truncated)body.append(el('p','Showing up to 20 drafts. Delete or republish a draft to see more.','fine'));
   for(const draft of drafts){
    const row=el('section','','work-card kiro-draft-row');
    row.append(el('strong',draft.title));
    if(draft.projectId)row.append(b('Open in Studio',()=>{aiStudioSelection=draft.projectId;closeSocialSheet();go('mog')}));
    row.append(b('Republish',async()=>{
     await api('game-republish',{gameId:draft.id});
     if(epoch!==accessEpoch)return;
     withdrawnGames.delete(draft.id);savedCatalog.delete(draft.id);model?.missingSaved?.delete(draft.id);
     cache.drop('catalog');cache.drop('home');
     if(sheet.isConnected)closeSocialSheet();
     model.mineReady=false;await loadMine();await refreshCatalog(model,epoch);showProfile();
    }));
    const remove=ownerDeleteButton('Delete draft',()=>confirmOwnerDelete(body,draft.title,remove,async()=>{
     await api('game-delete',{gameId:draft.id});
     if(epoch!==accessEpoch)return;
     forgetGame(draft.id);
     if(active()){sheet.focus({preventScroll:true});await load('Draft deleted.');}
    },true));
    remove.setAttribute('aria-label','Delete draft '+draft.title);row.append(remove);
    body.append(row);
   }
  }catch(error){
   if(active())body.replaceChildren(el('p',error.message,'error'),b('Retry',()=>load()));
  }
 };
 load();
}

function avatarNode(name,jpeg){
 const avatar=el('div',(name||'P').charAt(0).toUpperCase(),'avatar kp-avatar');
 if(typeof jpeg==='string'&&/^[A-Za-z0-9+/]+={0,2}$/.test(jpeg)&&jpeg.length<=12000){
  const img=el('img');img.alt='Profile photo';img.src='data:image/jpeg;base64,'+jpeg;
  img.onerror=()=>avatar.replaceChildren(document.createTextNode((name||'P').charAt(0).toUpperCase()));avatar.replaceChildren(img);
 }
 return avatar;
}
function profileTab(name){
 if(name==='activity')profileActivityFrom=profilePanel==='settings'?'settings':'published';
 if(profilePeer||followPanels.includes(name))profileStateAt=0;
 profilePanel=name;profilePeer=null;profileListName=null;profileListReturn=null;screen.scrollTop=0;
 showProfile();
}
function backFromProfileDetail(){
 if(profilePanel==='activity'){profileTab(profileActivityFrom);return;}
 if(followPanels.includes(profilePanel)){
  profilePanel='published';screen.scrollTop=0;showProfile();return;
 }
 if(profileListReturn){
  const previous=profileListReturn;profileListReturn=null;
  profilePeer=previous.peer;profilePanel=previous.panel;profileListName=previous.name;screen.scrollTop=0;showProfile();return;
 }
 profileTab('published');
}
function openFollowDetail(section,username=null){
 profilePanel=section;profileListName=username;screen.scrollTop=0;showProfile();
}
function followDetail(root,uid,section,valid){
 const title=section==='followers'?'Followers':'Following';
 root.classList.add('kp-screen');
 root.append(pageHeading(title,backFromProfileDetail));
 const content=el('section','','kp-screen-content kp-follow');
 const tabs=el('div','','kp-follow-tabs');tabs.setAttribute('role','group');tabs.setAttribute('aria-label','Connections');
 for(const key of followPanels){
  const tab=b(key==='followers'?'Followers':'Following',()=>{if(key!==section)openFollowDetail(key,profileListName)});
  tab.setAttribute('aria-pressed',String(key===section));tabs.append(tab);
 }
 if(profileListName)content.append(el('p','@'+profileListName,'kp-screen-caption'));
 content.append(tabs);root.append(content);
 renderFollowPage(content,uid,section,valid);
}
function renderProfileActivity(root,notice,valid){
 root.classList.add('kp-screen');
 const content=el('section','','kp-screen-content kp-activity');
 const heading=el('h2','Your progress');
 const intro=el('p','Local and verified results are shown separately.','kp-screen-caption');
 const cards=el('div','','kp-activity-cards');
 const card=(title,detail)=>{
  const x=el('article','','kp-activity-card');
  x.append(el('h3',title),el('p',detail));cards.append(x);
 };
 root.append(pageHeading('Game activity',backFromProfileDetail),content);
 content.append(heading,intro,cards,notice);
 const localGames=[...new Map([...games,...legacy,...kiroStarters].map(g=>[g.id,g])).values()];
 const played=localGames.filter(game=>d.played[game.id]);
 for(const game of played){
  const best=d.best[game.id],plays=d.played[game.id];
  const detail=Number.isSafeInteger(best)&&best>0?'Best score · '+best:'Played · '+plays+(plays===1?' round':' rounds');
  card(game.title,detail+' · Local');
 }
 if(!played.length)card('Local progress','No games played on this device yet.');
 const coins=n=>n+(n===1?' coin':' coins');
 if(auth.hosted){
  const ledger=model?.ledger||[];
  let showed=false;
  for(const item of ledger){
   if(!Number.isSafeInteger(item?.coins)||item.coins<=0)continue;
   if(/^Multiplication Master · (easy|medium|hard)$/.test(item.reason||'')){
    card('Multiplication Master','Verified challenge · '+coins(item.coins));showed=true;
   }else if(item.reason==='Verified game points'){
    card('Verified game points','Verified reward · '+coins(item.coins));showed=true;
   }
  }
  if(!showed)card('Verified progress',model?.failed?.ledger?'Verified results could not load.':
   model?.cursors?.ledger===undefined?'Loading verified results…':model?.cursors?.ledger?'No verified rewards on this page.':'No verified rewards recorded yet.');
  const more=accountMore('ledger',model?.failed?.ledger?'Retry verified results':'Load more verified history',()=>{if(valid())showProfile()});
  if(more)content.append(more);
  if(model?.cursors?.ledger===undefined&&!model.loading.ledger&&!model.failed.ledger){
   loadAccountPage('ledger').then(()=>{if(valid())showProfile()},()=>{if(valid())showProfile()});
  }
 }else card('Verified progress','Connect to Kiro to see online rewards.');
 const known=new Map(localGames.map(game=>[game.id,game.title]));
 const earned=[...new Set(Array.isArray(d.wins)?d.wins:[])].map(id=>known.get(id)).filter(Boolean);
 if(earned.length)card('Milestones',earned.map(title=>title+' · first completion (Local)').join(' • '));
}
function profileError(host,error){host.replaceChildren(el('p',error?.message||'Could not load profile. Try again.','error'),b('Back to profile',()=>profileTab('published')));}
async function overview(uid){
 const current=user?.uid,epoch=accessEpoch;
 const data=await api('profile-overview',{userId:uid});
 if(epoch!==accessEpoch||current!==user?.uid)throw Error('Session changed');
 return data;
}
function showProfile(){
 if(!user)return;
 updateChrome();
 const ticket=++profileTicket,uid=user.uid,epoch=accessEpoch;
 const valid=()=>user?.uid===uid&&epoch===accessEpoch&&route==='profile'&&ticket===profileTicket;
 const root=wrap();root.classList.add('kp-profile');
 const notice=el('p','','fine');notice.id='notice';notice.setAttribute('role','status');
 if(followPanels.includes(profilePanel)&&auth.hosted){followDetail(root,profilePeer||uid,profilePanel,valid);root.append(notice);return;}
 if(profilePanel==='activity'){renderProfileActivity(root,notice,valid);return;}
 if(profilePeer){root.append(pageHeading('Player profile',backFromProfileDetail),el('p','Loading player…','fine'));const host=el('div');root.append(host,notice);
  Promise.all([overview(profilePeer),catalogPage(profilePeer)]).then(([result,catalog])=>{if(!valid())return;root.children[1].remove();renderVisitor(host,result,valid,catalog)},error=>{if(valid())profileError(host,error)});return;
 }
 const name=model?.profile?.name||user.name||'Player',made=profileSource(),own=model?.profile||{};
 if(profilePanel==='edit'&&auth.hosted){renderProfileEditor(root,own,name,valid);root.append(notice);return;}
 if(profilePanel==='settings'){renderSettings(root);root.append(notice);return;}
 if(profilePanel==='wallet'&&auth.hosted){const wallet=el('section');root.append(pageHeading('Kiro Coins',()=>profileTab('published')),wallet,notice);renderWallet(wallet,valid);return;}
 const top=el('div','','kp-heading');
 top.append(iconButton('plus','Create',showCreateSheet),el('h1',own.username?'@'+own.username:'My profile'),iconButton('menu','Settings',()=>profileTab('settings')));root.append(top);
 const head=el('div','','profile-head kp-head'),avatar=avatarNode(name,profileState?.avatar),info=el('div');
 const stat=el('div','','kp-stats'),counts={};
 for(const [key,label,value] of [['games','Games',auth.hosted&&!model?.mineReady?undefined:model?.mineCursor?made.length+'+':made.length],['followers','Followers',profileState?.followers],['following','Following',profileState?.following]]){
  const number=el('strong',value===undefined?'—':String(value));counts[key]=number;
  const x=b('',()=>profileTab(key==='games'?'published':key),'kp-stat');x.setAttribute('aria-label',label+(key==='followers'?' — accounts following you':key==='following'?' — accounts you follow':''));if(!auth.hosted&&followPanels.includes(key))x.disabled=true;x.append(number,el('span',label));stat.append(x);
 }
 info.append(el('h2',name,'kp-name'),stat);head.append(avatar,info);root.append(head);
 if(own.bio)root.append(el('p',own.bio,'kp-bio'));
 const actions=el('div','','kp-actions');
 if(auth.hosted){
  actions.append(b('Edit profile',()=>profileTab('edit'),'brand-button'));
  if(own.username)actions.append(b('Share profile',()=>shareProfile(own.username)));
  actions.append(iconButton('people','Find players',()=>{discoverState.mode='players';go('discover')}));
 }else actions.append(b('Local account',()=>profileTab('settings')));
 root.append(actions);
 const tabs=el('div','','profile-mode kp-tabs');
 for(const [key,label,symbol] of [['published','Games','grid'],['saved','Saved','bookmark'],['activity','Activity','activity']]){
  const x=b('',()=>profileTab(key));x.setAttribute('aria-label',label);x.append(icon(symbol));x.setAttribute('aria-pressed',String(profilePanel===key));tabs.append(x);
 }
 root.append(tabs);
 const section=el('section','','kp-section');root.append(section,notice);
 const back=()=>profileTab('published');
 if(profilePanel==='search'&&auth.hosted){
  section.append(el('h2','Find players'));const form=el('form'),input=control('input','Search username');input.placeholder='Search exact @username';input.maxLength=25;const result=el('div');
  const search=b('Search',async()=>{const query=input.value.trim();if(!query)throw Error('Enter a username.');search.disabled=true;try{const r=await api('search-username',{username:query});if(!valid())return;result.replaceChildren(r.profile?playerRow(r.profile):el('p','No player found.'))}finally{search.disabled=false}},'brand-button');form.onsubmit=e=>{e.preventDefault();search.click()};form.append(input,search);section.append(form,result,b('Back',back));
 }else if(profilePanel==='saved'){
  const saved=d.saved.map(lookup).filter(Boolean);if(auth.hosted)resolveSaved().catch(e=>message(e.message,true));section.append(saved.length?grid(saved):el('p',d.saved.length?'Loading or unavailable saved games.':'No games saved yet.'));if(auth.hosted&&d.saved.some(id=>model?.missingSaved?.has(id)))section.append(b('Manage unavailable saves',()=>go('saved')));const more=accountMore('saved','Load more saved games',showProfile);if(more)section.append(more);
 }else{
  if(auth.hosted&&!model.mineReady){
   const failed=model.failed.mine||(!model.homeReady&&model.failed.home);
   const note=el('p',failed?'Could not load your published games.':'Loading published games…','fine');note.setAttribute('role','status');section.append(note);
   if(failed)section.append(b('Retry',async()=>{delete model.failed.mine;if(!model.homeReady){try{await loadHome()}catch{return}}loadMine();if(valid())showProfile();}));
  }
  else if(made.length){
   const tiles=el('div','','grid');
   tiles.append(...(auth.hosted?made.map(ownerGameTile):made.map((g,i)=>tile(fromGame(g.config,g.id||('mine-'+i),name)))));
   tiles.setAttribute('aria-label','Published games by '+name);section.append(tiles);
  }else{const empty=el('div','','first-game');empty.append(icon('game'),el('h2','Create your first game'),b('Create',showCreateSheet,'brand-button'));section.append(empty)}if(auth.hosted){const drafts=b('Draft games',openOwnerDrafts);drafts.dataset.ownerDrafts='';section.append(drafts);}const mineMore=catalogueMore(true);if(mineMore)section.append(mineMore);
 }
 if(auth.hosted&&(!profileState?.profile||Date.now()-profileStateAt>30000)&&(profilePanel==='published'||profilePanel==='saved'||profilePanel==='activity'||profilePanel==='settings'||profilePanel==='followers'||profilePanel==='following')){
  overview(uid).then(result=>{if(!valid())return;profileState=result;profileStateAt=Date.now();cache.put('profile',{profile:{name:result.profile.name,username:result.profile.username,bio:result.profile.bio},avatar:result.avatar,followers:result.followers,following:result.following});counts.followers.textContent=String(result.followers);counts.following.textContent=String(result.following);avatar.replaceWith(avatarNode(name,result.avatar));updateChrome();},error=>{if(valid())message('Profile details could not sync. '+error.message,true)});
 }
}
function playerRow(person,options=null){
 const row=el('button','',options?'kp-player kp-follow-person':'kp-player');row.type='button';
 if(options){
  const identity=el('span','','kp-follow-identity');identity.append(el('strong',person.name),el('small','@'+person.username));
  const avatar=avatarNode(person.name);avatar.setAttribute('aria-hidden','true');row.append(avatar,identity);
 }else row.append(avatarNode(person.name),el('span',person.name+' · @'+person.username));
 row.onclick=()=>{
  if(route!=='profile')go('profile');
  if(options)profileListReturn=options;
  else profileListReturn=null;
  profilePeer=person.uid===user?.uid?null:person.uid;
  profilePanel='published';screen.scrollTop=0;showProfile();
 };
 return row;
}
function renderFollowPage(host,uid,section,valid){
 const rows=el('div','','kp-follow-rows');rows.setAttribute('aria-label',section==='followers'?'Follower accounts':'Following accounts');
 const note=el('p','','kp-screen-caption');note.setAttribute('role','status');
 const more=b('Load more',()=>load(),'kp-follow-more');more.hidden=true;
 host.append(note,rows,more);
 const seen=new Set(),owner={peer:profilePeer,panel:section,name:profileListName};
 let cursor=null,loading=false;
 async function load(){
  if(!valid()||loading)return;
  loading=true;more.disabled=true;note.textContent='Loading '+section+'…';
  try{
   const r=await api('profile-follow-page',{userId:uid,section,limit:20,...(cursor?{cursor}:{})});
   if(!valid())return;
   for(const person of r.items){
    if(!person?.uid||seen.has(person.uid))continue;
    seen.add(person.uid);rows.append(playerRow(person,owner));
   }
   cursor=r.nextCursor&&r.nextCursor!==cursor?r.nextCursor:null;
   note.textContent=seen.size||cursor?'':section==='followers'?'No followers yet.':'Not following anyone yet.';
   more.hidden=!cursor;more.textContent='Load more';
  }catch(error){
   if(!valid())return;
   note.textContent='Could not load '+section+'.';more.hidden=false;more.textContent='Retry';
  }finally{loading=false;more.disabled=false;}
 }
 load();
}
function renderVisitor(host,result,valid,catalog){
 const person=result.profile,head=el('div','','profile-head kp-head'),info=el('div');info.append(el('h1','@'+person.username),el('p',person.name));head.append(avatarNode(person.name,result.avatar),info);host.append(head,el('p',person.bio||'','kp-bio'));
 const stats=el('div','','kp-stats');for(const [key,label] of [['followers','Followers'],['following','Following']]){const x=b('',()=>openFollowDetail(key,person.username));x.setAttribute('aria-label',label+' of @'+person.username);x.append(el('strong',String(result[key])),el('span',label));stats.append(x)}host.append(stats);
 const list=el('section'),actions=el('div','','kp-actions'),follow=b(result.isFollowing?'Following · Unfollow':'Follow',async()=>{follow.disabled=true;try{await api('follow-set',{userId:person.uid,following:!result.isFollowing});if(valid()){profileStateAt=0;profileState=null;showProfile();}}finally{follow.disabled=false}},'brand-button');follow.setAttribute('aria-pressed',String(result.isFollowing));actions.append(follow);if(result.followsYou)host.append(el('p','Follows you','kp-chip'));
 const edge=result.friendship;
 if(edge?.status==='pending'){if(edge.received){actions.append(b('Accept friend',async()=>{await api('friend-decision',{id:edge.id,accept:true});if(valid())showProfile()}),b('Decline',async()=>{await api('friend-decision',{id:edge.id,accept:false});if(valid())showProfile()}));}else actions.append(b('Cancel request',async()=>{await api('friend-change',{id:edge.id,action:'cancel'});if(valid())showProfile()}));}
 else if(edge?.status==='accepted')actions.append(b('Message',()=>{dmPeer={...person,avatar:result.avatar};go('inbox')},'brand-button'),b('Remove friend',async()=>{if(!confirm('Remove this friend?'))return;await api('friend-change',{id:edge.id,action:'remove'});if(valid())showProfile()}));
 else if(!edge)actions.append(b('Add friend',async()=>{await api('friend-request',{userId:person.uid});if(valid())showProfile()}));
 host.append(actions,el('p','Following is separate from friendship. Following a player does not automatically make them a friend.','fine'),list);let published=mergeGames(legacyCommunity(result.games),catalogGames(catalog.games)),next=catalog.nextCursor;const showPublished=()=>{list.replaceChildren(el('h2','Published games'),published.length?grid(published):el('p','No published games yet.','fine'));if(next){const more=b('Load more games',async()=>{more.disabled=true;try{const page=await catalogPage(person.uid,next);if(valid()){published=mergeGames(published,catalogGames(page.games));next=page.nextCursor;showPublished()}}finally{more.disabled=false}});list.append(more)}};showPublished();
}
async function shareProfile(username){
 const url=new URL('scroll.html',location.href);url.hash=new URLSearchParams({player:username}).toString();
 if(navigator.share){try{await navigator.share({title:'@'+username+' on Kiro',url:url.href});return}catch(e){if(e.name==='AbortError')return;}}
 if(navigator.clipboard){await navigator.clipboard.writeText(url.href);message('Profile link copied.');return;}
 const {panel}=openSheet('Share profile');const link=control('input','Profile link');link.readOnly=true;link.value=url.href;panel.append(link);link.select();
}
function renderSettings(root){
 root.classList.add('kiro-settings');
 const back=()=>profileTab('published'),{box,input}=searchBox('Search settings','Search settings');
 const groups=el('div'),exit=async()=>{await auth.close();await access(null)};
 const sections=[];
 if(auth.hosted)sections.push(
  ['Your account',[
   ['user','Edit profile',user.email||'',()=>profileTab('edit')],
   ['shield','Password and security','Send a password reset email',async()=>{await auth.reset(user.email);message('Password reset email requested. Check your inbox.')}],
   ...(!user.totp?[['shield','Two-factor authentication','Set up an authenticator app',()=>enrollGate(user)]]:[])
  ]],
  ['Your activity',[
   ['bookmark','Saved games','Browse your collection',()=>go('saved')],
   ['grid','Published games','View games on your profile',back],
   ['activity','Game activity','Local scores and progress',()=>profileTab('activity')],
   ['refresh','Reload Kiro','Reload without clearing your account or progress',reloadKiro],
   ['wallet','Wallet and referrals','Kiro Coins and transaction history',()=>profileTab('wallet')]
  ]],
  ['Communication',[
   ['chat','Friends and messages','Accepted friends and requests',()=>go('inbox')],
   ['phone','Call permissions','Microphone and camera access',()=>{
    showPermissionSheet();
   }]
  ]]
 );
 sections.push(['Support',[['info','About Kiro','Game creation and single-player arcade',()=>{
  const {panel}=openSheet('About Kiro');panel.append(el('p','K.I.R.O brings original games, AI Studio, and friend chat together.'));
 }],['activity','Gameplay diagnostics','Enable or view launch diagnostics',showPlayerDiagnostics]]],['Login',[['logout','Sign out',user.email||'',exit,'kp-danger']]]);
 const draw=()=>{
  const q=input.value.trim().toLowerCase();groups.replaceChildren();
  for(const [group,entries] of sections){
   const matches=entries.filter(([,title,detail])=>(group+' '+title+' '+detail).toLowerCase().includes(q));
   if(!matches.length)continue;
   const region=el('section','','kiro-settings-group');region.append(el('h2',group),...matches.map(x=>actionRow(...x)));groups.append(region);
  }
  if(!groups.children.length)groups.append(el('p','No matching settings.','fine'));
 };
 input.oninput=draw;root.append(pageHeading('Settings',back),box,groups);draw();
}
function renderProfileEditor(root,own,name,valid){
 const back=()=>profileTab('published'),form=el('form','','kp-form'),photo=el('div','','kiro-edit-photo');
 let avatar=avatarNode(name,profileState?.avatar);
 const photoNotice=el('p','','fine');photoNotice.setAttribute('role','status');
 const update=jpeg=>{const next=avatarNode(name,jpeg);avatar.replaceWith(next);avatar=next;updateChrome();};
 let photoBusy=false;
 const setPhoto=async jpeg=>{
  if(photoBusy)return;
  photoBusy=true;
  try{
   const r=await api('profile-avatar-set',{jpeg});
   if(!valid())return;
   cache.drop('profile');cache.drop('home');model.avatarRevision=(model.avatarRevision||0)+1;model.profile.avatarUrl=r.avatarUrl;profileState={...profileState,avatar:jpeg||null};update(jpeg);
   photoNotice.textContent=jpeg?'Photo saved.':'Photo removed.';
  }finally{photoBusy=false;}
 };
 const picker=control('input','Choose a profile photo');
 picker.type='file';picker.accept='image/jpeg,image/png,image/webp';picker.hidden=true;
 picker.onchange=async()=>{
  const file=picker.files?.[0];picker.value='';if(!file||!valid())return;
  try{await cropPhoto(file,valid,setPhoto)}catch(e){if(valid())photoNotice.textContent=e.message;}
 };
 const picture=b('Edit profile picture',()=>{
  const {panel}=openSheet('Profile picture'),preview=el('div','','kiro-edit-photo');
  preview.append(avatarNode(name,profileState?.avatar));panel.append(preview);
  panel.append(actionRow('image','Choose from library','',()=>{closeSocialSheet();picker.click()}));
  if(nativePhoto)panel.append(actionRow('image','Take photo','',()=>{
   if(photoResult)throw Error('Camera is already open.');
   closeSocialSheet();
   photoResult=async(jpeg,error)=>{
    if(!valid())return;
    if(error){photoNotice.textContent=error;return;}
    if(!jpeg)return;
    try{
     const bytes=Uint8Array.from(atob(jpeg),character=>character.charCodeAt(0));
     await cropPhoto(new Blob([bytes],{type:'image/jpeg'}),valid,setPhoto);
    }catch(e){if(valid())photoNotice.textContent=e.message;}
   };
   try{window.gameHost.postMessage(JSON.stringify({type:'profile:take-photo'}));}
   catch(e){photoResult=null;photoNotice.textContent='Could not open the camera.';}
  }));
  if(model.profile.avatarUrl||profileState?.avatar)panel.append(actionRow('trash','Remove current picture','',async()=>{closeSocialSheet();await setPhoto('')},'kp-danger'));
 },'subtle');
 photo.append(avatar,picture,picker,photoNotice);
 if(auth.hosted&&own.avatarUrl&&profileState?.avatar===undefined)overview(user.uid).then(r=>{if(valid()&&!photoBusy){profileState=r;update(r.avatar)}}).catch(()=>{});
 const field=(label,key,type='text',max=60)=>{
  const box=el('label',label,'kiro-field'),input=el(type==='textarea'?'textarea':'input');
  if(type!=='textarea')input.type=type;
  input.maxLength=max;input.value=own[key]||'';box.append(input);form.append(box);return input;
 };
 const username=field('Username','username','text',24),first=field('First name','firstName'),last=field('Last name','lastName'),bio=field('Bio','bio','textarea',300);
 username.required=first.required=last.required=true;
 username.autocomplete='username';first.autocomplete='given-name';last.autocomplete='family-name';username.pattern='[a-zA-Z0-9_]{3,24}';
 const feedback=el('p','','fine');feedback.setAttribute('role','status');
 const save=el('button','Save changes','brand-button');save.type='submit';
 form.onsubmit=async e=>{
  e.preventDefault();if(save.disabled)return;save.disabled=true;feedback.textContent='Saving…';
  try{
   const r=await api('profile-edit',{username:username.value.trim().toLowerCase(),firstName:first.value,lastName:last.value,bio:bio.value});
   if(!valid())return;
   cache.drop('profile');Object.assign(model.profile,r.profile);user={...user,name:r.profile.name};profileStateAt=0;back();message('Profile updated.');
  }catch(e){if(valid())feedback.textContent=e.message;}
  finally{save.disabled=false;}
 };
 form.append(feedback,save,b('Cancel',back));root.append(pageHeading('Edit profile',back),photo,form);
}
async function cropPhoto(file,valid,save){
 if(file.size>8*1024*1024||!['image/jpeg','image/png','image/webp'].includes(file.type))throw Error('Choose a JPEG, PNG or WebP image under 8 MB.');
 const image=await createImageBitmap(file,{imageOrientation:'from-image'});
 if(!valid()){image.close();return;}
 const {sheet,panel}=openSheet('Crop photo'),canvas=el('canvas','','kiro-crop-canvas');
 const size=320,ctx=canvas.getContext('2d'),base=size/Math.min(image.width,image.height);
 canvas.width=canvas.height=size;
 const zoom=control('input','Zoom');zoom.type='range';zoom.min='1';zoom.max='5';zoom.step='.01';zoom.value='1';
 const zoomLabel=el('label','Zoom','kiro-crop-zoom');zoomLabel.append(zoom);
 let x=0,y=0,scale=base,previous=null;
 const fingers=new Map();
 const drawImage=(target,output)=>{
  const factor=output/size;
  target.fillStyle='#201e29';target.fillRect(0,0,output,output);
  target.drawImage(image,(x+(size-image.width*scale)/2)*factor,(y+(size-image.height*scale)/2)*factor,image.width*scale*factor,image.height*scale*factor);
 };
 const draw=()=>{
  x=Math.max(-(image.width*scale-size)/2,Math.min(x,(image.width*scale-size)/2));
  y=Math.max(-(image.height*scale-size)/2,Math.min(y,(image.height*scale-size)/2));
  drawImage(ctx,size);ctx.beginPath();ctx.rect(0,0,size,size);ctx.arc(size/2,size/2,size/2-1,0,2*Math.PI,true);
  ctx.fillStyle='#0a0812c9';ctx.fill('evenodd');ctx.beginPath();ctx.arc(size/2,size/2,size/2-1,0,2*Math.PI);ctx.strokeStyle='#f4e8ff';ctx.stroke();
 };
 const gesture=()=>{
  const [a,b]=[...fingers.values()];
  return a&&b?{x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.hypot(a.x-b.x,a.y-b.y)}:a||null;
 };
 const point=e=>{const rect=canvas.getBoundingClientRect();return {x:(e.clientX-rect.left)*size/rect.width,y:(e.clientY-rect.top)*size/rect.height,distance:0}};
 canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);fingers.set(e.pointerId,point(e));previous=gesture();};
 canvas.onpointermove=e=>{
  if(!fingers.has(e.pointerId))return;
  fingers.set(e.pointerId,point(e));const next=gesture(),oldScale=scale;
  if(previous.distance&&next.distance){scale=Math.max(base,Math.min(base*5,scale*next.distance/previous.distance));zoom.value=String(scale/base);}
  x=next.x-size/2+(x+size/2-previous.x)*scale/oldScale;
  y=next.y-size/2+(y+size/2-previous.y)*scale/oldScale;
  previous=next;draw();
 };
 canvas.onlostpointercapture=e=>{fingers.delete(e.pointerId);previous=gesture();};
 zoom.oninput=()=>{scale=base*Number(zoom.value);draw();};
 const note=el('p','Drag to reposition. Pinch or use the zoom slider.','fine');
 const confirm=b('Use this photo',async()=>{
  if(confirm.disabled||!valid())return;
  confirm.disabled=true;
  try{
   const output=el('canvas');output.width=output.height=160;drawImage(output.getContext('2d'),160);
   let jpeg;
   for(const quality of [.8,.65,.5,.35,.2]){const encoded=output.toDataURL('image/jpeg',quality).split(',')[1];if(encoded&&encoded.length<=12000){jpeg=encoded;break;}}
   if(!jpeg)throw Error('Photo is too large. Try a simpler image.');
   await save(jpeg);if(socialSheet===sheet)closeSocialSheet();
  }catch(e){note.textContent=e.message;}
  finally{confirm.disabled=false;}
 },'brand-button');
 sheet.cleanup=()=>image.close();
 panel.append(canvas,zoomLabel,note,confirm,b('Cancel',closeSocialSheet));draw();
}
function choice(name,value,holder){
 const x=b(name,()=>{selected=value;render()});x.setAttribute('aria-pressed',String(selected===value));holder.append(x);
}
function renderWallet(host,valid){
 host.replaceChildren(el('h2','Kiro Wallet'),el('p','Loading your wallet…'));
 const load=async()=>{
  const w=await api('wallet-summary',{});if(!valid())return;
  model.profile.coins=w.coins;
  const balance=el('div','','ke-balance'),amount=el('h1',String(w.coins)+' coins');
  amount.id='wallet-available-coins';
  balance.append(el('small','AVAILABLE BALANCE'),amount,el('p','Earn by playing and referring friends. Use coins in AI Studio.','fine'));
  const code=control('input','Your referral code');code.readOnly=true;code.value=w.referralCode;
  const friend=control('input','Friend referral code');friend.maxLength=128;friend.placeholder='Enter a friend’s code';
  const actions=el('div','','row');actions.append(b('Copy my code',async()=>{try{await navigator.clipboard.writeText(code.value);message('Referral code copied.')}catch{code.focus();code.select();message('Select and copy your code.')}}),b('Play & earn',()=>{const g=lookup('multiplication-master');if(g)launch(g,'verified');else throw Error('Reward game unavailable.')}),b('Create with AI',()=>go('mog')));
  host.replaceChildren(balance,actions,el('h3','Refer & earn'),el('p','Earn 50 coins when a new verified friend completes a qualifying challenge and has had their account for at least 24 hours. Your friend gets 20.'),code,el('p','Referral status: '+(w.referralStatus||'Not registered'),'fine'));
  if(!w.referralStatus)host.append(friend,b('Register referral',async()=>{await api('referral-register',{code:friend.value.trim()});await load()}));
  if(w.referralStatus==='pending')host.append(b('Check referral qualification',async()=>{const r=await api('referral-qualify',{});if(valid()){await load();message(r.status==='credited'?'Referral reward credited.':'Referral still pending.')}}));
  const earned=el('span',String(w.gameEarned));earned.id='wallet-game-earned';
  const today=el('p','Today’s verified game rewards: ');today.append(earned,' / '+w.policy.gameDaily);
  const carry=Number.isSafeInteger(w.verifiedPointsPending)&&w.verifiedPointsPending>=0?
   el('p',w.verifiedPointsPending+' verified points carried toward your next coin.','fine'):null;
  if(carry)carry.id='wallet-verified-carry';
  host.append(el('h3','Earn coins'),el('p','Daily login: +2 coins. Verified rounds use 500 points per coin; unused points carry over.'),...(carry?[carry]:[]),today,el('p','Daily rewards reset at '+new Date(w.dayResetsAt).toLocaleString()),el('p','Qualified referrals: '+(w.referralsTotal??0)+' / '+w.policy.referralsLifetime+' lifetime · '+(w.referralsToday??0)+' / '+w.policy.referralsDaily+' today'),...(w.pendingMog?[el('p','An AI generation reservation is pending. Check AI Studio for its status.','fine')]:[]),el('h3','Buy coins'),el('p','Purchases are not enabled in this test build. No real payments are collected.','fine'),b('Game activity',()=>profileTab('activity')));
 };
 load().catch(e=>{if(valid())host.replaceChildren(el('p',e.message,'error'),b('Retry wallet',()=>renderWallet(host,valid)))});
}
let aiStudioSelection=null,legacyStudio=false,nativeMogPreview=false,nativePlayerVersion=0,studioIntent=null;
const studioDrafts=new Map();
let studioBuild=null,studioRetry=null,studioProvider=null,studioMode=null,studioPublishBack=null;
const playerVersion=1;
const playerCapabilities=Object.freeze({
 official:'close start pause resume restart results',
 verified:'close verified-claim',
 runner:'close',
 isolated:'close restart'
});
window.KiroEnableNativeMogPreview=(enabled,version=0)=>{
 nativeMogPreview=enabled===true&&typeof window.gameHost?.postMessage==='function';
 nativePlayerVersion=nativeMogPreview&&version===playerVersion?version:0;
};
let isolatedPlayer=null,verifiedStarterStop=null;
const publishedSources=new Map();
const sourceBytes=new TextEncoder();
function creatorSource(game){
 // Only a canonical, version-pinned publication can share a warm download.
 // The catalogue independently revalidates publication on each Play.
 const key=game.id+':'+game.activeVersionId+':'+game.mogPublication;
 if(publishedSources.has(key)){
  const task=publishedSources.get(key);publishedSources.delete(key);publishedSources.set(key,task);
  return task;
 }
 const task=api('mog-publication-source',{id:game.mogPublication}).then(result=>{
  const html=result?.sourceHtml;
  if(typeof html!=='string'||!html.trim()||sourceBytes.encode(html).length>120000||
     (result.gameId!==undefined&&result.gameId!==game.id)||
     (result.version!==undefined&&String(result.version)!==String(game.activeVersionId)))throw Error('Invalid game source');
  return html;
 }).catch(error=>{if(publishedSources.get(key)===task)publishedSources.delete(key);throw error});
 publishedSources.set(key,task);
 while(publishedSources.size>6)publishedSources.delete(publishedSources.keys().next().value);
 return task;
}
function bundledGameSource(game,report=()=>{}){
 if(game.starter)return starterSource(game);
 if(game.engine==='v2')return Promise.all([ensureEngine(game,report),loadScript(staticPrefix+'console/console.js').then(()=>report('console-script'))]);
 return Promise.resolve();
}
let feedWarmObserver,feedWarmTimer,feedWarmBusy=false;
let feedWarmLast=-Infinity;
function stopFeedWarmup(){
 feedWarmObserver?.disconnect();feedWarmObserver=null;clearTimeout(feedWarmTimer);
}
function warmVisibleGames(root,cards,scrollRoot=null){
 stopFeedWarmup();
 if(!auth.hosted||typeof IntersectionObserver!=='function')return;
 const network=navigator.connection;
 if(network?.saveData||['slow-2g','2g'].includes(network?.effectiveType))return;
 const visible=new Set();
 const epoch=accessEpoch;
 const observer=new IntersectionObserver(entries=>{
  for(const item of entries){if(item.isIntersecting&&item.intersectionRatio>=0.55)visible.add(item.target);else visible.delete(item.target)}
  clearTimeout(feedWarmTimer);
  feedWarmTimer=setTimeout(async()=>{
   if(observer!==feedWarmObserver||epoch!==accessEpoch||!root.isConnected||document.hidden||!userDialog.hidden||feedWarmBusy)return;
   const card=[...visible].find(node=>node.isConnected);
   const game=cards.get(card);
   if(!game)return;
   if(game.mogPublication&&performance.now()-feedWarmLast<12000)return;
   observer.unobserve(card);visible.delete(card);
   feedWarmBusy=true;
   if(game.mogPublication)feedWarmLast=performance.now();
   try{await (game.mogPublication?creatorSource(game):bundledGameSource(game));}catch{}
   finally{feedWarmBusy=false;}
  },750);
 },{root:scrollRoot,threshold:0.55});
 feedWarmObserver=observer;
 for(const node of cards.keys())observer.observe(node);
}
function launchGameById(id,title='Kiro game'){
 if(!/^[A-Za-z0-9_-]{1,128}$/.test(id))return status('This game is no longer available.');
 const known=lookup(id);
 if(known)return launch(known);
 const starter=kiroStarters.find(g=>g.id===id);
 if(starter&&auth.hosted)return openReviewedStarter(starter);
 if(!auth.hosted)return status('This game is no longer available.');
 return launch({id,title,description:'Getting the game ready…',canonical:true,lookupPending:true});
}
window.KiroMogPreviewReturned=(requestId,outcome)=>{
 if(!isolatedPlayer||requestId!==undefined&&requestId!==isolatedPlayer.id)return;
 isolatedPlayer.finish(outcome||'closed');
};
function launchPreview(title,loadSource){
 return launch({id:'mog-preview',title:title||'AI game preview',description:'Private game preview',custom:true},'practice',loadSource);
}
const firstPartyStarterCovers=new Set(['dino-run-starter','snakes-ladders-starter']);
const kiroStarters=Object.freeze([
 {id:'dino-run-starter',verifiedId:'dino-run-starter',file:'dino-run.html',title:'Dino Run: Neon District',genre:'Runner',description:'Race along a neon skyline and jump over barriers.',instructions:'Tap Jump or press Space to clear obstacles. Catch floating energy orbs for bonus points.'},
 {id:'snakes-ladders-starter',verifiedId:'canopy-climb',file:'snakes-ladders.html',title:'Snakes & Ladders: Canopy Climb',genre:'Board game',description:'Roll through the treetops in a race to square 100.',instructions:'Roll the dice. Go up ladders and down snakes. Land on 100 exactly to win.'}
]);
function starterEditionRow(game,detail,play){
 const row=actionRow('game',game.title,detail,play,'kiro-starter-row');
 const cover=el('span','','kiro-starter-thumb');
 cover.append(gameArt({...game,starter:true}));
 row.firstElementChild.replaceWith(cover);
 return row;
}
const starterSourceMemo=new Map();
async function starterSource(proto){
 // Cache only the two immutable, first-party sources for this page. The
 // verified player still compares the downloaded bytes with the issued hash.
 const bundled=kiroStarters.find(item=>item.verifiedId===proto.verifiedId&&item.file===proto.file);
 if(!bundled)throw Error('Starter unavailable');
 const hosted=staticPrefix!=='',file=hosted?bundled.file.replace(/\.html$/,'.source.txt'):bundled.file;
 const path=staticPrefix+'templates/'+file;
 if(starterSourceMemo.has(path))return starterSourceMemo.get(path);
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),15000);
 const request=(async()=>{
  const r=await fetch(path,{credentials:'same-origin',redirect:'error',signal:controller.signal});
  const mime=r.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if(!r.ok||mime!==(hosted?'text/plain':'text/html'))throw Error('Starter unavailable');
  const raw=await r.arrayBuffer();
  if(raw.byteLength>120000)throw Error('Starter source is too large.');
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw);
 })().catch(error=>{
  starterSourceMemo.delete(path);
  if(controller.signal.aborted)throw Error('The starter download timed out. Try again.');
  throw error;
 }).finally(()=>clearTimeout(timer));
 starterSourceMemo.set(path,request);
 return request;
}
async function decorateReviewedStarter(proto,raw){
 await loadScript(staticPrefix+'starter-visuals.js');
 if(typeof window.KiroStarterVisuals?.decorate!=='function')throw Error('Starter visual assets are unavailable.');
 return window.KiroStarterVisuals.decorate(proto.verifiedId,raw);
}
function openReviewedStarter(proto){
 // Paint the instructions immediately while the eligibility check is in flight.
 const game={...proto,starter:true,verifiedStarter:undefined,custom:true};
 return launch(game,'practice',async()=>decorateReviewedStarter(proto,await starterSource(proto)));
}
function showKiroStarters(){
 const {panel,sheet}=openSheet('Kiro game starters');
 const note=el('p','Loading game availability…','fine'),rows=el('div','','ke-studio');
 panel.append(note,rows);
 const draw=(games=[])=>{
  if(!sheet.isConnected)return;
  const ready=new Set(games.map(x=>x.gameId));
  note.textContent=ready.size?'Verified games check your result on the server. 500 verified points earn 1 coin; points carry across rounds.':'Practice editions. Existing games on profiles stay unchanged. Practice scores do not earn coins.';
  rows.replaceChildren();
  for(const proto of kiroStarters){
   const eligible=ready.has(proto.verifiedId);
   rows.append(starterEditionRow(proto,eligible?'Verified play':'Practice preview',()=>{
    closeSocialSheet();
    return launch({...proto,starter:true,verifiedStarter:eligible,custom:true},'practice',async()=>decorateReviewedStarter(proto,await starterSource(proto)));
   }));
  }
 };
 if(auth.hosted)getVerifiedGameStatus().then(r=>draw(Array.isArray(r?.games)?r.games:[]),()=>draw());
 else draw();
}
const validStarterSession=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
async function runVerifiedStarter(game,current){
 const stage=$('#stage'),status=$('#game-state');
 const creator=Boolean(game.mogPublication&&game.mogVerified),verifiedId=creator?game.id:game.verifiedId;
 const fail=m=>{if(!current())return;status.textContent=m;delete userDialog.dataset.phase;reportSystemBars();stage.replaceChildren(b('Try again',()=>game.starter?openReviewedStarter(game):launch(game,'practice',null),'brand-button'));};
 try{
  status.textContent='Opening a verified round…';
  const op=crypto.randomUUID();
  const source=creator?creatorSource(game):starterSource(game);
  const [{challenge},html]=await Promise.all([api('verified-play-start',{gameId:verifiedId,operationId:op}),source]);
  if(!current())return;
  if(typeof html!=='string'||challenge?.gameId!==verifiedId||challenge?.versionId!==(creator?game.activeVersionId:'v1')||
    !validStarterSession(challenge.sessionId)||!/^([a-f0-9]{64})$/.test(challenge.sourceHash||'')||
    (creator&&!/^[a-f0-9]{64}$/.test(challenge.bindingHash||'')))throw Error('Round unavailable');
  const bytes=new TextEncoder().encode(html);
  if(bytes.length>120000)throw Error('Starter invalid');
  const actual=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
  if(!current())return;
  if(actual!==challenge.sourceHash)throw Error('This game version is not approved for rewards.');
  // Creator content remains byte-identical. Only the two fixed Kiro starters
  // may receive a presentation layer, after both source checks pass.
  const rendered=game.starter?await decorateReviewedStarter(game,html):html;
  if(!current())return;
  const frame=el('iframe');frame.title=game.title;frame.setAttribute('sandbox','allow-scripts');
  const rules="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; media-src data:; object-src 'none'; form-action 'none'; base-uri 'none'";
  const prefix='<!doctype html><meta http-equiv="Content-Security-Policy" content="'+rules+'">';
  let busy=false,claimed=false,nextIndex=Number.isSafeInteger(challenge.nextIndex)?challenge.nextIndex:0;
  const packet=(type,fields={})=>{if(current())frame.contentWindow?.postMessage({type,...fields},'*')};
  const identity={gameId:verifiedId,sessionId:challenge.sessionId};
  const replay=b('New verified round',()=>game.starter?openReviewedStarter(game):launch(game,'practice',null),'brand-button');
  replay.style.minHeight='44px';
  const allowReplay=()=>{if(!replay.isConnected)stage.append(replay);};
  const listener=async e=>{
   if(e.source!==frame.contentWindow||e.origin!=='null'||!current()||busy||!e.data||typeof e.data!=='object')return;
   const msg=e.data;
   if(msg.type==='kiro:verified-run-input'&&game.verifiedId==='canopy-climb'&&Number.isInteger(msg.index)&&msg.index===nextIndex&&nextIndex<160){
    busy=true;
    try{const r=await api('verified-play-input',{...identity,index:nextIndex});
     if(!current())return;if(r.state?.sessionId!==identity.sessionId||r.state.nextIndex!==nextIndex+1)throw Error('Round changed');
     nextIndex=r.state.nextIndex;packet('kiro:verified-run-update',{state:r.state});
     if(r.state.finished&&r.state.winner!=='player')allowReplay();
    }catch(err){packet('kiro:verified-run-update',{error:err.status===429?'Slow down before rolling again.':'Could not verify that roll. Try again.'});}
    finally{busy=false;}
    return;
   }
   if(msg.type!=='kiro:verified-run-finish'||claimed)return;
   let proof={};
   if(creator||verifiedId==='dino-run-starter'){
    const r=msg.proof;
    if(!r||!Number.isSafeInteger(r.endTick)||r.endTick<1||r.endTick>5400||!Array.isArray(r.jumps)||r.jumps.length>120||
        r.jumps.some(x=>!Number.isSafeInteger(x)||x<1||x>r.endTick))return;
    proof={endTick:r.endTick,jumps:r.jumps};
   }
   busy=true;
   try{const {result}=await api('verified-play-finish',{...identity,proof});
    if(!current())return;
    if(!result||!Number.isSafeInteger(result.points)||!Number.isSafeInteger(result.reward)||!Number.isSafeInteger(result.pendingPoints))throw Error('Result unavailable');
    claimed=true;allowReplay();
    status.textContent=result.points+' verified points saved · '+(result.reward?result.reward+' coin'+(result.reward===1?'':'s')+' earned · ':'')+result.pendingPoints+' points carried.';
    if(Number.isSafeInteger(result.coins)&&model?.profile){model.profile.coins=result.coins;cache.drop('home');}
    packet('kiro:verified-run-result',{result:{points:result.points,reward:result.reward,pendingPoints:result.pendingPoints}});
   }catch(err){packet('kiro:verified-run-result',{error:'Could not confirm the result. Check the wallet before retrying.'});}
   finally{busy=false;}
  };
  window.addEventListener('message',listener);
  verifiedStarterStop=()=>{window.removeEventListener('message',listener);frame.onload=null;frame.remove();verifiedStarterStop=null;};
  frame.onload=()=>{packet('kiro:verified-run-config',{challenge,...(creator?{approvedSourceHash:actual}:{})});if(challenge.finished&&challenge.winner!=='player')allowReplay();};
  frame.srcdoc=prefix+rendered.replace(/^\s*<!doctype\s+html\s*>/i,'');
  stage.replaceChildren(frame);record(game);status.textContent='Verified round · 500 points earn 1 coin.';
 }catch(err){fail(err.message||'Could not open verified play.');}
}
function playIsolationCheck(){
   const html='<!doctype html><html><head><title>Isolation check</title><style>body{background:#211c36;color:white;font:18px system-ui;padding:20px}button{padding:18px;background:#9ed7ff;border:0;border-radius:12px;font-size:20px}li{margin:8px 0}</style></head><body><h1>Offline preview check</h1><p>Tap to score. No coins are awarded.</p><button id="tap">Score: 0</button><ul id="checks"></ul><script>let n=0;document.getElementById("tap").onclick=e=>e.target.textContent="Score: "+ ++n;const report=(name,ok)=>{const li=document.createElement("li");li.textContent=name+": "+(ok?"PASS":"FAIL");document.getElementById("checks").append(li)};report("No Kiro native bridge",typeof window.gameHost==="undefined");report("No account origin",location.origin==="null");try{void window.localStorage.length;report("No accessible storage",false)}catch(e){report("No accessible storage",true)};let reported=false;const finish=ok=>{if(!reported){reported=true;report("Network blocked",ok)}};try{Promise.resolve(fetch("https://example.com/",{credentials:"omit",cache:"no-store"})).then(()=>finish(false),()=>finish(true))}catch(e){finish(true)};setTimeout(()=>{if(!reported){reported=true;report("Network check inconclusive - retry",false)}},8000);</script></body></html>';
 return launchPreview('Isolation check',()=>html);
}
async function encodeGameCover(file){
 if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size<32||file.size>5*1024*1024)throw Error('Choose a JPG, PNG or WebP image up to 5 MB.');
 const bytes=new Uint8Array(await file.arrayBuffer()),view=new DataView(bytes.buffer);
 const ascii=(at,n)=>String.fromCharCode(...bytes.subarray(at,at+n));
 let width=0,height=0;
 // Check dimensions before asking the browser to decode a potentially huge bitmap.
 if(file.type==='image/png'&&view.getUint32(0)===0x89504e47&&view.getUint32(4)===0x0d0a1a0a&&ascii(12,4)==='IHDR'){
  width=view.getUint32(16);height=view.getUint32(20);
 }else if(file.type==='image/webp'&&ascii(0,4)==='RIFF'&&ascii(8,4)==='WEBP'){
  const kind=ascii(12,4);
  if(kind==='VP8X'&&!(bytes[20]&2)){width=1+bytes[24]+bytes[25]*256+bytes[26]*65536;height=1+bytes[27]+bytes[28]*256+bytes[29]*65536;}
  else if(kind==='VP8L'&&bytes[20]===0x2f){const dim=view.getUint32(21,true);width=1+(dim&0x3fff);height=1+((dim>>>14)&0x3fff);}
  else if(kind==='VP8 '&&bytes[23]===0x9d&&bytes[24]===1&&bytes[25]===0x2a){width=view.getUint16(26,true)&0x3fff;height=view.getUint16(28,true)&0x3fff;}
 }else if(file.type==='image/jpeg'&&view.getUint16(0)===0xffd8){
  for(let i=2;i+9<bytes.length;){
   if(bytes[i++]!==0xff)break;
   while(bytes[i]===0xff)i++;
   const tag=bytes[i++];if(i+7>=bytes.length)break;
   if([0xc0,0xc1,0xc2].includes(tag)){height=view.getUint16(i+3);width=view.getUint16(i+5);break;}
   if(tag===0xda||tag===0xd9)break;
   const length=view.getUint16(i);if(length<2||i+length>bytes.length)break;i+=length;
  }
 }
 const valid=(w,h)=>w>0&&h>0&&w<=4096&&h<=4096&&w*h<=12_000_000;
 if(!valid(width,height))throw Error('Choose a valid, non-animated image within 4096 × 4096 pixels and 12 megapixels.');
 let bitmap;
 try{
  bitmap=await createImageBitmap(file);
  if(!valid(bitmap.width,bitmap.height))throw Error();
  const output=el('canvas');output.width=192;output.height=176;
  const ctx=output.getContext('2d',{alpha:false});
  ctx.fillStyle='#13161a';ctx.fillRect(0,0,192,176);
  const scale=Math.max(192/bitmap.width,176/bitmap.height),w=bitmap.width*scale,h=bitmap.height*scale;
  ctx.drawImage(bitmap,(192-w)/2,(176-h)/2,w,h);
  for(const quality of [.88,.74,.60,.47,.34,.22,.15]){
   const encoded=output.toDataURL('image/jpeg',quality);
   if(safeCoverUrl(encoded))return encoded.slice('data:image/jpeg;base64,'.length);
  }
  throw Error();
 }catch{throw Error('Could not prepare that cover. Try a simpler image.');}
 finally{bitmap?.close();}
}
function publicationCover(valid,hasCover=false){
 const label=el('span','Gameplay cover pending'),preview=el('img');preview.alt='Selected game cover';preview.hidden=true;
 const choose=b('',()=>file.click(),'kiro-mog-cover-picker');choose.setAttribute('aria-label','Choose game cover');choose.append(label,preview);
 const file=control('input','Game cover image');file.type='file';file.accept='image/*';file.hidden=true;
 const status=el('p',hasCover?'Existing cover will be used':'Choose a JPG, PNG or WebP cover','fine');status.setAttribute('role','status');
 let jpeg=null,encoding=false,busy=false;
 const remove=b('Remove cover',()=>{jpeg=null;preview.removeAttribute('src');preview.hidden=true;label.hidden=false;remove.hidden=true;status.textContent=hasCover?'Existing cover will be used':'Choose a JPG, PNG or WebP cover';},'subtle');
 remove.hidden=true;
 file.addEventListener('change',async()=>{
  const image=file.files?.[0];file.value='';
  if(!image||busy||encoding)return;
  choose.disabled=remove.disabled=encoding=true;
  status.textContent='Preparing your cover…';
  try{
   const encoded=await encodeGameCover(image);
   if(!valid()||!choose.isConnected)return;
   jpeg=encoded;preview.src='data:image/jpeg;base64,'+jpeg;preview.hidden=false;label.hidden=true;remove.hidden=false;
   status.textContent='Cover ready. This image will be public when you publish.';
  }catch(e){if(valid()&&choose.isConnected)status.textContent=e.message;}
  finally{choose.disabled=remove.disabled=encoding=false;}
 });
 return {choose,file,remove,status,get jpeg(){return jpeg;},get encoding(){return encoding;},lock(value){busy=value;file.disabled=choose.disabled=remove.disabled=value;}};
}
function showAiStudio(root){
 const epoch=accessEpoch,valid=()=>route==='mog'&&accessEpoch===epoch&&root.isConnected;
 const host=el('section','','ke-studio');root.append(host);
 const publishScreen=el('section','','kiro-mog-publish-screen');publishScreen.hidden=true;root.append(publishScreen);
 let previousY=0,publishTrigger=null,publishExit=0;
 function closePublication(){
  if(studioPublishBack===closePublication)studioPublishBack=null;
  if(!valid()||publishScreen.hidden)return false;
  publishExit++;publishScreen.hidden=true;root.classList.remove('kiro-mog-publish-open');
  publishScreen.replaceChildren();screen.scrollTop=previousY;publishTrigger?.focus({preventScroll:true});
  return true;
 }
 function openPublication(section,trigger){
  if(!valid())return;
  if(publishScreen.hidden){previousY=screen.scrollTop;publishTrigger=trigger;clearTimeout(pollTimer);}
  publishScreen.replaceChildren(pageHeading('Publish game',closePublication),section);
  publishScreen.hidden=false;root.classList.add('kiro-mog-publish-open');studioPublishBack=closePublication;
  screen.scrollTop=0;
 }

 const meta=el('div','','ke-studio'),actions=el('div','','ke-studio'),details=el('div','','ke-studio');
 const prompt=control('textarea','AI game prompt');prompt.placeholder='Describe your game, rules, controls, levels and art style…';prompt.maxLength=2400;prompt.rows=5;
 const draftKey=()=>aiStudioSelection||'';
 prompt.value=studioDrafts.get(draftKey())||'';
 const rememberDraft=()=>studioDrafts.set(draftKey(),prompt.value);
 prompt.addEventListener('input',rememberDraft);
 const generationStatus=el('p','Checking provider settings and last generation…','ke-generation-status');
 generationStatus.setAttribute('role','status');generationStatus.setAttribute('aria-live','polite');
 const waitingButton=b('Generate game',()=>{},'brand-button');waitingButton.disabled=true;
 actions.append(waitingButton);
 host.append(el('h2','AI Game Studio'),el('p','Generate original HTML5 game source using Gemini or Janus. Every refinement creates an immutable version.'),meta,prompt,actions,generationStatus,details);
 if(studioIntent==='prompt'){studioIntent=null;prompt.scrollIntoView({block:'nearest'});}
 let requestNumber=0,pollTimer=null,pollMs=4000;
 function showStatus(text,isError=false){generationStatus.textContent=text;generationStatus.classList.toggle('error',isError);}
 function renderFailure(e){
  if(!valid())return;
  prompt.disabled=false;
  showStatus('Could not check Studio status. Your prompt is still here. '+e.message,true);
  actions.replaceChildren(waitingButton,b('Retry status',()=>draw()));
 }
 function watch(inflight){
  inflight.promise.then(result=>{
   if(!valid())return;
   if(result.status==='completed'){
    showStatus('Game version saved. Loading your project…');
    studioDrafts.delete(inflight.key);aiStudioSelection=result.projectId;
    prompt.value=studioDrafts.get(draftKey())||'';
   }
   draw();
  },e=>{if(valid())renderFailure(e);});
 }
 const draw=async()=>{
  clearTimeout(pollTimer);
  const request=++requestNumber;
  const current=()=>valid()&&requestNumber===request;
  try{
   // Recovery can refund coins, so only quote the balance after it completes.
   // Project loading overlaps it; wait for neither to let people type.
   const [[recovery,info],list]=await Promise.all([
    (async()=>{const recovery=await api('mog-recover',{});return [recovery,await api('mog-status',{})]})(),
    api('mog-list',{})
   ]);
   if(!current())return;
   const last=recovery.operation;
   if(last?.status==='completed'&&!list.projects.some(x=>x.id===last.projectId&&x.version>=last.version)){
    list.projects=(await api('mog-list',{})).projects;
    if(!current())return;
   }
   if(studioRetry?.epoch===epoch&&last?.operationId===studioRetry.request.operationId&&last.status!=='pending')studioRetry=null;
   if(!aiStudioSelection&&studioIntent==='publish'&&last?.status==='completed'){
    aiStudioSelection=last.projectId;prompt.value=studioDrafts.get(draftKey())||'';
   }
   if(Number.isFinite(info.coins)&&model?.profile)model.profile.coins=info.coins;
   paint(info,list,last);
   if(last?.status==='pending'&&studioBuild?.epoch!==epoch&&publishScreen.hidden)
    pollTimer=setTimeout(()=>{if(current()){pollMs=Math.min(16000,pollMs*2);draw()}},pollMs);
   else pollMs=4000;
  }catch(e){if(current())renderFailure(e);}
 };
 function paint(info,list,last){
  const wallet={coins:Number(info.coins??model?.profile?.coins)||0};
  const picked=list.projects.find(x=>x.id===aiStudioSelection)||null;
  const receipt=el('section','','ke-receipt');receipt.setAttribute('role','status');receipt.setAttribute('aria-live','polite');
  if(last){const label=last.status==='completed'?'Game version saved':last.status==='refunded'?'Coins refunded':'Generation pending';receipt.append(el('strong',label),el('p',last.status==='completed'?last.cost+' coins spent · version '+last.version+(last.model?' · '+last.model:''):last.status==='refunded'?last.cost+' coins returned · '+(last.failure||'Generation failed')+' · '+(last.provider||'AI')+(last.providerAttempts>1?' · '+last.providerAttempts+' provider attempts':''):last.cost+' coins reserved · check status before retrying.'));if(last.status==='pending')receipt.append(b('Refresh generation status',()=>draw()));if(last.status==='completed'&&!picked)receipt.append(b('Open generated game',()=>{aiStudioSelection=last.projectId;return draw()}));}
  const balance=el('div','','ke-balance');balance.append(el('small','KIRO WALLET'),el('h2',String(wallet.coins)+' coins'),b('Earn coins',()=>{go('profile');profileTab('wallet')}));
  const projects=control('select','AI project');const fresh=el('option','New game');fresh.value='';projects.append(fresh);
  for(const x of list.projects){const o=el('option',x.title+' · v'+x.version);o.value=x.id;projects.append(o)}
  projects.value=picked?.id||'';projects.onchange=()=>{rememberDraft();aiStudioSelection=projects.value||null;prompt.value=studioDrafts.get(draftKey())||'';if(studioBuild?.epoch!==epoch)paint(info,list,last);};
  const provider=control('select','AI provider');for(const [id,label] of [['gemini','Gemini · Standard'],['janus-fast','Janus · Fast'],['janus-pro','Janus · Pro']]){const o=el('option',label+(info.providers[id]?'':' (not configured)'));o.value=id;o.disabled=!info.providers[id];provider.append(o)}provider.value=studioProvider&&info.providers[studioProvider]?studioProvider:Object.keys(info.providers).find(k=>info.providers[k])||'';
  const mode=control('select','Refinement scope');for(const [id,label] of (picked?[['refine','Small refinement'],['major','Major refinement']]:[['generate','New game']])){const o=el('option',label);o.value=id;mode.append(o)}
  if(picked&&['refine','major'].includes(studioMode))mode.value=studioMode;
  prompt.placeholder=picked?'Describe what to change in this game…':'Describe your game, rules, controls, levels and art style…';
  const cost=el('p','','fine');let busy=studioBuild?.epoch===epoch;
  showStatus(busy?'Generating game… your reservation is recoverable.':'');
  const generate=b(picked?'Refine game':'Generate game',async()=>{
   if(busy||studioBuild?.epoch===epoch)return;
   if(!prompt.value.trim()){showStatus('Describe the game first.');prompt.focus();return;}
   const selected=provider.value;if(!info.providers[selected]){showStatus('AI provider not configured.');return;}
   const proposal={provider:selected,mode:mode.value,expectedVersion:picked?.version||0,prompt:prompt.value.trim(),...(picked?{projectId:picked.id}:{})};
   const key=draftKey(),fingerprint=JSON.stringify(proposal);
   const request=studioRetry?.epoch===epoch&&studioRetry.fingerprint===fingerprint
    ?studioRetry.request:{operationId:crypto.randomUUID(),...proposal};
   rememberDraft();
   const pending={epoch,key,request,promise:null};studioBuild=pending;
   studioRetry={epoch,request,fingerprint};
   busy=true;quote();projects.disabled=provider.disabled=mode.disabled=prompt.disabled=true;
   showStatus('Generating game… your reservation is recoverable. A temporary Gemini error may be retried once without another coin charge.');
   pending.promise=api('mog-build',request).then(result=>{
    if(result.status!=='pending'&&studioRetry?.request===request)studioRetry=null;
    return result;
   }).finally(()=>{if(studioBuild===pending)studioBuild=null;});
   watch(pending);
  },'brand-button');
  const quote=()=>{const price=info.prices[provider.value],n=price?.[mode.value],units=price?.units||0,budget=provider.value==='gemini'?info.remaining?.gemini:info.remaining?.janus,blocked=budget!==undefined&&units>budget,attempts=info.attemptsRemaining??6,successes=info.successesRemaining??3,reset=info.resetAt?new Date(info.resetAt).toLocaleString():'';cost.textContent=n===undefined?'No AI provider configured.':n+' coins · balance '+wallet.coins+(n>wallet.coins?' · Insufficient coins':'')+(blocked?' · Provider daily budget exhausted':'')+(attempts&&successes?' · '+attempts+' attempts / '+successes+' successful builds remaining today':(!attempts?' · Daily attempt limit reached':' · Daily successful build limit reached')+(reset?' · resets '+reset:''))+(!info.sourcePilotEnabled?' · AI generation temporarily unavailable':'');generate.disabled=busy||last?.status==='pending'||n===undefined||n>wallet.coins||blocked||!attempts||!successes||!info.sourcePilotEnabled||!info.providers[provider.value];};
  provider.onchange=()=>{studioProvider=provider.value;quote()};
  mode.onchange=()=>{if(picked)studioMode=mode.value;quote()};
  quote();
  projects.disabled=provider.disabled=mode.disabled=prompt.disabled=busy;
  function publishSection(owned){
  const submission=owned.submissions.find(x=>x.projectId===picked?.id&&x.version===picked?.version);
  const archived=owned.submissions.some(x=>x.projectId===picked?.id&&x.status==='unpublished');
  const submissionSection=el('section','','ke-receipt');
  if(picked&&info.publicationEnabled){
   submissionSection.classList.add('kiro-mog-publish');
   submissionSection.append(el('h3',submission?.status==='approved'?'Published game':'Review your game'));
   if(archived){
    submissionSection.append(el('p','Unpublished. Your versions remain private. Start a new game to publish again.','fine'));
   }else if(submission?.status==='approved'){
    submissionSection.append(el('strong',submission.title),el('p',submission.description,'fine'),el('p','Published · Public','ke-connected'),el('p','Your game is in the catalogue and on your profile. Playback is isolated and does not award coins.','fine'));
    if(nativeMogPreview)submissionSection.append(b('Play published game · free',async()=>{if(valid())await launchGameById(submission.gameId,submission.title||picked?.title)},'brand-button'));
    submissionSection.append(b('View my profile',()=>go('profile')));
   }else if(submission?.status==='rejected'){
    submissionSection.append(el('p','This previous submission was rejected. Refine the game to create a new version before posting.','fine'));
   }else{
    const title=control('input','Game title'),description=control('textarea','Game description'),category=control('select','Game category'),feedback=el('p','','fine');
    const cover=publicationCover(valid,picked.hasCover),review=el('div','','kiro-mog-review');
    const identity=el('div','','kiro-mog-review-title');
    identity.append(el('strong',picked.title),el('p','Version '+picked.version,'fine'),title,category);
    review.append(cover.choose,identity);
    title.maxLength=80;title.placeholder=picked.title||'Game title';description.maxLength=300;description.rows=3;description.placeholder='Tell players how the game works.';
    const none=el('option','Select a category');none.value='';category.append(none);
    for(const item of info.publicationCategories||[]){const option=el('option',item.name);option.value=item.id;category.append(option)}
    title.value=(submission?.title||picked.title||'').slice(0,80);
    if(submission){description.value=submission.description||'';category.value=submission.categoryId||'';}
    feedback.setAttribute('role','status');feedback.setAttribute('aria-live','polite');
    const submit=b('Publish game',async()=>{
     if(!cover.jpeg&&!picked.hasCover){feedback.textContent='Choose a cover before publishing.';return;}
     if(cover.encoding){feedback.textContent='Wait for your cover to finish processing.';return;}
     if(!title.value.trim()||!description.value.trim()||!category.value){feedback.textContent='Enter a title, description and category.';return}
     submit.disabled=true;cover.lock(true);feedback.textContent='Validating and publishing version '+picked.version+'…';
     let result;
     try{result=await api('mog-submit',{projectId:picked.id,version:picked.version,title:title.value.trim(),description:description.value.trim(),categoryId:category.value,...(cover.jpeg?{coverJpeg:cover.jpeg}:{})})}
     catch(e){if(valid()){feedback.textContent=e.message;submit.disabled=false;cover.lock(false)}return}
     if(!valid())return;
     feedback.textContent='Published successfully. No coins charged.';
     // Fetch the newly published record directly, even if another instance has a cached feed.
     try{const latest=catalogGame((await api('catalog-detail',{gameId:result.gameId})).game);if(latest)withdrawnGames.delete(latest.id);if(latest&&valid()){games=mergeGames(games,[latest]);model.mine=mergeGames(model.mine||[],[latest]);}}catch{}
     if(valid())await draw().catch(()=>{feedback.textContent='Published successfully. Reopen Studio to refresh.'});
    },'brand-button');
    const play=b('Preview game',async()=>{if(valid())return launchPreview(picked.title,()=>api('mog-version',{projectId:picked.id,version:picked.version}).then(v=>v.html))});
    if(!nativeMogPreview)play.disabled=true;
    if(submission)submissionSection.append(el('p','Previously waiting for review. You can now publish directly.','fine'));
    const visibility=el('div','','kiro-mog-publish-visibility');
    visibility.append(el('strong','Visibility'),el('span','Public','fine'));
    const buttons=el('div','','kiro-mog-publish-actions');buttons.append(play,submit);
    submissionSection.append(review,cover.file,cover.status,cover.remove,el('label','Description'),description,visibility,
     el('p','Public games appear on your profile. Publishing does not spend coins.','fine'),buttons,feedback);
   }
  }else if(!info.publicationEnabled)submissionSection.append(el('p','Public publishing is currently disabled. Your private games remain available.','fine'));
  return submissionSection;
  }
  const publishHost=el('div','','ke-studio');
  const exitAtLoad=publishExit;let openWhenReady=studioIntent==='publish'||!publishScreen.hidden;
  if(picked&&info.publicationEnabled){
   const loadSubmissions=()=>{
    publishHost.replaceChildren(el('p','Loading publication details…','fine'));
    api('mog-submissions',{}).then(owned=>{
     if(!valid()||!publishHost.isConnected)return;
     const isArchived=owned.submissions.some(x=>x.projectId===picked.id&&x.status==='unpublished');
     const alreadyPosted=owned.submissions.some(x=>x.projectId===picked.id&&x.version===picked.version&&x.status==='approved');
     const review=b(isArchived?'View publication status':alreadyPosted?'View published game':'Review and publish',()=>openPublication(publishSection(owned),review),'brand-button');
     publishHost.replaceChildren(review);
     if(openWhenReady&&exitAtLoad===publishExit){openWhenReady=false;openPublication(publishSection(owned),review);}
    },e=>{
     if(valid()&&publishHost.isConnected)publishHost.replaceChildren(el('p','Could not load publication details. '+e.message,'error'),b('Retry publication details',loadSubmissions));
    });
   };
   loadSubmissions();
  }else if(!info.publicationEnabled)publishHost.append(publishSection({submissions:[]}));
  const communitySection=el('section','','ke-receipt');
  const communityBody=el('div','','ke-studio');
  const loadCommunity=async()=>{
   communityBody.replaceChildren(el('p','Loading community games…','fine'));
   try{
    const publications=await api('mog-publications',{});
    if(!valid()||!communityBody.isConnected)return;
    communityBody.replaceChildren();
    if(!publications.games.length)communityBody.append(el('p','No published AI games yet.','fine'));
    else for(const g of publications.games){const card=el('div','','work-card');card.append(el('h3',g.title),el('p','@'+g.creatorName+' · version '+g.version,'fine'));if(nativeMogPreview)card.append(b('Play isolated preview · free',async()=>{if(valid())await launchGameById(g.gameId,g.title)}));else card.append(el('p','Published AI games require the updated Android isolated player.','fine'));communityBody.append(card);}
   }catch(e){if(valid()&&communityBody.isConnected)communityBody.replaceChildren(el('p','Could not load community games. '+e.message,'error'),b('Retry community games',loadCommunity));}
  };
  communitySection.append(el('h3','Community AI games'),communityBody);
  communityBody.append(b('Load community AI games',loadCommunity));
  meta.replaceChildren(balance,receipt,projects,provider,...(picked?[mode]:[]));
  actions.replaceChildren(cost,generate);
  if(info.verifiedCreatorEnabled){
   const option=b('Create a verified game',()=>{
    const {panel}=openSheet('Create a verified game');
    const title=control('input','Game title'),instruction=control('textarea','Game instructions'),palette=control('select','Art theme');
    title.maxLength=80;title.placeholder='Your game title';instruction.maxLength=200;instruction.rows=3;
    instruction.value=prompt.value.trim().slice(0,200)||'Tap Jump to clear obstacles and collect energy orbs.';
    const styles={neon:['#101632','#45ffe2','#ffdb64'],forest:['#081e1e','#8ae58f','#ffc672'],
     sunset:['#31153c','#ff9b74','#ffe0a1']};
    for(const name of Object.keys(styles)){const o=el('option',name[0].toUpperCase()+name.slice(1));o.value=name;palette.append(o)}
    const note=el('p','Customize the Dino Run template. The shared Kiro player verifies the rules, so published games can earn coins.','fine');
    const error=el('p','','fine');error.setAttribute('role','status');
    let op=null,priorInput=null;
    const create=b('Save as a draft',async()=>{
     const name=title.value.trim(),how=instruction.value.trim(),theme=styles[palette.value];
     if(!name||!how){error.textContent='Add a title and instructions.';return;}
     const declaration={rulesetId:'dino-run-starter',rulesetVersion:'v1',title:name,instructions:how,
      art:{background:theme[0],palette:theme.slice(1),sprite:['..0000..','.000001.','.000000.','..0000..','..000...','..00000.','..0..0..','.00..00.']},
      levels:[{presetId:'district',name:'District',instructions:how}]};
     const signature=JSON.stringify(declaration);
     if(signature!==priorInput){priorInput=signature;op=crypto.randomUUID();}
     create.disabled=true;
     try{const result=await api('mog-template-draft',{operationId:op,declaration});
      if(!valid())return;
      aiStudioSelection=result.projectId;closeSocialSheet();showStatus('Verified game draft saved. Preview before publishing.');draw();
     }catch(e){if(valid()&&error.isConnected)error.textContent=e.message||'Could not save the draft.';create.disabled=false;}
    },'brand-button');
    panel.append(note,title,instruction,palette,error,create);title.focus({preventScroll:true});
   },'brand-button');
   actions.append(option);
  }
  details.replaceChildren(publishHost,...(info.publicationEnabled?[communitySection]:[]));
  const intent=studioIntent;studioIntent=null;
  if(intent==='projects'||(intent==='publish'||intent==='refine')&&!picked)projects.focus();
  else if(intent==='publish'&&!openWhenReady)publishHost.scrollIntoView({block:'start'});
  else if(intent==='refine')prompt.scrollIntoView({block:'nearest'});
  if(!info.previewEnabled)details.append(el('p',info.sourcePilotEnabled?'Private game creation is available to signed-in users. Generation spends coins; preview is free in the Android isolated player. '+(info.publicationEnabled?'Direct AI publication is enabled in this environment.':'Public publishing is disabled.'):'AI generation is temporarily unavailable. You can still open saved versions.','fine'));
  if(info.sourcePilotEnabled){
   const diagnostic=el('section','','ke-diagnostic'),resultBox=el('div','Not checked yet. No coins are charged.','fine');resultBox.setAttribute('role','status');resultBox.setAttribute('aria-live','polite');
   const check=b('Check AI connections · free',async()=>{
    check.disabled=true;check.textContent='Checking Gemini and Janus…';resultBox.replaceChildren(el('p','Connecting to both providers. No coins charged.'));
    try{const r=await api('mog-diagnostics',{});if(!valid())return;
     const describe=(name,x)=>{const line=el('p',name+': '+(x?.status==='ok'?'Connected':x?.detail||x?.status||'Unknown response'));line.className=x?.status==='ok'?'ke-connected':'error';return line};
     resultBox.replaceChildren(describe('Gemini',r.gemini),describe('Janus',r.janus));
     if(r.gemini?.status==='ok')resultBox.append(el('p','Gemini model metadata: '+(r.gemini.supportsGeneration?'generation supported (live build not tested)':'generation support not confirmed')));
     if(model.admin&&r.janus?.status==='ok')resultBox.append(el('p','Janus provider credits: '+(r.janus.credits??'not reported')));
    }catch(e){if(valid())resultBox.replaceChildren(el('p','Connection check failed: '+e.message,'error'))}
    finally{if(valid()){check.disabled=false;check.textContent='Check AI connections · free'}}
   });diagnostic.append(check,resultBox);details.append(diagnostic);
  }
  if(nativeMogPreview)details.append(b('Test offline preview · free',playIsolationCheck));
  else details.append(el('p','Offline preview requires the updated Android 9+ APK.','fine'));

  if(picked){const versions=control('select','Source version');for(let n=picked.version;n>=Math.max(1,picked.version-19);n--){const o=el('option','Version '+n);o.value=String(n);versions.append(o)}const source=el('pre','','source-code');details.append(el('h3','Saved game · version '+picked.version),versions,b('Inspect generated source',async()=>{const v=await api('mog-version',{projectId:picked.id,version:Number(versions.value)});if(valid())source.textContent=v.html}),...(nativeMogPreview?[b('Play isolated preview',async()=>{if(valid()){const version=Number(versions.value);return launchPreview(picked.title,()=>api('mog-version',{projectId:picked.id,version}).then(v=>v.html))}},'brand-button')]:[el('p','Install the updated Android APK (Android 9+) to test isolated preview.','fine')]),source,el('p','AI drafts are private. Source never runs in the Kiro account WebView and never awards coins.','fine'));}
  details.append(el('p',info.publicationEnabled?(info.verifiedCreatorEnabled?'Publish a reviewed template to enable verified points. Freeform AI projects remain practice drafts.':'AI games publish directly and open only in the isolated Android player. Generated games never award coins.'):'Your games are private. Public publishing and AI collaboration are not enabled yet.','fine'));
 }
 const inflight=studioBuild;if(inflight?.epoch===epoch)watch(inflight);
 draw();
}
let mathAttempt=null;
function verifiedMath(stage,launchSeq){
 const status=$('#game-state'),uid=user.uid,epoch=accessEpoch;
 const valid=()=>!userDialog.hidden&&seq===launchSeq&&accessEpoch===epoch;
 const current=attempt=>accessEpoch===epoch&&mathAttempt===attempt;
 const costs={easy:1,medium:3,hard:5};
 const choose=()=>{
  status.textContent='Choose a verified challenge. Daily reward limit: 15 coins.';
  const buttons=el('div','','row ke-math');stage.replaceChildren(buttons);
  for(const [difficulty,coins] of Object.entries(costs)){
   buttons.append(b(difficulty[0].toUpperCase()+difficulty.slice(1)+' · '+coins+' coins',async()=>{
    [...buttons.children].forEach(button=>button.disabled=true);
    status.textContent='Starting a verified challenge…';
    try{
     const r=await api('math-start',{difficulty});
     if(accessEpoch!==epoch||user?.uid!==uid)return;
     const now=performance.now();
     if(mathAttempt?.sessionId!==r.sessionId)mathAttempt={...r,answers:[],readyAt:now+(r.waitMs??8500),deadline:now+(r.expiresInMs??180000)};
     if(valid())show(mathAttempt);
    }catch(error){
     if(!valid())return;
     status.textContent=error.message;
     [...buttons.children].forEach(button=>button.disabled=false);
    }
   }));
  }
 };
 const newer=()=>{mathAttempt=null;choose()};
 const show=attempt=>{
  if(!valid()||!current(attempt))return;
  const area=el('div','','ke-math');stage.replaceChildren(area);
  if(attempt.result){
   const r=attempt.result;
   status.textContent='Verified · '+r.correct+'/10 correct · +'+r.reward+' coins';
   area.append(b('Play another challenge',newer));
   return;
  }
  if(performance.now()>=attempt.deadline&&!attempt.submitted){
   status.textContent='This challenge expired. Start a new one.';
   area.append(b('Choose a challenge',newer));
   return;
  }
  if(attempt.answers.length===attempt.questions.length){
   const claim=async()=>{
    status.textContent='Verifying answers…';
    area.replaceChildren();
    const wait=attempt.readyAt-performance.now();
    if(wait>0)await new Promise(resolve=>setTimeout(resolve,wait));
    if(!valid()||!current(attempt))return;
    try{
     attempt.submitted=true;
     if(!attempt.pending)attempt.pending=api('math-claim',{sessionId:attempt.sessionId,answers:attempt.answers}).finally(()=>{attempt.pending=null});
     attempt.result=await attempt.pending;
     if(!current(attempt))return;
     model.profile.coins=attempt.result.coins;
     const balance=$('#wallet-available-coins'),earned=$('#wallet-game-earned');
     if(balance)balance.textContent=attempt.result.coins+' coins';
     if(earned&&Number.isSafeInteger(attempt.result.gameEarned))earned.textContent=String(attempt.result.gameEarned);
     if(valid())show(attempt);
    }catch(error){
     if(!valid()||!current(attempt))return;
     status.textContent=error.message;
     if(error.status===400||error.status===409){
      area.replaceChildren(b('Choose a challenge',newer));
     }else{
      area.replaceChildren(b('Retry verification',claim,'brand-button'));
     }
    }
   };
   status.textContent='Your answers are ready to verify.';
   area.append(b('Verify answers',claim,'brand-button'));
   return claim;
  }
  const index=attempt.answers.length,question=attempt.questions[index];
  const input=control('input','Answer');input.type='number';input.inputMode='numeric';input.min=0;input.max=625;input.required=true;
  const form=el('form');
  form.append(el('p','Question '+(index+1)+' of '+attempt.questions.length),
   el('h2',question[0]+' × '+question[1]+' = ?'),input,el('button','Next','brand-button'));
  form.onsubmit=event=>{
   event.preventDefault();
   const value=input.valueAsNumber;
   if(!valid()||!current(attempt)||attempt.answers.length!==index||!Number.isSafeInteger(value)||value<0||value>625)return;
   attempt.answers.push(value);
   const claim=show(attempt);
   if(claim)claim();
  };
  status.textContent='Verified '+attempt.mode+' challenge · Answer all ten correctly within three minutes.';
  area.append(form);
 };
 if(mathAttempt)show(mathAttempt);else choose();
}

function showMog(legacy=legacyStudio){
 const root=wrap(pageHeading('Make Your Own Game',()=>window.KiroBack()||go('profile')));
 const notice=el('p','','fine');notice.id='notice';notice.setAttribute('role','status');root.append(notice);
 const level=auth.hosted?(model?.creator||'not_applied'):d.creator;
 // Private AI creation is independent of creator publication approval.
 if(auth.hosted&&(!legacy||level!=='approved')){legacyStudio=false;showAiStudio(root);return;}
 if(level!=='approved'){
  if(level==='pending'){
   root.append(el('p',auth.hosted?'Your creator application is under review.':'Your preview creator application is pending.'));
   if(auth.hosted)root.append(b('Check status',async()=>{await refresh();render()}));
   else root.append(b('Approve in demo',()=>{d.creator='approved';write();render()}));
   return;
  }
  const note=control('textarea','Creator application');note.placeholder='What would you like to build?';note.maxLength=400;
  root.append(note,b('Apply for creator access',async()=>{
   if(!note.value.trim())throw Error('Describe what you want to create.');
   if(auth.hosted){await api('apply-creator',{note:note.value});await refresh()}else{d.creator='pending';write()}render();
  }));return;
 }
 if(auth.hosted)root.append(b('Back to AI Studio',()=>{legacyStudio=false;showMog(false)}));
 const selector=el('div','','choice');choice('Solo', 'solo',selector);choice('Group','group',selector);root.append(selector);
 let workspace='solo', selectedGroup=null;
 if(selected==='group'){
  hydrateAccountSection('groups','mog');
  const groups=auth.hosted?(model?.groups||[]):d.groups;
  const chooser=control('select','MOG group');chooser.append(el('option','Choose a group'));chooser.firstChild.value='';
  groups.forEach(g=>{const o=el('option',g.title);o.value=g.id;chooser.append(o)});chooser.value=group;
  chooser.onchange=()=>{group=chooser.value;render()};root.append(chooser);const more=accountMore('groups','Load more groups',render);if(more)root.append(more);
  const name=control('input','New group name');name.placeholder='New group name';name.maxLength=45;root.append(name);
  let codes=null;
  if(auth.hosted){codes=control('input','Friend codes');codes.placeholder='Accepted friend codes, comma separated';root.append(codes);}
  else root.append(el('p','Offline groups are local drafts only. Sign in to a connected build to collaborate.','fine'));
  root.append(b('Create group',async()=>{
   const title=name.value.trim();if(!title)throw Error('Enter a group name.');
   if(auth.hosted){const members=codes.value.split(',').map(x=>x.trim()).filter(Boolean);if(!members.length)throw Error('Add at least one accepted friend code.');const result=await api('group-create',{title,members});group=result.id;await refresh()}
   else {group=crypto.randomUUID();d.groups.push({id:group,title});write();}render();
  }));
  selectedGroup=groups.find(g=>g.id===group);if(!selectedGroup)return;workspace=selectedGroup.id;
 }
 const draft=auth.hosted?(selectedGroup||model?.profile||{}):(d.drafts[workspace]||{}), config=draft.config;
 const box=el('div','','mog-form');const prompt=control('textarea','Game prompt');prompt.maxLength=400;prompt.placeholder='Make a neon runner with double jumps';
 const create=b(config?'Refine game':'Generate game',async()=>{
  if(!prompt.value.trim())throw Error('Write a prompt first.');
  create.disabled=true;
  try{
   if(auth.hosted){const result=await api('draft-generate',{prompt:prompt.value,revision:draft.revision||0,...(selectedGroup?{groupId:workspace}:{})});if(!result.recognized)throw Error('Try changing the theme, jump count, speed, or obstacle spacing.');await refresh();}
   else{
    let r=engine.interpret(prompt.value,config||engine.defaults);
    if(location.hostname!=='appassets.androidplatform.net'){try{const answer=await fetch('/api/studio',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt:prompt.value,current:config||engine.defaults})});if(answer.ok)r=await answer.json();}catch{}}
    if(!r.recognized)throw Error('Try changing the theme, jump count, speed, or obstacle spacing.');
    d.drafts[workspace]={config:engine.patchConfig(engine.defaults,r.config),revision:(draft.revision||0)+1};write();
   }
   pending='Saved the new version.';render();
  }catch(e){if(auth.hosted&&/Draft changed/.test(e.message)){await refresh();pending='A collaborator saved a newer version. The newest draft is loaded.';render()}else throw e}
  finally{create.disabled=false}
 },'brand-button');
 box.append(prompt,create);root.append(box);
 if(config){
  const card=el('section','','work-card');card.append(el('h3',gameName(config)),el('p','Revision '+draft.revision+' · '+config.speed+' speed · '+config.jumps+' jump(s)'));
  const row=el('div','','row');
  row.append(b('Play preview',()=>launch(fromGame(config,'mine-'+workspace,user.name))));
  row.append(b('Submit for review',async()=>{
   if(auth.hosted){await api('draft-submit',selectedGroup?{groupId:workspace}:{});message('Submitted. Approved games appear on your profile.');}
   else {if(draft.submitted)throw Error('This revision is already submitted.');draft.submitted=true;write();pending='Submitted for demo review.';render();}
  }));
  if(!auth.hosted&&draft.submitted)row.append(b('Approve in demo',()=>{
   const id='draft-'+workspace+'-'+draft.revision;
   if(!d.made.some(g=>g.id===id)){d.made.unshift({id,config,group:workspace!=='solo'});write();}
   go('profile');
  }));
  if(auth.hosted&&selectedGroup)row.append(b('Refresh shared draft',async()=>{await refresh();render()}));
  const sources=el('details');sources.append(el('summary','Generated game files'));
  sources.addEventListener('toggle',async()=>{
   if(!sources.open||sources.children.length>1)return;
   try{await loadScript('runner-source.js')}catch(error){message(error.message,true);return}
   if(!sources.isConnected||!sources.open||sources.children.length>1)return;
   const files=window.KiroRunnerSource.compileRunner(config);
   for(const [name,code] of Object.entries(files)){
    const block=el('pre',code,'source-code');block.tabIndex=0;
    const bytes=new Blob([code],{type:'text/plain;charset=utf-8'});
    const link=a('Download '+name,URL.createObjectURL(bytes));link.download=name;
    link.addEventListener('click',()=>setTimeout(()=>{URL.revokeObjectURL(link.href);link.href=URL.createObjectURL(bytes)},1000));
    sources.append(el('h4',name),link,block);
   }
  });
  card.append(row,sources);root.append(card);
 }
}
function markComplete(game,score,level=1){
 sdk.saveProgress({score:Math.max(0,Math.floor(score)),level});
 sdk.emit('level:complete',{gameId:game.id,score,level});
 sdk.emit('achievement:earned',{gameId:game.id,achievement:'first-completion',level});
 if(!auth.hosted)sdk.emit('reward:eligible',{gameId:game.id,level,verified:false});
}
function creditDemo(game){
 if(d.wins.includes(game.id))return;
 d.wins.push(game.id);
 if(auth.hosted)return;
 const coins=game.genre==='Runner'?4:3;
 d.coins+=coins;d.ledger=[{coins,reason:game.title+' milestone',time:Date.now()},...(d.ledger||[])];
}
function record(g){d.played[g.id]=(d.played[g.id]||0)+1;d.counts[g.genre]=(d.counts[g.genre]||0)+1;write()}
function prism(stage,game,launchSeq){
 const status=$('#game-state'),levels=el('div','','row'), board=el('div','','cells');stage.append(levels,board);
 let attempt=0;
 const still=n=>!userDialog.hidden&&launchSeq===seq&&attempt===n;
 for(const level of [1,2,3]){
  const begin=b('Level '+level,async()=>{
   const n=++attempt;board.replaceChildren();status.textContent='Loading verified puzzle…';
   try{
    const p=await api('puzzle-start',{level});if(!still(n))return;
    const tiles=[...p.tiles],moves=[];let blank=tiles.indexOf(0),finished=false;
    record(game);sdk.emit('session:start',{gameId:game.id,session:launchSeq,level});
    status.textContent='Slide one adjacent tile at a time. This archived game does not award Kiro Coins.';
    const draw=()=>board.replaceChildren(...tiles.map((tile,i)=>{
     const key=b(String(tile||'·'),async()=>{
      if(finished||Math.abs(i%3-blank%3)+Math.abs(Math.floor(i/3)-Math.floor(blank/3))!==1)return;
      [tiles[i],tiles[blank]]=[tiles[blank],tiles[i]];blank=i;moves.push(i);
      const solved=tiles.every((value,j)=>value===(j+1)%9);
      if(!solved){draw();return}
      finished=true;draw();status.textContent='Checking your run…';
      try{
       await api('puzzle-claim',{level,session:p.session,moves});
       if(!still(n))return;
       d.best[game.id]=Math.max(d.best[game.id]||0,level);creditDemo(game);markComplete(game,level,level);write();
       sdk.emit('session:end',{gameId:game.id,session:launchSeq,score:level,win:true});
       await refresh();
       if(still(n))status.textContent='Puzzle solved. Legacy Prism rewards are closed; no coins were awarded.';
       else if(route==='profile'&&userDialog.hidden)render();
      }catch(e){if(still(n))status.textContent=e.message}
     });key.disabled=finished||!tile;return key;
    }));draw();
   }catch(e){if(still(n))status.textContent=e.message}
  });levels.append(begin);
 }
 status.textContent='Choose a level to solve. Legacy Prism rewards are closed; no coins are awarded.';
}
let returnFocus=null, runnerTimeout=0, runnerReady=false, v2Console=null;
let diagnosticsEnabled=false;
try{diagnosticsEnabled=localStorage.getItem('kiro:debug:player')==='1'}catch{}
const diagnosticRows=[];
function playerTrace(game){
 const id=built.some(item=>item.id===game.id)?game.id:'custom';
 let started=performance.now();
 return (phase,result='ok',error)=>{
  if(!diagnosticsEnabled)return;
  const names=['Error','TypeError','ReferenceError','RangeError','TimeoutError','AbortError'];
  const kind=result==='failed'?(names.includes(error?.name)?error.name:'Error'):'none';
  const ms=Math.min(999999,Math.round(performance.now()-started));
  started=performance.now();
  const size=[$('#game-dialog'),$('#stage')].map(node=>node.clientWidth+'x'+node.clientHeight);
  const line=id+' '+phase+' '+result+' '+ms+'ms '+size.join(' ')+' '+kind+(result==='failed'?' Phase failed':'');
  diagnosticRows.push(line);
  if(diagnosticRows.length>60)diagnosticRows.shift();
  if(window.gameHost)try{window.gameHost.postMessage(JSON.stringify({type:'player:diagnostic',line}))}catch{}
 };
}
function showPlayerDiagnostics(){
 const {panel}=openSheet('Gameplay diagnostics');
 const note=el('p','','fine');
 const output=control('textarea','Gameplay diagnostic log');output.readOnly=true;output.rows=7;
 output.value=diagnosticRows.join('\n');
 const copy=b('Copy diagnostics',async()=>{
  try{await navigator.clipboard.writeText(output.value);note.textContent='Diagnostics copied.'}
  catch{output.focus();output.select();note.textContent='Use the phone’s Copy action to copy the selected text.'}
 });
 const toggle=b(diagnosticsEnabled?'Turn diagnostics off':'Turn diagnostics on',()=>{
  diagnosticsEnabled=!diagnosticsEnabled;
  try{localStorage.setItem('kiro:debug:player',diagnosticsEnabled?'1':'0')}catch{}
  $('#game-diagnostics').hidden=!diagnosticsEnabled;
  closeSocialSheet();
 });
 panel.append(toggle,output,copy,note);
 if(diagnosticsEnabled&&nativeMogPreview)panel.append(b('Test isolated player',()=>{closeSocialSheet();return playIsolationCheck()}));
}
$('#game-diagnostics').onclick=showPlayerDiagnostics;
function playerError(game, text,retry=()=>launch(game)){
 delete userDialog.dataset.phase;reportSystemBars();
 clearTimeout(runnerTimeout);
 v2Console?.destroy();v2Console=null;
 playActive?.destroy();playActive=null;
 $('#game-state').textContent=text;
 const options=el('div','','row');
 options.append(b('Retry game',retry,'brand-button'),b('Reload Kiro',reloadKiro));
 $('#stage').replaceChildren(options);
 $('#game-controls').hidden=true;
}
function closeGame(restoreFocus=true){
 if(userDialog.hidden)return false;
 closeSocialSheet();document.getElementById('kiro-game-chat')?.remove();
 clearTimeout(runnerTimeout);
 isolatedPlayer?.cancel();isolatedPlayer=null;
 verifiedStarterStop?.();
 userDialog.hidden=true;reportSystemBars();calls.place();
 if(playData&&sdk?.session()?.session===String(seq))sdk.emit('session:exit',{gameId:playData.id,session:seq});
 v2Console?.destroy();v2Console=null;
 playActive?.destroy();playActive=null;playData=null;$('#stage').replaceChildren();$('#game-social-actions').replaceChildren();$('#game-action-notice').replaceChildren();
 notifyNative();
 const trigger=returnFocus;returnFocus=null;
 if(restoreFocus&&trigger?.isConnected)trigger.focus({preventScroll:true});
 if(restoreFocus&&auth.hosted&&model?.homeReady&&route==='scroll'&&$('.game-feed button[aria-label="Save"]:disabled'))redrawAfterSync();
 return true;
}
window.KiroCloseGame=()=>closeGame();
const enginesWithoutRules=new Set(['hidden-objects','tower-stack','snake']);
async function ensureEngine(game,trace){
 if(window.KiroEngines.has(game.id))return;
 if(!built.some(item=>item.engine==='v2'&&item.id===game.id))throw Error('Unknown game engine');
 const folder='engines/'+game.id+'/';
 if(!enginesWithoutRules.has(game.id)){
  try{await loadScript(staticPrefix+folder+'rules.js');trace('rules')}
  catch(error){trace('rules','failed',error);throw error}
 }
 await loadScript(staticPrefix+folder+'engine.js');
 if(!window.KiroEngines.has(game.id))throw Error('Game engine unavailable');
 trace('engine-registration');
}
async function openIsolated(game,loadSource,requestId,current,report){
 const stage=$('#stage'),status=$('#game-state');
 const retry=()=>game.starter?openReviewedStarter(game):launch(game,'practice',game.mogPublication?null:loadSource);
 const fail=text=>{
  delete userDialog.dataset.phase;reportSystemBars();
  status.textContent=text;
  stage.replaceChildren(b('Retry game',retry,'brand-button'));
 };
 if(!nativeMogPreview){
  status.textContent='Open this game in the Kiro Android app.';
  return;
 }
 status.textContent='Loading isolated game…';
 let phase='isolated-source',timer;
 const player={
  id:requestId,
  cancel:()=>clearTimeout(timer),
  finish(outcome){
   clearTimeout(timer);
   if(!current())return;
   if(outcome==='opened'){report('isolated-dispatch');status.textContent='Isolated game open';return;}
   isolatedPlayer=null;
   if(outcome==='closed'){report('isolated-return');closeGame();}
   else{report('isolated-dispatch','failed');fail('Could not open the isolated game. Try again.');}
  }
 };
 isolatedPlayer=player;
 try{
  const html=await (loadSource?loadSource():api('mog-publication-source',{id:game.mogPublication}).then(p=>p.sourceHtml));
  if(!current())return;
  if(typeof html!=='string'||!html.trim()||new TextEncoder().encode(html).length>120000)throw Error('Invalid game source');
  report(phase);
  phase='isolated-dispatch';
  if(nativePlayerVersion===playerVersion){
   timer=setTimeout(()=>{if(current())player.finish('failed')},5000);
  }else status.textContent='Isolated game open';
  window.gameHost.postMessage(JSON.stringify({type:'mog:preview',html,playerVersion:nativePlayerVersion,requestId,title:game.title}));
 }catch(error){
  if(!current())return;
  player.cancel();isolatedPlayer=null;
  report(phase,'failed',error);fail('Could not load the isolated game. Try again.');
 }
}
function showGameInstructions(game, startGame, options = [], verifiedStart = null, entry = null) {
 const stage = $('#stage');
 const panel = entry?.panel??el('section', '', 'kc kiro-game-entry');
 const art = entry?.art??el('div', '', 'kiro-game-entry-art');
 if(!entry||entry.game!==game)art.replaceChildren(gameArt(game,{lazy:false}));
 const body = entry?.body??el('div', '', 'kiro-game-entry-copy');
 const copy=[el('h2','How to play'),el('p',game.description)];
 if(game.instructions&&game.instructions!==game.description)copy.push(el('p',game.instructions));
 body.replaceChildren(...copy,...options);
 const controls=entry?.controls??el('div','','kc-controls');
 controls.replaceChildren();
 let beginning=false;
 async function begin(startRound) {
  if(beginning)return;
  beginning=true;
  if(calls.isBusy()&&game.mogPublication){
   beginning=false;message('End the call before opening this game.',true);return;
  }
  panel.remove();
  userDialog.dataset.phase='playing';
  reportSystemBars();
  $('#close-game').focus({preventScroll:true});
  await startRound();
 }
 const addVerified=start=>{
  if(startGame&&!beginning&&panel.isConnected)controls.append(b('Start verified round',()=>begin(start),'kc-btn'));
 };
 if(startGame){
  controls.append(b('Start',()=>begin(startGame),'kc-btn kc-primary brand-button'));
  userDialog.dataset.phase='instructions';
 }else{
  const wait=b('Getting ready…',()=>{},'kc-btn brand-button');
  wait.disabled=true;controls.append(wait);
 }
 if(!entry)panel.append(art,body,controls);
 if(!panel.isConnected)stage.append(panel);
 if(verifiedStart)addVerified(verifiedStart);
 return {panel,art,body,controls,addVerified,game};
}
const reviewedRulesMemo=new Map();
function reviewedRulesStamp(gameId){
 const folder=['snake','tower-stack','hidden-objects'].includes(gameId)?'engine.js':'rules.js';
 const path=staticPrefix+'engines/'+gameId+'/'+folder;
 if(reviewedRulesMemo.has(path))return reviewedRulesMemo.get(path);
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
 const task=fetch(path,{credentials:'same-origin',redirect:'error',signal:controller.signal}).then(async response=>{
  if(!response.ok)throw Error('Reviewed game rules unavailable');
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',await response.arrayBuffer()))].map(x=>x.toString(16).padStart(2,'0')).join('');
 }).catch(err=>{reviewedRulesMemo.delete(path);throw err}).finally(()=>clearTimeout(timer));
 reviewedRulesMemo.set(path,task);
 return task;
}
async function launch(g,mode='practice',loadSource=null){
  let isolated=Boolean(g.mogPublication||loadSource);
  if(isolated&&calls.isBusy()){message('End the call before opening an isolated game.',true);return;}
  if(auth.hosted&&!g.canonical&&!g.custom){status('This game is not in the published catalogue.');return}
  const trigger=!userDialog.hidden?returnFocus:document.activeElement;
  if(!userDialog.hidden)closeGame(false);
  const openingSeq=++seq,trace=playerTrace(g);
  const current=()=>!userDialog.hidden&&seq===openingSeq;
  const report=(phase,result,error)=>{if(current())trace(phase,result,error)};
  let phase='player-open';
  returnFocus=trigger;playData=g;playLeft=false;runnerReady=false;
  $('#playing').textContent=g.title;$('#game-state').textContent='Loading game…';
  $('#game-diagnostics').hidden=!diagnosticsEnabled;
  // Never expose another runtime's controls during the asynchronous catalogue
  // check. Back stays available; Start is rendered only by the entry or engine.
  $('#game-controls').hidden=true;
  $('#game-mode').hidden=true;
  $('#game-social-menu').open=false;
  $('#game-social-actions').replaceChildren();
  $('#game-action-notice').replaceChildren();
  $('#stage').replaceChildren();
  userDialog.dataset.phase='loading';
  userDialog.dataset.playerVersion=String(playerVersion);
  userDialog.dataset.runtime=isolated?'isolated':mode==='verified'?'verified':g.genre==='Runner'?'runner':'official';
  userDialog.dataset.capabilities=playerCapabilities[userDialog.dataset.runtime];
  userDialog.hidden=false;
  reportSystemBars();calls.place();
  notifyNative();$('#close-game').focus({preventScroll:true});
  try{
  // Independent of public catalogue validity; no waiting on this for games
  // that cannot display verified controls. Server validates the later round.
  let verifiedStatus=auth.hosted&&(g.engine==='v2'||g.mogVerified)?getVerifiedGameStatus():null;
  // A bundled public cover and instructions are safe to show before the
  // catalogue resolves. Start and all reward actions stay gated on validation.
  const earlyOfficial=!isolated&&mode==='practice'&&g.engine==='v2'&&built.some(item=>item.id===g.id&&item.engine==='v2');
  const earlyEntry=(earlyOfficial||isolated||g.lookupPending)&&mode==='practice'?showGameInstructions(g,null):null;
  // Only the two fixed Kiro starters have safe, immutable source files to warm.
  // Start/claim still checks the issued hash and paints the isolated frame.
  if(g.starter)void starterSource(g).catch(()=>{});
  if(earlyEntry)$('#game-state').textContent='Getting the game ready…';
  const officialAssets=earlyOfficial?Promise.all([
   ensureEngine(g,report),loadScript(staticPrefix+'console/console.js').then(()=>report('console-script'))
  ]).then(()=>null,error=>error):null;
  if(auth.hosted&&g.canonical){
   let fresh;
   try{
    const detail={gameId:g.id,...(earlyOfficial&&typeof g.activeVersionId==='string'?{knownVersionId:g.activeVersionId}:{})};
    fresh=catalogGame((await api('catalog-detail',detail)).game);
   }catch(error){
    if(error.status!==404)throw error;
   }
   if(!current())return;
   if(!fresh||fresh.id!==g.id){
    forgetGame(g.id);playerError(g,'This game is no longer available.',()=>launchGameById(g.id,g.title));return;
   }
   g=fresh;playData=fresh;$('#playing').textContent=g.title;
   isolated=Boolean(g.mogPublication||loadSource);
   userDialog.dataset.runtime=isolated?'isolated':mode==='verified'?'verified':g.genre==='Runner'?'runner':'official';
   userDialog.dataset.capabilities=playerCapabilities[userDialog.dataset.runtime];
   if(!verifiedStatus&&(g.engine==='v2'||g.mogVerified))verifiedStatus=getVerifiedGameStatus();
  }
  trace(phase);
  phase='player-controls';
  const modeBar=$('#game-mode'),math=auth.hosted&&g.id==='multiplication-master';
  const mathUsesPoints=math&&await (verifiedStatus||getVerifiedGameStatus()).then(
   r=>r?.games?.some(x=>x.gameId===g.id&&x.builtin===true&&x.verifierId==='multiplication-master-v1')===true,()=>false);
  if(!current())return;
  modeBar.hidden=!math||mathUsesPoints;modeBar.replaceChildren();
  if(math&&!mathUsesPoints){
   const isVerified=mode==='verified';
   const switchMode=b(isVerified?'Practice game':'Verified coin challenge',()=>launch(g,isVerified?'practice':'verified'),'brand-button');
   modeBar.append(el('span',isVerified?'Verified challenge':'Practice · no online coins','fine'),switchMode);
  }

  $('#game-social-menu').open=false;
  if(!earlyEntry)$('#stage').replaceChildren();
  $('#game-action-notice').replaceChildren();
  $('#game-social-actions').replaceChildren(...(auth.hosted&&!g.canonical&&!lookup(g.id)?[]:[gameActions(g,'kc-play-actions')]));
  if(auth.hosted)$('#game-social-actions').append(b('Chat',()=>{$('#game-social-menu').open=false;openGameChat()}));
  $('#game-controls').hidden=true;
  if(g.verifiedStarter===true){
   await starterSource(g);
   if(!current())return;
   showGameInstructions(g,()=>runVerifiedStarter(g,current),[],null,earlyEntry);
   $('#game-state').textContent='Verified rounds contribute to your Kiro Coins.';
   return;
  }
  if(g.starter&&g.verifiedStarter===undefined){
   const eligible=getVerifiedGameStatus().then(result=>result?.games?.some(entry=>entry.gameId===g.verifiedId)===true);
   $('#game-state').textContent='Checking which play modes are available…';
   eligible.then(verified=>{
    if(current()&&['loading','instructions'].includes(userDialog.dataset.phase)){
     $('#game-state').textContent=verified?'Verified rounds contribute to your Kiro Coins.':'Practice only. This round will not earn coins.';
    }
   },()=>{});
   await starterSource(g);
   if(!current())return;
   showGameInstructions(g,async()=>{
    const verified=await eligible.catch(()=>false);
    if(!current())return;
    return verified?runVerifiedStarter(g,current):openIsolated(g,loadSource,openingSeq,current,report);
   },[],null,earlyEntry);
   return;
  }
  if(isolated){
   const prepared=await (g.mogPublication?creatorSource(g):loadSource());
   if(!current())return;
   const entry=showGameInstructions(g,()=>openIsolated(g,()=>prepared,openingSeq,current,report),[],null,earlyEntry);
   $('#game-state').textContent='Practice · no online coins.';
   if(g.mogVerified&&auth.hosted)(verifiedStatus||getVerifiedGameStatus()).then(result=>{
    if(!current()||result?.verifiedCreator!==true)return;
    entry.addVerified(()=>runVerifiedStarter(g,current));
    if(entry.panel.isConnected)$('#game-state').textContent='Earn coins in verified play. Practice is free.';
   },()=>{});
   return;
  }
  if(math&&!mathUsesPoints&&mode==='verified'){verifiedMath($('#stage'),openingSeq);return;}
  phase='sdk-init';
  if(!sdk?.init({gameId:g.id,session:openingSeq,player:user.uid}))throw Error('Game SDK unavailable');
  trace(phase);
  $('#game-score').textContent='';$('#pause-game').disabled=true;$('#pause-game').textContent='Pause';$('#reset-game').disabled=true;
  $('#run-game').disabled=false;const verified=auth.hosted&&g.id==='slide';$('#game-controls').hidden=g.genre==='Runner'||verified;
  $('#game-state').textContent=g.description+(auth.hosted&&g.id!=='slide'&&g.id!=='multiplication-master'?' · No online coins for this game.':'');
  if(verified)prism($('#stage'),g,seq);
  else if(g.genre==='Runner'){
    const frame=el('iframe');frame.title=g.title;
    frame.src='index.html?embed=1&namespace='+encodeURIComponent(user.uid)+(g.custom?'&preview='+encodeURIComponent(JSON.stringify(g.rules)):'&game='+encodeURIComponent(g.id));
    $('#game-state').textContent='Loading game…';
    const launchSeq=seq;
    frame.setAttribute('data-loading','');$('#stage').append(frame);
    runnerTimeout=setTimeout(()=>{
      if(!userDialog.hidden&&seq===launchSeq&&!runnerReady)playerError(g,'The game did not finish loading. Please retry.');
    },8000);
  }else if(g.engine==='v2'){
    $('#game-controls').hidden=true;$('#game-state').textContent='Loading game…';
    phase='game-assets';
    if(officialAssets){
     const assetError=await officialAssets;
     if(assetError)throw assetError;
    }else await Promise.all([ensureEngine(g,report),loadScript(staticPrefix+'console/console.js').then(()=>report('console-script'))]);
    if(!current())return;
    phase='console-open';
    $('#game-state').textContent='Unverified preview results · no online coins';
    record(g);
    const verifiedBuiltins={sudoku:'sudoku-v1','2048':'2048-classic-v1','water-sort':'water-sort-v1','connect-four':'connect-four-seeded-v1','multiplication-master':'multiplication-master-v1','block-puzzle':'block-puzzle-v1','tower-stack':'tower-stack-v1','hidden-objects':'hidden-objects-v1','bubble-shooter':'bubble-shooter-v1',
     snake:'snake-arcade-v1',chess:'chess-solo-v1','tic-tac-toe':'tic-tac-toe-v1','color-flow':'color-flow-v1','word-connect':'word-connect-v1','match-three':'match-three-v1'};
    const verifierId=Object.hasOwn(verifiedBuiltins,g.id)?verifiedBuiltins[g.id]:null;
    const verifiedAvailable=auth.hosted&&verifierId
     ?(verifiedStatus||getVerifiedGameStatus()).then(r=>r?.games?.some(x=>x.gameId===g.id&&x.builtin===true&&x.verifierId===verifierId)===true,()=>false)
     :null;
    function makeConsole(verified=null){
     return window.KiroConsole.create({game:g,mount:$('#stage'),sdk,player:user.uid,best:d.best[g.id]||0,verified,
      onBest(value){d.best[g.id]=Math.max(d.best[g.id]||0,value);write()},
      onComplete(result){if(!verified){d.best[g.id]=Math.max(d.best[g.id]||0,result.score||0);write();
       $('#game-state').textContent=(result.win?'Completed. ':'Round over. ')+'Unverified preview result · no online coins';}},
      async submitVerifiedProof(proof){
       const {result}=await api('verified-play-finish',{gameId:g.id,sessionId:verified.sessionId,proof});
       if(current()&&model?.profile&&Number.isSafeInteger(result?.coins)&&result.coins>=0){
        model.profile.coins=result.coins;cache.drop('home');
       }
       return result;
      },
      onVerifiedReplay(){launch(g)},
      onExit(){closeGame()},
      onStartPhase:report});
    }
    v2Console=makeConsole();
    v2Console.open();
    const consoleRoot=$('#stage > .kc');
    const options=[...consoleRoot.querySelectorAll('.kc-difficulty:not([hidden]), .kc-daily')];
    consoleRoot.hidden=true;
    const startVerified=async()=>{
     try{
      $('#game-state').textContent='Preparing verified round…';
      const operationId=crypto.randomUUID();
      const [{challenge:c},stamp]=await Promise.all([
       api('verified-play-start',{gameId:g.id,operationId}),reviewedRulesStamp(g.id)
      ]);
      if(!current())return;
      if(!c||c.gameId!==g.id||c.verifierId!==verifierId||c.versionId!==g.activeVersionId||!/^[a-f0-9]{64}$/.test(c.sourceHash)||typeof c.sessionId!=='string'||!/^[0-9a-z_-]{1,128}$/i.test(c.sessionId)||
          !Number.isSafeInteger(c.expiresAt)||c.expiresAt<=Date.now())throw Error('Invalid verified challenge');
      if(g.id==='connect-four'){
       if(typeof c.seed!=='string'||!/^([a-f0-9]{64})$/.test(c.seed)||c.version!==1||!['easy','medium'].includes(c.difficulty))throw Error('Invalid Connect Four settings');
      }else if(!Number.isInteger(c.seed)||c.seed<0||c.seed>0xffffffff)throw Error('Invalid verified seed');
      if(g.id==='snake'){
       if(!['easy','normal','hard'].includes(c.difficulty)||!Number.isInteger(c.maxTicks)||c.maxTicks<1||!Number.isInteger(c.maxTurns)||c.maxTurns<0)throw Error('Invalid Snake settings');
      }else if(!['2048','connect-four'].includes(g.id)&&(!['easy','medium','hard','expert','normal'].includes(c.difficulty)||!Number.isSafeInteger(c.level)||c.level<1))throw Error('Invalid puzzle settings');
      if(['sudoku','2048','water-sort','color-flow','word-connect','tic-tac-toe','multiplication-master','block-puzzle','tower-stack','chess','hidden-objects','bubble-shooter'].includes(g.id)&&
        (!Number.isSafeInteger(c.maxActions)||c.maxActions<1||c.maxActions>4096))throw Error('Invalid trace limit');
      if(stamp!==c.sourceHash)throw Error('This version is not approved for verified play');
      v2Console.destroy();
      v2Console=makeConsole(c);
      v2Console.open();
      $('#game-state').textContent='Verified round · 500 points earn 1 coin. Time keeps running if paused.';
      v2Console.start();
     }catch(error){if(current()){report('verified-start','failed',error);playerError(g,'Could not start a verified round. Please retry.');}}
    };
    const readyEntry=showGameInstructions(g,()=>{
     consoleRoot.hidden=false;
     v2Console.start();
    },options,null,earlyEntry);
    // Practice is ready now; an unrelated rewards request cannot delay it.
    verifiedAvailable?.then(allowed=>{if(allowed&&current())readyEntry.addVerified(startVerified);});
    trace(phase);
  }else {await loadScript('games.js');if(userDialog.hidden||seq!==openingSeq)return;playActive=window.ArcadeGames.create(g,$('#stage'),{
    score(value){$('#game-score').textContent='Score '+value;sdk.emit('score:update',{gameId:g.id,session:seq,score:value})},
    time(value){$('#game-state').textContent='Time left: '+value+'s'},
    hint(value){$('#game-state').textContent=value},
    end(result){$('#pause-game').disabled=true;$('#game-state').textContent=(result.win?'You won! ':'Round over. ')+result.detail;d.best[g.id]=Math.max(d.best[g.id]||0,result.score);
      if(result.win){if(!d.wins.includes(g.id))markComplete(g,result.score);creditDemo(g)}write();sdk.emit('session:end',{...result,gameId:g.id,session:seq});}
  });}
  }catch(err){
    if(userDialog.hidden||seq!==openingSeq)return;
    trace(phase,'failed',err);
    playerError(g,'Could not load this game. Please retry.',()=>launch(g,mode,loadSource));
  }
}
$('#run-game').onclick=()=>{
 if(!playActive)return;
 try{playActive.start();record(playData);$('#run-game').disabled=true;$('#pause-game').disabled=false;$('#reset-game').disabled=false;sdk.emit('session:start',{gameId:playData.id,session:seq,score:0})}
 catch{playActive?.destroy();playActive=null;playerError(playData,'Could not start this game. Please retry.')}
};
$('#pause-game').onclick=()=>{if(!playActive)return;playLeft=playActive.pause();$('#pause-game').textContent=playLeft?'Resume':'Pause';sdk.emit(playLeft?'session:pause':'session:resume',{gameId:playData.id,session:seq})};
window.addEventListener('message',e=>{
 const iframe=$('#stage iframe');
 if(e.origin!==location.origin||!iframe||e.source!==iframe.contentWindow||e.data?.source!=='afterglow-runner'||!playData||userDialog.hidden)return;
 if(e.data.type==='runner:ready'){
   runnerReady=true;clearTimeout(runnerTimeout);iframe.removeAttribute('data-loading');
   $('#game-state').textContent='Tap Play preview, then tap the game to jump.';
   return;
 }
 if(!runnerReady)return;
 if(e.data.type==='session:start'){record(playData);return}
 if(e.data.type!=='session:end')return;
 const n=e.data.score;if(!Number.isFinite(n)||n<0||n>100000)return;
 d.best[playData.id]=Math.max(d.best[playData.id]||0,n);
 if(n>=25){if(!d.wins.includes(playData.id))markComplete(playData,n);creditDemo(playData)}write();
});
$('#reset-game').onclick=()=>{const game=playData;if(!game)return;launch(game);$('#run-game').click()};
$('#close-game').onclick=()=>closeGame();
document.addEventListener('keydown',e=>{
 if(userDialog.hidden||userDialog.inert||e.defaultPrevented)return;
 if(e.key==='Escape'){e.preventDefault();window.KiroBack();}
 if(e.key==='Tab'){
  const controls=[...userDialog.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,iframe,[tabindex="0"]')]
   .filter(node=>node.getClientRects().length&&!node.closest('[inert]'));
  const index=controls.indexOf(document.activeElement);
  if(index<0||e.shiftKey&&index===0||!e.shiftKey&&index===controls.length-1){
   e.preventDefault();(e.shiftKey?controls.at(-1):controls[0])?.focus();
  }
 }
});
async function restoreSession(){
 setStartupPresentation('loading');setAuthState('restoring');authBusy=true;
 const started=performance.now(),epoch=accessEpoch;
 let timer;
 try{
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Session restoration timed out.')),15000)});
  const next=await Promise.race([auth.init(),timeout]);
  if(accessEpoch!==epoch)return;
  measure('restoreMs',started);await access(next,{returning:true});
 }catch{if(accessEpoch===epoch)connectionGate(null)}
 finally{clearTimeout(timer);authBusy=false}
}
window.addEventListener('kiro-session-changed',()=>{if(authState==='signed-out'&&!authBusy)restoreSession()});
window.addEventListener('kiro-session-lost',()=>{if(sessionUid)access(null)});
window.addEventListener('pageshow',event=>{if(event.persisted)restoreSession()});
window.addEventListener('online',()=>{if(authState==='network-error')restoreSession();else if(model?.failed.home)loadHome().catch(()=>{})});
authForm();restoreSession();
})();
