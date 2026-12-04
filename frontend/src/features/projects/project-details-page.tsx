import { useParams } from "react-router"

import { PagePlaceholder } from "@/components/page-placeholder"

export function ProjectDetailsPage() {
  const { projectId } = useParams()
  return (
    <PagePlaceholder
      title="Project details"
      description={`Tasks of project #${projectId}`}
    />
  )
}
