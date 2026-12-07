"use client";

import { useEffect, useState } from "react";
import { DEFAULT_FURNITURE, furnitureLibrary, type FurnitureItem } from "@/lib/floorplans/furniture";
import { DEFAULT_CHAIRS, chairTypes, type ChairType } from "@/lib/floorplans/seating";
import type { AppSettings } from "@/types/appSettings";

export type FloorplanLibrary = { furniture: FurnitureItem[]; chairs: ChairType[] };

const DEFAULTS: FloorplanLibrary = { furniture: DEFAULT_FURNITURE, chairs: DEFAULT_CHAIRS };

/**
 * The furniture library and chair types from Settings, for the floorplan tools. The defaults stand in
 * until they load, and if Settings can't be read. Read again when the tab comes back into focus, so
 * changes made in Settings (opened in another tab from the Furniture menu) show up without reloading.
 */
export function useFloorplanLibrary(): FloorplanLibrary {
  const [library, setLibrary] = useState<FloorplanLibrary>(DEFAULTS);
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const res = await fetch("/api/settings");
        if (!res.ok) return;
        const settings = (await res.json()) as Partial<AppSettings>;
        if (live) setLibrary({ furniture: furnitureLibrary(settings.furniture), chairs: chairTypes(settings.chairs) });
      } catch {
        // Keep the defaults.
      }
    };
    void load();
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      live = false;
      window.removeEventListener("focus", onFocus);
    };
  }, []);
  return library;
}
