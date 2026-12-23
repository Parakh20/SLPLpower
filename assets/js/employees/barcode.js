// Code 39 barcode as SVG, the same kind as on the equipment stickers.

// Nine elements per character, bar first: n is narrow, w is wide.
const CODES = {
  0: 'nnnwwnwnn', 1: 'wnnwnnnnw', 2: 'nnwwnnnnw', 3: 'wnwwnnnnn', 4: 'nnnwwnnnw', 5: 'wnnwwnnnn', 6: 'nnwwwnnnn',
  7: 'nnnwnnwnw', 8: 'wnnwnnwnn', 9: 'nnwwnnwnn', '-': 'nwnnnnwnw', '/': 'nwnwnnnwn', '*': 'nwnnwnwnn',
};
const WIDE = 3;
const QUIET_ZONE = 10;
const HEIGHT = 40;
const SVG = 'http://www.w3.org/2000/svg';

function svg(tag, attributes) {
  const element = document.createElementNS(SVG, tag);
  Object.entries(attributes).forEach(([name, value]) => element.setAttribute(name, value));
  return element;
}

// Takes digits, "-" and "/", which is all a pass number needs.
export function barcode(text) {
  const image = svg('svg', { class: 'bar', preserveAspectRatio: 'none', 'shape-rendering': 'crispEdges', role: 'img', 'aria-label': 'Barcode ' + text });
  let x = QUIET_ZONE;
  for (const character of '*' + text + '*') {
    [...CODES[character]].forEach((size, index) => {
      const width = size === 'w' ? WIDE : 1;
      if (index % 2 === 0) image.append(svg('rect', { x, y: 0, width, height: HEIGHT }));
      x += width;
    });
    x += 1;
  }
  image.setAttribute('viewBox', '0 0 ' + (x + QUIET_ZONE - 1) + ' ' + HEIGHT);
  return image;
}
