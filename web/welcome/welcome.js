// The welcome page's celebration: designers taking turns on a runway, twinkling stars in the sky, and a
// shower of sparkles. Decoration only: nothing is sent to the server and nothing is stored.
// Skipped motion when the device asks for less.
import { drawAvatar } from '/avatar.js';

const still = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const rnd = (a, b) => a + Math.random() * (b - a);
const COLORS = ['#ffb800', '#6a4cff', '#24c6a0', '#4aa8ff', '#ff7a59', '#ff5fa8'];

// The runway cast: designers with a wide range of skin tones, hair textures, eye shapes and
// head coverings, drawn with the game's own avatar art. Outfits stay gender neutral. Three walk at
// a time, a fresh three on each visit, and they take turns every few seconds.
const L = (look) => ({ face: 'oval', eyes: 'almond', eyeColor: 'brown', brows: 'soft-arch', nose: 'small', lips: 'medium', lipColor: 'natural', hair: 'short-coils', hairColor: 'black', headwear: 'none', headColor: 'teal', glasses: 'none', earrings: 'none', details: [], ...look });
export const CAST = [
  L({ skin: 'tone15', face: 'round', eyes: 'round', eyeColor: 'dark-brown', brows: 'straight', nose: 'wide', lips: 'full', hair: 'short-coils', style: 'hoodie', styleColor: 'teal', wear: ['varsity-jacket', 'high-tops', 'smart-watch'] }),
  L({ skin: 'tone06', eyes: 'almond', eyeColor: 'violet', hair: 'pixie', hairColor: 'blue', glasses: 'round', style: 'kimono-jacket', styleColor: 'sapphire', wear: ['crystal-crown', 'couture-cape', 'street-sneakers'] }),
  L({ skin: 'tone10', face: 'heart', eyes: 'hooded', eyeColor: 'amber', brows: 'angled', headwear: 'turban', headColor: 'saffron', style: 'dashiki-modern', styleColor: 'emerald', wear: ['backpack', 'bangles', 'ankle-boots'] }),
  L({ skin: 'tone02', face: 'long', eyes: 'round', eyeColor: 'green', hair: 'waves', hairColor: 'auburn', details: ['freckles'], style: 'overalls', styleColor: 'saffron', wear: ['bucket-hat', 'rain-boots', 'tote-bag'] }),
  L({ skin: 'tone19', face: 'square', eyes: 'almond', eyeColor: 'dark-brown', nose: 'rounded', lips: 'full', hair: 'locs', hairColor: 'dark-brown', style: 'hoodie', styleColor: 'ink', wear: ['neon-jacket', 'street-sneakers', 'chain-necklace'] }),
  L({ skin: 'tone07', eyes: 'monolid', eyeColor: 'dark-brown', brows: 'straight', hair: 'bob', hairColor: 'black', style: 'ao-dai-modern', styleColor: 'teal', wear: ['denim-jacket', 'high-tops', 'crossbody-bag'] }),
  L({ skin: 'tone12', face: 'oval', eyes: 'almond', eyeColor: 'hazel', headwear: 'hijab', headColor: 'violet', style: 'kaftan-modern', styleColor: 'sapphire', wear: ['ankle-boots', 'smart-watch', 'tote-bag'] }),
  L({ skin: 'tone17', face: 'diamond', eyes: 'upturned', eyeColor: 'brown', nose: 'button', hair: 'box-braids', earrings: 'studs', style: 'hoodie', styleColor: 'coral', wear: ['puffer-vest', 'high-tops', 'friendship-bracelets'] }),
  L({ skin: 'tone01', face: 'long', eyes: 'downturned', eyeColor: 'blue', hair: 'ponytail', hairColor: 'platinum', style: 'studio', styleColor: 'saffron', wear: ['basic-tee', 'baseball-cap', 'high-tops', 'backpack'] }),
  L({ skin: 'tone13', eyes: 'almond', eyeColor: 'brown', hair: 'curls', hairColor: 'dark-brown', details: ['vitiligo'], style: 'kimono-jacket', styleColor: 'ruby', wear: ['street-sneakers', 'knit-scarf'] }),
  L({ skin: 'tone05', face: 'round', eyes: 'monolid', eyeColor: 'dark-brown', brows: 'rounded', hair: 'close-crop', glasses: 'rectangle', style: 'kurta-jeans', styleColor: 'saffron', wear: ['ankle-boots', 'bead-necklace', 'backpack'] }),
  L({ skin: 'tone20', face: 'round', eyes: 'round', eyeColor: 'amber', nose: 'wide', lips: 'full', hair: 'afro', style: 'hoodie', styleColor: 'violet', wear: ['denim-jacket', 'rain-boots', 'crossbody-bag'] }),
  L({ skin: 'tone11', face: 'heart', eyes: 'almond', eyeColor: 'dark-brown', headwear: 'head-wrap', headColor: 'coral', style: 'huipil-modern', styleColor: 'teal', wear: ['street-sneakers', 'bangles'] }),
  L({ skin: 'tone09', eyes: 'hooded', eyeColor: 'dark-brown', brows: 'angled', hair: 'twists', style: 'dashiki-modern', styleColor: 'sapphire', wear: ['blazer', 'high-tops', 'smart-watch'] }),
  L({ skin: 'tone04', face: 'square', eyes: 'upturned', eyeColor: 'gray', hair: 'curls', hairColor: 'red', details: ['freckles'], style: 'hoodie', styleColor: 'emerald', wear: ['knit-beanie', 'ankle-boots', 'friendship-bracelets'] }),
  L({ skin: 'tone16', face: 'diamond', eyes: 'almond', eyeColor: 'gold', hair: 'bantu-knots', earrings: 'hoops', style: 'kaftan-modern', styleColor: 'saffron', wear: ['crystal-crown', 'platform-sandals'] }),
  L({ skin: 'tone08', eyes: 'round', eyeColor: 'brown', hair: 'long-straight', hairColor: 'dark-brown', style: 'kurta-jeans', styleColor: 'emerald', wear: ['puffer-vest', 'street-sneakers', 'chain-necklace'] }),
  L({ skin: 'tone14', face: 'oval', eyes: 'hooded', eyeColor: 'dark-brown', nose: 'rounded', hair: 'cornrows', style: 'studio', styleColor: 'teal', wear: ['basic-tee', 'varsity-jacket', 'high-tops', 'gala-clutch'] }),
  L({ skin: 'tone03', eyes: 'monolid', eyeColor: 'dark-brown', hair: 'space-buns', hairColor: 'teal', glasses: 'round', style: 'kimono-jacket', styleColor: 'violet', wear: ['couture-cape', 'rain-boots'] }),
  L({ skin: 'tone18', face: 'long', eyes: 'almond', eyeColor: 'brown', headwear: 'gele', headColor: 'emerald', style: 'dashiki-modern', styleColor: 'saffron', wear: ['ankle-boots', 'bead-necklace'] }),
];

const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
let queue = shuffle([...CAST.keys()]);
const nextLook = () => {
  if (!queue.length) queue = shuffle([...CAST.keys()]).filter((i) => !onStage.includes(i));
  return queue.shift();
};
const onStage = [];

function paint(fig, i) {
  fig.replaceChildren(drawAvatar(CAST[i], CAST[i].wear, { label: '' }));
}

function designers() {
  const box = document.getElementById('models');
  if (!box) return [];
  const figs = [];
  for (let s = 0; s < 3; s++) {
    const fig = document.createElement('div');
    fig.className = `model m${s + 1}${s === 1 ? ' star' : ''}`;
    onStage[s] = nextLook();
    paint(fig, onStage[s]);
    box.append(fig);
    figs.push(fig);
  }
  return figs;
}

// One designer steps off and a new one steps on, taking turns across the three spots.
function swap(figs, s) {
  const fig = figs[s];
  const i = nextLook();
  onStage[s] = i;
  if (still) return paint(fig, i);
  fig.classList.add('leaving');
  setTimeout(() => {
    paint(fig, i);
    fig.classList.remove('leaving');
    fig.classList.add('arriving');
    setTimeout(() => fig.classList.remove('arriving'), 600);
  }, 450);
}

function rotate(figs) {
  if (!figs.length) return;
  const more = document.getElementById('more');
  if (more) {
    more.hidden = false;
    more.addEventListener('click', () => figs.forEach((_, s) => swap(figs, s)));
  }
  if (still) return; // with less motion asked for, the cast changes only on the button
  let turn = 0;
  setInterval(() => {
    if (document.hidden) return;
    swap(figs, [0, 2, 1][turn++ % 3]);
  }, 3500);
}

// Stars scattered in the background. They twinkle unless the device asks for less motion.
function sky() {
  const box = document.getElementById('sky');
  if (!box) return;
  const shapes = ['✦', '✧', '★', '·'];
  for (let i = 0; i < 26; i++) {
    const s = document.createElement('span');
    s.textContent = shapes[i % shapes.length];
    s.style.left = `${rnd(2, 98)}%`;
    s.style.top = `${rnd(2, 96)}%`;
    s.style.color = COLORS[i % COLORS.length];
    s.style.setProperty('--size', `${rnd(10, 26)}px`);
    s.style.animationDelay = `${rnd(-3, 0)}s`;
    s.style.animationDuration = `${rnd(2.2, 4)}s`;
    box.append(s);
  }
}

// A shower of stars and sparkles from the top of the screen, then removed.
function celebrate() {
  if (still) return;
  const layer = document.createElement('div');
  layer.className = 'fx';
  layer.setAttribute('aria-hidden', 'true');
  const shapes = ['★', '✦', '✧', '✶', '●', '▲'];
  for (let i = 0; i < 48; i++) {
    const bit = document.createElement('span');
    bit.className = 'confetti';
    bit.textContent = shapes[i % shapes.length];
    bit.style.left = `${rnd(0, 100)}vw`;
    bit.style.color = COLORS[i % COLORS.length];
    bit.style.setProperty('--dx', `${rnd(-70, 70)}px`);
    bit.style.setProperty('--spin', `${rnd(-540, 540)}deg`);
    bit.style.setProperty('--size', `${rnd(14, 28)}px`);
    bit.style.animationDuration = `${rnd(1.8, 2.8)}s`;
    bit.style.animationDelay = `${rnd(0, 0.9)}s`;
    layer.append(bit);
  }
  document.body.append(layer);
  setTimeout(() => layer.remove(), 4200);
}

rotate(designers());
sky();
if (!still) {
  const again = document.getElementById('celebrate');
  if (again) {
    again.hidden = false;
    again.addEventListener('click', celebrate);
  }
  setTimeout(celebrate, 350);
}
