import type { CrewResponse, ResponseRequest, SavedCrewResponse } from "@shared/crewResponses";

/** The response request and saved answer rows beside a crewmate's lane (`InboxStore`), and what each reads as. */

export type ResponseRequestRow = {
  id: string;
  inbox_id: number;
  source_session: string | null;
  source_message: string | null;
  target_task: string;
  target_session: string | null;
  body: string;
  card_json: string | null;
  state: ResponseRequest["state"];
  created_at: number;
};

export function responseRequestOf(row: ResponseRequestRow): ResponseRequest {
  return {
    id: row.id,
    inboxId: row.inbox_id,
    sourceSession: row.source_session,
    sourceMessage: row.source_message,
    targetTask: row.target_task,
    targetSession: row.target_session,
    body: row.body,
    card: row.card_json ? JSON.parse(row.card_json) : null,
    state: row.state,
    createdAt: row.created_at,
  };
}

export type SavedCrewResponseRow = {
  response_id: string;
  request_id: string;
  contributor_task: string;
  contributor_session: string | null;
  status: CrewResponse["status"];
  text: string;
  at: number;
  wake_id: number;
  delivered_at: number | null;
  handled_at: number | null;
  card_message_id: number | null;
};

export function savedCrewResponseOf(row: SavedCrewResponseRow): SavedCrewResponse {
  return {
    responseId: row.response_id,
    requestId: row.request_id,
    contributorTask: row.contributor_task,
    contributorSession: row.contributor_session,
    status: row.status,
    text: row.text,
    at: row.at,
    wakeId: row.wake_id,
    deliveredAt: row.delivered_at,
    handledAt: row.handled_at,
    ...(row.card_message_id !== null ? { cardMessageId: row.card_message_id } : {}),
  };
}
