// The welcome page's celebration: three designers on a runway, twinkling stars in the sky, and a
// shower of sparkles. Decoration only: nothing is sent to the server and nothing is stored.
// Skipped motion when the device asks for less.
import { drawAvatar } from '/avatar.js';

const still = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const rnd = (a, b) => a + Math.random() * (b - a);
const COLORS = ['#ffb800', '#6a4cff', '#24c6a0', '#4aa8ff', '#ff7a59', '#ff5fa8'];

// Three designers with mixed looks, so every student can see themselves on the runway.
const DESIGNERS = [
  {
    look: { skin: 'tone15', face: 'round', eyes: 'round', eyeColor: 'dark-brown', brows: 'straight', hair: 'short-coils', hairColor: 'black', style: 'hoodie', styleColor: 'teal', details: [], wear: ['varsity-jacket', 'high-tops', 'smart-watch'] },
  },
  {
    look: { skin: 'tone06', face: 'oval', eyes: 'almond', eyeColor: 'violet', brows: 'soft-arch', hair: 'pixie', hairColor: 'blue', style: 'kimono-jacket', styleColor: 'sapphire', glasses: 'round', details: [], wear: ['crystal-crown', 'couture-cape', 'street-sneakers'] },
    star: true,
  },
  {
    look: { skin: 'tone10', face: 'heart', eyes: 'hooded', eyeColor: 'amber', brows: 'angled', headwear: 'turban', headColor: 'saffron', style: 'dashiki-modern', styleColor: 'emerald', details: [], wear: ['backpack', 'bangles', 'ankle-boots'] },
  },
];

function designers() {
  const box = document.getElementById('models');
  if (!box) return;
  for (const [i, d] of DESIGNERS.entries()) {
    const fig = document.createElement('div');
    fig.className = `model m${i + 1}${d.star ? ' star' : ''}`;
    fig.append(drawAvatar(d.look, d.look.wear, { label: '' }));
    box.append(fig);
  }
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

designers();
sky();
if (!still) {
  const again = document.getElementById('celebrate');
  if (again) {
    again.hidden = false;
    again.addEventListener('click', celebrate);
  }
  setTimeout(celebrate, 350);
}
