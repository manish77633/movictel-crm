export function landingSessionDecision(status: number, remembered: boolean) {
  if (status === 200) return { signedIn: true, retry: false }
  if (status === 401) return { signedIn: false, retry: false }
  return { signedIn: remembered, retry: true }
}
