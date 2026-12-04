import { NextResponse } from "next/server";
import { getAppSettings } from "@/lib/appSettings/store";
import { floorLabel, projectFrom, simplifyRing, squaringAngle, turn } from "@/lib/floorplans/mazemapRooms";
import { polygonArea } from "@/lib/floorplans/room";
import { campusRooms, MazemapError } from "@/lib/mazemap/client";
import type { MazemapBuildingChoice, MazemapRoomChoice } from "@/types/appSettings";

const r2 = (v: number) => Math.round(v * 100) / 100;

/** The rooms a connected campus shares, grouped by building and floor, for the import picker. */
export async function GET(request: Request) {
  const campusId = Number(new URL(request.url).searchParams.get("campusId"));
  const settings = await getAppSettings();
  if (!settings.mazemap) return NextResponse.json({ error: "MazeMap isn't connected. Connect it on the Settings page." }, { status: 400 });
  if (!settings.mazemap.campuses.some((c) => c.id === campusId)) {
    return NextResponse.json({ error: "That campus isn't one of the connected MazeMap's." }, { status: 400 });
  }
  try {
    const rooms = await campusRooms(campusId);
    const byBuilding = new Map<number, typeof rooms>();
    for (const room of rooms) byBuilding.set(room.buildingId, [...(byBuilding.get(room.buildingId) ?? []), room]);
    const buildings: MazemapBuildingChoice[] = [...byBuilding.entries()].map(([id, list]) => {
      const project = projectFrom({ lon: list[0].outline[0][0], lat: list[0].outline[0][1] });
      const flat = list.map((room) => simplifyRing(room.outline.map(project)));
      // Turned square to the grid, as the rooms will be on the venue map.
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
    });
    buildings.sort((a, b) => a.name.localeCompare(b.name));
    return NextResponse.json({ buildings });
  } catch (error) {
    const message = error instanceof MazemapError ? error.message : "Couldn't load rooms from MazeMap.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
