import React, { useId } from 'react';

export interface UnwallDbLogoProps {
  size?: number;
  className?: string;
}

/**
 * UnwallDB Multi-Dialect Modular Cube brand icon.
 * Represents MySQL (teal), PostgreSQL (sapphire), SQLite/Fluent (sky cyan), and MongoDB (emerald).
 */
export const UnwallDbLogo: React.FC<UnwallDbLogoProps> = ({ size = 18, className }) => {
  const uid = useId().replace(/:/g, '');
  const id = (name: string) => `cdb-${name}-${uid}`;

  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id('blue-top')} x1="10" y1="10" x2="34" y2="28" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#60a5fa" />
          <stop offset="100%" stopColor="#3b82f6" />
        </linearGradient>
        <linearGradient id={id('blue-left')} x1="10" y1="20" x2="26" y2="52" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2563eb" />
          <stop offset="100%" stopColor="#1d4ed8" />
        </linearGradient>

        <linearGradient id={id('teal-top')} x1="22" y1="26" x2="38" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#22d3ee" />
          <stop offset="100%" stopColor="#06b6d4" />
        </linearGradient>
        <linearGradient id={id('teal-left')} x1="20" y1="34" x2="32" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0891b2" />
          <stop offset="100%" stopColor="#0e7490" />
        </linearGradient>
        <linearGradient id={id('teal-right')} x1="32" y1="34" x2="46" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0e7490" />
          <stop offset="100%" stopColor="#155e75" />
        </linearGradient>

        <linearGradient id={id('green-right')} x1="36" y1="30" x2="54" y2="52" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#34d399" />
          <stop offset="45%" stopColor="#10b981" />
          <stop offset="100%" stopColor="#059669" />
        </linearGradient>

        <linearGradient id={id('cyan-top')} x1="24" y1="6" x2="54" y2="26" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#bae6fd" />
          <stop offset="55%" stopColor="#60cdff" />
          <stop offset="100%" stopColor="#38bdf8" />
        </linearGradient>
        <linearGradient id={id('cyan-right')} x1="40" y1="18" x2="54" y2="34" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="100%" stopColor="#0284c7" />
        </linearGradient>
        <linearGradient id={id('cyan-lip')} x1="32" y1="18" x2="42" y2="36" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#7dd3fc" />
          <stop offset="100%" stopColor="#0ea5e9" />
        </linearGradient>
      </defs>

      {/* 1. Emerald Green Block (MongoDB) */}
      <g strokeLinejoin="round">
        <path d="M 40.64,29.59 L 47.15,33.35 L 47.15,41.66 L 40.64,37.90 Z" fill="#047857" />
        <path d="M 47.15,41.66 L 40.87,45.28 L 34.37,41.52 L 40.64,37.90 Z" fill="#065f46" />
        <path
          d="M 54.95,28.84 L 47.15,33.35 L 47.15,41.66 L 40.87,45.28 L 40.87,53.41 L 54.95,45.28 Z"
          fill={`url(#${id('green-right')})`}
          stroke="#6ee7b7"
          strokeOpacity="0.4"
          strokeWidth="0.6"
        />
      </g>

      {/* 2. Sapphire Blue Block (PostgreSQL) */}
      <g strokeLinejoin="round">
        <path d="M 30.01,20.97 L 21.44,25.92 L 21.44,35.11 L 30.01,30.16 Z" fill="#1e40af" />
        <path d="M 15.78,40.33 L 21.44,43.60 L 26.42,40.73 L 20.75,37.46 Z" fill="#1e3a8a" />
        <path
          d="M 9.05,18.76 L 21.44,25.92 L 21.44,35.11 L 15.78,31.84 L 15.78,40.33 L 21.44,43.60 L 21.44,52.44 L 9.05,45.28 Z"
          fill={`url(#${id('blue-left')})`}
          stroke="#93c5fd"
          strokeOpacity="0.3"
          strokeWidth="0.6"
        />
        <path
          d="M 23.97,10.14 L 9.05,18.76 L 21.44,25.92 L 30.01,20.97 L 25.88,18.58 L 32.23,14.91 Z"
          fill={`url(#${id('blue-top')})`}
          stroke="#bfdbfe"
          strokeOpacity="0.5"
          strokeWidth="0.6"
        />
      </g>

      {/* 3. Frosted Acrylic Sky Cyan Block (Fluent / SQLite) */}
      <g strokeLinejoin="round">
        <path
          d="M 26.95,18.85 L 40.87,26.89 L 40.87,36.09 L 26.95,28.04 Z"
          fill={`url(#${id('cyan-lip')})`}
          stroke="#e0f2fe"
          strokeOpacity="0.45"
          strokeWidth="0.6"
        />
        <path
          d="M 54.95,18.76 L 40.87,26.89 L 40.87,36.09 L 54.95,27.95 Z"
          fill={`url(#${id('cyan-right')})`}
          stroke="#bae6fd"
          strokeOpacity="0.5"
          strokeWidth="0.6"
        />
        <path
          d="M 32.00,5.50 L 24.73,9.70 L 33.76,14.91 L 26.95,18.85 L 40.87,26.89 L 54.95,18.76 Z"
          fill={`url(#${id('cyan-top')})`}
          stroke="#f0f9ff"
          strokeOpacity="0.75"
          strokeWidth="0.7"
        />
      </g>

      {/* 4. Ocean Teal Block (MySQL) */}
      <g strokeLinejoin="round">
        <path d="M 20.75,30.74 L 16.55,33.17 L 22.21,36.44 L 26.42,34.01 Z" fill="#22d3ee" />
        <path
          d="M 22.21,34.50 L 32.00,40.15 L 32.00,58.54 L 22.21,52.88 L 22.21,43.16 L 16.55,39.89 L 16.55,33.17 L 22.21,36.44 Z"
          fill={`url(#${id('teal-left')})`}
          stroke="#67e8f9"
          strokeOpacity="0.32"
          strokeWidth="0.6"
        />
        <path
          d="M 32.00,40.15 L 40.11,35.47 L 40.11,37.94 L 46.38,34.32 L 46.38,41.21 L 40.11,44.84 L 40.11,53.85 L 32.00,58.54 Z"
          fill={`url(#${id('teal-right')})`}
          stroke="#22d3ee"
          strokeOpacity="0.25"
          strokeWidth="0.6"
        />
        <path
          d="M 30.32,29.81 L 22.21,34.50 L 32.00,40.15 L 40.11,35.47 Z"
          fill={`url(#${id('teal-top')})`}
          stroke="#a5f3fc"
          strokeOpacity="0.6"
          strokeWidth="0.6"
        />
      </g>
    </svg>
  );
};
