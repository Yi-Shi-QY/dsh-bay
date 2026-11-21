const outline = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.3,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: false,
} as const

export function OpenInBrowserIcon({ size = 16 }: { size?: number }) {
  return <svg {...outline} width={size} height={size} viewBox="0 0 16 16">
    <path d="M6.5 2.5H3a1.5 1.5 0 0 0-1.5 1.5v8A1.5 1.5 0 0 0 3 13.5h9a1.5 1.5 0 0 0 1.5-1.5V9M2 5.5h4.5" />
    <path d="M9.5 2h4.5v4.5M14 2 8 8" />
  </svg>
}

export function ReturnToDesktopIcon({ size = 16 }: { size?: number }) {
  return <svg {...outline} width={size} height={size} viewBox="0 0 16 16">
    <path d="M7.25 2.75H3.25a1.5 1.5 0 0 0-1.5 1.5v5.5a1.5 1.5 0 0 0 1.5 1.5h9.5a1.5 1.5 0 0 0 1.5-1.5V8.5M8 11.25v2.5m-2.5 0h5" />
    <path d="M14 2.25 8.25 8m0-3.15V8h3.15" />
  </svg>
}

export function ImportWorkbenchIcon({ size = 16 }: { size?: number }) {
  return <svg {...outline} width={size} height={size} viewBox="0 0 16 16">
    <path d="M6.5 5V3.5a1 1 0 0 1 1-1h5.75a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H7.5a1 1 0 0 1-1-1V11" />
    <path d="M1.75 8h9m-2.5-2.5L10.75 8l-2.5 2.5" />
  </svg>
}

export function DetachPageIcon({ size = 14 }: { size?: number }) {
  return <svg {...outline} width={size} height={size} viewBox="0 0 16 16">
    <path d="M5.5 3H2.75A1.25 1.25 0 0 0 1.5 4.25v7.5A1.25 1.25 0 0 0 2.75 13H5.5M2 5.5h3" />
    <rect x="10.5" y="3" width="4" height="10" rx="1" />
    <path d="M4.25 9H10m-2.5-2.5L10 9l-2.5 2.5" />
  </svg>
}

export function ProjectOverviewIcon({ size = 16 }: { size?: number }) {
  return <svg {...outline} width={size} height={size} viewBox="0 0 16 16">
    <rect x="1.5" y="2.5" width="13" height="11" rx="1.75" />
    <path d="M2 5.5h12M4 8.25h3M4 10.75h2M9.5 10.75V9.5M12 10.75V8" />
  </svg>
}
