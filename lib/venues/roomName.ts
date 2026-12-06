/**
 * A room's name is the one on the venue room. Its floor plan keeps a copy (on the plan's room shape) and
 * its sign pack may print it, so renaming goes through here to keep them all in step.
 */
import type { VenueRoom, VenueSignagePack } from "@/types";

const sameName = (a: string | undefined, b: string | undefined) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/**
 * A sign pack in a room now called `newName` that was in a room called `oldName`: a room line that only
 * repeated the old name goes, so the pack prints the room's own name again.
 */
export function packForRoom(pack: VenueSignagePack, oldName: string, newName: string): VenueSignagePack {
  if (!pack.subVenueLabel || sameName(oldName, newName) || !sameName(pack.subVenueLabel, oldName)) return pack;
  const { subVenueLabel: _old, ...rest } = pack;
  return rest;
}

/** The room called `name`, on its floor plan and sign pack too. */
export function withRoomName(room: VenueRoom, name: string): VenueRoom {
  const plan = room.floorplan;
  return {
    ...room,
    name,
    ...(plan ? { floorplan: { ...plan, room: { ...plan.room, name } } } : {}),
    ...(room.signage ? { signage: packForRoom(room.signage, room.name, name) } : {})
  };
}
