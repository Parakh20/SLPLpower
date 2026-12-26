// Taking, shrinking, uploading and showing photos.

import { api, h } from './ui.js';

const MAX_EDGE = 1600;
const THUMB_EDGE = 240;
const JPEG_QUALITY = 0.8;
const MAX_PHOTOS = 20;

function draw(image, maxEdge) {
  const scale = Math.min(1, maxEdge / Math.max(image.width, image.height));
  const canvas = h('canvas', { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
  const context = canvas.getContext('2d');
  // A see-through image would otherwise turn black as a JPEG.
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function toBase64(canvas) {
  const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY); });
  if (!blob) throw new Error('That photo could not be read. Try another one.');
  const url = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return url.slice(url.indexOf(',') + 1);
}

// Redrawing the photo makes it small enough to send on a site connection, and
// drops the location that phones store inside it.
async function prepare(file) {
  let image;
  try {
    image = await createImageBitmap(file);
  } catch {
    throw new Error(file.name + ' is not a photo this browser can read.');
  }
  const photo = { data: await toBase64(draw(image, MAX_EDGE)), thumb: draw(image, THUMB_EDGE), id: null };
  image.close();
  return photo;
}

// rules: { available, required } from the server. upload() sends what has not
// been sent yet and returns every id, so a failed save can simply be retried.
export function photoPicker(legend, rules, hint) {
  if (!rules.available) return { element: null, upload: async () => [] };
  let photos = [];
  let reading = Promise.resolve();
  const message = h('p', { role: 'status', class: 'quiet' });
  const strip = h('ul', { class: 'photos' });
  const count = () => { message.textContent = photos.length ? photos.length + (photos.length === 1 ? ' photo added.' : ' photos added.') : ''; };

  function show(photo) {
    const line = h('li', {}, photo.thumb, h('button', {
      type: 'button', class: 'plain',
      onclick: () => { photos = photos.filter((other) => other !== photo); line.remove(); count(); },
    }, 'Remove'));
    strip.append(line);
  }
  async function add(files) {
    message.textContent = 'Reading photos…';
    const problems = [];
    for (const file of files) {
      if (photos.length >= MAX_PHOTOS) { problems.push('Only ' + MAX_PHOTOS + ' photos fit here.'); break; }
      try {
        const photo = await prepare(file);
        photos = [...photos, photo];
        show(photo);
      } catch (err) {
        problems.push(err.message);
      }
    }
    count();
    if (problems.length) message.textContent = problems.join(' ');
  }
  // One batch after another, so upload() can wait for all of them.
  const choose = (event) => {
    const files = [...event.target.files];
    event.target.value = '';
    reading = reading.then(() => add(files));
  };
  // Two inputs, because some phones offer only the gallery or only the camera.
  const source = (label, attributes) => h('label', { class: 'button' }, label,
    h('input', { type: 'file', accept: 'image/*', class: 'hidden-file', onchange: choose, ...attributes }));

  async function upload() {
    await reading;
    if (rules.required && !photos.length) throw new Error('Add at least one photo.');
    const sending = photos;
    for (const [index, photo] of sending.entries()) {
      if (photo.id) continue;
      message.textContent = 'Sending photo ' + (index + 1) + ' of ' + sending.length + '…';
      try {
        photo.id = (await api('photos', 'POST', { data: photo.data })).photo.id;
      } catch (err) {
        count();
        throw err;
      }
    }
    count();
    return sending.map(({ id }) => id);
  }

  return {
    element: h('fieldset', {}, h('legend', {}, legend + (rules.required ? '' : ' (optional)')),
      hint && h('p', { class: 'quiet' }, hint),
      h('div', { class: 'actions photo-sources' }, source('Take a photo', { capture: 'environment' }), source('Choose photos', { multiple: true })),
      message, strip),
    upload,
  };
}

export const photoLink = (id, label) => h('a', { href: '/api/photos?id=' + id, target: '_blank', rel: 'noopener' },
  h('img', { src: '/api/photos?id=' + id, alt: label, loading: 'lazy' }));
