// Prints a sheet of barcode stickers for the kits named in the address.

import { api, h } from './ui.js';
import { barcode } from './barcode.js';

const MAX_TEXT = 44;

async function start() {
  const hint = document.getElementById('hint');
  try {
    const wanted = new Set((new URLSearchParams(location.search).get('ids') || '').split(',').map(Number));
    const { kits } = await api('kits');
    const chosen = kits.filter((kit) => wanted.has(kit.id));
    document.getElementById('paper').replaceChildren(...chosen.map((kit) => h('div', { class: 'label' },
      barcode(kit.kit_number), h('b', {}, kit.kit_number), h('span', {}, (kit.make_model || kit.name).slice(0, MAX_TEXT)))));
    hint.textContent = 'A4, scale 100%. ' + chosen.length + (chosen.length === 1 ? ' sticker.' : ' stickers.');
    const button = document.getElementById('print');
    button.hidden = !chosen.length;
    button.addEventListener('click', () => window.print());
  } catch (err) {
    hint.textContent = err.status === 401 ? 'Sign in to the employee tools first, then open this page again.' : err.message;
  }
}

start();
