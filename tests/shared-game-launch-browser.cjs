'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(process.env.KIRO_DEPLOYED_ROOT||path.join(__dirname,'../Backend/public'));
const origin='http://127.0.0.1';
const server=http.createServer((req,res)=>{
 const file=path.resolve(root,'.'+new URL(req.url,origin).pathname);
 if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return res.writeHead(404).end();
 res.setHeader('content-type',path.extname(file)==='.js'?'application/javascript':path.extname(file)==='.css'?'text/css':path.extname(file)==='.html'?'text/html':'application/octet-stream');
 fs.createReadStream(file).pipe(res);
});
const endpoints=String.raw`
const row={id:'qa-creator-game',title:'Creator Launch QA',description:'Tap to play this test game',genre:'Arcade',source:'creator',
runtimeEntry:'isolated-mog:'+'a'.repeat(64),creatorUsername:'qa_creator',ownerUid:'qa-owner',activeVersionId:'1'};
const session={uid:'qa-player',name:'QA Player',username:'qa_player',verified:true};
const account={uid:session.uid,complete:true,profile:{name:session.name,username:session.username,coins:0}};
export const cloudAuth={ready:async()=>session,open:async()=>session,close:async()=>{},cancelReads(){},api:async(type,body)=>{
 window.qaCalls.push([type,body]);
 if(type==='session-bootstrap')return {...account,catalog:{games:[row],nextCursor:null}};
 if(type==='home-data')return {...account,saved:{items:[],nextCursor:null},published:[]};
 if(type==='catalog-page')return {games:[row],nextCursor:null};
 if(type==='catalog-detail'){
  if(window.failCatalogue)throw Object.assign(Error('Unavailable'),{status:404});
  return {game:row};
 }
 if(type==='wallet-summary')return {coins:0};
 if(type==='call-current')return {enabled:false,call:null};
 if(type==='mog-publication-source'){
  if(window.holdSource)await new Promise(resolve=>{window.releaseSource=resolve;});
  return {gameId:row.id,version:1,sourceHtml:'<html><body><button>Play fixture</button></body></html>'};
 }
 throw Error('Unexpected '+type);
}};`;
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const browser=await chromium.launch({args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(8000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/scroll-firebase.js',r=>r.fulfill({contentType:'application/javascript',body:endpoints}));
  await page.addInitScript(()=>{
   const warmup=new URLSearchParams(location.search).has('warmup');
   Object.defineProperty(navigator,'connection',{value:{saveData:!warmup},configurable:true});
   if(warmup)window.IntersectionObserver=class{
    constructor(callback){this.callback=callback;this.targets=new Set()}
    observe(target){
     this.targets.add(target);
     if(target.matches('.home-game,.reel'))setTimeout(()=>{
      if(this.targets.has(target))this.callback([{target,isIntersecting:true,intersectionRatio:1}]);
     },0);
    }
    unobserve(target){this.targets.delete(target)}
    disconnect(){this.targets.clear()}
   };
   window.qaCalls=[];window.qaDispatch=[];window.holdSource=true;
   window.gameHost={postMessage(value){const msg=JSON.parse(value);if(msg.type==='mog:preview'){
    window.qaDispatch.push(msg);
    setTimeout(()=>window.KiroMogPreviewReturned(msg.requestId,'opened'),0);
   }}};
  });
  const url=origin+':'+server.address().port+'/scroll.html';
  await page.goto(url);
  await page.locator('.home-feed').waitFor();
  await page.evaluate(()=>window.KiroEnableNativeMogPreview(true,1));
  assert.equal(await page.evaluate(()=>window.qaCalls.some(x=>x[0]==='mog-publication-source')),false);
  const dialog=page.locator('#game-dialog');
  const cover=page.getByRole('button',{name:'Play Creator Launch QA',exact:true});
  await cover.click();
  await dialog.getByRole('heading',{name:'How to play',exact:true}).waitFor();
  assert.equal(await dialog.getByRole('button',{name:'Getting ready…',exact:true}).isDisabled(),true);
  await page.waitForFunction(()=>typeof window.releaseSource==='function');
  assert.equal(await page.evaluate(()=>window.qaDispatch.length),0);
  await page.evaluate(()=>{window.holdSource=false;window.releaseSource();});
  await dialog.getByRole('button',{name:'Start',exact:true}).click();
  await page.waitForFunction(()=>window.qaDispatch.length===1);
  await page.evaluate(()=>window.KiroMogPreviewReturned(window.qaDispatch.at(-1).requestId,'closed'));
  await dialog.waitFor({state:'hidden'});
  assert.equal(await cover.evaluate(el=>document.activeElement===el),true);
  await cover.click();
  await dialog.getByRole('button',{name:'Start',exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>[
   window.qaCalls.filter(x=>x[0]==='mog-publication-source').length,
   window.qaCalls.filter(x=>x[0]==='catalog-detail').length
  ]),[1,2]);
  await dialog.getByRole('button',{name:'Close game',exact:true}).click();
  await page.evaluate(()=>{window.failCatalogue=true});
  await cover.click();
  await dialog.getByRole('button',{name:'Retry game',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.qaDispatch.length),1);
  await page.evaluate(()=>{window.failCatalogue=false});
  await dialog.getByRole('button',{name:'Retry game',exact:true}).click();
  await dialog.getByRole('button',{name:'Start',exact:true}).waitFor();
  await dialog.getByRole('button',{name:'Close game',exact:true}).click();
  await page.goto(url+'?entry=share#play=qa-creator-game');
  await dialog.getByRole('heading',{name:'How to play',exact:true}).waitFor();
  await page.waitForFunction(()=>typeof window.releaseSource==='function');
  await page.evaluate(()=>window.releaseSource());
  await dialog.getByRole('button',{name:'Start',exact:true}).waitFor();
  await dialog.getByRole('button',{name:'Close game',exact:true}).click();
  await page.locator('.home-feed').waitFor();
  await page.goto(url+'?warmup=1');
  await page.locator('.home-feed').waitFor();
  await page.evaluate(()=>window.KiroEnableNativeMogPreview(true,1));
  await page.waitForFunction(()=>typeof window.releaseSource==='function');
  assert.equal(await page.evaluate(()=>window.qaDispatch.length),0);
  await cover.click();
  await dialog.getByRole('heading',{name:'How to play',exact:true}).waitFor();
  await page.evaluate(()=>window.releaseSource());
  await dialog.getByRole('button',{name:'Start',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.qaCalls.filter(x=>x[0]==='mog-publication-source').length),1);
  assert.equal(await page.evaluate(()=>window.qaDispatch.length),0);
  assert.deepEqual(errors,[]);
  console.log('PASS: creator download during instructions, launch only on Start, repeat source cache, fresh publication validation, withdrawn-title block, retry, focus return, and shared-link fallback');
 }finally{await browser.close();server.close();}
})().catch(e=>{server.close();console.error(e);process.exitCode=1;});

