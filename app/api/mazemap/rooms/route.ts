import { NextResponse } from "next/server";
import { getAppSettings } from "@/lib/appSettings/store";
import { floorLabel, projectFrom, simplifyRing, squaringAngle, turn } from "@/lib/floorplans/mazemapRooms";
import { polygonArea } from "@/lib/floorplans/room";
import { campusRooms, MazemapError, type MazemapRoom } from "@/lib/mazemap/client";
import type { MazemapBuildingChoice, MazemapBuildingSummary, MazemapRoomChoice } from "@/types/appSettings";

const r2 = (v: number) => Math.round(v * 100) / 100;

/** One building's rooms by floor, with outlines turned square to the grid as they'll be on the venue map. */
function buildingChoice(id: number, list: MazemapRoom[]): MazemapBuildingChoice {
  const project = projectFrom({ lon: list[0].outline[0][0], lat: list[0].outline[0][1] });
  const flat = list.map((room) => simplifyRing(room.outline.map(project)));
  const angle = squaringAngle(flat);
  const floors = new Map<string, { label: string; z: number; rooms: MazemapRoomChoice[] }>();
  for (const [i, room] of list.entries()) {
    const label = floorLabel(room.floorName);
    const ring = flat[i].map((p) => turn(p, angle));
    const floor = floors.get(label) ?? { label, z: room.z, rooms: [] };
    floor.rooms.push({
      poiId: room.poiId,
      name: room.name,
      kind: room.kind,
      ...(room.capacity ? { capacity: room.capacity } : {}),
      area: r2(Math.abs(polygonArea(ring))),
      points: ring.map((p) => [r2(p.x), r2(p.y)])
    });
    floors.set(label, floor);
  }
  return {
    id,
    name: list[0].buildingName,
    floors: [...floors.values()]
      .sort((a, b) => a.z - b.z)
      .map((f) => ({ ...f, rooms: f.rooms.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })) }))
  };
}

/**
 * Rooms a connected campus shows, for the import picker: the buildings with a room count, or with
 * `buildingId`, that building's rooms by floor.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const campusId = Number(params.get("campusId"));
  const buildingId = params.has("buildingId") ? Number(params.get("buildingId")) : null;
  const settings = await getAppSettings();
  if (!settings.mazemap) return NextResponse.json({ error: "MazeMap isn't connected. Connect it on the Settings page." }, { status: 400 });
  if (!settings.mazemap.campuses.some((c) => c.id === campusId)) {
    return NextResponse.json({ error: "That campus isn't one of the connected MazeMap's." }, { status: 400 });
  }
  try {
    const rooms = await campusRooms(campusId, settings.mazemap.link);
    if (buildingId != null) {
      const list = rooms.filter((r) => r.buildingId === buildingId);
      if (!list.length) return NextResponse.json({ error: "MazeMap has no rooms for that building." }, { status: 404 });
      return NextResponse.json({ building: buildingChoice(buildingId, list) });
    }
    const counts = new Map<number, MazemapBuildingSummary>();
    for (const room of rooms) {
      const b = counts.get(room.buildingId) ?? { id: room.buildingId, name: room.buildingName, rooms: 0 };
      b.rooms += 1;
      counts.set(room.buildingId, b);
    }
    const buildings = [...counts.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return NextResponse.json({ buildings });
  } catch (error) {
    const message = error instanceof MazemapError ? error.message : "Couldn't load rooms from MazeMap.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
