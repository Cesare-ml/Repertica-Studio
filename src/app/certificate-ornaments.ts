/**
 * Vector ornaments of the vintage certificates: parchment, guilloche borders, gilded frames,
 * Art Nouveau vines and seals. Everything is drawn in code, in millimetres of the canvas, so it
 * stays sharp in print and fits every paper without being stretched. No user data goes in here.
 */
const n = (value: number): string => String(Math.round(value * 100) / 100);

/** Repeatable pseudo-random numbers: the same sheet always has the same grain. */
function random(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

const svg = (width: number, height: number, content: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(width)} ${n(height)}" width="100%" height="100%" preserveAspectRatio="none">${content}</svg>`;

const rect = (width: number, height: number, inset: number, color: string, stroke: number, extra = ''): string =>
  `<rect x="${n(inset)}" y="${n(inset)}" width="${n(width - 2 * inset)}" height="${n(height - 2 * inset)}" fill="none" stroke="${color}" stroke-width="${stroke}" ${extra}/>`;

/** The same drawing, made for the top left corner, mirrored into the four corners. */
const corners = (width: number, height: number, drawing: string): string =>
  `<g>${drawing}</g><g transform="translate(${n(width)} 0) scale(-1 1)">${drawing}</g>` +
  `<g transform="translate(0 ${n(height)}) scale(1 -1)">${drawing}</g><g transform="translate(${n(width)} ${n(height)}) scale(-1 -1)">${drawing}</g>`;

/** A drawing and its reflection across the diagonal of the corner. */
const diagonal = (drawing: string): string => `${drawing}<g transform="matrix(0 1 1 0 0 0)">${drawing}</g>`;

/** Closed curve around a centre, with the radius given as a function of the angle. */
function polar(cx: number, cy: number, radius: (angle: number) => number, steps = 240): string {
  let path = '';
  for (let step = 0; step < steps; step++) {
    const angle = step / steps * Math.PI * 2;
    const r = radius(angle);
    path += `${step ? 'L' : 'M'}${n(cx + r * Math.cos(angle))} ${n(cy + r * Math.sin(angle))}`;
  }
  return path + 'Z';
}

/** Interlaced curves of a guilloche rosette. */
function rosette(cx: number, cy: number, radius: number, petals: number, depth: number, turns: number, steps: number): string {
  let path = '';
  for (let turn = 0; turn < turns; turn++) {
    const phase = turn / turns * Math.PI * 2;
    path += polar(cx, cy, angle => radius * (1 - depth + depth * Math.cos(petals * angle + phase)), steps);
  }
  return path;
}

/** A guilloche ribbon between two points of a horizontal or vertical side. */
function ribbon(from: number, to: number, centre: number, amplitude: number, vertical: boolean): string {
  const length = to - from;
  const periods = Math.max(1, Math.round(length / 12));
  const steps = Math.max(24, Math.round(length / .7));
  let path = '';
  for (const [size, frequency, waves] of [[1, 1, 6], [.5, 2, 4]]) {
    for (let wave = 0; wave < waves; wave++) {
      const phase = wave / waves * Math.PI * 2;
      for (let step = 0; step <= steps; step++) {
        const along = from + length * step / steps;
        const across = centre + amplitude * size * Math.sin(frequency * periods * Math.PI * 2 * step / steps + phase);
        path += `${step ? 'L' : 'M'}${vertical ? `${n(across)} ${n(along)}` : `${n(along)} ${n(across)}`}`;
      }
    }
  }
  return path;
}

const gold = (id: string, width: number, height: number): string =>
  `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${n(width)}" y2="${n(height)}">` +
  [['0', '#9a7128'], ['.2', '#f7e5a6'], ['.4', '#b98b32'], ['.6', '#fff1bd'], ['.8', '#a97c28'], ['1', '#edd58c']]
    .map(([offset, color]) => `<stop offset="${offset}" stop-color="${color}"/>`).join('') + '</linearGradient>';

function parchment(width: number, height: number, id: string): string {
  const next = random(1871);
  const burn = (name: string, x1: number, y1: number, x2: number, y2: number) =>
    `<linearGradient id="${id}-${name}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="#8a5a1f" stop-opacity=".38"/><stop offset=".45" stop-color="#9c6c2c" stop-opacity=".12"/><stop offset="1" stop-color="#9c6c2c" stop-opacity="0"/></linearGradient>`;
  let content = `<defs><radialGradient id="${id}-paper" cx="50%" cy="42%" r="75%"><stop offset="0" stop-color="#fcf3da"/><stop offset=".58" stop-color="#f3e2b9"/><stop offset="1" stop-color="#dcc08a"/></radialGradient>` +
    `<radialGradient id="${id}-stain"><stop offset="0" stop-color="#a8742f" stop-opacity=".2"/><stop offset=".7" stop-color="#a8742f" stop-opacity=".08"/><stop offset="1" stop-color="#a8742f" stop-opacity="0"/></radialGradient>` +
    burn('top', 0, 0, 0, 1) + burn('bottom', 0, 1, 0, 0) + burn('left', 0, 0, 1, 0) + burn('right', 1, 0, 0, 0) + '</defs>' +
    `<rect width="${n(width)}" height="${n(height)}" fill="url(#${id}-paper)"/>`;
  content += `<rect width="${n(width)}" height="24" fill="url(#${id}-top)"/><rect y="${n(height - 24)}" width="${n(width)}" height="24" fill="url(#${id}-bottom)"/>` +
    `<rect width="20" height="${n(height)}" fill="url(#${id}-left)"/><rect x="${n(width - 20)}" width="20" height="${n(height)}" fill="url(#${id}-right)"/>`;
  for (let stain = 0; stain < 11; stain++) {
    content += `<ellipse cx="${n(next() * width)}" cy="${n(next() * height)}" rx="${n(8 + next() * 24)}" ry="${n(6 + next() * 18)}" fill="url(#${id}-stain)"/>`;
  }
  for (let speck = 0; speck < 300; speck++) {
    content += `<circle cx="${n(next() * width)}" cy="${n(next() * height)}" r="${n(.1 + next() * next() * .55)}" fill="#7a5226" opacity="${n(.1 + next() * .24)}"/>`;
  }
  const ink = '#6d4a22';
  content += rect(width, height, 7.4, ink, .75) + rect(width, height, 9, ink, .22);
  const flourish = diagonal(
    `<path d="M11 40C11 24 11 15 15 12.6C19.4 10 23.8 12.6 22.6 16.2C21.6 19 17.4 18.4 17.8 15.9C18 14.6 19.4 14.4 20 15.2M11.2 31C13.6 28.8 16.4 28.8 17.4 30.6C18.2 32.4 16.2 33.6 15.2 32.4M14 20C16 23.4 19.6 24.6 22.4 23.4" fill="none" stroke="${ink}" stroke-width=".34" stroke-linecap="round"/>` +
    `<path d="M11.4 25.5C13.8 23.8 15.8 24.2 16.8 25.8C14.6 27 12.8 27 11.4 25.5ZM11.3 44.5C10.2 41.4 10.8 39 12.2 38C13.2 40.6 12.8 43 11.3 44.5Z" fill="${ink}"/><circle cx="11" cy="48" r=".6" fill="${ink}"/>`) +
    `<path d="M12.4 12.4C16.6 14.2 18.8 17 19.4 21.4C16.6 20.4 14.4 18.6 13.4 16.2C12.8 15 12.4 13.8 12.4 12.4Z" fill="${ink}" opacity=".85"/>`;
  content += corners(width, height, flourish);
  const fleuron = `<path d="M0-1.9L2.1 0L0 1.9L-2.1 0ZM3 0C5-2.2 8.2-2 9 -.2C7.4 1.2 5.4 .9 5.8-.4M-3 0C-5-2.2-8.2-2-9-.2C-7.4 1.2-5.4 .9-5.8-.4M10 0H17M-10 0H-17" fill="none" stroke="${ink}" stroke-width=".34" stroke-linecap="round"/><circle r=".75" fill="${ink}"/><circle cx="18.6" r=".5" fill="${ink}"/><circle cx="-18.6" r=".5" fill="${ink}"/>`;
  content += [[width / 2, 11.4, 0], [width / 2, height - 11.4, 180], [11.4, height / 2, -90], [width - 11.4, height / 2, 90]]
    .map(([x, y, turn]) => `<g transform="translate(${n(x)} ${n(y)}) rotate(${turn})">${fleuron}</g>`).join('');
  return svg(width, height, content);
}

function guilloche(width: number, height: number, id: string): string {
  const ink = '#1f4a3d';
  const old = '#93702c';
  const paper = '#f6f1e0';
  const near = 5.2;
  const far = 15.8;
  const mid = (near + far) / 2;
  let content = `<defs><radialGradient id="${id}-paper" cx="50%" cy="45%" r="72%"><stop offset="0" stop-color="#fcf9ee"/><stop offset="1" stop-color="#eee6cc"/></radialGradient></defs>` +
    `<rect width="${n(width)}" height="${n(height)}" fill="url(#${id}-paper)"/>`;
  const watermark = Math.min(width, height) * .34;
  content += `<path d="${rosette(width / 2, height * .5, watermark, 22, .17, 9, 360)}" fill="none" stroke="${ink}" stroke-width=".13" opacity=".15"/>` +
    `<path d="${rosette(width / 2, height * .5, watermark * .55, 14, .24, 7, 240)}" fill="none" stroke="${old}" stroke-width=".13" opacity=".2"/>`;
  const sides = ribbon(far, width - far, mid, 3.9, false) + ribbon(far, width - far, height - mid, 3.9, false) +
    ribbon(far, height - far, mid, 3.9, true) + ribbon(far, height - far, width - mid, 3.9, true);
  content += `<path d="${sides}" fill="none" stroke="${ink}" stroke-width=".13"/>`;
  content += rect(width, height, 3.8, ink, .85) + rect(width, height, near, ink, .18) + rect(width, height, far, ink, .18) + rect(width, height, 17.2, old, .5);
  const corner = `<rect x="${near}" y="${near}" width="${n(far - near)}" height="${n(far - near)}" fill="${paper}" stroke="${ink}" stroke-width=".3"/>` +
    `<path d="${rosette(mid, mid, 5, 10, .2, 5, 150)}" fill="none" stroke="${ink}" stroke-width=".13"/><circle cx="${mid}" cy="${mid}" r="2" fill="${paper}" stroke="${old}" stroke-width=".45"/><circle cx="${mid}" cy="${mid}" r=".8" fill="${old}"/>`;
  content += corners(width, height, corner);
  for (const y of [mid, height - mid]) {
    content += `<ellipse cx="${n(width / 2)}" cy="${n(y)}" rx="11" ry="4.7" fill="${paper}" stroke="${ink}" stroke-width=".4"/>` +
      `<path d="${rosette(width / 2, y, 3.9, 8, .24, 4, 120)}" fill="none" stroke="${old}" stroke-width=".16"/><circle cx="${n(width / 2 - 7.4)}" cy="${n(y)}" r=".8" fill="${ink}"/><circle cx="${n(width / 2 + 7.4)}" cy="${n(y)}" r=".8" fill="${ink}"/>`;
  }
  return svg(width, height, content);
}

function velvet(width: number, height: number, id: string): string {
  const fill = `url(#${id}-gold)`;
  let content = `<defs>${gold(`${id}-gold`, width, height)}<radialGradient id="${id}-velvet" cx="50%" cy="40%" r="75%"><stop offset="0" stop-color="#7a213d"/><stop offset=".58" stop-color="#521026"/><stop offset="1" stop-color="#2b0713"/></radialGradient></defs>` +
    `<rect width="${n(width)}" height="${n(height)}" fill="url(#${id}-velvet)"/>`;
  let damask = '';
  for (let row = 0, y = 16; y < height - 14; row++, y += 6) {
    for (let x = 16 + (row % 2) * 6; x < width - 14; x += 12) damask += `M${n(x)} ${n(y - 1.5)}Q${n(x + .25)} ${n(y - .25)} ${n(x + 1.5)} ${n(y)}Q${n(x + .25)} ${n(y + .25)} ${n(x)} ${n(y + 1.5)}Q${n(x - .25)} ${n(y + .25)} ${n(x - 1.5)} ${n(y)}Q${n(x - .25)} ${n(y - .25)} ${n(x)} ${n(y - 1.5)}Z`;
  }
  content += `<path d="${damask}" fill="#f0cf80" opacity=".1"/>`;
  content += rect(width, height, 5.6, fill, 1.7) + rect(width, height, 7.7, fill, .28) + rect(width, height, 11.9, fill, .42);
  const bead = 9.8;
  const across = Math.max(1, Math.round((width - 2 * bead) / 2.5));
  const down = Math.max(1, Math.round((height - 2 * bead) / 2.5));
  const dot = (x: number, y: number) => `M${n(x - .62)} ${n(y)}a.62 .62 0 1 0 1.24 0a.62 .62 0 1 0-1.24 0`;
  let beads = '';
  for (let i = 0; i <= across; i++) { const x = bead + (width - 2 * bead) * i / across; beads += dot(x, bead) + dot(x, height - bead); }
  for (let i = 1; i < down; i++) { const y = bead + (height - 2 * bead) * i / down; beads += dot(bead, y) + dot(width - bead, y); }
  content += `<path d="${beads}" fill="${fill}"/>`;
  const scroll = diagonal(
    `<path d="M13 41C13 27 13 19 17.6 15.6C22.6 12 29.4 13.6 29 18.6C28.6 22.6 23.2 23.4 22.4 20.4C22 18.6 23.8 17.6 24.8 18.8M13.2 33C16.2 30.4 19.6 31 20 33.6C20.2 35.6 17.8 36 17.4 34.4" fill="none" stroke="${fill}" stroke-width=".65" stroke-linecap="round"/>` +
    `<path d="M13.2 24.4C17 24.2 19.4 26.4 19.8 30C16.4 29.4 14 27.6 13.2 24.4ZM13 47C11.9 43 13 40.2 15 39C15.8 42.4 15 45 13 47Z" fill="${fill}"/><circle cx="13" cy="51" r=".75" fill="${fill}"/>`) +
    `<path d="M13.6 13.6C19.4 14.6 23.4 18.4 24.8 25C19.6 23.8 15.4 19.4 13.6 13.6Z" fill="${fill}"/><circle cx="13.8" cy="13.8" r="1.5" fill="${fill}"/>`;
  content += corners(width, height, scroll);
  const crest = `<path d="M0-5C2.3-2.4 2.3 .4 0 2.8C-2.3 .4-2.3-2.4 0-5ZM1 1.9C2.3-2 6-2.8 7.2-.3C5.2-.8 3.7 .6 3.4 3ZM-1 1.9C-2.3-2-6-2.8-7.2-.3C-5.2-.8-3.7 .6-3.4 3ZM-3.8 3.2H3.8V4.2H-3.8Z" fill="${fill}"/>` +
    `<path d="M9.5 2.2C14 .2 18 4.4 24 2.2M-9.5 2.2C-14 .2-18 4.4-24 2.2" fill="none" stroke="${fill}" stroke-width=".45" stroke-linecap="round"/><circle cx="26.4" cy="2" r=".7" fill="${fill}"/><circle cx="-26.4" cy="2" r=".7" fill="${fill}"/>`;
  content += `<g transform="translate(${n(width / 2)} 17.6)">${crest}</g><g transform="translate(${n(width / 2)} ${n(height - 15.4)}) scale(.65 -.65)">${crest}</g>`;
  return svg(width, height, content);
}

function nouveau(width: number, height: number, id: string): string {
  const olive = '#576a3e';
  const ochre = '#b8822d';
  const rose = '#b5604f';
  let content = `<defs><radialGradient id="${id}-paper" cx="50%" cy="44%" r="75%"><stop offset="0" stop-color="#fbf7ea"/><stop offset=".65" stop-color="#f3ebd4"/><stop offset="1" stop-color="#e6d9b8"/></radialGradient></defs>` +
    `<rect width="${n(width)}" height="${n(height)}" fill="url(#${id}-paper)"/>`;
  const arch = (inset: number, curve: number) => `M${inset} ${n(height - inset)}V${curve}C${inset} ${n(curve * .45)} ${n(curve * .45)} ${inset} ${curve} ${inset}H${n(width - curve)}C${n(width - curve * .45)} ${inset} ${n(width - inset)} ${n(curve * .45)} ${n(width - inset)} ${curve}V${n(height - inset)}Z`;
  content += `<path d="${arch(6.6, 34)}" fill="none" stroke="${olive}" stroke-width=".75"/><path d="${arch(8.4, 33)}" fill="none" stroke="${ochre}" stroke-width=".25"/>`;
  const leaf = (x: number, y: number, turn: number, size: number, color: string) =>
    `<path transform="translate(${n(x)} ${n(y)}) rotate(${n(turn)}) scale(${n(size)})" d="M0 0C1.6-2.9 5.2-3.2 7.4-.7C5.2 1.6 2 1.9 0 0Z" fill="${color}"/>`;
  const top = Math.min(height * .36, height - 60);
  const length = height - 11 - top;
  const stemX = (t: number) => 14.6 + 3.4 * Math.sin(t * Math.PI * 2 * Math.max(1, Math.round(length / 70)) + .4) * (1 - t * .35);
  let stem = '';
  for (let step = 0; step <= 90; step++) { const t = step / 90; stem += `${step ? 'L' : 'M'}${n(stemX(t))} ${n(height - 11 - length * t)}`; }
  let vine = `<path d="${stem}" fill="none" stroke="${olive}" stroke-width=".55" stroke-linecap="round"/>`;
  const leaves = Math.max(3, Math.floor(length / 11));
  for (let index = 0; index < leaves; index++) {
    const t = (index + .55) / (leaves + .4);
    const inward = index % 2 === 0;
    const x = stemX(t);
    const y = height - 11 - length * t;
    vine += leaf(x, y, inward ? -38 : -142, (inward ? 1.05 : .82) * (1 - t * .35), index % 3 === 2 ? ochre : olive);
    if (index % 3 === 1) vine += `<circle cx="${n(x + (inward ? -3 : 3.2))}" cy="${n(y - 5)}" r=".85" fill="${rose}"/><circle cx="${n(x + (inward ? -1.8 : 2))}" cy="${n(y - 6.8)}" r=".6" fill="${rose}"/>`;
  }
  const end = height - 11 - length;
  vine += `<path d="M${n(stemX(1))} ${n(end)}C${n(stemX(1) - 3)} ${n(end - 7)} ${n(stemX(1) + 3.5)} ${n(end - 10)} ${n(stemX(1) + 4.5)} ${n(end - 6)}C${n(stemX(1) + 5)} ${n(end - 3.4)} ${n(stemX(1) + 1.8)} ${n(end - 3.2)} ${n(stemX(1) + 2)} ${n(end - 5.4)}" fill="none" stroke="${olive}" stroke-width=".4" stroke-linecap="round"/>`;
  vine += `<path d="M${n(stemX(0))} ${n(height - 11)}C28 ${n(height - 9.8)} 40 ${n(height - 10)} 49 ${n(height - 13)}C54 ${n(height - 14.8)} 51 ${n(height - 17.6)} 48.4 ${n(height - 15.4)}" fill="none" stroke="${olive}" stroke-width=".45" stroke-linecap="round"/>` +
    leaf(27, height - 10.4, -18, .8, olive) + leaf(38, height - 10.8, -24, .65, ochre);
  content += `<g>${vine}</g><g transform="translate(${n(width)} 0) scale(-1 1)">${vine}</g>`;
  const petals = [0, 72, 144, 216, 288].map(turn => `<path transform="rotate(${turn})" d="M0 0C-3.4-2-3.6-6 0-6.8C3.6-6 3.4-2 0 0Z" fill="${rose}" opacity=".86"/>`).join('');
  const bloom = `<path d="M18 18C30 9 42 15.5 54 12.4C60 10.8 58 7.8 55.2 9.6M18 18C9 30 15.5 40 12.2 49C10.8 53 8.6 51.6 9.8 49.8" fill="none" stroke="${olive}" stroke-width=".45" stroke-linecap="round"/>` +
    leaf(27, 12.8, -8, .95, olive) + leaf(40, 13.8, 26, .75, ochre) + leaf(12.8, 27, 98, .95, olive) + leaf(13.8, 40, 64, .75, ochre) +
    `<g transform="translate(17.6 17.6) rotate(-45)">${petals}<circle r="2.1" fill="${ochre}"/><circle r=".9" fill="#6e4a14"/></g>`;
  content += `<g>${bloom}</g><g transform="translate(${n(width)} 0) scale(-1 1)">${bloom}</g>`;
  return svg(width, height, content);
}

/** Frame and paper of a vintage template, drawn for a canvas of the given millimetres. Other templates: nothing. */
export function certificateOrnament(template: string, width: number, height: number, id: string): string {
  switch (template) {
    case 'pergamena': return parchment(width, height, id);
    case 'filigrana': return guilloche(width, height, id);
    case 'velluto': return velvet(width, height, id);
    case 'liberty': return nouveau(width, height, id);
    default: return '';
  }
}

/** Seal behind the artist's initials on the vintage templates. */
export function certificateSeal(template: string, id: string): string {
  const circle = (r: number, fill: string, stroke: string, width: number, extra = '', cy = 50) =>
    `<circle cx="50" cy="${cy}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${width}" ${extra}/>`;
  if (template === 'pergamena') {
    const tail = '<path d="M36 60L21 97L32 92L39 100L52 66Z" fill="#8c281d"/><path d="M64 60L79 97L68 92L61 100L48 66Z" fill="#a23325"/>';
    return svg(100, 100, `<defs><radialGradient id="${id}-wax" cx="38%" cy="30%" r="75%"><stop offset="0" stop-color="#cd4a39"/><stop offset=".55" stop-color="#9c261b"/><stop offset="1" stop-color="#641009"/></radialGradient></defs>` + tail +
      `<path d="${polar(50, 44, a => 39 * (1 + .042 * Math.sin(7 * a) + .028 * Math.sin(13 * a + 1) + .016 * Math.sin(3 * a + 2)))}" fill="url(#${id}-wax)"/>` +
      circle(28, `url(#${id}-wax)`, '#641009', 2.4, '', 44) + circle(25.4, 'none', '#e58a74', .8, 'opacity=".65"', 44) + circle(32.6, 'none', '#e58a74', 1.5, 'stroke-dasharray=".1 4.2" stroke-linecap="round" opacity=".7"', 44));
  }
  if (template === 'filigrana') {
    return svg(100, 100, `<path d="${rosette(50, 50, 49, 18, .13, 6, 220)}" fill="none" stroke="#1f4a3d" stroke-width=".55"/>` +
      circle(34, '#f9f5e7', '#1f4a3d', 1.4) + circle(30.5, 'none', '#93702c', .8) + circle(26, 'none', '#93702c', 1.6, 'stroke-dasharray=".1 4" stroke-linecap="round"'));
  }
  if (template === 'velluto') {
    return svg(100, 100, `<defs>${gold(`${id}-gold`, 100, 100)}</defs><path d="${polar(50, 50, a => 45.5 + 3.5 * Math.cos(32 * a), 384)}" fill="url(#${id}-gold)"/>` +
      circle(37, '#5a1329', '#fff0bd', 1.2) + circle(31.5, 'none', `url(#${id}-gold)`, 2.4, 'stroke-dasharray=".1 4.4" stroke-linecap="round"') + circle(26, 'none', `url(#${id}-gold)`, 1));
  }
  if (template === 'liberty') {
    const leaves = Array.from({ length: 14 }, (_, index) => `<path transform="rotate(${n(index * 360 / 14)} 50 50) translate(50 13) rotate(18)" d="M0 0C4-7 13-8 18-2C13 4 5 5 0 0Z" fill="${index % 2 ? '#b8822d' : '#576a3e'}"/>`).join('');
    return svg(100, 100, circle(41, '#faf5e5', '#576a3e', 1.2) + leaves + circle(27, '#faf5e5', '#b8822d', 1.4));
  }
  return '';
}
