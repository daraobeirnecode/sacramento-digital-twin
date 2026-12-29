// node scripts/record-twin.mjs: the streetlight and 311 layers in one continuous session of real mouse and keyboard input on dist/.
// Same method as record-nav.mjs: the app clock moves 1/30 s per captured frame.
// --dry plays the whole session without capturing it, to rehearse a change quickly.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { open } from './browser.mjs';

const DRY = process.argv.includes('--dry'), OUT = DRY ? 'output/check/twin-dry.mp4' : 'output/twin-v1-nav.mp4', FPS = 30, started = Date.now();
mkdirSync('output', { recursive: true });
const { pages: [p], errors, close } = await open({ query: '?step', viewport: { width: 540, height: 960 }, context: { deviceScaleFactor: 2 } });
const cdp = await p.context().newCDPSession(p);
const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-vf', 'scale=in_range=pc:in_color_matrix=bt601:out_color_matrix=bt709:out_range=tv,format=yuv420p',
  '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-profile:v', 'high', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', OUT], { stdio: ['pipe', 'inherit', 'inherit'] });
const ended = new Promise((ok, no) => ff.on('close', (c) => (c && !DRY ? no(new Error(`ffmpeg ${c}`)) : ok())));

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
    if (DRY) { n++; continue; }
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
const shot = (i) => p.screenshot({ path: DRY ? `output/check/twin-dry-${i}.png` : `output/twin-v1-frame-${i}.png` });
const need = (ok, what) => { if (!ok) throw new Error(what); };
const cardText = async () => (await p.locator('#card').innerText()).replace(/\s*\n\s*/g, ' / ');
/** Turns the wheel over a ground point until the camera is `up` metres high. */
async function zoomTo(ground, up) {
  const at = await p.evaluate((g) => window.app.screen(g.x, g.z), ground);
  await moveTo(Math.min(470, Math.max(70, at.x)), Math.min(800, Math.max(240, at.y)), 14);
  for (let k = 0; k < 120 && (await p.evaluate(() => window.app.view.up)) > up; k++) { if (k % 2 === 0) await p.mouse.wheel(0, -110); await frame(); }
  await still();
}
/** Drags the ground until a point sits in the middle of the free part of the screen. */
async function centreOn(ground) {
  for (let k = 0; k < 3; k++) {
    const at = await p.evaluate((g) => window.app.screen(g.x, g.z), ground), dx = 270 - at.x, dy = 500 - at.y;
    if (Math.hypot(dx, dy) < 30) return;
    const x = Math.min(440, Math.max(90, at.x)), y = Math.min(780, Math.max(260, at.y));
    await moveTo(x, y, 12); await p.mouse.down();
    await moveTo(Math.min(500, Math.max(40, x + dx)), Math.min(820, Math.max(240, y + dy)), 22);
    await frame(5); await p.mouse.up(); await still(12);
  }
}
async function fly(text) {
  await click('#search-input');
  await p.keyboard.type(text); await frame(12);
  await p.keyboard.press('Enter'); await still();
}
// Midtown, where sodium and LED streets meet. Scene metres: x east, z south.
const PLACE = 'Midtown', SPOT = { x: 1430, z: 780 }, POST = { x: 1443.5, z: 762.5 };

mark('streetlights, whole city');
await p.mouse.move(...mouse);
await frame(45);
mark(`fly to ${PLACE}`);
await fly(PLACE); await centreOn(SPOT); await zoomTo(SPOT, 150); await frame(26); await shot(2);
mark('back to the whole city, open Layers');
await click('#home'); await still();
await click('#layers-button'); await frame(16);
mark('switch 311 hotspots on');
await click(".layer[data-layer='calls']"); await p.waitForSelector('#calls-pills button'); await frame(22);
await click('#layers-button'); await still(); await frame(16); await shot(1);
mark('30 days, 12 months');
await click("#calls-window [data-window='30d']"); await frame(20);
await click("#calls-window [data-window='12m']"); await frame(20);
mark('one category');
await click("#calls-pills [data-category='0']"); await frame(28);
await click("#calls-pills [data-category='-1']"); await frame(12);
mark('tap a 311 column');
const hex = await p.evaluate(() => window.app.findHex(9));
need(hex, 'no 311 column in reach');
await moveTo(hex.x, hex.y, 18); await p.mouse.down(); await frame(3); await p.mouse.up(); await frame(4);
need(await p.locator('#card').isVisible(), 'the 311 card did not open');
const calls = await cardText();
await frame(58);
mark('311 off, down to the street');
await click('#calls-close'); await frame(4);
await fly(PLACE); await centreOn(SPOT); await zoomTo(SPOT, 150);
// Every wheel turn holds the ground under the pointer, so aiming at the foot of the post keeps it in view.
await zoomTo(POST, 17);
const foot = await p.evaluate((g) => window.app.screen(g.x, g.z), POST);
await moveTo(foot.x, foot.y, 8); await p.mouse.down({ button: 'right' }); await moveTo(foot.x + 30, foot.y - 50, 24); await p.mouse.up({ button: 'right' }); await still(20);
await moveTo(60, 780, 10); // resting on a light opens its card, which would cover the lamp being looked for
mark('tap a streetlight');
const light = await p.evaluate((g) => { const at = window.app.screen(g.x, g.z); return window.app.findLight(at.x, at.y); }, POST);
if (!light) await p.screenshot({ path: 'output/check/twin-stuck.png' });
need(light, 'no streetlight in plain view');
await moveTo(light.x, light.y, 18); await p.mouse.down(); await frame(3); await p.mouse.up(); await frame(4);
if (!(await p.locator('#card').isVisible())) { await p.screenshot({ path: 'output/check/twin-stuck.png' }); throw new Error(`the streetlight card did not open: ${JSON.stringify([light, await p.evaluate((q) => [window.app.findLight(q.x, q.y), window.app.view, document.elementFromPoint(q.x, q.y).id], light)])}`); }
const card = await cardText();
need(card.includes(light.id), `clicked ${light.id}, card shows ${card}`);
await frame(66); await shot(3);
mark('end');

if (DRY) { ff.kill(); await close(); console.log(marks.map(([t, w]) => `${t} s ${w}`).join('\n'), errors, calls, card); process.exit(errors.length ? 1 : 0); }
ff.stdin.end();
await ended;
await close();
if (errors.length) throw new Error(`browser errors:\n${errors.join('\n')}`);
const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,pix_fmt,width,height,r_frame_rate,nb_read_frames:format=duration,size', '-of', 'json', OUT]));
const s = probe.streams[0], d = Number(probe.format.duration);
console.log(marks.map(([t, w]) => `  ${t.padStart(5)} s  ${w}`).join('\n'), `\n  311 card: ${calls}\n  light card: ${card}\n`, s, probe.format);
if (s.codec_name !== 'h264' || s.pix_fmt !== 'yuv420p' || s.width !== 1080 || s.height !== 1920 || d < 28 || d > 45) throw new Error('the MP4 does not match the spec');
console.log(`${OUT} done in ${((Date.now() - started) / 1000).toFixed(0)}s`);
