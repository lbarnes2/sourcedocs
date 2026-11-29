import { redirect } from "next/navigation";

/** Venues and their rooms moved to the shared Venues page. */
export default function VenuesAndRoomsRedirect() {
  redirect("/venues");
}
