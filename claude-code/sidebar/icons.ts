/**
 * The icons of `ui/components/Icons.tsx` as SVG text, because a mod cannot load React or image files.
 * Only the desktop app draws them. Elsewhere `kit.ts` draws the glyph that stands beside each one.
 */
import type { StandardStatus } from '../../server/task-status';
import type { TaskStatus, WorkerProvider } from '../../ui/types';

export interface Icon {
  glyph: string;
  source: string;
}

// An SVG is drawn as a picture and cannot follow the theme, so these read on light and dark alike.
const GREY = '#8b8f9a';
const FAINT = '#8b8f9a55';
const BLUE = '#4f73e8';
const GREEN = '#26a55c';
const YELLOW = '#e0a92e';
const RED = '#e5484d';
const PURPLE = '#8f6df0';

const svg = (box: number, body: string, size = 14) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${box} ${box}" fill="none">${body}</svg>`;

const line = (body: string, color = GREY) =>
  svg(16, `<g stroke="${color}" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">${body}</g>`);

const icon = (glyph: string, source: string): Icon => ({ glyph, source });

const PR = '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6a2 2 0 0 0-2-2H8"/>';
const PR_MERGED = '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="11.5" r="1.5"/><path d="M4.5 5v6M6 3.5h2.5a3 3 0 0 1 3 3V10"/>';

export const ICONS = {
  logo: icon('⛓', svg(24, `<g stroke="${GREY}" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="4.5" cy="4.5" r="2.3"/><path d="M6.4 5.8c2.5.9 4.4 2.5 5.6 5M12 10.8v6.6M12 10.8h6.4M12 14.1h6.4M12 17.4h6.4"/><circle cx="19.5" cy="10.8" r="1.7"/><circle cx="19.5" cy="14.1" r="1.7"/><circle cx="19.5" cy="17.4" r="1.7"/></g>`, 16)),
  tasks: icon('', line('<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5.5 6h5M5.5 8.5h5M5.5 11h3"/>')),
  agents: icon('', line('<rect x="3" y="4.5" width="10" height="8" rx="2.2"/><path d="M8 2v2.5M6 8.5h.01M10 8.5h.01M6 10.5h4"/>')),
  inbox: icon('', line('<path d="M2.5 9l1.8-5.5h7.4L13.5 9v3.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V9z"/><path d="M2.5 9h3l1 1.8h3L10.5 9h3"/>')),
  prs: icon('', line(PR)),
  files: icon('', line('<path d="M9.5 2H4.5a1.5 1.5 0 0 0-1.5 1.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V5.5L9.5 2z"/><path d="M9.5 2v3.5H13"/>')),
  settings: icon('', line('<circle cx="8" cy="8" r="2.2"/><path d="M8 2v1.5M8 12.5V14M2 8h1.5M12.5 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1"/>')),
  filter: icon('≡', line('<path d="M2.5 4h11M4.5 8h7M6.5 12h3"/>')),
  plus: icon('+', line('<path d="M8 3v10M3 8h10"/>')),
  close: icon('×', line('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>')),
  more: icon('⋯', line('<path d="M3.5 8h.01M8 8h.01M12.5 8h.01"/>')),
  down: icon('▾', line('<path d="M4.5 6.5L8 10l3.5-3.5"/>')),
  right: icon('▸', line('<path d="M6.5 4.5L10 8l-3.5 3.5"/>')),
  prOpen: icon('⇄', line(PR, GREEN)),
  prClosed: icon('⇄', line(PR, RED)),
  prMerged: icon('⇄', line(PR_MERGED, PURPLE)),
  user: icon('●', line('<circle cx="8" cy="5.2" r="2.6"/><path d="M3.4 13.6c.7-2.6 2.5-3.9 4.6-3.9s3.9 1.3 4.6 3.9"/>')),
} as const;

const ring = (color: string, more = '') => svg(14, `<circle cx="7" cy="7" r="5.5" stroke="${color}" stroke-width="1.45"${more}/>`);
const inRing = (color: string, body: string) => svg(14, `<circle cx="7" cy="7" r="5.5" stroke="${color}" stroke-width="1.45"/>${body}`);
const onDisc = (color: string, path: string) =>
  svg(14, `<circle cx="7" cy="7" r="6" fill="${color}"/><path d="${path}" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`);

const STATUS_SVG: Record<StandardStatus, string> = {
  backlog: ring(GREY, ' stroke-dasharray="1.4 2.056"'),
  todo: ring(GREY),
  in_progress: inRing(YELLOW, `<path d="M7 3.8A3.2 3.2 0 0 1 7 10.2V3.8Z" fill="${YELLOW}"/>`),
  in_review: inRing(GREEN, `<path d="M7 3.8A3.2 3.2 0 1 1 3.8 7H7V3.8Z" fill="${GREEN}"/>`),
  staging: inRing(GREEN, `<path d="M4 7l2 2 4-4" stroke="${GREEN}" stroke-width="1.4" stroke-linejoin="round"/>`),
  done: onDisc(BLUE, 'M4.35 7.25L6.1 9L9.7 5.2'),
  canceled: onDisc(GREY, 'M4.85 4.85L9.15 9.15M9.15 4.85L4.85 9.15'),
};
const WAITING_SVG = inRing(YELLOW, `<circle cx="7" cy="7" r="2.4" fill="${YELLOW}"/>`);
const CUSTOM_SVG = svg(14, `<path d="M7 1.5 12.5 7 7 12.5 1.5 7Z" stroke="${GREY}" stroke-width="1.4" stroke-linejoin="round"/>`);

export const statusSvg = (status: TaskStatus, waiting: boolean): string =>
  waiting ? WAITING_SVG : (STATUS_SVG[status as StandardStatus] ?? CUSTOM_SVG);

const bars = (on: number) =>
  svg(14, [[1.5, 7.6, 4.2], [5.75, 5, 6.8], [10, 2.4, 9.4]].map(([x, y, h], i) =>
    `<rect x="${x}" y="${y}" width="2.3" height="${h}" rx=".65" fill="${i < on ? GREY : FAINT}"/>`).join(''), 13);

export const PRIORITY_SVG = {
  Urgent: svg(14, `<rect x="1" y="1" width="12" height="12" rx="3" fill="${GREY}"/><rect x="6.35" y="3.5" width="1.3" height="4.4" rx=".65" fill="#fff"/><circle cx="7" cy="9.8" r=".8" fill="#fff"/>`, 13),
  High: bars(3),
  Medium: bars(2),
  Low: bars(1),
  none: svg(14, [1.3, 5.8, 10.3].map((x) => `<rect x="${x}" y="6.3" width="2.4" height="1.4" rx=".5" fill="${FAINT}"/>`).join(''), 13),
} as const;

// `ui/assets/agent-icons/`, with the blurred colors of Antigravity reduced to one gradient.
const BRANDS: Record<WorkerProvider, string> = {
  claude: svg(24, '<path fill="#D97757" fill-rule="evenodd" clip-rule="evenodd" d="M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z"/>', 16),
  codex: svg(24, '<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="12" x2="12" y1="3" y2="21"><stop stop-color="#B1A7FF"/><stop offset=".5" stop-color="#7A9DFF"/><stop offset="1" stop-color="#3941FF"/></linearGradient></defs><path fill="url(#g)" d="M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z"/>', 16),
  droid: svg(24, `<path fill="${GREY}" fill-rule="evenodd" clip-rule="evenodd" d="M8.13 1.52L8.69 1.66L9.03 1.99L9.98 3.73L10.24 3.93L14.11 2.03L15.43 1.67L16.38 1.71L16.85 2.03L17.00 2.64L16.81 3.68L16.39 4.80L16.47 5.06L18.97 5.83L20.71 6.53L21.83 7.21L22.37 7.83L22.49 8.34L22.20 8.86L21.51 9.38L20.25 9.99L20.07 10.25L21.31 12.60L22.03 14.31L22.35 15.60L22.22 16.56L21.83 16.91L21.31 17.00L20.31 16.81L19.23 16.40L18.97 16.45L18.02 19.40L17.51 20.62L16.81 21.81L16.21 22.37L15.69 22.50L15.17 22.23L14.65 21.56L14.01 20.27L13.70 20.08L11.41 21.31L9.72 22.02L8.34 22.36L7.39 22.20L7.04 21.74L7.01 21.31L7.21 20.27L7.58 19.23L7.55 18.98L4.60 18.02L3.01 17.33L2.19 16.81L1.56 16.04L1.52 15.60L1.86 15.09L2.72 14.48L3.68 14.05L3.92 13.79L2.03 9.89L1.68 8.60L1.73 7.57L2.03 7.17L2.55 7.01L3.15 7.06L4.80 7.59L5.06 7.52L5.83 5.02L6.53 3.29L7.22 2.16L7.70 1.69Z M13.79 3.48L11.89 4.11L10.82 4.63L10.49 4.97L12.03 10.16L12.23 10.33L12.49 10.17L13.01 9.04L14.22 6.15L14.76 4.54L14.86 3.85L14.76 3.59L14.31 3.42Z M7.91 4.10L7.39 4.49L6.86 5.32L6.18 6.93L5.92 8.00L6.04 8.17L10.55 10.59L10.93 10.68L11.06 10.50L10.95 10.07L9.21 5.80L8.34 4.29Z M16.03 5.91L15.85 6.01L13.44 10.50L13.29 10.85L13.44 11.06L14.39 10.78L17.82 9.38L19.21 8.69L19.85 8.17L19.89 7.91L19.75 7.65L19.01 7.05L17.50 6.34Z M3.85 9.12L3.59 9.24L3.44 9.55L3.57 10.68L4.28 12.49L4.88 13.48L10.16 11.98L10.32 11.80L10.24 11.57L9.88 11.37L7.11 10.16L4.75 9.29Z M18.97 10.49L13.87 12.02L13.68 12.32L13.82 12.49L17.85 14.22L19.40 14.75L20.27 14.83L20.44 14.73L20.56 14.39L20.46 13.44L19.58 11.22L19.23 10.60Z M10.50 12.92L5.37 15.00L4.25 15.69L4.09 15.95L4.15 16.21L4.76 16.81L5.72 17.33L7.56 18.03L8.00 18.09L8.18 17.94L10.63 13.36L10.68 13.10Z M13.10 13.30L12.91 13.53L13.09 14.05L15.00 18.62L15.69 19.75L15.95 19.90L16.29 19.79L16.81 19.23L17.50 17.89L18.02 16.46L18.06 15.95Z M11.71 13.67L11.53 13.79L10.85 15.28L9.46 18.72L9.12 20.10L9.38 20.50L9.98 20.56L11.16 20.27L12.78 19.58L13.51 19.06L11.98 13.88Z"/>`, 16),
  pi: svg(24, `<g stroke="${GREY}" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="2.5" width="19" height="19" rx="5" stroke-width="1.5"/><path d="M6.8 8.5h10.4M9.6 8.5v7.6c0 .8-.5 1.4-1.3 1.4M14.4 8.5v6.4c0 1.3.7 2.1 1.9 2.1" stroke-width="1.8"/></g>`, 16),
  antigravity: svg(24, '<defs><linearGradient id="g" x1="0" x2="1" y1="1" y2="0"><stop stop-color="#3186FF"/><stop offset=".4" stop-color="#00B95C"/><stop offset=".65" stop-color="#FFC020"/><stop offset="1" stop-color="#FC413D"/></linearGradient></defs><path fill="url(#g)" d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"/>', 16),
};

export const brandSvg = (provider: WorkerProvider): string => BRANDS[provider] ?? BRANDS.antigravity;
