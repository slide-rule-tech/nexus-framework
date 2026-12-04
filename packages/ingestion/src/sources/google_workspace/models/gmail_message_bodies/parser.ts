import { base64ToUtf8, utf8ByteLength } from '../../../../lib/bytes'

import { convert } from 'html-to-text'

import { GmailMessagePart } from '../../../gmail/models/messages/types'

export interface WorkspaceGmailBodyAttachmentMeta {
  filename: string
  mimeType: string | null
  size: number | null
  attachmentId: string | null
}

const MAX_BODY_BYTES = 750 * 1024

function decodeBase64Url({ value }: { value?: string | null }): string {
  if (!value) {
    return ''
  }
  return base64ToUtf8(value)
}

function truncateToUtf8Bytes({
  value,
  maxBytes,
}: {
  value: string
  maxBytes: number
}): { value: string; wasTruncated: boolean } {
  const valueBytes = utf8ByteLength(value)
  if (valueBytes <= maxBytes) {
    return { value, wasTruncated: false }
  }

  let low = 0
  let high = value.length
  let best = ''

  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const candidate = value.slice(0, mid)
    const candidateBytes = utf8ByteLength(candidate)
    if (candidateBytes <= maxBytes) {
      best = candidate
      low = mid + 1
    } else {
      high = mid - 1
    }
  }

  return { value: best, wasTruncated: true }
}

function walkMimeParts({
  part,
  plainParts,
  htmlParts,
  attachmentsMeta,
}: {
  part?: GmailMessagePart
  plainParts: string[]
  htmlParts: string[]
  attachmentsMeta: WorkspaceGmailBodyAttachmentMeta[]
}): void {
  if (!part) {
    return
  }

  const mimeType = part.mimeType || null
  const bodyData = part.body?.data

  if (mimeType === 'text/plain' && bodyData) {
    const decoded = decodeBase64Url({ value: bodyData })
    if (decoded) {
      plainParts.push(decoded)
    }
  }

  if (mimeType === 'text/html' && bodyData) {
    const decoded = decodeBase64Url({ value: bodyData })
    if (decoded) {
      htmlParts.push(decoded)
    }
  }

  const attachmentId = part.body?.attachmentId || null
  if (part.filename || attachmentId) {
    attachmentsMeta.push({
      filename: part.filename || '',
      mimeType,
      size: typeof part.body?.size === 'number' ? Number(part.body.size) : null,
      attachmentId,
    })
  }

  for (const childPart of part.parts || []) {
    walkMimeParts({
      part: childPart,
      plainParts,
      htmlParts,
      attachmentsMeta,
    })
  }
}

export function parseWorkspaceGmailMessageBody({
  payload,
}: {
  payload?: GmailMessagePart
}): {
  bodyPlain: string | null
  bodyHtml: string | null
  bodyTextFromHtml: string | null
  attachmentsMeta: WorkspaceGmailBodyAttachmentMeta[]
  bodySizeBytes: number
  bodyTruncatedAtBytes: number | null
} {
  const plainParts: string[] = []
  const htmlParts: string[] = []
  const attachmentsMeta: WorkspaceGmailBodyAttachmentMeta[] = []

  walkMimeParts({
    part: payload,
    plainParts,
    htmlParts,
    attachmentsMeta,
  })

  const plainCombined = plainParts.join('\n').trim()
  const htmlCombined = htmlParts.join('\n').trim()

  // Always derive text from the HTML part when there is one. Receipt mail in
  // particular pairs a near-empty text/plain part (a total and a link) with a
  // fully itemized HTML part, so "plain exists" must not suppress the readable
  // form of the HTML.
  const generatedFromHtml = htmlCombined
    ? convert(htmlCombined, {
        wordwrap: false,
        selectors: [{ selector: 'a', options: { ignoreHref: true } }],
      }).trim()
    : ''

  const bodySizeBytes =
    utf8ByteLength(plainCombined) +
    utf8ByteLength(htmlCombined) +
    utf8ByteLength(generatedFromHtml)

  const truncatedPlain = truncateToUtf8Bytes({
    value: plainCombined,
    maxBytes: MAX_BODY_BYTES,
  })
  const truncatedHtml = truncateToUtf8Bytes({
    value: htmlCombined,
    maxBytes: MAX_BODY_BYTES,
  })
  const truncatedGenerated = truncateToUtf8Bytes({
    value: generatedFromHtml,
    maxBytes: MAX_BODY_BYTES,
  })

  const anyTruncated =
    truncatedPlain.wasTruncated ||
    truncatedHtml.wasTruncated ||
    truncatedGenerated.wasTruncated

  return {
    bodyPlain: truncatedPlain.value || null,
    bodyHtml: truncatedHtml.value || null,
    bodyTextFromHtml: truncatedGenerated.value || null,
    attachmentsMeta,
    bodySizeBytes,
    bodyTruncatedAtBytes: anyTruncated ? MAX_BODY_BYTES : null,
  }
}
