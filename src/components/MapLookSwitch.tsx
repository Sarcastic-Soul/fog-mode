// "Map / Satellite" switch shown on top of both maps.
import { useState } from "react";
import type { Map as MlMap } from "maplibre-gl";
import { savedLook, setLook, type MapLook } from "../lib/mapkit";

export default function MapLookSwitch({ map }: { map: MlMap | null }) {
  const [look, setL] = useState<MapLook>(savedLook);
  const pick = (l: MapLook) => {
    if (!map || l === look) return;
    setL(l);
    setLook(map, l);
  };
  return (
    <div className="seg map-look" role="group" aria-label="Map style">
      <button className={look === "map" ? "on" : ""} aria-pressed={look === "map"} onClick={() => pick("map")}>
        Map
      </button>
      <button className={look === "satellite" ? "on" : ""} aria-pressed={look === "satellite"} onClick={() => pick("satellite")}>
        Satellite
      </button>
    </div>
  );
}
