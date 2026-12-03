import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { frontend } from './config.js'

type DigestLead = { id: string; campaign: string; tab: string; name: string; received: string }
const heroCid = 'lead-summary-hero@movictel-crm'
const heroPath = fileURLToPath(new URL('../assets/lead-summary-hero.png', import.meta.url))
const leadLimit = 20
const ink = '#171d38'
const muted = '#515e7c'
const blue = '#2451ec'
const line = '#dfe5f8'
const paper = '#ffffff'
const lavender = '#eef0ff'
const canvas = '#f5f4ff'
const font = 'Arial, Helvetica, sans-serif'

function escape(value: string) {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ??
      character,
  )
}

const brand = (size: number) => `
  <table role="presentation" border="0" cellspacing="0" cellpadding="0">
    <tr>
      <td width="${size}" height="${size}" align="center" bgcolor="${blue}" style="width:${size}px;height:${size}px;border-radius:8px;white-space:nowrap;font-size:0;">
        ${[7, 12, 17, 10].map((height) => `<span style="display:inline-block;width:2px;height:${height}px;margin:0 1px;background:#fff;border-radius:2px;vertical-align:middle;"></span>`).join('')}
      </td>
      <td style="padding-left:10px;color:${ink};font-family:${font};font-size:${size === 32 ? 20 : 15}px;font-weight:700;white-space:nowrap;">movictel-CRM</td>
    </tr>
  </table>`

const mobileStyles = `
  @media only screen and (max-width:580px) {
    .frame-pad { padding:12px 8px !important; }
    .header-pad { padding:16px !important; }
    .brand-cell,.label-cell { display:block!important;width:100%!important;text-align:center!important; }
    .brand-cell table { margin:0 auto!important; }
    .label-cell { padding:9px 0 0!important; }
    .hero-art,.hero-copy { display:block!important;width:auto!important;text-align:center!important; }
    .hero-art { padding:12px 16px 0!important; }
    .hero-img { width:170px!important; }
    .hero-copy { padding:8px 18px 22px!important; }
    .hero-title { font-size:26px!important;line-height:31px!important; }
    .content-pad { padding:17px 12px 20px!important; }
    .summary-pad { padding:11px 13px!important; }
    .lead-grid,.lead-grid tbody { display:block!important;width:100%!important; }
    .lead-grid { border:0!important;background:transparent!important; }
    .lead-head { display:none!important; }
    .lead-row { display:block!important;position:relative!important;border:1px solid ${line}!important;border-radius:10px!important;padding:11px 10px!important;margin-bottom:8px!important;background:#fff!important; }
    .lead-cell { display:block!important;width:auto!important;padding:0!important;border:0!important;text-align:left!important; }
    .lead-person { padding-right:92px!important; }
    .lead-campaign,.lead-received { margin:5px 76px 0 40px!important; }
    .lead-action { position:absolute!important;top:12px!important;right:10px!important; }
    .lead-action a { font-size:11px!important;padding:7px 8px!important; }
    .cta a { display:block!important; }
    .footer-brand,.footer-help { display:block!important;width:auto!important;text-align:left!important; }
    .footer-help { padding:12px 0 0!important; }
  }
  @media only screen and (max-width:340px) {
    .lead-person { padding-right:0!important; }
    .lead-campaign,.lead-received { margin-right:0!important; }
    .lead-action { position:static!important;margin:9px 0 0 40px!important; }
  }
`

function leadRow(lead: DigestLead, link: string, index: number) {
  const initials = lead.name
    .trim()
    .split(/\s+/u)
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? '')
    .join('')
    .toLocaleUpperCase()
  const alternate = index % 2 === 1
  const avatar = alternate ? '#f0e5ff' : '#e3edff'
  const avatarInk = alternate ? '#6236b6' : '#254b9d'
  const cellStyle = `padding:12px 8px;border-bottom:1px solid ${line};vertical-align:middle;overflow-wrap:anywhere;word-break:break-word;`
  return `
    <tr class="lead-row" bgcolor="${alternate ? '#fcfcff' : paper}">
      <td class="lead-cell lead-person" width="29%" style="${cellStyle}padding-left:12px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
          <tr>
            <td width="32" valign="middle">
              <span aria-hidden="true" style="display:inline-block;width:32px;height:32px;line-height:32px;border-radius:16px;background:${avatar};text-align:center;color:${avatarInk};font-size:11px;font-weight:700;">${escape(initials)}</span>
            </td>
            <td dir="auto" style="padding-left:8px;color:${ink};font-size:13px;font-weight:700;overflow-wrap:anywhere;word-break:break-word;">${escape(lead.name)}</td>
          </tr>
        </table>
      </td>
      <td class="lead-cell lead-campaign" width="23%" style="${cellStyle}">
        <span dir="auto" style="display:inline-block;padding:4px 8px;border-radius:10px;background:${lavender};color:#3149b9;font-size:11px;font-weight:700;">${escape(lead.campaign)}</span>
        ${lead.tab && lead.tab !== lead.campaign ? `<span dir="auto" style="display:block;margin-top:4px;color:${muted};font-size:11px;">${escape(lead.tab)}</span>` : ''}
      </td>
      <td class="lead-cell lead-received" width="28%" style="${cellStyle}color:${muted};font-size:12px;line-height:18px;">${escape(lead.received || 'Time unavailable')}</td>
      <td class="lead-cell lead-action" width="20%" align="right" style="${cellStyle}padding-right:12px;">
        <a href="${escape(link)}" aria-label="${escape('View lead for ' + lead.name)}" style="display:inline-block;padding:7px 10px;border:1px solid #8ba1ff;border-radius:7px;background:#fff;color:#2145d3;text-decoration:none;font-size:12px;font-weight:700;line-height:16px;">View Lead</a>
      </td>
    </tr>`
}

export function leadDigestContent(workspaceId: string, batchId: string, rows: DigestLead[]) {
  const hasHero = existsSync(heroPath)
  const campaigns = new Map<string, number>()
  for (const lead of rows) campaigns.set(lead.campaign, (campaigns.get(lead.campaign) ?? 0) + 1)
  const leadTitle = `${rows.length} new ${rows.length === 1 ? 'lead' : 'leads'}`
  const campaignTitle = `${campaigns.size} ${campaigns.size === 1 ? 'campaign' : 'campaigns'}`
  const subject = `${leadTitle} across ${campaignTitle}`
  const headline = `${rows.length} New ${rows.length === 1 ? 'Lead' : 'Leads'} Across`
  const headlineCampaigns = `${campaigns.size} ${campaigns.size === 1 ? 'Campaign' : 'Campaigns'}`
  const url = (params: Record<string, string>) =>
    new URL(
      '/workspace?' + new URLSearchParams({ workspace: workspaceId, view: 'Leads', ...params }),
      frontend,
    ).href
  const all = url({ batch: batchId })
  const support = url({ view: 'Support' })
  const visible = rows.slice(0, leadLimit).map((lead) => ({ lead, link: url({ lead: lead.id }) }))
  const footer = rows.length > leadLimit ? `Showing ${leadLimit} of ${rows.length} new leads.` : ''
  const summary = Array.from(
    campaigns,
    ([name, count]) => `
    <tr>
      <td class="summary-pad" dir="auto" width="68%" style="padding:10px 18px;border-bottom:1px solid #dde3fa;color:${ink};font-weight:700;font-size:15px;word-break:break-word;">${escape(name)}</td>
      <td class="summary-pad" width="32%" align="right" style="padding:10px 18px;border-bottom:1px solid #dde3fa;color:${ink};font-weight:700;font-size:17px;">${count}</td>
    </tr>`,
  ).join('')
  return {
    subject,
    text: [
      subject,
      '',
      ...Array.from(campaigns, ([name, count]) => `${name} · ${count}`),
      '',
      ...visible.map(({ lead, link }) =>
        [lead.name, lead.campaign, lead.tab !== lead.campaign ? lead.tab : '', lead.received, link]
          .filter(Boolean)
          .join(' · '),
      ),
      '',
      ...(footer ? [footer] : []),
      'View all new leads: ' + all,
      'Contact support: ' + support,
    ].join('\n'),
    attachments: hasHero
      ? [
          {
            filename: 'lead-summary-hero.png',
            path: heroPath,
            cid: heroCid,
            contentType: 'image/png',
          },
        ]
      : [],
    html: `<!doctype html>
<html lang="en" dir="ltr">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">
  <title>${escape(subject)}</title>
  <style>${mobileStyles}</style>
</head>
<body style="margin:0;padding:0;background:${canvas};color:${ink};font-family:${font};">
  <table lang="en" dir="ltr" role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="${canvas}" style="width:100%;background:${canvas};">
    <tr><td class="frame-pad" align="center" style="padding:24px 12px;">
      <!--[if mso]><table role="presentation" width="680" align="center" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="${paper}" style="width:100%;max-width:680px;border:1px solid ${line};border-radius:18px;background:${paper};">
        <tr><td class="header-pad" style="padding:16px 26px;border-bottom:1px solid #e9eafe;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td class="brand-cell" align="left">${brand(32)}</td>
              <td class="label-cell" align="right" style="color:#364990;font-size:12px;line-height:18px;font-weight:700;">New Lead Notification</td>
            </tr>
          </table>
        </td></tr>
        <tr><td bgcolor="#ecedff" style="background:#ecedff;background-image:linear-gradient(130deg,#ebe4ff 0%,#f5f5ff 49%,#e0ebff 100%);">
          <table role="presentation" dir="rtl" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              ${
                hasHero
                  ? `<td class="hero-art" dir="ltr" width="39%" align="center" valign="middle" style="padding:12px 16px 12px 0;">
                <img class="hero-img" src="cid:${heroCid}" width="208" alt="" style="display:inline-block;width:100%;max-width:208px;height:auto;border:0;">
              </td>`
                  : ''
              }
              <td class="hero-copy" dir="ltr" width="${hasHero ? '61%' : '100%'}" valign="middle" style="padding:24px 12px 24px 30px;">
                <h1 class="hero-title" style="margin:0;font-family:${font};color:${ink};font-size:32px;line-height:37px;font-weight:700;">${escape(headline)} <span style="white-space:nowrap;">${escape(headlineCampaigns)}</span></h1>
                <p style="margin:9px 0 0;color:${muted};font-size:14px;line-height:21px;">You have received new leads in your CRM.</p>
              </td>
            </tr>
          </table>
        </td></tr>
        <tr><td class="content-pad" style="padding:20px 25px 24px;">
          <table width="100%" cellspacing="0" cellpadding="0" border="0" aria-label="New leads by campaign" bgcolor="${lavender}" style="width:100%;border-radius:12px;background:${lavender};font-family:${font};">
            <thead><tr>
              <th scope="col" class="summary-pad" width="68%" align="left" style="padding:12px 18px 4px;color:${muted};font-size:12px;font-weight:400;">Campaign</th>
              <th scope="col" class="summary-pad" width="32%" align="right" style="padding:12px 18px 4px;color:${muted};font-size:12px;font-weight:400;">New Leads</th>
            </tr></thead>
            <tbody>${summary}</tbody>
            ${campaigns.size > 1 ? `<tfoot><tr><th scope="row" align="left" style="padding:9px 18px;color:${ink};font-size:13px;">Total</th><td align="right" style="padding:9px 18px;color:${ink};font-weight:700;font-size:16px;">${rows.length}</td></tr></tfoot>` : ''}
          </table>
          <h2 style="margin:20px 0 10px;font-family:${font};color:${ink};font-size:19px;line-height:24px;">Lead Details</h2>
          <table class="lead-grid" width="100%" cellspacing="0" cellpadding="0" border="0" aria-label="New lead details" style="width:100%;table-layout:fixed;border:1px solid ${line};border-radius:10px;">
            <thead class="lead-head">
              <tr bgcolor="#eef1fc">
                <th scope="col" width="29%" align="left" style="padding:10px 8px 10px 12px;color:${ink};font-size:12px;">Lead Name</th>
                <th scope="col" width="23%" align="left" style="padding:10px 8px;color:${ink};font-size:12px;">Campaign</th>
                <th scope="col" width="28%" align="left" style="padding:10px 8px;color:${ink};font-size:12px;">Received At</th>
                <th scope="col" width="20%" align="right" style="padding:10px 12px 10px 8px;color:${ink};font-size:12px;">Action</th>
              </tr>
            </thead>
            <tbody>${visible.map(({ lead, link }, index) => leadRow(lead, link, index)).join('')}</tbody>
          </table>
          ${footer ? `<p style="margin:12px 0 0;text-align:center;color:${muted};font-size:12px;line-height:18px;">${escape(footer)}</p>` : ''}
          <div class="cta" style="margin:20px 0 0;text-align:center;">
            <a href="${escape(all)}" style="display:inline-block;padding:12px 24px;border-radius:8px;background:${blue};color:#fff;text-decoration:none;font-size:14px;font-weight:700;line-height:20px;">View All New Leads <span aria-hidden="true">&rarr;</span></a>
          </div>
        </td></tr>
        <tr><td class="header-pad" bgcolor="#f9f9ff" style="padding:15px 25px;border-top:1px solid ${line};background:#f9f9ff;border-radius:0 0 18px 18px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr>
              <td class="footer-brand" align="left">${brand(23)}</td>
              <td class="footer-help" align="right"><a href="${escape(support)}" style="color:#2248ce;text-decoration:underline;font-size:12px;font-weight:700;">Contact Support</a></td>
            </tr>
          </table>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`,
  }
}
