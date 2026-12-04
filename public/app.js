const $ = (selector) => document.querySelector(selector);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MAX_IMAGE = 10 * 1024 * 1024;
const TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const extOf = (format) => (format === 'jpeg' ? 'jpg' : format);
const mimeOf = (format) => `image/${format === 'jpg' ? 'jpeg' : format}`;

const state = {
  available: { image: false },
  lastImage: null,
  editImage: null,
  characterImage: null,
  posterBg: null,
};

const EXAMPLES = {
  generatePrompt: [
    'مدينة ليلية مضيئة بالنيون، بأسلوب سينمائي',
    'لوحة زيتية لمكتبة عربية قديمة يدخلها ضوء الشمس',
    'شعار مطعم حديث، بسيط، ألوان ذهبية وبنية',
  ],
  editPrompt: [
    'غيّر الخلفية إلى شاطئ هادئ عند الغروب',
    'حوّل الألوان إلى درجات الأزرق',
    'احذف الأشخاص في الخلفية',
    'حسّن الإضاءة والوضوح',
  ],
};

// ---------- التبويبات ----------
const tabs = [...document.querySelectorAll('[role="tab"]')];
function selectTab(name) {
  for (const tab of tabs) {
    const on = tab.dataset.tab === name;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    $('#panel-' + tab.dataset.tab).hidden = !on;
  }
  $('#results').hidden = true;
}
tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => selectTab(tab.dataset.tab));
  tab.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const step = event.key === 'ArrowLeft' ? 1 : -1;
    const next = tabs[(index + step + tabs.length) % tabs.length];
    next.focus();
    selectTab(next.dataset.tab);
  });
});

// ---------- أمثلة إرشادية ----------
document.querySelectorAll('.chips').forEach((box) => {
  for (const text of EXAMPLES[box.dataset.target] || []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip';
    button.textContent = text;
    button.addEventListener('click', () => {
      const target = document.getElementById(box.dataset.target);
      target.value = text;
      target.focus();
    });
    box.append(button);
  }
});

// ---------- خيارات مقاس الإخراج ----------
const OUT_SIZES = [
  ['original', 'كما هو (بدون قص)'],
  ['1080x1080', 'مربع 1080×1080'],
  ['1080x1350', 'بورتريه 1080×1350'],
  ['1080x1920', 'قصة عمودية 1080×1920'],
  ['1920x1080', 'عريض 1920×1080'],
  ['2048x2048', 'مربع عالي 2048×2048'],
];
document.querySelectorAll('select.outsize').forEach((select) => {
  for (const [value, label] of OUT_SIZES) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    select.append(option);
  }
});

// ---------- الاتصال والملفات ----------
async function api(url, body) {
  let res;
  try {
    res = await fetch(url, body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : undefined);
  } catch {
    throw new Error('تعذّر الاتصال بالخادم. تحقق من اتصالك بالإنترنت.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'تعذّر إكمال الطلب. حاول مرة أخرى.');
  return data;
}

function readImage(file) {
  return new Promise((resolve, reject) => {
    if (!TYPES.includes(file.type)) return reject(new Error('نوع الملف غير مدعوم. استخدم PNG أو JPG أو WEBP.'));
    if (file.size > MAX_IMAGE) return reject(new Error('حجم الصورة يتجاوز 10 ميغابايت.'));
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('تعذّر قراءة الملف. جرّب صورة أخرى.'));
    reader.readAsDataURL(file);
  });
}

function bindFile(inputId, previewId, key, onLoaded) {
  const input = document.getElementById(inputId);
  const preview = document.getElementById(previewId);
  input.addEventListener('change', async () => {
    const file = input.files[0];
    state[key] = null;
    if (preview) {
      preview.hidden = true;
      preview.removeAttribute('src');
    }
    if (!file) return;
    try {
      const dataUrl = await readImage(file);
      state[key] = dataUrl;
      if (preview) {
        preview.src = dataUrl;
        preview.hidden = false;
      }
      if (onLoaded) onLoaded();
    } catch (err) {
      input.value = '';
      setError(err.message);
    }
  });
}
bindFile('editImage', 'editPreview', 'editImage');
bindFile('characterImage', 'characterPreview', 'characterImage');
bindFile('posterBg', null, 'posterBg', () => {
  $('#bgStatus').textContent = 'تم رفع الخلفية.';
});

function getPrompt(id) {
  const value = document.getElementById(id).value.trim();
  if (value.length < 3) throw new Error('اكتب وصفًا من 3 أحرف على الأقل.');
  return value;
}

// ---------- عرض النتائج ----------
const els = {
  results: $('#results'),
  status: $('#resultStatus'),
  box: $('#resultBox'),
  actions: $('#resultActions'),
  progress: $('#progress'),
};

function clearOutput() {
  els.box.replaceChildren();
  els.actions.replaceChildren();
}

function setLoading(message) {
  els.results.hidden = false;
  els.status.className = 'status';
  els.status.textContent = message;
  els.progress.hidden = false;
  clearOutput();
  els.results.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function setError(message) {
  els.results.hidden = false;
  els.status.className = 'status error';
  els.status.textContent = message;
  els.progress.hidden = true;
  clearOutput();
}

function addLink(href, text, filename, primary) {
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  link.className = primary ? 'btn primary' : 'btn';
  link.textContent = text;
  return link;
}

function showImage(src, links) {
  els.results.hidden = false;
  els.status.className = 'status ok';
  els.status.textContent = 'اكتملت المعالجة. يمكنك المعاينة والتنزيل.';
  els.progress.hidden = true;
  const img = document.createElement('img');
  img.src = src;
  img.className = 'result-media';
  img.alt = 'الصورة الناتجة';
  els.box.replaceChildren(img);
  els.actions.replaceChildren(...links);
}

function loadImg(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('تعذّر قراءة الصورة الناتجة.'));
    img.src = src;
  });
}

// قص الصورة وتكبيرها أو تصغيرها إلى المقاس المطلوب مع الحفاظ على النسب
async function fitTo(src, w, h, mime) {
  const img = await loadImg(src);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const scale = Math.max(w / img.width, h / img.height);
  const dw = img.width * scale;
  const dh = img.height * scale;
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  return canvas.toDataURL(mime, 0.92);
}

async function showGenerated(src, baseName, outValue, format) {
  const filename = `${baseName}.${extOf(format)}`;
  const original = addLink(src, 'تنزيل الأصل', filename, false);
  if (outValue === 'original') {
    showImage(src, [addLink(src, 'تنزيل الصورة', filename, true)]);
    return;
  }
  const [w, h] = outValue.split('x').map(Number);
  const resized = await fitTo(src, w, h, mimeOf(format));
  const resizedName = `${baseName}-${w}x${h}.${extOf(format)}`;
  showImage(resized, [addLink(resized, `تنزيل ${w}×${h}`, resizedName, true), original]);
}

// ---------- تنفيذ النماذج ----------
function guard(form, task) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await task();
    } catch (err) {
      setError(err.message || 'حدث خطأ غير متوقع.');
    } finally {
      button.disabled = !state.available[form.dataset.service];
    }
  });
}

guard($('#generateForm'), async () => {
  const prompt = getPrompt('generatePrompt');
  const format = $('#generateFormat').value;
  setLoading('جارٍ إنشاء الصورة… قد يستغرق ذلك حتى دقيقة.');
  const { image } = await api('/api/image/generate', {
    prompt,
    size: $('#generateSize').value,
    quality: $('#generateQuality').value,
    format,
  });
  state.lastImage = image;
  await showGenerated(image, 'jhim-image', $('#generateOut').value, format);
});

guard($('#editForm'), async () => {
  if (!state.editImage) throw new Error('ارفع صورة أولًا.');
  const prompt = getPrompt('editPrompt');
  const format = $('#editFormat').value;
  setLoading('جارٍ تنفيذ التعديل… قد يستغرق ذلك حتى دقيقة.');
  const { image } = await api('/api/image/edit', {
    image: state.editImage,
    prompt,
    size: $('#editSize').value,
    quality: $('#editQuality').value,
    format,
  });
  state.lastImage = image;
  await showGenerated(image, 'jhim-edit', $('#editOut').value, format);
});

guard($('#characterForm'), async () => {
  const description = getPrompt('characterPrompt');
  const format = $('#characterFormat').value;
  const prompt =
    'Character reference sheet on a clean neutral background. The same character shown in one image ' +
    'from several angles: front view, side profile, back view, and three-quarter view, evenly spaced, ' +
    'full body, consistent design and colors. Character: ' + description;
  const quality = $('#characterQuality').value;
  setLoading('جارٍ إنشاء الشخصية بعدة زوايا… قد يستغرق ذلك حتى دقيقتين.');
  const body = { prompt, size: 'landscape', quality, format };
  let result;
  if (state.characterImage) {
    result = await api('/api/image/edit', { ...body, image: state.characterImage });
  } else {
    result = await api('/api/image/generate', body);
  }
  state.lastImage = result.image;
  await showGenerated(result.image, 'jhim-character', $('#characterOut').value, format);
});

// ---------- مصمم البوستر والمصغرات ----------
$('#useLastImage').addEventListener('click', () => {
  if (!state.lastImage) {
    setError('لا توجد صورة ناتجة بعد. ولّد صورة أو عدّلها أولًا، ثم ارجع هنا.');
    return;
  }
  state.posterBg = state.lastImage;
  $('#bgStatus').textContent = 'تم اختيار آخر صورة ناتجة كخلفية.';
});

$('#posterTitleSize').addEventListener('input', (e) => { $('#titleSizeVal').textContent = e.target.value; });
$('#posterOverlay').addEventListener('input', (e) => { $('#overlayVal').textContent = e.target.value; });

const ARABIC = /[\u0600-\u06FF]/;

// تقسيم النص إلى أسطر تناسب العرض المتاح
function wrapLines(ctx, text, maxWidth) {
  const out = [];
  for (const paragraph of text.split('\n')) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      out.push('');
      continue;
    }
    let line = words[0];
    for (const word of words.slice(1)) {
      const candidate = line + ' ' + word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        line = candidate;
      } else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out;
}

function drawBlock(ctx, text, opts) {
  if (!text.trim()) return opts.y;
  ctx.font = `${opts.weight} ${opts.size}px "${opts.font}"`;
  ctx.direction = ARABIC.test(text) ? 'rtl' : 'ltr';
  ctx.textBaseline = 'middle';
  ctx.textAlign = opts.align;
  const x = opts.align === 'center' ? opts.canvasW / 2 : opts.align === 'right' ? opts.canvasW - opts.margin : opts.margin;
  const lines = wrapLines(ctx, text, opts.canvasW - opts.margin * 2);
  const lineHeight = opts.size * 1.3;
  let y = opts.y;
  for (const line of lines) {
    ctx.fillText(line, x, y);
    y += lineHeight;
  }
  return y + opts.gap;
}

async function drawPoster() {
  if (!state.posterBg) throw new Error('اختر خلفية أولًا: استخدم آخر صورة ناتجة أو ارفع صورة.');
  const title = $('#posterTitle').value.trim();
  if (!title) throw new Error('اكتب العنوان أولًا.');
  const subtitle = $('#posterSubtitle').value.trim();
  const font = $('#posterFont').value;
  const align = $('#posterAlign').value;
  const color = $('#posterColor').value;
  const titlePct = Number($('#posterTitleSize').value);
  const overlay = Number($('#posterOverlay').value) / 100;
  const [w, h] = $('#posterSize').value.split('x').map(Number);

  // تحميل الخطوط المختارة قبل الرسم، وإلا يُرسم النص بخط احتياطي
  const titleSize = Math.round((w * titlePct) / 100);
  const subSize = Math.round(titleSize * 0.5);
  await document.fonts.load(`700 ${titleSize}px "${font}"`, title);
  if (subtitle) await document.fonts.load(`400 ${subSize}px "${font}"`, subtitle);

  const img = await loadImg(state.posterBg);
  const canvas = $('#posterCanvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  const scale = Math.max(w / img.width, h / img.height);
  const dw = img.width * scale;
  const dh = img.height * scale;
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  ctx.fillStyle = `rgba(0, 0, 0, ${overlay})`;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = color;
  ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
  ctx.shadowBlur = Math.round(w * 0.01);
  ctx.shadowOffsetY = Math.round(w * 0.004);

  const margin = Math.round(w * 0.06);
  const titleBlockH = wrapLines(ctx, title, w - margin * 2).length * titleSize * 1.3;
  const startY = Math.max(margin, h / 2 - titleBlockH / 2);
  const afterTitle = drawBlock(ctx, title, {
    font, weight: 700, size: titleSize, align, margin, canvasW: w, y: startY, gap: titleSize * 0.3,
  });
  drawBlock(ctx, subtitle, {
    font, weight: 400, size: subSize, align, margin, canvasW: w, y: afterTitle, gap: 0,
  });

  ctx.shadowColor = 'transparent';
  const url = canvas.toDataURL('image/png');
  const link = $('#downloadPoster');
  link.href = url;
  link.hidden = false;
  els.results.hidden = true;
}

$('#drawPoster').addEventListener('click', async () => {
  try {
    await drawPoster();
    $('#posterCanvas').scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (err) {
    setError(err.message || 'تعذّر رسم البوستر.');
    els.results.hidden = true;
    alert(err.message || 'تعذّر رسم البوستر.');
  }
});

// ---------- حالة الخدمة ----------
async function loadStatus() {
  try {
    const s = await api('/api/status');
    state.available = { image: s.image };
    $('#limitHint').textContent = `الحد المسموح: ${s.limit} طلبات توليد في الساعة لكل جهاز.`;
  } catch {
    state.available = { image: false };
  }
  const notice = $('#serviceNotice');
  if (!state.available.image) {
    notice.hidden = false;
    notice.textContent = 'توليد الصور وتعديلها غير مفعّل بعد على هذا الخادم. يلزم ضبط OPENAI_API_KEY في متغيرات البيئة. تصميم البوسترات يعمل بدون خادم.';
  }
  document.querySelectorAll('form[data-service]').forEach((form) => {
    form.querySelector('button[type="submit"]').disabled = !state.available[form.dataset.service];
  });
}

selectTab('generate');
loadStatus();
