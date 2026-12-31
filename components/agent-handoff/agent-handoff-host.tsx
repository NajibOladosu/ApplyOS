"use client"

import dynamic from "next/dynamic"
import { closeAgentHandoff, useHandoffRequest } from "./store"

const AgentHandoffDialog = dynamic(() => import("./agent-handoff-dialog").then((module) => module.AgentHandoffDialog), { ssr: false })

/** Mounted once in the root layout; loads the dialog only when a limit is hit. */
export function AgentHandoffHost() {
  const request = useHandoffRequest()
  return request ? <AgentHandoffDialog request={request} onClose={closeAgentHandoff} /> : null
}
