import { useParams } from "react-router"

import { PagePlaceholder } from "@/components/page-placeholder"

export function TaskDetailsPage() {
  const { taskId } = useParams()
  return (
    <PagePlaceholder title="Task details" description={`Task #${taskId}`} />
  )
}
