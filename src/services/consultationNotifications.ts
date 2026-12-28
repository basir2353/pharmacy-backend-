import { notifyCustomer } from './notifications.js'

type ConsultationUpdate = 'book' | 'cancel' | 'reschedule' | 'complete' | 'no_show'

const copy: Record<ConsultationUpdate, { title: string; body: string }> = {
  book: { title: 'Consultation booked', body: 'Your consultation appointment is confirmed.' },
  cancel: { title: 'Consultation cancelled', body: 'Your consultation appointment was cancelled.' },
  reschedule: { title: 'Consultation rescheduled', body: 'Your consultation appointment time has changed.' },
  complete: { title: 'Consultation completed', body: 'Your consultation appointment has been marked complete.' },
  no_show: { title: 'Consultation status updated', body: 'An appointment was marked as a no-show. Open Hera for details.' },
}

export function consultationNotification(input: {
  customerId: string; appointmentId: string; requestId: string; action: ConsultationUpdate
}) {
  return {
    customerId: input.customerId,
    type: 'prescription_consultation',
    ...copy[input.action],
    data: { kind: 'consultation_appointment', appointmentId: input.appointmentId, requestId: input.requestId, status: input.action },
    // Customer push remains unavailable until the separate project is configured.
    inboxOnly: true,
  }
}

export function notifyConsultationUpdate(input: Parameters<typeof consultationNotification>[0], send = notifyCustomer) {
  return send(consultationNotification(input))
}
