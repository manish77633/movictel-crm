export const sessionSlotHeader = 'x-crm-session'

export function validSessionSlot(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)
}

export function sessionCookieName(name: string, slot?: string) {
  return slot ? name + '_' + slot : name
}
