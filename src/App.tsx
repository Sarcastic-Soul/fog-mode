import { useEffect, useState } from "react";
import Home from "./components/Home";
import TripView from "./components/TripView";

/** Tiny router: "?trip=<id>" shows a trip, anything else shows the home page. */
function currentTrip() {
  return new URLSearchParams(window.location.search).get("trip");
}

export function go(tripId: string | null) {
  const url = tripId ? `?trip=${encodeURIComponent(tripId)}` : window.location.pathname;
  window.history.pushState(null, "", url);
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo({ top: 0 });
}

export default function App() {
  const [tripId, setTripId] = useState(currentTrip);
  useEffect(() => {
    const on = () => setTripId(currentTrip());
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  return tripId ? <TripView key={tripId} id={tripId} /> : <Home />;
}
