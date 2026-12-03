export type CampaignTabAccess = { campaignSheetId: string; tabIds: number[] }

export function campaignTabRules(value: unknown): CampaignTabAccess[] {
  return Array.isArray(value) ? value : []
}

export function canAccessCampaignTab(
  access: { campaignSheetIds?: string[]; campaignTabs?: unknown },
  campaignSheetId?: string,
  tabId?: number,
) {
  if (!access.campaignSheetIds) return true
  if (!campaignSheetId || !access.campaignSheetIds.includes(campaignSheetId)) return false
  const rule = campaignTabRules(access.campaignTabs).find(
    (entry) => entry.campaignSheetId === campaignSheetId,
  )
  return !rule || (tabId !== undefined && rule.tabIds.includes(tabId))
}
