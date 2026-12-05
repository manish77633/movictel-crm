const leads = [
  {
    title: 'Google Sheets',
    time: '2 hrs ago',
    name: 'Rohit Mehra',
    photo: 1,
    company: 'Northline Studio',
    city: 'Jaipur',
    phone: '+91 98•••• 4521',
    message: 'Can we schedule a walkthrough for our sales team?',
    detail: 'Northline Studio · Jaipur',
    status: 'New lead',
    tone: 'blue',
    stage: 'New',
  },
  {
    title: 'Facebook Lead Ads',
    time: 'Today 11:30',
    name: 'Ananya Iyer',
    photo: 2,
    company: 'Orchard Realty',
    city: 'Pune',
    phone: '+91 97•••• 2846',
    message: 'I’d like to know more about the upcoming open house.',
    detail: 'Assigned to Priya Shah · Pune',
    status: 'Owner assigned',
    tone: 'green',
    stage: 'Contacted',
  },
  {
    title: 'Manual entry',
    time: 'Today 11:45',
    name: 'Kabir Singhania',
    photo: 3,
    company: 'Atlas Motors',
    city: 'Indore',
    phone: '+91 99•••• 3708',
    message: 'Please call about availability. My budget is ₹12,50,000.',
    detail: 'Call tomorrow at 10:30 AM · Indore',
    status: 'Follow-up scheduled',
    tone: 'amber',
    stage: 'Follow-up',
  },
  {
    title: 'WhatsApp inbox',
    time: 'Today 12:05',
    name: 'Meera Desai',
    photo: 4,
    company: 'Northline Studio',
    city: 'Pune',
    phone: '+91 96•••• 2370',
    message: 'Thanks. I’m free on Thursday.',
    detail: 'Reply visible in the conversation',
    status: 'Reply received',
    tone: 'green',
    stage: 'Contacted',
  },
] as const

export const leadEvents = [
  ...leads,
  {
    title: 'Website form',
    time: 'Today 12:20',
    name: 'Neha Kulkarni',
    photo: 5,
    message: 'Can patients pay a deposit through Razorpay?',
    detail: 'Kulkarni Dental · Nashik',
    status: 'New lead',
    tone: 'blue',
  },
  {
    title: 'Google Sheets',
    time: 'Today 12:42',
    name: 'Arjun Bhatia',
    photo: 6,
    message: 'Could you send your wholesale catalogue and minimum order?',
    detail: 'Bhatia Textiles · Rajkot',
    status: 'Owner assigned',
    tone: 'green',
  },
  {
    title: 'Facebook Lead Ads',
    time: 'Today 13:10',
    name: 'Simran Kaur',
    photo: 7,
    message: 'Please call after 5. I have a quote to review.',
    detail: 'Kaur Interiors · Ludhiana',
    status: 'Follow-up scheduled',
    tone: 'amber',
  },
  {
    title: 'WhatsApp inbox',
    time: 'Today 13:38',
    name: 'Vikram Rao',
    photo: 8,
    message: 'Friday morning works. Can you share the address?',
    detail: 'Rao Auto · Hyderabad',
    status: 'Reply received',
    tone: 'green',
  },
] as const

export const dailyLeads = [1, 0, 2, 1, 3, 1, 0, 2, 2, 1, 3, 2, 3, 3] as const
export const sourceTotals = [
  { label: 'Google Sheets', count: 11 },
  { label: 'Facebook Lead Ads', count: 8 },
  { label: 'Manual entry', count: 3 },
  { label: 'WhatsApp', count: 2 },
] as const
export const leadSources = leads.slice(0, 3)
export const pipelineStages = [
  { label: 'New', count: 10 },
  { label: 'Contacted', count: 8 },
  { label: 'Follow-up', count: 4 },
  { label: 'Converted', count: 2 },
] as const

export function avatarPath(photo: number) {
  return `/avatars/demo-${String(photo).padStart(2, '0')}.jpg`
}

export const sampleFollowUpsDue = 4
