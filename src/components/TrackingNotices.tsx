interface TrackingNoticesProps {
  notices: string[];
}

/** Plain warnings about tracking (screen lock, failed saves). Shows in both app modes. */
export function TrackingNotices({ notices }: TrackingNoticesProps) {
  if (notices.length === 0) return null;
  return (
    <div role="alert" className="flex-shrink-0 bg-amber-50 border-b border-amber-300 text-amber-900 text-xs px-3 py-2 space-y-1">
      {notices.map((n) => (
        <div key={n}>{n}</div>
      ))}
    </div>
  );
}
