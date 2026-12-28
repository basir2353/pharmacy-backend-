import fs from 'node:fs'
import { createWorker } from 'tesseract.js'
import { extractMedicineHintFromScan } from './medicineAlternatives.js'
import { createSerialWorker } from './serialWorker.js'

const ocrWorker = createSerialWorker(() => createWorker('eng'))

/** Release the shared Tesseract worker (tests / graceful shutdown). */
export async function terminateOcrWorker() {
  await ocrWorker.close()
}

/** Collapse OCR noise while preserving line structure used by medicine hint parsing. */
export function cleanOcrText(raw: string) {
  return raw
    .replace(/\u0000/g, '')
    .split(/\r?\n/)
    .map((line) => line.replace(/[^\S\n]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .trim()
}

export async function recognizeImageText(input: {
  filePath?: string
  buffer?: Buffer
}): Promise<{ text: string; medicineHint: string; confidence: number | null }> {
  const source = input.buffer ?? (input.filePath ? fs.readFileSync(input.filePath) : null)
  if (!source || source.length === 0) {
    return { text: '', medicineHint: '', confidence: null }
  }

  const result = await ocrWorker.run((worker) => worker.recognize(source))
  const text = cleanOcrText(result.data.text || '')
  const medicineHint = text ? extractMedicineHintFromScan(text) : ''
  const confidence =
    typeof result.data.confidence === 'number' && Number.isFinite(result.data.confidence)
      ? result.data.confidence
      : null

  return { text, medicineHint, confidence }
}
