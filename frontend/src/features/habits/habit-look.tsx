import {
  AppleIcon,
  BedIcon,
  BikeIcon,
  BookOpenIcon,
  BrainIcon,
  CodeIcon,
  DropletIcon,
  DumbbellIcon,
  FootprintsIcon,
  HeartIcon,
  LanguagesIcon,
  LeafIcon,
  MoonIcon,
  MusicIcon,
  PencilIcon,
  RepeatIcon,
  SunIcon,
  type LucideIcon,
} from "lucide-react"
import { cn } from "cn"

import type { components } from "@/lib/api"

export type HabitColor = components["schemas"]["HabitColor"]
export type HabitIcon = components["schemas"]["HabitIcon"]

/**
 * The colours a habit can have, as the server lists them (HabitColor in
 * app/modules/habits/models.py), with their names and swatch classes.
 */
export const COLORS: { value: HabitColor; label: string; swatch: string }[] = [
  { value: "red", label: "Red", swatch: "bg-red-500" },
  { value: "orange", label: "Orange", swatch: "bg-orange-500" },
  { value: "amber", label: "Amber", swatch: "bg-amber-500" },
  { value: "green", label: "Green", swatch: "bg-green-600" },
  { value: "teal", label: "Teal", swatch: "bg-teal-600" },
  { value: "blue", label: "Blue", swatch: "bg-blue-600" },
  { value: "violet", label: "Violet", swatch: "bg-violet-600" },
  { value: "pink", label: "Pink", swatch: "bg-pink-600" },
]

/** The icons a habit can have (HabitIcon), with their names. */
export const ICONS: { value: HabitIcon; label: string; Icon: LucideIcon }[] = [
  { value: "book-open", label: "Book", Icon: BookOpenIcon },
  { value: "dumbbell", label: "Dumbbell", Icon: DumbbellIcon },
  { value: "droplet", label: "Water", Icon: DropletIcon },
  { value: "footprints", label: "Walk", Icon: FootprintsIcon },
  { value: "bike", label: "Bike", Icon: BikeIcon },
  { value: "bed", label: "Sleep", Icon: BedIcon },
  { value: "moon", label: "Moon", Icon: MoonIcon },
  { value: "sun", label: "Sun", Icon: SunIcon },
  { value: "brain", label: "Mind", Icon: BrainIcon },
  { value: "heart", label: "Heart", Icon: HeartIcon },
  { value: "apple", label: "Food", Icon: AppleIcon },
  { value: "leaf", label: "Leaf", Icon: LeafIcon },
  { value: "pencil", label: "Writing", Icon: PencilIcon },
  { value: "music", label: "Music", Icon: MusicIcon },
  { value: "code", label: "Code", Icon: CodeIcon },
  { value: "languages", label: "Languages", Icon: LanguagesIcon },
]

/**
 * A habit's colour and icon in a circle; a habit with neither gets a muted
 * circle with the habits icon. Decorative: the name says which habit it is.
 */
export function HabitBadge({
  color,
  icon,
  className,
}: {
  color: HabitColor | null
  icon: HabitIcon | null
  className?: string
}) {
  const swatch = COLORS.find((item) => item.value === color)?.swatch
  const Icon = ICONS.find((item) => item.value === icon)?.Icon ?? RepeatIcon
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-9 shrink-0 items-center justify-center rounded-full",
        swatch ? `${swatch} text-white` : "bg-muted text-muted-foreground",
        className
      )}
    >
      <Icon className="size-4" />
    </span>
  )
}
