// Gmail Messages types

export interface GmailAttachment {
  filename: string
  mimeType: string
  size: number
  attachmentId: string
}

export interface GmailMessage {
  historyId?: string | null
  id: string
  internalDate: string
  labelIds?: string[] | null
  payload?: GmailMessagePart
  raw?: string | null
  sizeEstimate?: number | null
  snippet?: string | null
  threadId: string
  body_text?: string | null
  attachments?: GmailAttachment[]
}

export interface GmailMessagePart {
  body?: GmailMessagePartBody
  filename?: string | null
  headers?: GmailMessagePartHeader[]
  mimeType?: string | null
  partId?: string | null
  parts?: GmailMessagePart[]
}

export interface GmailMessagePartBody {
  attachmentId?: string | null
  data?: string | null
  size?: number | null
}

export interface GmailMessagePartHeader {
  name?: string | null
  value?: string | null
}

export interface GmailMessageWarehouseRecord {
  _ingested_at: string
  _connection_id: string
  _stream_id: string
  _raw_record: GmailMessage
  _sync_timestamp?: string | null
}
