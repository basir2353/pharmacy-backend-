import { measureConsultationResponse, type ConsultationResponseMetric } from './consultationResponse.js'

export type ConversationSummary = {
  id: string
  storeId: string | null
  store: { id: string; name: string; address: string; openUntil: string; pharmacist?: string } | null
  lastMessage: { text: string; from: 'patient' | 'staff'; createdAt: string }
  response?: ConsultationResponseMetric
}

type ThreadWithLatest = {
  id: string
  storeId: string | null
  store: ConversationSummary['store']
  messages: { text: string; from: string; createdAt: Date }[]
  responseMessages?: { from: string; createdAt: Date }[]
}

/** A conversation appears only after it has a real message. */
export function summarizeConversations(threads: ThreadWithLatest[]): ConversationSummary[] {
  return threads.flatMap((thread): ConversationSummary[] => {
    const latest = thread.messages[0]
    if (!latest) return []
    return [{
      id: thread.id, storeId: thread.storeId, store: thread.store,
      lastMessage: {
        text: latest.text, from: latest.from === 'staff' ? 'staff' : 'patient',
        createdAt: latest.createdAt.toISOString(),
      },
      response: measureConsultationResponse(thread.responseMessages ?? thread.messages),
    }]
  }).sort((a, b) => b.lastMessage.createdAt.localeCompare(a.lastMessage.createdAt) || b.id.localeCompare(a.id))
}
