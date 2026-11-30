// Game worlds: the same game and the same math, in two looks. Pure data, no DOM, so the server
// (api/src) and the browser share one list.
//
//   studio  Fashion Studio, the original look: a fashion designer earning pieces to wear.
//   build   Build Crew: a construction worker earning work gear, in a site palette.
//
// A world is only a look the student picks (or the class starts on). Nothing here records or
// asks about who a student is. Add a world by adding an entry to WORLDS and, where it differs,
// to the tables below; anything a world leaves out falls back to the studio wording.

export const DEFAULT_WORLD = 'studio';

export const WORLDS = [
  {
    id: 'studio',
    name: 'Fashion Studio',
    nameEs: 'Estudio de moda',
    icon: '👗',
    blurb: 'Design outfits and earn pieces to wear.',
    blurbEs: 'Diseña ropa y gana piezas para vestir.',
    themeColor: '#6a4cff',
  },
  {
    id: 'build',
    name: 'Build Crew',
    nameEs: 'Equipo de obra',
    icon: '🏗️',
    blurb: 'Work the job site and earn gear for your builder.',
    blurbEs: 'Trabaja en la obra y gana equipo para tu constructor.',
    themeColor: '#e8711a',
  },
];
export const WORLD_IDS = WORLDS.map((w) => w.id);
export const worldById = (id) => WORLDS.find((w) => w.id === id) || WORLDS[0];

// A stored or sent world: a known id, or null (null means "follow the class").
export const cleanWorld = (v) => (typeof v === 'string' && WORLD_IDS.includes(v) ? v : null);

// Words that change with the world. [English, Spanish]. Studio wording is the original game's.
const WORDS = {
  studio: {
    currency: ['Thread', 'de hilo'],
    currencyIcon: '🧵',
    job: ['commission', 'encargo'],
    Job: ['Commission', 'Encargo'],
    place: ['studio', 'estudio'],
    maker: ['designer', 'diseñador'],
    locker: ['Wardrobe', 'Armario'],
    lockerLower: ['wardrobe', 'armario'],
    piece: ['piece', 'pieza'],
    start: ['Start designing', 'Empezar a diseñar'],
    tagline: ['Design fashion. Earn it with math.', 'Diseña moda. Gánala con matemáticas.'],
  },
  build: {
    currency: ['Bolts', 'tornillos'],
    currencyIcon: '🔩',
    job: ['job', 'trabajo'],
    Job: ['Job', 'Trabajo'],
    place: ['job site', 'obra'],
    maker: ['builder', 'constructor'],
    locker: ['Gear locker', 'Casillero'],
    lockerLower: ['gear locker', 'casillero'],
    piece: ['gear', 'equipo'],
    start: ['Start building', 'Empezar a construir'],
    tagline: ['Build big. Earn your gear with math.', 'Construye en grande. Gana tu equipo con matemáticas.'],
  },
};

// word(world, key) is the English word; word(world, key, true) the Spanish one.
export function word(world, key, es = false) {
  const w = WORDS[world]?.[key] ?? WORDS.studio[key];
  if (w === undefined) return key;
  return Array.isArray(w) ? w[es ? 1 : 0] : w;
}

// The home screen's game areas. The area ids are the server's (they steer which kind of problem
// comes next), so every world keeps the same three.
const TILES = {
  studio: { jewelry: ['💎', 'Jewelry Bench'], fabric: ['✂️', 'Pattern Table'], runway: ['✨', 'Runway'], locker: ['👗', 'Wardrobe'] },
  build: { jewelry: ['🔧', 'Tool Bench'], fabric: ['📐', 'Blueprint Table'], runway: ['🏗️', 'Job Site'], locker: ['🦺', 'Gear Locker'] },
};
export const tile = (world, id) => (TILES[world] || TILES.studio)[id] || TILES.studio[id];

// Where pieces are worn, as each world names the spots.
const SLOT_NAMES = {
  build: {
    head: 'Hard hats and caps',
    neck: 'Badges and whistles',
    scarf: 'Bandanas and scarves',
    top: 'Tees',
    dress: 'Coveralls',
    outer: 'Jackets and shirts',
    cape: 'Rain gear',
    wrist: 'Watches and gloves',
    bag: 'Tool bags and belts',
    shoes: 'Boots and sneakers',
  },
};
export const slotName = (world, slot, fallback) => SLOT_NAMES[world]?.[slot] || fallback;

// Build Crew names (and art) for every piece. Same ids, same order and colours, so a student who
// switches worlds keeps everything they earned. art: the drawing in avatar.js to use instead of the
// piece's own (an id in avatar.js's BUILD_ART, or another piece's id); leave it out to keep the art.
export const BUILD_GEAR = {
  // skill pieces
  'basic-tee': { name: 'Crew Tee' },
  'fraction-jacket': { name: 'Fraction Work Jacket' },
  'gala-gown': { name: 'Work Coveralls', art: 'coveralls' },
  'ratio-pearls': { name: 'Ratio Tape Lanyard', art: 'lanyard' },
  'sale-scarf': { name: 'Sale-Day Bandana' },
  'couture-cape': { name: 'Storm Poncho', art: 'poncho' },
  'crystal-crown': { name: 'Gold Hard Hat', art: 'gold-hardhat' },
  // reward pieces
  'sun-hat': { name: 'Full-Brim Hard Hat', art: 'hardhat-brim' },
  'crossbody-bag': { name: 'Tool Pouch', art: 'tool-pouch' },
  'high-tops': { name: 'High-Top Sneakers' },
  'heart-locket': { name: 'Crew ID Badge', art: 'id-badge' },
  'denim-jacket': { name: 'Denim Jacket' },
  'friendship-bracelets': { name: 'Rubber Wristbands' },
  'silk-neckerchief': { name: 'Work Bandana' },
  'bucket-hat': { name: 'Bucket Hat' },
  'tote-bag': { name: 'Canvas Tool Bag' },
  'ankle-boots': { name: 'Work Boots', art: 'work-boots' },
  'bead-necklace': { name: 'Safety Whistle', art: 'whistle' },
  cardigan: { name: 'Flannel Work Shirt', art: 'flannel' },
  'smart-watch': { name: 'Smart Watch' },
  'baseball-cap': { name: 'Crew Cap' },
  backpack: { name: 'Backpack' },
  'ballet-flats': { name: 'Steel-Toe Boots', art: 'work-boots' },
  'chain-necklace': { name: 'Dog Tag Chain' },
  'varsity-jacket': { name: 'Varsity Jacket' },
  bangles: { name: 'Work Gloves', art: 'gloves' },
  'knit-scarf': { name: 'Striped Knit Scarf' },
  'flower-crown': { name: 'Headlamp Hard Hat', art: 'hardhat-lamp' },
  'mini-purse': { name: 'Tool Belt', art: 'tool-belt' },
  'platform-sandals': { name: 'Mud Boots', art: 'rain-boots' },
  choker: { name: 'Ear Defenders', art: 'ear-defenders' },
  blazer: { name: "Foreman's Jacket" },
  'bow-clip': { name: 'Sticker Hard Hat', art: 'hardhat-sticker' },
  'rain-boots': { name: 'Rain Boots' },
  'puffer-vest': { name: 'Puffer Vest' },
  'knit-beanie': { name: 'Knit Beanie' },
  'street-sneakers': { name: 'Street Sneakers' },
  'gala-clutch': { name: 'Lunch Box', art: 'lunch-box' },
  'opal-pendant': { name: 'Gold Whistle', art: 'whistle' },
  'neon-jacket': { name: 'Hi-Vis Jacket', art: 'hivis-jacket' },
  'charm-bracelet': { name: 'Sport Watch', art: 'smart-watch' },
  'moonsilk-stole': { name: 'Neck Gaiter', art: 'neck-gaiter' },
  'reading-satchel': { name: 'Blueprint Tube', art: 'blueprint-tube' },
  'starlit-tiara': { name: "Foreman's Hard Hat", art: 'hardhat' },
};

// A piece's name in a world. id may be a colour version ("sun-hat~teal"); colourName names the colour.
export function gearName(world, id, studioName, colourName = null) {
  if (world !== 'build' || typeof id !== 'string') return studioName;
  const base = BUILD_GEAR[id.split('~')[0]];
  if (!base) return studioName;
  return colourName ? `${base.name}, ${colourName}` : base.name;
}
