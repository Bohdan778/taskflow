import { useProjectOptions } from "@/features/tasks/api"

/**
 * Every query of projects starts with this key, the Tasks page's list of
 * project options too: invalidate it after a write.
 */
export const projectsKey = ["projects"] as const

/** All the user's projects, archived ones too, in one page of up to 500. */
export const useProjects = useProjectOptions
