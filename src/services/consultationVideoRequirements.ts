/** Agora is the selected provider. Recording stays disabled and secrets stay on the Backend. */
export const consultationVideoRequirements = {
  recordingEnabled: false,
  encryptionRequired: true,
  participantRestriction: 'appointment_customer_and_assigned_pharmacist',
  sessionExpiry: 'appointment_end',
  provider: 'agora',
  secretsLocation: 'backend_environment_only',
  requiredCompanyInputs: [
    'Official Agora account owned and controlled by HERA management',
    'Agora App ID supplied by an authorized company representative',
    'Agora App Certificate supplied by an authorized company representative',
    'Confirmation that Cloud Recording remains disabled',
    'Confirmation that paid usage stays disabled unless separately authorized',
    'Two authorized test accounts for a real authenticated consultation call',
    'Named technical representative for integration review',
  ],
  evaluationCriteria: [
    'Technical compatibility with the existing appointment and participant model',
    'Pricing and operational support',
    'Encryption in transit and participant access control',
    'Recording disabled by default and remaining off unless the company later approves recording',
    'Failure handling, session cleanup, and idempotent session creation',
  ],
} as const

export function consultationVideoRecordingEnabled() {
  return false
}
