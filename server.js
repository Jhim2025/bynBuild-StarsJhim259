import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');

const envPath = path.join(ROOT, '.env');
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
    }
  }
}

const env = process.env;
const PORT = Number(env.PORT) || 3000;
const OPENAI_API_KEY = env.OPENAI_API_KEY || '';
const IMAGE_MODEL = env.IMAGE_MODEL || 'gpt-image-1';
const RATE_LIMIT_PER_HOUR = Number(env.RATE_LIMIT_PER_HOUR) || 10;
const TRUST_PROXY = env.TRUST_PROXY === '1';

const HOUR = 60 * 60 * 1000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_JSON_BODY = 14 * 1024 * 1024;
const MAX_SMALL_BODY = 16 * 1024;
const PROVIDER_TIMEOUT = 150_000;

const IMAGE_SIZES = { square: '1024x1024', landscape: '1536x1024', portrait: '1024x1536', auto: 'auto' };
const IMAGE_QUALITIES = ['low', 'medium', 'high'];
const IMAGE_FORMATS = ['png', 'jpeg', 'webp'];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: blob: https:; " +
    "style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; " +
    "script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => new HttpError(status, message);

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      if (tooBig) return;
      size += chunk.length;
      if (size > limit) {
        tooBig = true;
        reject(fail(413, 'حجم الطلب أكبر من المسموح.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooBig) return;
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        resolve(value && typeof value === 'object' ? value : {});
      } catch {
        reject(fail(400, 'تعذّر قراءة البيانات المرسلة.'));
      }
    });
    req.on('error', reject);
  });
}

const hits = new Map();
function checkRate(req, kind) {
  const forwarded = TRUST_PROXY ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
  const key = `${kind}:${forwarded || req.socket.remoteAddress || 'unknown'}`;
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((t) => now - t < HOUR);
  if (recent.length >= RATE_LIMIT_PER_HOUR) {
    hits.set(key, recent);
    throw fail(429, `وصلت إلى الحد المسموح (${RATE_LIMIT_PER_HOUR} طلبات في الساعة). حاول لاحقًا.`);
  }
  recent.push(now);
  hits.set(key, recent);
}
setInterval(() => {
  const now = Date.now();
  for (const [key, times] of hits) {
    if (!times.some((t) => now - t < HOUR)) hits.delete(key);
  }
}, 10 * 60 * 1000).unref();

function cleanPrompt(value) {
  const text = String(value || '').trim();
  if (text.length < 3) throw fail(400, 'اكتب وصفًا من 3 أحرف على الأقل.');
  if (text.length > 1000) throw fail(400, 'الوصف يجب ألا يتجاوز 1000 حرف.');
  return text;
}

function parseImage(dataUrl) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(String(dataUrl || ''));
  if (!match) throw fail(400, 'صيغة الصورة غير مدعومة. استخدم PNG أو JPG أو WEBP.');
  const buf = Buffer.from(match[2], 'base64');
  if (!buf.length || buf.length > MAX_IMAGE_BYTES) throw fail(413, 'حجم الصورة يجب ألا يتجاوز 10 ميغابايت.');
  return { mime: match[1], buf };
}

const pickSize = (key) => (Object.hasOwn(IMAGE_SIZES, key) ? IMAGE_SIZES[key] : 'auto');
const pickQuality = (q) => (IMAGE_QUALITIES.includes(q) ? q : 'medium');
const pickFormat = (f) => (IMAGE_FORMATS.includes(f) ? f : 'png');

function need(ok, name) {
  if (!ok) throw fail(503, `الخدمة غير مفعّلة بعد: اضبط ${name} في متغيرات البيئة.`);
}

function providerError(status, data) {
  console.error(`[provider] HTTP ${status} ${data?.error?.type || ''}`.trim());
  if (status === 401 || status === 403) return fail(502, 'مفتاح الخدمة غير صالح أو لا يملك الصلاحية المطلوبة.');
  if (status === 429) return fail(429, 'الخدمة مشغولة أو تجاوزت حد الاستخدام. حاول بعد قليل.');
  if (status === 400 || status === 422) return fail(422, 'رفضت الخدمة الطلب. جرّب وصفًا أو صورة مختلفة.');
  return fail(502, 'حدث خطأ في خدمة التوليد. حاول مرة أخرى.');
}

async function callProvider(url, options) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(PROVIDER_TIMEOUT), ...options });
  } catch {
    throw fail(502, 'تعذّر الوصول إلى خدمة التوليد. تحقق من الاتصال وحاول لاحقًا.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw providerError(res.status, data);
  return data;
}

function imageFromResponse(data, format) {
  const b64 = data?.data?.[0]?.b64_json;
  if (!b64) throw fail(502, 'لم تُرجع الخدمة صورة. حاول مرة أخرى.');
  return `data:image/${format};base64,${b64}`;
}

async function generateImage({ prompt, size, quality, format }) {
  need(OPENAI_API_KEY, 'OPENAI_API_KEY');
  const fmt = pickFormat(format);
  const data = await callProvider('https://api.openai.com/v1/images/generations', {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: IMAGE_MODEL,
      prompt,
      size: pickSize(size),
      quality: pickQuality(quality),
      output_format: fmt,
      n: 1,
    }),
  });
  return imageFromResponse(data, fmt);
}

async function editImage({ prompt, source, size, quality, format }) {
  need(OPENAI_API_KEY, 'OPENAI_API_KEY');
  const fmt = pickFormat(format);
  const form = new FormData();
  form.append('model', IMAGE_MODEL);
  form.append('prompt', prompt);
  form.append('size', pickSize(size));
  form.append('quality', pickQuality(quality));
  form.append('output_format', fmt);
  form.append('n', '1');
  form.append('image', new Blob([source.buf], { type: source.mime }), `input.${source.mime.split('/')[1]}`);
  const data = await callProvider('https://api.openai.com/v1/images/edits', {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
    body: form,
  });
  return imageFromResponse(data, fmt);
}

async function handleApi(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/api/status') {
    return sendJson(res, 200, { image: Boolean(OPENAI_API_KEY), limit: RATE_LIMIT_PER_HOUR });
  }

  if (req.method === 'POST' && url.pathname === '/api/image/generate') {
    checkRate(req, 'image');
    const b = await readJson(req, MAX_SMALL_BODY);
    const image = await generateImage({
      prompt: cleanPrompt(b.prompt),
      size: b.size,
      quality: b.quality,
      format: b.format,
    });
    return sendJson(res, 200, { image });
  }

  if (req.method === 'POST' && url.pathname === '/api/image/edit') {
    checkRate(req, 'image');
    const b = await readJson(req, MAX_JSON_BODY);
    const source = parseImage(b.image);
    const image = await editImage({
      prompt: cleanPrompt(b.prompt),
      source,
      size: b.size,
      quality: b.quality,
      format: b.format,
    });
    return sendJson(res, 200, { image });
  }

  throw fail(404, 'المسار غير موجود.');
}

async function serveStatic(pathname, res) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw fail(400, 'مسار غير صالح.');
  }
  const rel = decoded === '/' ? '/index.html' : decoded;
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) throw fail(404, 'غير موجود.');
  let body;
  try {
    body = await readFile(file);
  } catch {
    throw fail(404, 'الصفحة غير موجودة.');
  }
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(key, value);
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') throw fail(405, 'طريقة الطلب غير مسموحة.');
    return await serveStatic(url.pathname, res);
  } catch (err) {
    if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
    console.error('[server]', err?.message || err);
    return sendJson(res, 500, { error: 'حدث خطأ غير متوقع في الخادم.' });
  }
});

server.listen(PORT, () => {
  console.log(`jhim-stars-image يعمل على المنفذ ${PORT}`);
  if (!OPENAI_API_KEY) console.warn('تنبيه: OPENAI_API_KEY غير مضبوط، التوليد معطّل.');
});
