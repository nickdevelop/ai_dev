// Interaction API calls for capability-gated interactions.
// Generic management (list/create/delete/history, legacy
// messages/interrupt/events) stays in ./sessions; dialogue interaction
// operations live here. DTOs mirror docs/api/openapi.yaml
// (PermissionRequest/FormInfo) and stay JSON-stable.

import { mutate } from './client'

export type PermissionDecision = 'once' | 'always' | 'reject'
export type FormReplyAction = 'accept' | 'decline' | 'cancel'

// Mirrors sessions.PermissionRequest: a pending tool approval.
export interface PermissionRequest {
  id: string
  sessionId: string
  action: string
  resources: string[]
  message?: string
}

// Mirrors sessions.FormInfo: a pending form. Fields stays opaque here; the
// workbench renders the Form.Field union generically.
export interface FormInfo {
  id: string
  sessionId: string
  title: string
  fields?: unknown
}

// POST /api/projects/{id}/sessions/{sessionId}/permission/{requestId}/reply
export function replyPermissionRequest(
  projectId: number,
  sessionId: string,
  requestId: string,
  body: { decision: PermissionDecision; message?: string },
): Promise<void> {
  return mutate<void>(
    'POST',
    `/projects/${projectId}/sessions/${encodeURIComponent(sessionId)}/permission/${encodeURIComponent(requestId)}/reply`,
    body,
  )
}

// POST /api/projects/{id}/sessions/{sessionId}/form/{formId}/reply
export function replyFormInfo(
  projectId: number,
  sessionId: string,
  formId: string,
  body: { answer: Record<string, unknown>; action?: FormReplyAction },
): Promise<void> {
  return mutate<void>(
    'POST',
    `/projects/${projectId}/sessions/${encodeURIComponent(sessionId)}/form/${encodeURIComponent(formId)}/reply`,
    body,
  )
}
