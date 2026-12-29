/**
 * Whether a shortcut's letter was pressed, whatever the keyboard layout. With a Thai layout `key` is a
 * Thai character but `keyCode` is still the letter's. Not `code`: that is the position on the keyboard,
 * which holds another letter on AZERTY or Dvorak. AltGr (reported as Ctrl+Alt) types characters.
 */
export function isKey(e: Pick<KeyboardEvent, 'key' | 'keyCode' | 'altKey'>, letter: string): boolean {
  return e.key.toLowerCase() === letter || (!e.altKey && e.keyCode === letter.toUpperCase().charCodeAt(0));
}
