/** Ctrl + a letter key as Windows reports it with the Thai layout on: a Thai `key`, the same `keyCode` */
const PLAIN: Record<string, string> = {
  w: 'ไ', t: 'ะ', y: 'ั', i: 'ร', p: 'ย', s: 'ห', f: 'ด', k: 'า', z: 'ผ', c: 'แ',
};

export const thaiCtrl = (letter: string) => ({
  key: PLAIN[letter],
  code: `Key${letter.toUpperCase()}`,
  keyCode: letter.toUpperCase().charCodeAt(0),
  ctrlKey: true,
});
