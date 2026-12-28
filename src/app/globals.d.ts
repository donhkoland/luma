declare const __WEB__: boolean;
/** The companion for the iPad. __WEB__ is also true there. */
declare const __PAD__: boolean;
declare const __VERSION__: string;
declare module '*.css';
interface Window { lumaNative?: { api: any; on(name: string, f: (v: any) => void): void }; __luma?: unknown; /** Set by the page the Apps Script serves. */ LUMA_AWAY?: { worker: string; test: boolean } }
