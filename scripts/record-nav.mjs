// node scripts/record-nav.mjs: one continuous session of real mouse and keyboard input on dist/, recorded frame by frame.
// The app clock moves 1/30 s per captured frame (?step), so the video is smooth however long a frame takes to capture.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { open } from './browser.mjs';

const OUT = 'output/citywide-threejs-nav.mp4', PLACE = 'Land Park', FPS = 30, started = Date.now();
mkdirSync('output', { recursive: true });
const { pages: [p], errors, close } = await open({ query: '?step', viewport: { width: 540, height: 960 }, context: { deviceScaleFactor: 2 } });
const cdp = await p.context().newCDPSession(p);
const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-vf', 'scale=in_range=pc:in_color_matrix=bt601:out_color_matrix=bt709:out_range=tv,format=yuv420p',
  '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-profile:v', 'high', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', OUT], { stdio: ['pipe', 'inherit', 'inherit'] });
const ended = new Promise((ok, no) => ff.on('close', (c) => (c ? no(new Error(`ffmpeg ${c}`)) : ok())));

// The browser does not draw a pointer in screenshots, so the recorder adds one that follows the real events.
await p.evaluate(() => {
  const c = document.createElement('div');
  c.style.cssText = 'position:fixed;left:0;top:0;z-index:99;pointer-events:none;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;border:2px solid #fff;background:rgb(255 255 255/.25);box-shadow:0 0 8px rgb(0 0 0/.6)';
  document.body.append(c);
  let s = 1;
  const put = (e) => { c.style.transform = `translate(${e.clientX}px,${e.clientY}px) scale(${s})`; };
  addEventListener('pointermove', put, true);
  addEventListener('pointerdown', (e) => { s = 0.7; c.style.background = 'rgb(255 179 92/.85)'; put(e); }, true);
  addEventListener('pointerup', (e) => { s = 1; c.style.background = 'rgb(255 255 255/.25)'; put(e); }, true);
});

let n = 0, mouse = [270, 620];
const marks = [];
const mark = (what) => marks.push([(n / FPS).toFixed(1), what]);
async function frame(k = 1) {
  for (; k > 0; k--) {
    await p.evaluate((dt) => window.app.step(dt), 1 / FPS);
    const shot = Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 98, clip: { x: 0, y: 0, width: 540, height: 960, scale: 2 } })).data, 'base64');
    if (!ff.stdin.write(shot)) await new Promise((ok) => ff.stdin.once('drain', ok));
    n++;
  }
}
const ease = (u) => u * u * (3 - 2 * u);
async function moveTo(x, y, frames) {
  const [a, b] = mouse;
  for (let k = 1; k <= frames; k++) { const u = ease(k / frames); await p.mouse.move(a + (x - a) * u, b + (y - b) * u); await frame(); }
  mouse = [x, y];
}
const still = async (max = 170) => { for (let k = 0; k < max && (k < 2 || (await p.evaluate(() => window.app.view.moving))); k++) await frame(); };
const centre = async (sel) => { const b = await p.locator(sel).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
const click = async (sel) => { await moveTo(...(await centre(sel)), 18); await p.mouse.down(); await frame(3); await p.mouse.up(); };
const still3 = async (i) => { await p.screenshot({ path: `output/citywide-threejs-frame-${i}.png` }); };

/** The spot near the middle of the neighborhood with the most kinds of tree close together, read from the tree tiles. */
function leafiest() {
  const city = JSON.parse(readFileSync('dist/data/city.json')), m = JSON.parse(readFileSync('dist/data/tiles/manifest.json'));
  const [, x, y] = city.neighborhoods.find(([name]) => name === PLACE), cells = new Map();
  for (const t of m.tiles) {
    if (!t.trees || Math.abs(t.bounds[0] + 750 - x) > 2000 || Math.abs(t.bounds[1] + 750 - y) > 2000) continue;
    const b = readFileSync(`dist/data/tiles/${t.id}.trees.bin`);
    for (let i = 0; i < b.length; i += 8) {
      const tx = t.bounds[0] + 750 + b.readInt16LE(i) / 10, ty = t.bounds[1] + 750 + b.readInt16LE(i + 2) / 10;
      if (Math.hypot(tx - x, ty - y) > 600) continue;
      const k = `${Math.floor(tx / 70)},${Math.floor(ty / 70)}`, c = cells.get(k) ?? cells.set(k, { n: 0, kinds: new Set() }).get(k);
      c.n++; c.kinds.add(b.readUInt16LE(i + 4));
    }
  }
  const [k] = [...cells].sort((a, b) => b[1].kinds.size * 3 + b[1].n - a[1].kinds.size * 3 - a[1].n)[0];
  const [cx, cy] = k.split(',').map((v) => (Number(v) + 0.5) * 70);
  return { x: cx, z: -cy };
}

mark('citywide overview');
await p.mouse.move(...mouse);
await frame(75); await still3(1);

mark(`search for ${PLACE}`);
await click('#search-input');
for (const c of PLACE) { await p.keyboard.type(c); await frame(4); }
await frame(12);
await moveTo(...(await centre('#search-list li >> nth=0')), 12);
await p.mouse.down(); await frame(2); await p.mouse.up();
await still(); await frame(50);

mark('orbit and tilt');
await moveTo(200, 560, 16);
await p.mouse.down({ button: 'right' });
await moveTo(385, 535, 60); await moveTo(330, 490, 36);
await p.mouse.up({ button: 'right' });
await still(); await frame(24); await still3(2);

mark('zoom towards the cursor');
const spot = leafiest(), at = await p.evaluate((s) => window.app.screen(s.x, s.z), spot);
await moveTo(Math.min(470, Math.max(70, at.x)), Math.min(800, Math.max(240, at.y)), 22);
for (let k = 0; k < 150 && (await p.evaluate(() => window.app.view.up)) > 30; k++) { if (k % 3 === 0) await p.mouse.wheel(0, -95); await frame(); }
await still(); await frame(6);

mark('tap a tree');
let tree = null;
for (const [x, y] of [[270, 520], [220, 480], [320, 480], [270, 430], [180, 540], [360, 540], [270, 620]]) if ((tree = await p.evaluate((q) => window.app.findTree(...q), [x, y]))) break;
if (!tree) throw new Error('no tree in reach of the cursor');
await moveTo(tree.x, tree.y, 20);
await p.mouse.down(); await frame(3); await p.mouse.up();
await frame(20);
if (!(await p.locator('#tree-info').isVisible())) throw new Error('the species card did not open');
const card = (await p.locator('#tree-info').innerText()).replace(/\n/g, ' / ');
if (!card.startsWith(tree.name)) throw new Error(`clicked ${tree.name}, card shows ${card}`);
await frame(105); await still3(3);

mark('compass, face north');
await click('#compass'); await still(); await frame(45);
const heading = await p.evaluate(() => window.app.view.heading);
if (Math.abs(heading) > 1e-6) throw new Error('compass did not face north');
mark('home');
await click('#home'); await still(); await frame(90);
mark('end');

ff.stdin.end();
await ended;
await close();
if (errors.length) throw new Error(`browser errors:\n${errors.join('\n')}`);
const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,pix_fmt,width,height,r_frame_rate,nb_read_frames:format=duration,size', '-of', 'json', OUT]));
const s = probe.streams[0], d = Number(probe.format.duration);
console.log(marks.map(([t, w]) => `  ${t.padStart(5)} s  ${w}`).join('\n'), `\n  card: ${card}\n`, s, probe.format);
if (s.codec_name !== 'h264' || s.pix_fmt !== 'yuv420p' || s.width !== 1080 || s.height !== 1920 || d < 30 || d > 45) throw new Error('the MP4 does not match the spec');
console.log(`${OUT} done in ${((Date.now() - started) / 1000).toFixed(0)}s`);
