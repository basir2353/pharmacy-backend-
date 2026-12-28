export function clarificationMessage(number: string, question: string, maxLength = 1000) {
  const text = question.trim()
  const message = `Prescription ${number}: ${text}`
  if (!text || message.length > maxLength) return null
  return message
}

export function matchingClarification<T extends { prescriptionId: string; question: string }>(
  rows: T[], prescriptionId: string, question: string,
) {
  return rows.find((row) => row.prescriptionId === prescriptionId && row.question === question.trim())
}
