'use strict';
// Deployment-shaped player check: serves the fingerprinted public tree that
// Vercel publishes (version-shell output), not the source asset folders.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const repo = path.join(__dirname, '..');
const root = path.resolve(process.env.KIRO_DEPLOYED_ROOT || path.join(repo, 'Backend', 'public'));

if (!process.env.KIRO_DEPLOYED_ROOT) {
  execFileSync('bash', [path.join(repo, 'Backend', 'prepare-web.sh')], {
    cwd: repo,
    env: { ...process.env, KIRO_EMULATOR: '1' },
    stdio: 'ignore'
  });
}

require('../Games/assets/catalog-v2.js');
const shellHtml = fs.readFileSync(path.join(root,'scroll.html'),'utf8');
const fontHref = shellHtml.match(/href="(shell\/[a-f0-9]{24}\/ui\/InterVariable\.woff2)"/)?.[1];
assert.ok(fontHref,'Inter must be fingerprinted');
const fontPath = path.join(root,fontHref);
assert.equal(fs.readFileSync(fontPath).subarray(0,4).toString(),'wOF2','Versioned Inter must be an actual WOFF2 font');
const games = globalThis.ARC_GAMES_V2.map(game => ({
  ...game,
  source: 'builtin',
  runtimeEntry: 'bundled-v2:' + game.id,
  ownerUid: 'official',
  creatorUsername: 'kiro',
  publishedAt: 1,
  playCount: 0,
  activeVersionId: '1'
}));
const community = {
  id:'community-check', title:'Community Check', description:'Isolated game fixture', genre:'Puzzle',
  categoryId:'puzzle', ownerUid:'creator', creatorUsername:'fixture', source:'creator', activeVersionId:'1', runtimeEntry:'isolated-mog:'+'a'.repeat(64)
};
const catalog = [...games, community];
const isolatedSource = '<!doctype html><button id="counter">0</button><script>counter.onclick=()=>counter.textContent=1</script>';
const profile = { name: 'Deployed Pilot', username: 'deployed_pilot', coins: 0 };

const types = { '.txt': 'text/plain; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webp': 'image/webp', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const name = url.pathname === '/' ? 'scroll.html' : decodeURIComponent(url.pathname.slice(1));
  const file = path.resolve(root, name);
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(file).pipe(res);
});

const mockAuth = `
export const cloudAuth = {
  ready: async () => (${JSON.stringify({ uid: 'pilot', name: 'Deployed Pilot', email: 'pilot@example.test', verified: true, totp: true })}),
  open: async () => (${JSON.stringify({ uid: 'pilot', name: 'Deployed Pilot', verified: true })}),
  close: async () => {}, cancelReads: () => {}, reset: async () => {},
  resolveTotp: async () => (${JSON.stringify({ uid: 'pilot', verified: true })}),
  beginTotp: async () => ({}), finishTotp: async () => ({}), cancelTotp: async () => {},
  checkVerification: async () => ({ verified: true }), resendVerification: async () => ({}),
  api: async (apiPath,body) => {
    if (apiPath==='catalog-detail'&&window.holdCatalogueForTest) await new Promise(resolve=>{window.releaseCatalogueForTest=resolve;});
    if (apiPath==='verified-game-status'&&window.holdRewardStatusForTest){
      await new Promise(resolve=>{window.releaseRewardStatusForTest=resolve;});
      return {games:[{gameId:'chess',builtin:true,verifierId:'chess-solo-v1'}]};
    }
    const fixtures = {
      'session-bootstrap': { uid: 'pilot', complete: true, profile: ${JSON.stringify(profile)}, catalog: { games: ${JSON.stringify(catalog)}, nextCursor: null } },
      'home-data': { uid: 'pilot', profile: ${JSON.stringify(profile)}, saved: { items: ${JSON.stringify(games.map(game=>game.id))}, nextCursor: null }, published: [], creator: null },
      'catalog-page': { games: ${JSON.stringify(catalog)}, nextCursor: null },
      'catalog-detail': { game: ${JSON.stringify(catalog)}.find(game=>game.id===body?.gameId) },
      'mog-publication-source': { sourceHtml: ${JSON.stringify(isolatedSource)} },
      'catalog-by-ids': { games: [] },
      'my-games': { games: [] },
      'wallet-summary': { coins: 0 },
      'call-current': { enabled: false, call: null },
      'call-history': { calls: [] },
      'dm-inbox': { items: [], nextCursor: null }
    };
    if (!(apiPath in fixtures)) throw new Error('Unhandled fixture: ' + apiPath);
    return fixtures[apiPath];
  }
};`;

const state = page => page.evaluate(() => window.PreviewGameSDK.loadState()?.state);
const button = (board, name) => board.getByRole('button', { name, exact: true });
const tap = async (board, ...names) => {
  for (const name of names) await button(board, name).tap();
};
const matchRules = require('../Games/assets/engines/match-three/rules.js');
const waterRules = require('../Games/assets/engines/water-sort/rules.js');
const tileRules = require('../Games/assets/engines/2048/rules.js');
const diff = (before, after) => after.filter((value, i) => value !== before[i]).length;

// Setup, real input and expected change are specified per title. Every row also
// checks shell lock, pause/resume, Back, detached controls and stale writes.
const scenarios = {
  sudoku: {
    input: async (board, before) => {
      const index = before.values.indexOf(0);
      await board.locator('[data-index="' + index + '"]').tap();
      await board.locator('[data-number="' + before.puzzle.solution[index] + '"]').tap();
      return index;
    },
    expect: (next, before, i) => next.values[i] === before.puzzle.solution[i] && diff(before.values, next.values) === 1
  },
  'tic-tac-toe': {
    setup: board => tap(board, '2 Players'),
    input: board => tap(board, 'Square 1'),
    expect: next => Boolean(next.board[0]) && next.board.filter(Boolean).length === 1,
    finish: board => tap(board, 'Square 4', 'Square 2', 'Square 5', 'Square 3')
  },
  chess: {
    setup: board => tap(board, '2 Players'),
    input: async board => {
      await board.getByRole('button', { name: /^e2, white / }).tap();
      await tap(board, 'e4, empty');
    },
    expect: next => next.history.length === 1 && next.lastMove.from !== next.lastMove.to
  },
  'hidden-objects': {
    input: async (board, before, page) => {
      const target = await page.evaluate(seed => {
        const zones = [[110, 300], [300, 260], [520, 350], [180, 520], [420, 560], [560, 640], [250, 690], [470, 740], [80, 640], [350, 410], [600, 440], [150, 760]];
        const rng = window.KiroShared.rng(seed);
        const [x,y] = window.KiroShared.shuffle(zones, rng)[0];
        return [(x + rng() * 34 - 17) / 640, (y + rng() * 30 - 15) / 800];
      }, before.seed);
      const canvas = board.locator('canvas');
      await canvas.scrollIntoViewIfNeeded();
      const box = await canvas.boundingBox();
      await page.touchscreen.tap(box.x + box.width * target[0], box.y + box.height * target[1]);
    },
    expect: (next, before) => next.found.length === 1 && next.wrong === before.wrong
  },
  'multiplication-master': {
    input: (board, before) => tap(board, 'Answer ' + before.current.answer),
    expect: (next, before) => next.correct === before.correct + 1 && next.score > before.score
  },
  'tower-stack': {
    input: board => tap(board, 'Drop block'),
    expect: (next, before) => next.blocks.length === before.blocks.length + 1 && next.score > before.score
  },
  '2048': {
    input: async (board, before, page) => {
      const direction = ['left', 'up', 'right', 'down'].find(dir => tileRules.move(before.board, dir, () => 0).moved);
      await page.keyboard.press('Arrow' + direction[0].toUpperCase() + direction.slice(1));
      return direction;
    },
    expect: (next, before, dir) => next.score === before.score + tileRules.move(before.board, dir, () => 0).score &&
      [2,4].includes(next.board.reduce((a,b)=>a+b) - before.board.reduce((a,b)=>a+b)) && diff(before.board, next.board) > 0
  },
  'block-puzzle': {
    input: async board => {
      await board.locator('[data-tray="0"]').tap();
      await board.locator('[data-index="0"]').tap();
    },
    expect: (next, before) => next.board.some(Boolean) && next.score > before.score
  },
  'water-sort': {
    input: async (board, before) => {
      const move = waterRules.legalMoves(before.tubes, 4)[0];
      for (const i of move) await board.getByRole('button', { name: new RegExp('^Tube ' + (i+1) + ',') }).tap();
      return move;
    },
    expect: (next, before, move) => next.moves === before.moves + 1 &&
      JSON.stringify(next.tubes) === JSON.stringify(waterRules.pour(before.tubes, move[0], move[1], 4).tubes)
  },
  'word-connect': {
    input: board => tap(board, 'Letter O', 'Letter N', 'Letter E', 'Submit'),
    expect: next => next.found.includes('one')
  },
  'match-three': {
    input: async (board, before) => {
      const pairs = before.board.flatMap((_, i) => [i % 8 < 7 && [i,i+1], i < 56 && [i,i+8]]).filter(Boolean);
      const pair = pairs.find(([a,b]) => matchRules.matches(matchRules.swap(before.board,a,b).board).size > 0);
      for (const i of pair) await board.locator('[data-index="' + i + '"]').tap();
    },
    expect: (next, before) => next.score > before.score && next.moves === before.moves - 1
  },
  snake: {
    input: async (board, before, page) => {
      await page.keyboard.press('ArrowUp');
      await page.waitForTimeout(250);
    },
    expect: (next, before) => next.direction.y === -1 && next.snake[0].y < before.snake[0].y
  },
  'bubble-shooter': {
    input: async board => {
      await board.locator('canvas').tap();
      await board.getByText('Ceiling in 7 shots').waitFor();
    },
    expect: (next, before) => next.shots === before.shots + 1
  },
  'connect-four': {
    setup: board => tap(board, '2 Players'),
    input: board => button(board, 'Drop in column 1').first().tap(),
    expect: next => Boolean(next.board[35]) && next.board.filter(Boolean).length === 1
  },
  'color-flow': {
    input: async (board, before) => {
      const path = before.puzzle.solution[0];
      for (const i of path) await tap(board, 'Cell ' + (i + 1));
      return path;
    },
    expect: (next, before, path) => [path.join(','), path.slice().reverse().join(',')].includes(next.paths[0].join(','))
  }
};

async function run() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const viewport = (() => {
      const m = /^(\d{3,4})x(\d{3,4})$/.exec(process.env.KIRO_GAME_VIEWPORT || '');
      return m ? {width:Number(m[1]),height:Number(m[2])} : {width:390,height:844};
    })();
    const page = await browser.newPage({ viewport, isMobile: true, hasTouch: true });
    page.setDefaultTimeout(3500);
    const errors = [], requests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => requests.push(new URL(request.url()).pathname));
    await page.route('**/scroll-firebase.js', route => route.fulfill({ contentType: 'application/javascript', body: mockAuth }));
    await page.addInitScript(() => {
      // Speculative loads are covered in shared-game-launch-browser. The
      // injected first-load failure below must be scoped to an explicit Play.
      Object.defineProperty(navigator,'connection',{value:{saveData:true},configurable:true});
      localStorage.setItem('kiro:debug:player', '1');
      window.diagnosticPackets = [];
      window.previewPackets = [];
      window.gameHost = { postMessage(raw) {
        const message = JSON.parse(raw);
        if (message.type === 'player:diagnostic') window.diagnosticPackets.push(message.line);
        if (message.type === 'mog:preview') window.previewPackets.push(message);
      }};
    });

    await page.goto(origin + '/scroll.html');
    await page.getByRole('heading', { name: 'Play something' }).waitFor();
    await page.getByRole('button',{name:'@kiro',exact:true}).first().waitFor();
    assert.equal(await page.getByRole('button',{name:'@kiro',exact:true}).count(),15);
    assert.equal(await page.getByRole('button',{name:'@fixture',exact:true}).count(),1);
    const prefix = await page.locator('meta[name="kiro-static"]').getAttribute('content');
    assert.match(prefix, /^shell\/[a-f0-9]{24}\/$/);
    const build = await page.request.get(origin + '/kiro-build.json');
    assert.equal(build.status(),200);
    assert.deepEqual(await build.json(), {commit:process.env.VERCEL_GIT_COMMIT_SHA||null,shell:prefix});
    await page.route('**/console/console.js', route => route.abort(), { times: 1 });
    await page.evaluate(()=>{window.holdCatalogueForTest=true;});
    await page.getByRole('button', { name: /^Play / }).first().tap();
    const player = page.locator('#game-dialog');
    await page.waitForFunction(()=>typeof window.releaseCatalogueForTest==='function');
    assert.equal(await player.getAttribute('data-phase'),'loading');
    await player.getByRole('heading',{name:'How to play',exact:true}).waitFor({timeout:1000});
    await player.getByText('Getting the game ready…',{exact:true}).waitFor();
    assert.ok(requests.some(path=>path.endsWith('/console/console.js')),'game assets should start while the catalogue is waiting');
    assert.equal(await player.getByRole('button',{name:'Start',exact:true}).count(),0,'legacy Start leaked during catalogue check');
    assert.equal(await player.locator('#game-mode').isVisible(),false);
    assert.equal(await player.locator('#game-social-menu').isVisible(),false);
    assert.equal(await player.getByRole('button',{name:'Close game',exact:true}).isVisible(),true);
    await page.evaluate(()=>{window.holdCatalogueForTest=false;window.releaseCatalogueForTest();});
    await tap(player, 'Retry game');
    await player.getByText('Unverified preview results · no online coins').waitFor();
    const layout = await player.evaluate(node => ({
      viewport: innerHeight,
      player: node.clientHeight,
      board: node.querySelector('#stage').clientHeight,
      tag: node.tagName
    }));
    assert.ok(layout.player >= layout.viewport - 2 && layout.board > 200, JSON.stringify(layout));
    assert.equal(layout.tag, 'SECTION');
    await tap(player, 'Close game');
    await page.locator('#tabs').getByRole('button', { name: 'Game Scroll' }).tap();

    assert.deepEqual(Object.keys(scenarios).sort(), games.map(game => game.id).sort());
    const failure = [], preReloadLines = [];
    for (const {id} of games) {
      if (process.env.KIRO_GAME && id !== process.env.KIRO_GAME) continue;
      const row = scenarios[id];
      const progress = { launches: 'UNVERIFIED', input: 'UNVERIFIED', state: 'UNVERIFIED', cleanup: 'UNVERIFIED' };
      try {
        const trigger = page.locator('.reel[data-game="' + id + '"]').getByRole('button', { name: 'Play game' });
        await trigger.scrollIntoViewIfNeeded();
        await trigger.tap();
        const board = player.locator('.kc-stage');
        await player.locator('.kiro-game-entry .kc-primary').tap();
        const pause = player.getByRole('button', { name: 'Pause', exact: true });
        await pause.waitFor();
        await pause.tap();
        assert.equal(await page.locator('#shell').evaluate(node => node.inert), true);
        assert.equal(await player.getAttribute('data-player-version'),'1');
        assert.ok(requests.includes('/' + prefix + 'engines/' + id + '/engine.js'), 'engine requested outside build fingerprint');
        const before = await state(page);
        assert.ok(before, 'engine did not serialize');
        const frame=await player.evaluate(node=>{
          const box=e=>e.getBoundingClientRect();
          const stage=node.querySelector('.kc-stage'),controls=node.querySelector('.kc-controls');
          return {
            viewport:[innerWidth,innerHeight],
            horizontalOverflow:Math.max(0,node.scrollWidth-node.clientWidth,stage.scrollWidth-stage.clientWidth),
            stageHeight:Math.round(box(stage).height),stageWidth:Math.round(box(stage).width),
            stageColor:getComputedStyle(stage).backgroundColor,controlsBottom:Math.round(box(controls).bottom),
            minControlHeight:Math.min(...[...controls.querySelectorAll('button')].map(box).filter(b=>b.height>0).map(b=>Math.round(b.height)))
          };
        });
        assert.equal(frame.stageColor,'rgb(0, 0, 0)', 'shared player chrome must stay black');
        assert.equal(frame.stageWidth,frame.viewport[0],'gameplay stage must reach both screen edges');
        assert.ok(frame.horizontalOverflow<=2, 'game overflows sideways: '+JSON.stringify(frame));
        assert.ok(frame.stageHeight>=100 && frame.controlsBottom<=frame.viewport[1]+2, 'game controls clipped: '+JSON.stringify(frame));
        assert.ok(frame.minControlHeight>=44, 'game controls below touch target: '+JSON.stringify(frame));
        if (process.env.KIRO_GAME_SURFACE_CHECK === '1' && ['chess','hidden-objects','2048','word-connect'].includes(id)) {
          // Wait for the real stage size, not just the background dimensions.
          await board.evaluate(stage=>new Promise(resolve=>{
            if(stage.style.getPropertyValue('--kiro-stage-px'))return resolve();
            const observer=new ResizeObserver(()=>{observer.disconnect();requestAnimationFrame(resolve);});
            observer.observe(stage);
          }));
          const measured=await board.evaluate((stage,id)=>{
            const sel={chess:'.ch-board','hidden-objects':'.ho-viewport','2048':'.tf-board','word-connect':'.wc-wheel'}[id];
            const rect=e=>{const b=e.getBoundingClientRect();return [b.x,b.y,b.width,b.height].map(Math.round)};
            const field=stage.querySelector(sel),root=field.closest(".ch,.ho,.tf,.wc");
            return {stage:rect(stage),surface:rect(root),field:rect(field),canvas:field.querySelector('canvas')?rect(field.querySelector('canvas')):null,
              verticalOverflow:stage.scrollHeight-stage.clientHeight,artwork:getComputedStyle(root).backgroundImage!=='none'};
          },id);
          assert.equal(measured.artwork,true,'game background must actually be painted');
          assert.equal(measured.surface[2], measured.stage[2], 'artwork must fill safe stage width');
          assert.ok(measured.surface[3]>=measured.stage[3]-1, 'artwork leaves bottom black band');
          const [, , w,h]=measured.field;
          const ratio=id==='hidden-objects' ? .8 : 1;
          assert.ok(Math.abs(w/h-ratio)<.015, 'playfield distorted: '+JSON.stringify(measured));
          if(frame.viewport[1]>frame.viewport[0]&&measured.stage[3]>=measured.stage[2]+140){
            if(id==='chess'||id==='2048')assert.ok(w>=measured.stage[2]-.025*measured.stage[2],'board is narrow despite room: '+JSON.stringify(measured));
            else assert.ok(w>=measured.stage[2]*.82,'playfield is too small for the available screen: '+JSON.stringify(measured));
          }
          if(id==='hidden-objects'&&frame.viewport[0]>frame.viewport[1]){
            assert.ok(measured.verticalOverflow<=8, 'short landscape clipped the Hidden Objects scene');
          }
          console.log('SURFACE '+id+' '+JSON.stringify(measured));
        }
        if(process.env.KIRO_MEASURED_GAME_FIT==='1'){
        const fit=await board.evaluate((node,id)=>{
          const spec={sudoku:['.sd','.sd-grid','.sd-actions'], 'tic-tac-toe':['.ttt','.ttt-board','.ttt-modes'],
            'multiplication-master':['.mm','.mm-prompt','.mm-options'],'tower-stack':['.ts','.ts-wrap','.ts-controls'],
            'block-puzzle':['.bp','.bp-board','.bp-tray'],'water-sort':['.ws','.ws-tubes','.ws-options'],
            'match-three':['.mt','.mt-board','.mt-head'], snake:['.sn','.sn-wrap','.sn-pad'],
            'bubble-shooter':['.bs','.bs-wrap','.bs-actions'],'connect-four':['.cf','.cf-board','.cf-ctrls'],
            'color-flow':['.clf','.clf-board','.clf-tools']}[id];
          if(!spec)return null;
          const rect=e=>{const r=e?.getBoundingClientRect();return r&&[r.x,r.y,r.width,r.height].map(Math.round)};
          const [root,board,ctrl]=spec.map(x=>node.querySelector(x));
          return {stage:rect(node),surface:rect(root),board:rect(board),ctrl:rect(ctrl),overflow:node.scrollHeight-node.clientHeight,
            tall:node.hasAttribute('data-kiro-tall')};
        },id);
        if(fit){
          assert.equal(fit.surface[2],fit.stage[2],'game art does not use the safe stage width');
          assert.ok(fit.surface[3]>=fit.stage[3]-1,'unpainted stage strip: '+JSON.stringify(fit));
          assert.ok(fit.board[2]>100&&fit.board[3]>55,'untappable playfield: '+JSON.stringify(fit));
          if(fit.stage[2]===411){
            assert.equal(fit.tall,true,'Samsung-shaped stage must stack by measured fit');
            if(fit.ctrl)assert.ok(fit.ctrl[1]+fit.ctrl[3]<=fit.stage[1]+fit.stage[3]+2, 'controls clipped at 411 wide: '+JSON.stringify(fit));
          }
          console.log('FIT',id,JSON.stringify(fit));
        }
        }
        progress.launches = 'PASS';
        await tap(player, 'Resume');
        await row.setup?.(board);
        const details = await row.input(board, before, page);
        progress.input = 'PASS';
        await pause.tap();
        const after = await state(page);
        assert.ok(row.expect(after, before, details), 'unexpected state after input');
        progress.state = 'PASS';
        if(process.env.KIRO_COVER_CAPTURE_DIR){
          const folder=path.resolve(process.env.KIRO_COVER_CAPTURE_DIR);
          fs.mkdirSync(folder,{recursive:true});
          await board.screenshot({path:path.join(folder,id+'.png'),animations:'disabled'});
        }
        if (id === 'water-sort') {
          // Persist an in-progress level, fully reload the WebView's page,
          // and continue it. Reopening without pressing Continue is not proof.
          await page.evaluate(() => window.KiroBack());
          await player.waitFor({ state: 'hidden' });
          preReloadLines.push(...await page.evaluate(() => window.diagnosticPackets));
          await page.reload();
          await page.waitForFunction(() => document.querySelector('#shell')?.hidden === false);
          await tap(page.locator('#tabs'), 'Game Scroll');
          await trigger.scrollIntoViewIfNeeded();
          await trigger.tap();
          await tap(player.locator('.kiro-game-entry'), 'Start');
          await pause.waitFor();
          await pause.tap();
          const resumed = await state(page);
          assert.equal(resumed.level, after.level, 'wrong saved level');
          assert.equal(resumed.moves, after.moves, 'lost saved move count');
          assert.deepEqual(resumed.tubes, after.tubes, 'lost saved board');
          console.log('BROWSER Water Sort level, move and board survive a page reload');
        }
        await tap(player, 'Resume');
        if (id === 'color-flow' && process.env.KIRO_COLOR_FLOW_FULL === '1') {
          const {replayColorFlow} = require('../Backend/functions/verified-color-flow.cjs');
          const rules = require('../Games/assets/engines/color-flow/rules.js');
          const trace = before.puzzle.solution.flatMap(path =>
            path.map((cell, index) => [index ? 'extend' : 'start', cell]));
          // The generic scenario already tapped the first route. Complete the
          // remaining canonical routes with real touches, not injected state.
          for (const path of before.puzzle.solution.slice(1)) {
            for (const cell of path) await tap(board, 'Cell ' + (cell + 1));
          }
          await player.getByText('Level complete', {exact:true}).waitFor();
          const complete = await state(page);
          const difficulty = {6:'easy', 7:'medium', 8:'hard'}[before.puzzle.size];
          const verified = replayColorFlow(rules, {level:before.level, difficulty, seed:before.seed}, trace);
          assert.equal(complete.moves, verified.moves);
          assert.equal(complete.hints, verified.hints);
          assert.equal(complete.done, true);
          const shown = await player.locator('.kc-result-stats b').first().textContent();
          assert.equal(Number(shown.replace(/[^0-9]/g,'')), verified.points);
          console.log('BROWSER Color Flow terminal touchscreen proof matches server:',verified);
        }
        if (row.finish) {
          await row.finish(board);
          await player.getByText('Level complete', {exact:true}).waitFor();
        }
        await tap(player.locator('.kc-controls'), 'Restart');
        await page.waitForFunction(()=>document.querySelector('.kc-controls .kc-btn:nth-child(2)')?.disabled===false);
        await page.evaluate(() => window.KiroBack());
        await player.waitFor({ state: 'hidden' });
        assert.equal(await page.locator('#stage').locator(':scope > *').count(), 0);
        assert.equal(await page.locator('#shell').evaluate(node => node.inert), false);
        const closed = await state(page);
        await page.waitForTimeout(250);
        assert.deepEqual(await state(page), closed, 'detached engine wrote progress');
        await trigger.tap();
        await player.locator('.kiro-game-entry').getByRole('button', {name:'Start',exact:true}).waitFor();
        await tap(player, 'Close game');
        progress.cleanup = 'PASS';
      } catch (error) {
        failure.push(id + ': ' + error.message.split('\n').slice(0, 4).join(' '));
        if (await player.isVisible()) await tap(player, 'Close game');
      }
      console.log('BROWSER (not WebView) ' + id + ' ' + JSON.stringify(progress));
    }
    const lines = [...preReloadLines, ...await page.evaluate(() => window.diagnosticPackets)];
    if (!process.env.KIRO_GAME) {
      await tap(page.locator('#tabs'), 'Discover');
      await tap(page.locator('#screen'), 'Saved games');
      await page.getByRole('heading', {name:'Saved games'}).waitFor();
      for (const {title} of games) {
        await tap(page.locator('.kiro-saved-row').filter({has:button(page,title)}), title);
        await player.locator('.kiro-game-entry').waitFor();
        assert.equal(await player.locator('#playing').textContent(),title);
        await tap(player, 'Close game');
      }
      await page.evaluate(()=>window.KiroBack());
      await tap(page.locator('#tabs'), 'Discover');
      for (const {title} of games) {
        await tap(page.locator('.kiro-discover-results'), title);
        await player.locator('.kiro-game-entry').waitFor();
        assert.equal(await player.locator('#playing').textContent(),title);
        await tap(player, 'Close game');
      }
      for (const {id,title} of games) {
        await page.goto(origin + '/scroll.html?case=' + id + '#play=' + id);
        await player.locator('.kiro-game-entry').waitFor();
        assert.equal(await player.locator('#playing').textContent(),title);
        await tap(player, 'Close game');
      }
      console.log('BROWSER (not WebView) 15/15 opened from Discover, Saved games and shared links.');
      await tap(page.locator('#screen'), 'Play '+community.title);
      await tap(player,'Start');
      await player.getByText('Open this game in the Kiro Android app.').waitFor();
      assert.equal(await page.evaluate(()=>window.previewPackets.length),0);
      await tap(player, 'Close game');
      await page.evaluate(()=>window.KiroEnableNativeMogPreview(true,1));
      await tap(page.locator('#screen'), 'Play '+community.title);
      await player.getByRole('button',{name:'Start',exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>window.previewPackets.length),0,'untrusted game dispatched before Start');
      assert.equal(await player.locator('.kiro-game-entry-art').isVisible(),true);
      await tap(player,'Start');
      await page.waitForFunction(()=>window.previewPackets.length===1);
      assert.equal(await player.getAttribute('data-runtime'),'isolated');
      assert.equal(await player.getAttribute('data-capabilities'),'close restart');
      assert.equal(await player.locator('iframe').count(),0);
      const request = await page.evaluate(()=>window.previewPackets[0]);
      assert.equal(request.playerVersion,1);
      assert.equal(request.title,community.title);
      assert.equal(request.html,isolatedSource);
      await page.evaluate(id=>window.KiroMogPreviewReturned(id+1,'closed'),request.requestId);
      assert.equal(await player.isVisible(),true);
      await page.evaluate(id=>window.KiroMogPreviewReturned(id,'failed'),request.requestId);
      await tap(player,'Retry game');
      await player.getByRole('heading',{name:'How to play',exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>window.previewPackets.length),1,'retry must not run creator code before Start');
      await tap(player,'Start');
      await page.waitForFunction(()=>window.previewPackets.length===2);
      await page.evaluate(()=>{
        const id=window.previewPackets[1].requestId;
        window.KiroMogPreviewReturned(id,'opened');
        window.KiroMogPreviewReturned(id,'closed');
      });
      await player.waitFor({state:'hidden'});
      assert.equal(await page.locator('#shell').evaluate(node=>node.inert),false);
      console.log('BROWSER (not WebView), mock native bridge: community Play to Start, isolated open, retry, and return.');
      for(const [title,id] of [['Dino Run: Neon District','dino-run'],['Snakes & Ladders: Canopy Climb','snakes-ladders']]){
        await tap(page.locator('#tabs'),'Game Scroll');
        await tap(page,'Create game');
        await page.getByRole('button',{name:/^Kiro game starters/}).tap();
        await page.getByRole('button',{name:new RegExp(title)}).tap();
        await player.getByRole('heading',{name:'How to play',exact:true}).waitFor();
        const n=await page.evaluate(()=>window.previewPackets.length);
        await tap(player,'Start');
        await page.waitForFunction(count=>window.previewPackets.length===count+1,n);
        const packet=await page.evaluate(()=>window.previewPackets.at(-1));
        assert.equal(packet.title,title);
        const asset=fs.readFileSync(path.join(root,prefix,'templates',id+'.html'),'utf8');
        assert.equal(fs.readFileSync(path.join(root,prefix,'templates',id+'.source.txt'),'utf8'),asset,'source transport must preserve approved bytes');
        assert.ok(requests.includes('/'+prefix+'templates/'+id+'.source.txt'),'native play must load the inert source, not CDN HTML');
        assert.match(packet.html,new RegExp('data-kiro-starter-visual="'+(id==='dino-run'?'dino':'canopy')+'"'));
        const scripts=html=>[...html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/gi)].map(x=>x[0]);
        assert.ok(scripts(asset).length>0,'reviewed original needs its game script');
        assert.deepEqual(scripts(packet.html),scripts(asset),'visual layer must not change native game logic');
        await page.evaluate(id=>{
          window.KiroMogPreviewReturned(id,'opened');
          window.KiroMogPreviewReturned(id,'closed');
        },packet.requestId);
        await player.waitFor({state:'hidden'});
      }
      console.log('BROWSER: both starter titles open the shared instructions and pass their reviewed local HTML into the isolated host.');
      await page.evaluate(()=>{window.holdRewardStatusForTest=true;});
      const chess=page.locator('.reel[data-game="chess"]');
      await chess.getByRole('button',{name:'Play game',exact:true}).tap();
      await page.waitForFunction(()=>typeof window.releaseRewardStatusForTest==='function');
      await player.getByRole('button',{name:'Start',exact:true}).waitFor();
      assert.equal(await player.getByRole('button',{name:'Start verified round',exact:true}).count(),0);
      await tap(player,'Start');
      await player.locator('.kc[data-play-state=playing] .ch-board').waitFor();
      await page.evaluate(()=>{window.holdRewardStatusForTest=false;window.releaseRewardStatusForTest();});
      assert.equal(await player.getByRole('button',{name:'Start verified round',exact:true}).count(),0);
      await tap(player,'Close game');
      console.log('BROWSER: Chess reaches a playable board while reward availability is delayed.');


    }
    assert.ok(requests.includes('/' + prefix + 'console/console.js'));
    assert.ok(lines.some(line => /first-frame ok/.test(line)), 'first-frame diagnostic missing');
    assert.ok(lines.some(line => /game-assets failed/.test(line)), 'resource failure diagnostic missing');
    assert.ok(lines.every(line => /^[a-z0-9-]+ [a-z-]+ (ok|failed) \d+ms \d+x\d+ \d+x\d+ [A-Za-z]+(?: Phase failed)?$/.test(line)));
    assert.deepEqual(errors, []);
    assert.deepEqual(failure, []);
  } finally {
    await browser?.close();
    server.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
