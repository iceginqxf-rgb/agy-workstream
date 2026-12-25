import React from 'react';
import type { TaskStatus } from '../types';

const p = { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

export function IconTasks() {
  return (
    <svg {...p}>
      <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
      <path d="M5.5 6h5M5.5 8.5h5M5.5 11h3" />
    </svg>
  );
}

export function IconAgents() {
  return (
    <svg {...p}>
      <rect x="3" y="4.5" width="10" height="8" rx="2.2" />
      <path d="M8 2v2.5M6 8.5h.01M10 8.5h.01M6 10.5h4" />
    </svg>
  );
}

export function IconPr({ state }: { state?: 'OPEN' | 'MERGED' | 'CLOSED' }) {
  const color =
    state === 'MERGED' ? 'var(--pr-merged)' : state === 'CLOSED' ? 'var(--danger)' : state === 'OPEN' ? 'var(--success)' : 'currentColor';
  if (state === 'MERGED') {
    return (
      <svg {...p} style={{ color, flexShrink: 0 }}>
        <circle cx="4.5" cy="3.5" r="1.5" />
        <circle cx="4.5" cy="12.5" r="1.5" />
        <circle cx="11.5" cy="11.5" r="1.5" />
        <path d="M4.5 5v6M6 3.5h2.5a3 3 0 0 1 3 3V10" />
      </svg>
    );
  }
  return (
    <svg {...p} style={{ color, flexShrink: 0 }}>
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="12.5" r="1.5" />
      <path d="M4.5 5v6M11.5 11V6a2 2 0 0 0-2-2H8" />
    </svg>
  );
}

export function IconFile() {
  return (
    <svg {...p} style={{ flexShrink: 0 }}>
      <path d="M9.5 2H4.5a1.5 1.5 0 0 0-1.5 1.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V5.5L9.5 2z" />
      <path d="M9.5 2v3.5H13" />
    </svg>
  );
}

export function IconIssue() {
  return (
    <svg {...p} style={{ flexShrink: 0 }}>
      <circle cx="8" cy="8" r="5.5" />
      <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconPlus() {
  return (
    <svg {...p}>
      <path d="M8 3.2v9.6M3.2 8h9.6" />
    </svg>
  );
}

export function IconClose() {
  return (
    <svg {...p} width={12} height={12}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

export function IconSearch() {
  return (
    <svg {...p} width={13} height={13} style={{ flexShrink: 0, opacity: 0.6 }}>
      <circle cx="7" cy="7" r="4.2" />
      <path d="M10.2 10.2L13 13" />
    </svg>
  );
}

export function IconFilter() {
  return (
    <svg {...p} width={13} height={13}>
      <path d="M2.5 4h11M4.5 8h7M6.5 12h3" />
    </svg>
  );
}

export function IconChevron({ open }: { open: boolean }) {
  return (
    <svg
      {...p}
      width={12}
      height={12}
      style={{
        transform: open ? 'rotate(90deg)' : 'rotate(0deg)',
        transition: 'transform 0.14s ease',
        flexShrink: 0,
      }}
    >
      <path d="M6 4l4 4-4 4" />
    </svg>
  );
}

export function IconChevronDown() {
  return (
    <svg {...p} width={12} height={12} style={{ flexShrink: 0 }}>
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

export function IconSend() {
  return (
    <svg {...p} width={13} height={13}>
      <path d="M8 12.5V3.5M4.5 7L8 3.5 11.5 7" />
    </svg>
  );
}

export function IconInbox() {
  return (
    <svg {...p}>
      <path d="M2.5 9l1.8-5.5h7.4L13.5 9v3.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V9z" />
      <path d="M2.5 9h3l1 1.8h3L10.5 9h3" />
    </svg>
  );
}

export function IconThreads() {
  return (
    <svg {...p}>
      <path d="M3 4a1.5 1.5 0 0 1 1.5-1.5h7A1.5 1.5 0 0 1 13 4v5.5A1.5 1.5 0 0 1 11.5 11H6l-3 2.5V4z" />
    </svg>
  );
}

export function IconSettings() {
  return (
    <svg {...p}>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 2v1.5M8 12.5V14M2 8h1.5M12.5 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1" />
    </svg>
  );
}

export function IconRefresh({ spin }: { spin?: boolean }) {
  return (
    <svg {...p} width={13} height={13} className={spin ? 'ws-spin' : undefined}>
      <path d="M13 8a5 5 0 1 1-1.5-3.6" />
      <path d="M13 3.2v2.4h-2.4" />
    </svg>
  );
}

export function IconStatus({ status, waiting }: { status: TaskStatus; waiting?: boolean }) {
  if (waiting) {
    return (
      <svg {...p} width={14} height={14} style={{ color: 'var(--warning)', flexShrink: 0 }}>
        <circle cx="8" cy="8" r="5.5" />
        <circle cx="8" cy="8" r="2.2" fill="var(--warning)" stroke="none" />
      </svg>
    );
  }
  if (status === 'done') {
    return (
      <svg {...p} width={14} height={14} style={{ color: 'var(--pr-merged)', flexShrink: 0 }}>
        <circle cx="8" cy="8" r="5.5" />
        <path d="M5.6 8.1l1.7 1.7 3.3-3.4" />
      </svg>
    );
  }
  if (status === 'in_review') {
    return (
      <svg {...p} width={14} height={14} style={{ color: 'var(--warning)', flexShrink: 0 }}>
        <circle cx="8" cy="8" r="5.5" />
        <path d="M8 4.8v3.4l2 1.2" />
      </svg>
    );
  }
  if (status === 'in_progress') {
    return (
      <svg {...p} width={14} height={14} style={{ color: 'var(--accent)', flexShrink: 0 }}>
        <circle cx="8" cy="8" r="5.5" />
        <path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5H8V2.5z" fill="var(--accent)" stroke="none" />
      </svg>
    );
  }
  if (status === 'canceled') {
    return (
      <svg {...p} width={14} height={14} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }}>
        <circle cx="8" cy="8" r="5.5" />
        <path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" />
      </svg>
    );
  }
  return (
    <svg {...p} width={14} height={14} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }}>
      <circle cx="8" cy="8" r="5.5" strokeDasharray="2.2 2" />
    </svg>
  );
}
