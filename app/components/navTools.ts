import { Building2, CalendarDays, Images, LayoutGrid, Salad, Signpost, UtensilsCrossed, Wine } from "lucide-react";
import type { LucideIcon } from "lucide-react";

export type NavTool = {
  href: string;
  name: string;
  shortName: string;
  description: string;
  icon: LucideIcon;
  color: string;
  /** Pages under this tool, listed beneath it in the sidebar. */
  children?: Array<{ href: string; name: string }>;
};

export const NAV_TOOLS: NavTool[] = [
  {
    href: "/events",
    name: "Events",
    shortName: "Events",
    description: "Each event's details, venue and documents in one place. Start here, or add documents you already have.",
    icon: CalendarDays,
    color: "#1d4ed8"
  },
  {
    href: "/banqueting",
    name: "Banqueting documents",
    shortName: "Banqueting",
    description: "Table plans, place cards, menu cards and service plans from a guest list.",
    icon: UtensilsCrossed,
    color: "#0b5068"
  },
  {
    href: "/buffet-menu",
    name: "Buffet menus",
    shortName: "Buffet menus",
    description: "Display menu, allergen matrix and buffet labels.",
    icon: Salad,
    color: "#4553a0"
  },
  {
    href: "/bar-menu",
    name: "Bar menus",
    shortName: "Bar menus",
    description: "One-page A4 bar menus from your product bank, at any price tier.",
    icon: Wine,
    color: "#7c3aed"
  },
  {
    href: "/signage",
    name: "Event signage",
    shortName: "Signage",
    description: "Directional sign packs from venue profiles, one-off signs, and live signs on TV screens.",
    icon: Signpost,
    color: "#0d7377",
    children: [{ href: "/signage/digital", name: "Digital signage" }]
  },
  {
    href: "/floorplans",
    name: "Floorplans",
    shortName: "Floorplans",
    description: "Lay out tables, shapes and labels, then print.",
    icon: LayoutGrid,
    color: "#b45309"
  },
  {
    href: "/venues",
    name: "Venues",
    shortName: "Venues",
    description: "Venues and their rooms: addresses, contacts and notes, sign packs and floor plans.",
    icon: Building2,
    color: "#4d7c0f"
  },
  {
    href: "/logo-library",
    name: "Logo library",
    shortName: "Logos",
    description: "Upload and manage the venue and client logos every tool uses.",
    icon: Images,
    color: "#a3245b"
  }
];
