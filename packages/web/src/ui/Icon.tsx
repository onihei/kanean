/** 線画のアイコン（16×16 の格子に描く。色は currentColor、太さは共通）。 */
const PATHS = {
  home: 'M2.5 7.2 8 2.5l5.5 4.7M4 6v7.5h8V6M6.7 13.5v-4h2.6v4',
  inbox: 'M2.5 9.5 4 3h8l1.5 6.5v3.5h-11zM2.5 9.5h3.2l1 1.6h2.6l1-1.6h3.2',
  list: 'M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01',
  pen: 'M3 13l.6-2.7 7.3-7.3a1.2 1.2 0 0 1 1.7 0l.4.4a1.2 1.2 0 0 1 0 1.7l-7.3 7.3zM9.8 4.1l2.1 2.1',
  invoice: 'M4 2.5h8v11l-1.4-1-1.3 1-1.3-1-1.3 1-1.3-1-1.4 1zM6 5.5h4M6 8h4',
  journal:
    'M3 3.2c1.8-.6 3.5-.5 5 .5 1.5-1 3.2-1.1 5-.5v9.6c-1.8-.6-3.5-.5-5 .5-1.5-1-3.2-1.1-5-.5zM8 3.7v9.6',
  ledger: 'M2.5 5h11M8 5v8.5M5 2.5h6',
  trial: 'M8 2.5v11M5 13.5h6M3 4.5h10M3 4.5 1.4 9h3.2zM13 4.5 11.4 9h3.2z',
  pl: 'M2.5 13.5h11M4.5 13.5V9M8 13.5V4.5M11.5 13.5V7',
  bs: 'M2.5 3h11v10h-11zM8 3v10M2.5 8.8H8M8 6.4h5.5',
  trend: 'M2.5 12 6 8l2.5 2.2 5-6.2M10.3 4h3.2v3.2',
  dept: 'M6 2.5h4v3H6zM2.5 10.5h4v3h-4zM9.5 10.5h4v3h-4zM8 5.5V8M4.5 10.5V8h7v2.5',
  asset: 'M2.5 3h11v7.5h-11zM5.5 13.5h5M8 10.5v3',
  closing:
    'M7 4.2h6.5M7 8.2h6.5M7 12.2h6.5M2.3 4.2l1 1 1.7-1.9M2.3 8.2l1 1L5 7.3M2.3 12.2l1 1L5 11.3',
  percent:
    'M12.5 3.5l-9 9M5 6.3a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM11 12.7a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
  yen: 'M4 2.8 8 8l4-5.2M8 8v5.4M5 8.4h6M5 10.9h6',
  send: 'M13.5 2.5 7 9M13.5 2.5 9.3 13.5 7 9 2.5 6.7z',
  gear: 'M8 10.3a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6zM8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M3.6 12.4l1.2-1.2M11.2 4.8l1.2-1.2',
  search: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.3 10.3l3.2 3.2',
  plus: 'M8 3v10M3 8h10',
  x: 'M4 4l8 8M12 4l-8 8',
  check: 'M3 8.5l3.2 3.2L13 4.8',
  down: 'M4 6l4 4 4-4',
  up: 'M4 10l4-4 4 4',
  newest: 'M8 3v10M4.5 9.5 8 13l3.5-3.5',
  oldest: 'M8 13V3M4.5 6.5 8 3l3.5 3.5',
  left: 'M10 4 6 8l4 4',
  right: 'M6 4l4 4-4 4',
  warn: 'M8 2.3 14.3 13H1.7zM8 6.5v3M8 11.3v.01',
  info: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 7.3v3.5M8 5.2v.01',
  ok: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM5.4 8.2l1.8 1.8 3.4-3.8',
  circle: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12z',
  none: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM5.6 8h4.8',
  clip: 'M12.8 7.3 8 12.1a3 3 0 0 1-4.3-4.3l5.2-5.2a2 2 0 0 1 2.9 2.9l-5.1 5.1a1 1 0 0 1-1.5-1.5l4.6-4.5',
  download: 'M8 2.5v7.3M4.8 6.8 8 10l3.2-3.2M2.8 12v1.5h10.4V12',
  upload: 'M8 10V2.7M4.8 5.7 8 2.5l3.2 3.2M2.8 12v1.5h10.4V12',
  more: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  copy: 'M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3',
  trash: 'M2.8 4.3h10.4M6.2 4.3V2.7h3.6v1.6M4 4.3l.6 9.2h6.8l.6-9.2M6.7 6.8V11M9.3 6.8V11',
  undo: 'M5.5 3 2.5 6l3 3M2.5 6h7a3.7 3.7 0 0 1 0 7.5H6',
  calendar: 'M2.5 3.8h11v9.7h-11zM2.5 6.8h11M5.3 2.3v2.6M10.7 2.3v2.6',
  filter: 'M2 3.5h12L9.5 8.8V13l-3-1.5V8.8z',
  print: 'M4.5 6V2.5h7V6M4.5 11.5h-2V6h11v5.5h-2M4.5 9.5h7v4h-7z',
  external: 'M9 2.5h4.5V7M13.5 2.5l-6 6M11.5 9v4.5h-9v-9H7',
  refresh: 'M13 8a5 5 0 1 1-1.5-3.6M13 2.3v3h-3',
  lock: 'M3.8 7.2h8.4v6.3H3.8zM5.5 7.2V5a2.5 2.5 0 0 1 5 0v2.2',
  link: 'M6.6 9.4l2.8-2.8M7.5 4.6 9 3.1a2.7 2.7 0 0 1 3.9 3.9l-1.5 1.5M8.5 11.4 7 12.9a2.7 2.7 0 0 1-3.9-3.9l1.5-1.5',
  swap: 'M3 5.5h9.5M10 3l2.5 2.5L10 8M13 10.5H3.5M6 8l-2.5 2.5L6 13',
  building: 'M3.5 13.5v-11h6v11M9.5 6h3v7.5M2 13.5h12M5.5 5h2M5.5 7.5h2M5.5 10h2',
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'more' ? 2 : 1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flex: 'none' }}
    >
      <path d={PATHS[name]} />
    </svg>
  )
}
