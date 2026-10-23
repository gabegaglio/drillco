// Vault notes are served by SilverBullet on the LAN; SilverBullet page URLs are the vault path without .md
export const NOTES_BASE = 'https://notes.lan/';
export const noteUrl = (path: string) => NOTES_BASE + path.replace(/\.md$/, '');
