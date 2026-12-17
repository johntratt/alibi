/**
 * Fonts a stock install of each OS has. With the Fonts shield, pages can only find these (plus
 * their own web fonts and the generic families); anything else the user installed (Office, Adobe,
 * design tools) looks absent. Names are lowercase family names.
 */
const WINDOWS = [
  'arial', 'arial black', 'bahnschrift', 'calibri', 'cambria', 'cambria math', 'candara', 'cascadia code', 'cascadia mono',
  'comic sans ms', 'consolas', 'constantia', 'corbel', 'courier new', 'ebrima', 'franklin gothic medium', 'gabriola',
  'franklin gothic', 'simsun-extg', 'gadugi', 'georgia', 'holomdl2 assets', 'impact', 'ink free', 'javanese text', 'leelawadee ui', 'lucida console',
  'lucida sans unicode', 'malgun gothic', 'marlett', 'microsoft himalaya', 'microsoft jhenghei', 'microsoft jhenghei ui',
  'microsoft new tai lue', 'microsoft phagspa', 'microsoft sans serif', 'microsoft tai le', 'microsoft yahei',
  'microsoft yahei ui', 'microsoft yi baiti', 'mingliu-extb', 'pmingliu-extb', 'mingliu_hkscs-extb', 'mingliu_mscs-extb', 'mongolian baiti',
  'ms gothic', 'ms pgothic', 'ms ui gothic', 'mv boli', 'myanmar text', 'nirmala ui', 'nirmala text', 'palatino linotype',
  'segoe fluent icons', 'segoe mdl2 assets', 'segoe print', 'segoe script', 'segoe ui', 'segoe ui emoji',
  'segoe ui historic', 'segoe ui symbol', 'segoe ui variable', 'simsun', 'nsimsun', 'simsun-extb', 'sitka', 'sylfaen',
  'symbol', 'tahoma', 'times new roman', 'trebuchet ms', 'verdana', 'webdings', 'wingdings', 'yu gothic', 'yu gothic ui',
  'sans serif collection', 'courier', 'modern', 'roman', 'script', 'fixedsys', 'system', 'terminal', 'small fonts',
  'ms sans serif', 'ms serif',
];
const MACOS = [
  'american typewriter', 'andale mono', 'arial', 'arial black', 'arial hebrew', 'arial narrow', 'arial rounded mt bold',
  'arial unicode ms', 'avenir', 'avenir next', 'avenir next condensed', 'baskerville', 'big caslon', 'bodoni 72',
  'bodoni 72 oldstyle', 'bodoni 72 smallcaps', 'bradley hand', 'brush script mt', 'chalkboard', 'chalkboard se',
  'chalkduster', 'charter', 'cochin', 'comic sans ms', 'copperplate', 'courier', 'courier new', 'didot', 'din alternate',
  'din condensed', 'futura', 'geneva', 'georgia', 'gill sans', 'helvetica', 'helvetica neue', 'herculanum', 'hoefler text',
  'impact', 'lucida grande', 'luminari', 'marker felt', 'menlo', 'monaco', 'noteworthy', 'optima', 'palatino', 'papyrus',
  'phosphate', 'rockwell', 'savoye let', 'sf pro', 'sf pro text', 'sf pro display', 'sf pro rounded', 'sf mono', 'sf compact',
  'new york', 'signpainter', 'skia', 'snell roundhand', 'tahoma', 'times', 'times new roman', 'trattatello', 'trebuchet ms',
  'verdana', 'webdings', 'wingdings', 'wingdings 2', 'wingdings 3', 'zapfino', 'apple color emoji', 'apple sd gothic neo',
  'apple symbols', 'apple braille', 'apple chancery', 'hiragino sans', 'hiragino kaku gothic pron', 'hiragino mincho pron',
  'hiragino maru gothic pron', 'pingfang sc', 'pingfang tc', 'pingfang hk', 'heiti sc', 'heiti tc', 'songti sc', 'songti tc',
  'stheiti', 'kohinoor devanagari', 'kohinoor bangla', 'kohinoor telugu', 'thonburi', 'geeza pro', 'al nile', 'damascus',
  'mshtakan', 'kailasa', 'sukhumvit set', 'academy engraved let', 'al bayan', 'al tarikh', 'athelas', 'ayuthaya',
  'bangla mn', 'bangla sangam mn', 'baghdad', 'beirut', 'bodoni ornaments', 'corsiva hebrew', 'devanagari mt',
  'devanagari sangam mn', 'diwan kufi', 'diwan thuluth', 'euphemia ucas', 'farah', 'farisi', 'gujarati mt',
  'gujarati sangam mn', 'gurmukhi mn', 'gurmukhi mt', 'gurmukhi sangam mn', 'iowan old style', 'itf devanagari', 'kefa',
  'khmer mn', 'khmer sangam mn', 'krungthep', 'lao mn', 'lao sangam mn', 'mishafi', 'muna', 'nadeem', 'party let',
  'plantagenet cherokee', 'raanana', 'sana', 'sathu', 'seravek', 'silom', 'sinhala mn', 'sinhala sangam mn',
  'superclarendon', 'symbol', 'tamil mn', 'tamil sangam mn', 'telugu mn', 'telugu sangam mn', 'zapf dingbats',
  'malayalam mn', 'malayalam sangam mn', 'myanmar mn', 'myanmar sangam mn', 'oriya mn', 'oriya sangam mn', 'kannada mn',
  'kannada sangam mn', 'tibetan machine uni', 'trattatello', 'mukta mahee', 'grantha sangam mn', 'stixgeneral',
  'stixsizeonesym', 'mona lisa solid itc tt',
];
const LINUX = [
  'dejavu sans', 'dejavu serif', 'dejavu sans mono', 'liberation sans', 'liberation serif', 'liberation mono',
  'liberation sans narrow', 'ubuntu', 'ubuntu mono', 'ubuntu sans', 'ubuntu sans mono', 'ubuntu condensed', 'cantarell',
  'freesans', 'freeserif', 'freemono', 'droid sans', 'droid serif', 'droid sans mono', 'droid sans fallback', 'nimbus sans',
  'nimbus sans l', 'nimbus roman', 'nimbus roman no9 l', 'nimbus mono ps', 'nimbus mono l', 'urw bookman', 'urw gothic',
  'c059', 'p052', 'z003', 'd050000l', 'standard symbols ps', 'bitstream vera sans', 'bitstream vera serif',
  'bitstream vera sans mono', 'open sans', 'carlito', 'caladea', 'arimo', 'tinos', 'cousine', 'source code pro', 'hack',
  'inter', 'fira sans', 'fira mono', 'oxygen', 'oxygen mono', 'lato', 'roboto',
];

export const FONT_BASELINES = {
  windows: { names: WINDOWS, prefixes: ['sitka ', 'segoe ui variable '] },
  macos: { names: MACOS, prefixes: [] },
  linux: { names: LINUX, prefixes: ['noto '] }, // Noto ships hundreds of per-script families
};

/** What inject.js gets: the list for the persona's OS (falls back to Windows). */
/** Fonts that come with common programs, for the site check: finding them singles a computer out. */
const ADDED_FONTS = [
  'Agency FB', 'Algerian', 'Baskerville Old Face', 'Bell MT', 'Berlin Sans FB', 'Book Antiqua', 'Bookman Old Style',
  'Calibri', 'Cascadia Code', 'Century', 'Century Gothic', 'Fira Code', 'Garamond', 'Gill Sans MT', 'Helvetica Neue',
  'JetBrains Mono', 'Minion Pro', 'Myriad Pro', 'Adobe Garamond Pro', 'Source Sans Pro', 'MS Outlook', 'Open Sans',
  'Roboto', 'Rockwell', 'Tw Cen MT', 'Ubuntu', 'Wingdings 2',
];

/** Those of `names` a stock install of `os` doesn't have. */
export function addedFonts(os, names = ADDED_FONTS) {
  const { allow, prefixes } = fontConfig(os);
  const stock = new Set(allow.map((f) => f.toLowerCase()));
  return names.filter((f) => !stock.has(f.toLowerCase()) && !(prefixes || []).some((p) => f.toLowerCase().startsWith(p.toLowerCase())));
}

export function fontConfig(os) {
  const b = FONT_BASELINES[os] || FONT_BASELINES.windows;
  return { allow: [...new Set(b.names)], prefixes: b.prefixes };
}
