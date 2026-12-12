(function(root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./config.js'));
  } else {
    root.KiroRunnerSource = factory(root.RunnerConfig);
  }
})(globalThis, function(configApi) {
  'use strict';

  const palettes = Object.freeze({
    neon:   { title: 'Neon Circuit', sky: '#170c38', horizon: '#482570', hill: '#2d2160', track: '#160f2d', player: '#9dfcff', hazard: '#ff6aab' },
    forest: { title: 'Fern Trail', sky: '#0b2422', horizon: '#3d6b44', hill: '#1c493a', track: '#102c22', player: '#f0ffad', hazard: '#ffb673' },
    sunset: { title: 'Ember Dunes', sky: '#411833', horizon: '#ad4d48', hill: '#663244', track: '#351d35', player: '#ffecbb', hazard: '#fc8a74' },
    ice:    { title: 'Glacier Run', sky: '#13244b', horizon: '#4e7292', hill: '#2c5378', track: '#152b49', player: '#defcff', hazard: '#b8a1ff' }
  });

  // This fixed function is serialized into game.js; it has no closure dependencies,
  // privileged application integration, network I/O, or persistent account state.
  function run(config, theme) {
    const canvas = document.getElementById('track');
    const g = canvas.getContext('2d');
    const score = document.getElementById('score');
    const status = document.getElementById('status');
    const start = document.getElementById('restart');
    const pause = document.getElementById('pause');
    const jump = document.getElementById('jump');
    const bestScore = document.getElementById('best');
    const width = 600, height = 340, floor = 276, x = 112;
    const body = { y: floor - 30, dy: 0, jumps: 0 };
    let stage = 'ready', last = 0, elapsed = 0, nextSpawn = 0, points = 0, stride = 0;
    let hurdles = [], best = 0;
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    let view = {scale: 1, left: 0, top: 0, width, height, dpr: 1}, dirty = true;

    function resizeTrack() {
      const measure = canvas.getBoundingClientRect?.();
      if (!measure?.width || !measure.height) return;
      const dpr = Math.min(2, Math.max(1, globalThis.devicePixelRatio || 1));
      const pixelWidth = Math.max(1, Math.round(measure.width * dpr));
      const pixelHeight = Math.max(1, Math.round(measure.height * dpr));
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      const scale = Math.min(pixelWidth / dpr / width, pixelHeight / dpr / height);
      const logicalWidth = pixelWidth / dpr / scale, logicalHeight = pixelHeight / dpr / scale;
      view = {scale, dpr, width: logicalWidth, height: logicalHeight,
        left: (width - logicalWidth) / 2,
        top: (height - logicalHeight) * .67};
      dirty = true;
    }
    resizeTrack();
    if (typeof ResizeObserver === 'function') new ResizeObserver(resizeTrack).observe(canvas);
    else if (typeof globalThis.addEventListener === 'function') globalThis.addEventListener('resize', resizeTrack);

    function setStage(value, message) {
      stage = value;
      dirty = true;
      status.textContent = message;
      pause.disabled = stage !== 'running' && stage !== 'paused';
      jump.disabled = stage !== 'running';
      pause.textContent = stage === 'paused' ? 'Resume' : 'Pause';
      start.textContent = stage === 'ready' ? 'Start' : 'Restart';
    }
    function restart() {
      Object.assign(body, { y: floor - 30, dy: 0, jumps: 0 });
      elapsed = 0; nextSpawn = .48; points = 0; stride = 0;
      hurdles = []; score.textContent = '0';
      canvas.focus();
      setStage('running', 'Running. Jump over the obstacles.');
    }
    function togglePause() {
      if (stage === 'running') setStage('paused', 'Paused.');
      else if (stage === 'paused') setStage('running', 'Running.');
    }
    function leap() {
      if (stage !== 'running' || body.jumps >= config.jumps) return;
      body.jumps += 1;
      body.dy = -480;
    }
    function step(dt) {
      elapsed += dt;
      if (elapsed >= nextSpawn) {
        const n = hurdles.length + points;
        const h = 24 + (n % 3) * 8;
        hurdles.push({ x: width + 8, y: floor - h, w: 26, h, passed: false });
        nextSpawn += config.spawnMs / 1000;
      }

      body.dy += 1430 * dt;
      body.y += body.dy * dt;
      if (body.y >= floor - 30) {
        body.y = floor - 30; body.dy = 0; body.jumps = 0;
      }
      stride += config.speed * dt;
      for (const h of hurdles) {
        h.x -= config.speed * dt;
        if (h.x + 4 < x + 20 && h.x + h.w - 4 > x + 3 && h.y + 3 < body.y + 27 && h.y + h.h > body.y + 3) {
          setStage('over', 'Run finished. Restart to try again.');
          return;
        }
        if (!h.passed && h.x + h.w < x) {
          h.passed = true;
          points += 1;
          score.textContent = String(points);
          if (points > best) {
            best = points;
            if (bestScore) bestScore.textContent = String(best);
          }
        }
      }
      hurdles = hurdles.filter(h => h.x >= -50);
    }
    function paint() {
      const {scale,dpr,left,top} = view;
      g.setTransform(scale*dpr, 0, 0, scale*dpr, -left*scale*dpr, -top*scale*dpr);
      const gradient = g.createLinearGradient(0, top, 0, floor);
      gradient.addColorStop(0, theme.sky); gradient.addColorStop(1, theme.horizon);
      g.fillStyle = gradient; g.fillRect(left, top, view.width, view.height);
      g.fillStyle = theme.player;
      for (let i = 0; i < 35; i++) {
        const sx = left + view.width * ((i * 823 + 17) % 991) / 991;
        const sy = top + (floor - top) * .7 * ((i * 719 + 71) % 983) / 983;
        g.globalAlpha = i % 4 ? .28 : .56;
        g.fillRect(sx, sy, i % 4 ? 2 : 4, i % 4 ? 2 : 4);
      }
      g.globalAlpha = .34;
      g.beginPath(); g.arc(476, top + (floor - top) * .28, 36, 0, Math.PI * 2); g.fill();
      g.globalAlpha = 1;
      g.fillStyle = theme.hill;
      const slide = reduced ? 0 : Math.floor(stride * .19) % 178;
      for (let i = Math.floor(left / 178) - 1; i < Math.ceil((left + view.width) / 178) + 2; i++) {
        const peak = i * 178 - slide;
        g.beginPath(); g.moveTo(peak - 125, floor); g.lineTo(peak, 112 + (i % 3) * 20);
        g.lineTo(peak + 150, floor); g.closePath(); g.fill();
      }
      g.fillStyle = theme.track; g.fillRect(left, floor, view.width, top + view.height - floor);
      g.globalAlpha = .5; g.fillStyle = theme.player;
      g.fillRect(left, floor, view.width, 2);
      for (let i = Math.floor(left / 65) - 1; i < Math.ceil((left + view.width) / 65) + 1; i++) {
        g.fillRect(i * 65 - (reduced ? 0 : Math.floor(stride) % 65), floor + 23, 32, 2);
      }
      g.globalAlpha = 1;
      // Extra space is scenery, not a changed collision lane or spawn area.
      g.save(); g.beginPath(); g.rect(0, 0, width, height); g.clip();
      g.fillStyle = theme.hazard;
      for (const h of hurdles) {
        g.beginPath(); g.moveTo(h.x, floor); g.lineTo(h.x + 7, h.y);
        g.lineTo(h.x + h.w - 7, h.y); g.lineTo(h.x + h.w, floor); g.closePath(); g.fill();
      }
      g.fillStyle = theme.player; g.fillRect(x, body.y, 25, 30);
      g.fillStyle = theme.track; g.fillRect(x + 15, body.y + 7, 6, 5);
      g.restore();
    }
    function frame(now) {
      const dt = Math.min(.032, (now - (last || now)) / 1000);
      last = now;
      if (stage === 'running') { step(dt); dirty = true; }
      if (dirty) { paint(); dirty = false; }
      requestAnimationFrame(frame);
    }
    start.addEventListener('click', restart);
    pause.addEventListener('click', togglePause);
    jump.addEventListener('click', leap);
    canvas.addEventListener('pointerdown', leap);
    document.addEventListener('keydown', event => {
      if (event.repeat || event.target.tagName === 'BUTTON') return;
      if (event.code === 'Space' || event.code === 'ArrowUp') {
        event.preventDefault(); leap();
      }
      if (event.code === 'KeyP') togglePause();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && stage === 'running') togglePause();
    });
    setStage('ready', 'Press Start to play.');
    requestAnimationFrame(frame);
  }

  function style(theme) {
    return `:root{color-scheme:dark;--sky:${theme.sky};--hill:${theme.hill};--track:${theme.track};--light:${theme.player}}
*{box-sizing:border-box}
html,body{margin:0;background:var(--sky);color:#fff;font-family:system-ui,sans-serif;overflow:hidden}
main{width:100%;height:100vh;height:100dvh;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr) auto;gap:5px;padding:clamp(5px,1.8vw,12px);overflow:hidden;background:linear-gradient(150deg,var(--sky),var(--track))}
header{display:flex;justify-content:space-between;align-items:center;gap:8px;min-width:0}
h1{margin:0;font-size:clamp(17px,5vw,29px);line-height:1.04;letter-spacing:-.04em}
.kicker{margin:0 0 2px;color:var(--light);font-size:9px;font-weight:800;letter-spacing:.15em;text-transform:uppercase}
.hud{display:flex;flex:none;gap:4px;text-align:center;font-variant-numeric:tabular-nums}
.hud div{padding:4px 6px;min-width:37px;border-radius:7px;background:var(--track);border:1px solid var(--hill)}
.hud small{display:block;font-size:8px;text-transform:uppercase;letter-spacing:.1em;color:var(--light)}
.hud output{font-size:15px;font-weight:780}
.stage{position:relative;min-width:0;min-height:0;background:var(--sky);border-radius:12px;overflow:hidden;border:1px solid var(--hill)}
canvas{display:block;width:100%;height:100%;touch-action:manipulation;background:var(--sky)}
#status{position:absolute;inset:auto 5px 5px;margin:0;padding:5px 8px;background:var(--track);border:1px solid var(--hill);border-radius:8px;color:#fff;text-align:center;font-size:clamp(11px,3.2vw,13px);pointer-events:none;overflow-wrap:anywhere}
.controls{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
button{min-width:0;min-height:44px;padding:6px 2px;border-radius:9px;border:1px solid var(--light);background:var(--sky);color:#fff;font:700 14px/1 system-ui,sans-serif;cursor:pointer;touch-action:manipulation}
button:first-child{background:var(--light);color:var(--track)}
button:disabled{opacity:.55;cursor:default}
button:focus-visible,canvas:focus-visible{outline:2px solid #fff;outline-offset:-3px}
@media(orientation:landscape) and (max-height:520px){
 main{grid-template-columns:minmax(0,1fr) clamp(76px,16vw,124px);grid-template-rows:auto minmax(0,1fr)}
 header{grid-column:1/-1}
 .controls{grid-template-columns:minmax(0,1fr);align-content:center}
}
`;
  }

  function page(theme, csp, stylesheet, script) {
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${theme.title}</title>${stylesheet}</head>
<body><main><header><div><p class="kicker">Kiro practice</p><h1>${theme.title}</h1></div>
<div class="hud"><div><small>Score</small><output id="score">0</output></div><div><small>Best</small><output id="best">0</output></div></div></header>
<div class="stage"><canvas id="track" width="600" height="340" tabindex="0" aria-label="Runner track; tap or press Space to jump"></canvas>
<p id="status" role="status">Press Start to play.</p></div>
<div class="controls"><button id="restart">Start</button><button id="jump" disabled>Jump</button><button id="pause" disabled>Pause</button></div>
</main>${script}</body></html>`;
  }

  const basePolicy = "default-src 'none'; base-uri 'none'; object-src 'none'; connect-src 'none'; form-action 'none'";
  function compileRunner(design) {
    if (!configApi) throw new Error('Load RunnerConfig before generating source.');
    const config = configApi.patchConfig(null, design);
    const theme = palettes[config.theme];
    const html = page(theme, basePolicy + "; style-src 'self'; script-src 'self'",
      '<link rel="stylesheet" href="./style.css">', '<script src="./game.js" defer></script>');
    const game = "'use strict';\n(" + run.toString() + ')(' +
      JSON.stringify(config) + ',' + JSON.stringify(theme) + ');\n';
    return Object.freeze({'index.html': html, 'style.css': style(theme), 'game.js': game});
  }

  async function standaloneHtml(design) {
    const config = configApi.patchConfig(null, design);
    const assets = compileRunner(config);
    async function hash(value) {
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
      return "'sha256-" + btoa(String.fromCharCode(...new Uint8Array(bytes))) + "'";
    }
    const css = assets['style.css'], js = assets['game.js'];
    const [styleHash, jsHash] = await Promise.all([hash(css), hash(js)]);
    return page(palettes[config.theme],
      basePolicy + '; style-src ' + styleHash + '; script-src ' + jsHash,
      '<style>' + css + '</style>', '<script>' + js + '</script>');
  }
  return Object.freeze({compileRunner, standaloneHtml});
});
