import { createRoot } from "react-dom/client"

import "./index.css"
import { bootstrap } from "@/app/bootstrap"
import { startMiniApp } from "@/lib/telegram/mini-app"

// Before the app loads: it takes Telegram's data out of the address.
startMiniApp()

void bootstrap(
  createRoot(document.getElementById("root")!),
  import.meta.env.VITE_API_URL
)
