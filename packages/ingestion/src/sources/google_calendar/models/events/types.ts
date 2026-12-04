// Google Calendar Events types

export interface GoogleCalendarEvent {
  kind: string
  id: string
  summary?: string
  description?: string
  start?: {
    dateTime?: string
    date?: string
    timeZone?: string
  }
  end?: {
    dateTime?: string
    date?: string
    timeZone?: string
  }
  status?: string
  htmlLink?: string
  created?: string
  updated?: string
  creator?: {
    email?: string
    displayName?: string
  }
  organizer?: {
    email?: string
    displayName?: string
  }
  attendees?: Array<{
    email?: string
    displayName?: string
    responseStatus?: string
  }>
  location?: string
  recurrence?: string[]
  recurringEventId?: string
  originalStartTime?: {
    dateTime?: string
    date?: string
    timeZone?: string
  }
  transparency?: string
  visibility?: string
  iCalUID?: string
  sequence?: number
  hangoutLink?: string
  conferenceData?: {
    createRequest?: any
    entryPoints?: any[]
    conferenceSolution?: any
    conferenceId?: string
    signature?: string
  }
  anyoneCanAddSelf?: boolean
  guestsCanInviteOthers?: boolean
  guestsCanModify?: boolean
  guestsCanSeeOtherGuests?: boolean
  privateCopy?: boolean
  reminders?: {
    useDefault?: boolean
    overrides?: Array<{
      method?: string
      minutes?: number
    }>
  }
  attachments?: Array<{
    fileId?: string
    fileUrl?: string
    title?: string
    mimeType?: string
    iconLink?: string
  }>
  eventType?: string
  workingLocationProperties?: {
    type?: string
    homeOffice?: any
    customLocation?: {
      label?: string
    }
  }
  outOfOfficeProperties?: {
    autoDeclineMode?: string
    declineMessage?: string
  }
  focusTimeProperties?: {
    autoDeclineMode?: string
    declineMessage?: string
    chatStatus?: string
  }
}

export interface GoogleCalendarWarehouseRecord {
  _ingested_at: string
  _connection_id: string
  _updated_at: string
  _raw_record: GoogleCalendarEvent
}
