export function normalizeLead(answers: Record<string, string[]>, id: string) {
  const first = (key: string) => answers[key]?.[0]?.trim() || ''
  const number = (first('phone_number') || first('phone')).replace(/[\s().-]/g, '')
  return {
    name: (
      first('full_name') ||
      [first('first_name'), first('last_name')].filter(Boolean).join(' ') ||
      'Lead ' + id
    ).slice(0, 160),
    phone: /^\+[1-9]\d{7,14}$/.test(number) ? number : undefined,
    email: first('email').slice(0, 254),
    company: first('company_name') || first('company'),
    answers,
  }
}
