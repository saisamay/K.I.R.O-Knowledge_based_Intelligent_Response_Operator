'use strict';
const assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {standaloneHtml}=require('../AI-Game-Builder/assets/runner-source.js');

(async()=>{
 const html=await standaloneHtml({theme:'neon'});
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:3,isMobile:true,hasTouch:true});
  await page.clock.install();
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,iframe{margin:0;border:0;width:100%;height:100%}iframe{display:block}</style><iframe sandbox="allow-scripts"></iframe>');
  await page.locator('iframe').evaluate((iframe,value)=>{iframe.srcdoc=value},html);
  const frame=page.frameLocator('iframe'), start=frame.getByRole('button',{name:'Start',exact:true});
  await start.waitFor();
  const metrics=()=>frame.locator('main').evaluate(main=>{
   const rect=n=>n.getBoundingClientRect(),stage=main.querySelector('.stage'),canvas=stage.querySelector('canvas'),controls=main.querySelector('.controls');
   return {vw:innerWidth,vh:innerHeight,docW:document.documentElement.scrollWidth,docH:document.documentElement.scrollHeight,
    shellH:rect(main).height,stageH:rect(stage).height,stageW:rect(stage).width,stageRight:rect(stage).right,stageBottom:rect(stage).bottom,
    controlsTop:rect(controls).top,controlsLeft:rect(controls).left,controlsBottom:rect(controls).bottom,
    minButton:Math.min(...[...controls.querySelectorAll('button')].map(b=>rect(b).height)),
    canvasW:rect(canvas).width,canvasH:rect(canvas).height,dprBacking:canvas.width/rect(canvas).width,origin:self.origin};
  });
  for (const [width,height] of [[320,500],[360,640],[390,844],[412,915],[768,1024],[844,390]]){
   await page.setViewportSize({width,height});
   await page.clock.runFor(120);
   const m=await metrics();
   assert.deepEqual([m.vw,m.vh],[width,height]);
   assert.equal(m.origin,'null');
   assert.ok(m.docW<=m.vw&&m.docH<=m.vh,JSON.stringify(m));
   assert.equal(m.vh,m.shellH);
   assert.ok(m.stageH>=m.vh*.68&&m.stageW>=m.vw*.77,JSON.stringify(m));
   assert.ok(m.controlsBottom<=m.vh&&m.minButton>=44,JSON.stringify(m));
   assert.ok(m.dprBacking>1.95&&m.dprBacking<2.05,JSON.stringify(m));
   if(width>height)assert.ok(m.controlsLeft>=m.stageRight);
   else assert.ok(m.controlsTop>=m.stageBottom);
  }
  await page.setViewportSize({width:320,height:500});
  await page.clock.runFor(120);
  await start.tap();
  const locatePlayer=()=>frame.locator('canvas').evaluate(canvas=>{
   const ctx=canvas.getContext('2d'),w=canvas.width,h=canvas.height;
   const scale=Math.min(w/600,h/340),left=(600-w/scale)/2,top=(340-h/scale)*.67;
   const x=Math.round((120-left)*scale);
   const data=ctx.getImageData(x,0,1,h).data;
   for(let y=0;y<h;y++){
    if(data[y*4]===157&&data[y*4+1]===252&&data[y*4+2]===255)return Math.round(y/scale+top);
   }
   return null;
  });
  await page.clock.runFor(80);
  const ground=await locatePlayer();
  assert.ok(ground>=244&&ground<=250,ground);
  await frame.locator('canvas').tap();
  await page.clock.runFor(150);
  const jumped=await locatePlayer();
  assert.ok(jumped!==null&&jumped<ground-20,jumped);
  await frame.getByRole('button',{name:'Pause',exact:true}).tap();
  await page.clock.runFor(350);
  const pauseY=await locatePlayer();
  const savedScore=await frame.locator('#score').textContent();
  await page.setViewportSize({width:844,height:390});
  await page.clock.runFor(400);
  assert.ok(Math.abs(await locatePlayer()-pauseY)<=1);
  assert.equal(await frame.locator('#score').textContent(),savedScore);
  await frame.getByRole('button',{name:'Resume',exact:true}).tap();
  await page.clock.runFor(6200);
  assert.match(await frame.locator('#status').textContent(),/Run finished/);
  await frame.getByRole('button',{name:'Restart',exact:true}).tap();
  assert.equal(await frame.locator('#score').textContent(),'0');
  assert.deepEqual(errors,[]);
  console.log('PASS six full-view runner layouts, hash CSP in opaque sandbox, real canvas jump, pause/rotate continuity, failure and restart');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
