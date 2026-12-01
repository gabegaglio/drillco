// Vault notes are served by SilverBullet on the LAN; SilverBullet page URLs are the vault path without .md
export const NOTES_BASE = 'https://notes.lan/';
export const noteUrl = (path: string) => NOTES_BASE + path.replace(/\.md$/, '');
// The public GitHub Pages build sets VITE_PUBLIC=1: notes.lan is unreachable from outside the LAN
export const SHOW_VAULT = import.meta.env.VITE_PUBLIC !== '1';
