import type { FurnitureItem } from "@/lib/floorplans/furniture";
import type { ChairType } from "@/lib/floorplans/seating";
import type { PosterMargins } from "@/lib/displayBackgrounds/margins";

/** App-wide settings managed on the Settings page (not tied to any one event, menu or profile). */
export type AppSettings = {
  /** Phone number on the back cover of banqueting menu cards; blank = not printed. */
  contactPhone: string;
  /** Web addresses line under the phone number on menu cards; blank = not printed. */
  contactWebsites: string;
  /** Background used for buffet display menus that don't pick their own. */
  defaultDisplayBackgroundKey: string;
  /** Empty Belly poster signs print on when they don't pick their own. Null: the coloured border. */
  defaultSignBackgroundKey: string | null;
  /** Each poster's clear area, by poster key; a poster missing here uses the default band. */
  posterMargins: Record<string, PosterMargins>;
  /** The organisation's MazeMap, for importing room outlines into the Floorplans tool. Null: not connected. */
  mazemap: MazemapSettings | null;
  /** The Floorplans furniture library. Null: never changed, so the built-in defaults are offered. */
  furniture: FurnitureItem[] | null;
  /** The Floorplans chair types, default first. Null: never changed, so the built-in defaults are offered. */
  chairs: ChairType[] | null;
  /** Detail labels the Venues page suggests for venues, in order. Null: never changed, so the built-in ones are. */
  venueFieldLabels: string[] | null;
  /** The same for rooms. */
  roomFieldLabels: string[] | null;
};

/** A MazeMap connection: the link someone pasted, and the campuses it opens. */
export type MazemapSettings = {
  /** As pasted, for showing back (a share link, a use.mazemap.com address or a campus number). */
  link: string;
  /** MazeMap's name for the campus collection the link opens, when it opens one. */
  config?: string;
  campuses: MazemapCampus[];
};

export type MazemapCampus = { id: number; name: string };

/** Rooms MazeMap shares, as the import picker shows them. */
export interface MazemapRoomChoice {
  poiId: number;
  name: string;
  kind: string;
  capacity?: number;
  /** Square metres. */
  area: number;
  /** Outline in metres from the building's reference point (x east, y south), for the picker's preview. */
  points: Array<[number, number]>;
}

export interface MazemapBuildingSummary {
  id: number;
  name: string;
  rooms: number;
}

export interface MazemapBuildingChoice {
  id: number;
  name: string;
  floors: Array<{ label: string; z: number; rooms: MazemapRoomChoice[] }>;
}
