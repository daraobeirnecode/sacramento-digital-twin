// npm run render: step t over 600 frames, shared between pages, then encode and probe the MP4.
// Every frame depends only on its own t, so splitting the work cannot change the picture.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'vite';
import { open } from './browser.mjs';

const FPS = 30, DIR = 'output/frames', OUT = 'output/sacramento-blue-hour.mp4';
const PAGES = Number(process.env.RENDER_PAGES ?? 4);
const started = Date.now();
if (!process.argv.includes('--no-build')) await build({ logLevel: 'error' });
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });

const { pages, errors, close } = await open({ pages: PAGES });
const { duration, gpu } = await pages[0].evaluate(() => ({ duration: window.film.duration, gpu: window.film.gpu }));
const total = duration * FPS;
console.log(`${gpu}\n${total} frames on ${PAGES} pages`);
if (/swiftshader|basic render/i.test(gpu)) console.warn('Software rendering: correct, but expect it to be slow.');
let next = 0;
await Promise.all(pages.map(async (page) => {
  // Lossless PNG with light compression: about four times faster than page.screenshot().
  const cdp = await page.context().newCDPSession(page);
  while (next < total) {
    const i = next++;
    await page.evaluate((t) => window.film.renderAt(t), i / FPS);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
    writeFileSync(`${DIR}/${String(i).padStart(4, '0')}.png`, Buffer.from(data, 'base64'));
    if (i % 100 === 99) console.log(`  frame ${i + 1}  ${((Date.now() - started) / 1000).toFixed(0)}s`);
  }
}));
await close();
if (errors.length) throw new Error(`browser errors:\n${errors.join('\n')}`);
const n = readdirSync(DIR).length;
if (n !== total) throw new Error(`expected ${total} frames, found ${n}`);

execFileSync('ffmpeg', ['-v', 'error', '-y', '-framerate', String(FPS), '-i', `${DIR}/%04d.png`,
  '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '17',
  '-aq-mode', '3', '-profile:v', 'high', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
  '-movflags', '+faststart', OUT], { stdio: 'inherit' });
const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries',
  'stream=codec_name,pix_fmt,width,height,r_frame_rate,nb_read_frames:format=duration,size', '-of', 'json', OUT]));
const s = probe.streams[0];
console.log(s, probe.format);
if (s.codec_name !== 'h264' || s.pix_fmt !== 'yuv420p' || s.width !== 1080 || s.height !== 1920 ||
    s.r_frame_rate !== '30/1' || Number(s.nb_read_frames) !== total) throw new Error('the MP4 does not match the spec');
console.log(`${OUT} done in ${((Date.now() - started) / 1000).toFixed(0)}s`);
