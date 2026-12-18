// Loading states without paragraphs of text: a thin progress line at the top of the page
// while a screen changes, grey skeleton blocks shaped like what is coming, and a spinner.
import { CircleNotch } from "@phosphor-icons/react";

/** Thin orange line across the top of the window while something loads. */
export function TopBar({ on }: { on: boolean }) {
  return on ? <div className="topbar" role="progressbar" aria-label="Loading" /> : null;
}

/** A grey block standing in for content. */
export function Skel({ w = "100%", h = 14, r = 4, style }: { w?: number | string; h?: number; r?: number; style?: React.CSSProperties }) {
  return <span className="skel" style={{ width: w, height: h, borderRadius: r, ...style }} aria-hidden />;
}

/** Small spinner, optionally with a one or two word label. */
export function Spinner({ label, className = "" }: { label?: string; className?: string }) {
  return (
    <span className={`spinner ${className}`} role="status">
      <CircleNotch className="spin" weight="bold" aria-hidden />
      {label ? <span>{label}</span> : <span className="sr-only">Loading</span>}
    </span>
  );
}

/** The trip page's shape while its data loads. */
export function TripSkeleton() {
  return (
    <div className="trip-skel" aria-busy="true">
      <TopBar on />
      <div className="row">
        <Skel w={170} h={30} r={15} />
        <Skel w={150} h={30} r={15} />
        <Skel w={170} h={30} r={15} />
      </div>
      <div className="hero-skel">
        <div style={{ flex: 1 }}>
          <Skel w="82%" h={52} r={6} />
          <Skel w="55%" h={52} r={6} style={{ marginTop: 14 }} />
        </div>
        <Skel w={150} h={96} r={6} />
      </div>
      <div className="map-skel">
        <Spinner />
      </div>
    </div>
  );
}
