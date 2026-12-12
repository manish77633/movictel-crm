import { Schema, model, type SchemaDefinition } from 'mongoose'

const fields = Schema.Types.Mixed
type FieldValue<T> = T extends StringConstructor
  ? string
  : T extends NumberConstructor
    ? number
    : T extends BooleanConstructor
      ? boolean
      : T extends DateConstructor
        ? Date
        : T extends { type: infer U }
          ? FieldValue<U>
          : T extends (infer U)[]
            ? FieldValue<U>[]
            : unknown
type DocumentFields<T> = { [K in keyof T]?: FieldValue<T[K]> } & {
  workspaceId: string
  createdAt: Date
  updatedAt: Date
}
function collection<T extends Record<string, unknown>>(
  name: string,
  attributes: T,
  indexes: [Record<string, 1 | -1>, Record<string, unknown>?][] = [],
  scoped = true,
) {
  const definition = {
    ...(scoped ? { workspaceId: { type: String, required: true, index: true } } : {}),
    ...attributes,
  }
  const schema = new Schema<DocumentFields<T>>(
    definition as unknown as SchemaDefinition<DocumentFields<T>>,
    { timestamps: true, autoCreate: false, autoIndex: false, bufferCommands: false },
  )
  for (const [key, options] of indexes) schema.index(key, options)
  return model(name, schema)
}
export const User = collection(
  'User',
  {
    name: String,
    email: { type: String, unique: true },
    phone: String,
    notificationEmails: { type: [String], default: undefined },
    password: String,
    verified: Boolean,
  },
  [],
  false,
)
export const Workspace = collection(
  'Workspace',
  {
    name: String,
    timezone: String,
    archivedAt: Date,
    assignmentCursor: { type: Number, default: 0 },
    clientAssignmentCursor: { type: Number, default: 0 },
    metaFeedbackEnabled: Boolean,
    metaFeedbackSendContact: Boolean,
  },
  [],
  false,
)
export const Member = collection(
  'WorkspaceMember',
  {
    userId: String,
    role: String,
    clientTeamOwnerId: String,
    campaignSheetIds: { type: [String], default: undefined },
    campaignTabs: { type: [fields], default: undefined },
    leadEmailEnabled: Boolean,
  },
  [[{ workspaceId: 1, userId: 1 }, { unique: true }]],
)
export const Session = collection(
  'Session',
  { userId: String, digest: { type: String, unique: true }, expiresAt: Date },
  [[{ expiresAt: 1 }, { expireAfterSeconds: 0 }]],
  false,
)
export const AccountToken = collection(
  'AccountToken',
  { userId: String, digest: { type: String, unique: true }, purpose: String, expiresAt: Date },
  [[{ expiresAt: 1 }, { expireAfterSeconds: 0 }]],
  false,
)
export const Lead = collection(
  'Lead',
  {
    name: String,
    phone: String,
    email: String,
    company: String,
    source: String,
    campaign: String,
    campaignSheetId: String,
    campaignSheetName: String,
    leadReceivedOn: String,
    sheetReceivedTime: String,
    receivedAt: Date,
    sourceTabId: Number,
    sheetFields: [{ label: String, value: String, _id: false }],
    pageId: String,
    formId: String,
    assignedTo: String,
    status: String,
    tags: [String],
    statusUpdatedAt: Date,
    answers: fields,
    consent: String,
    consentAt: Date,
    contactedAt: Date,
    archivedAt: Date,
    externalId: String,
    sheetMetaLeadId: String,
    sheetFeedbackConsent: { type: String, enum: ['unknown', 'granted', 'opted_out'] },
    metaLeadId: String,
    metaCreatedAt: Date,
    metaWebhookReceivedAt: Date,
    metaSavedAt: Date,
    legacyMetaAlertedAt: Date,
    metaIntakeSource: { type: String, enum: ['webhook', 'poller', 'backfill'] },
    metaFormId: String,
    metaConnectionId: String,
    metaClientId: String,
  },
  [
    [
      { workspaceId: 1, source: 1, externalId: 1 },
      { unique: true, partialFilterExpression: { externalId: { $type: 'string' } } },
    ],
    [{ workspaceId: 1, archivedAt: 1, createdAt: -1 }],
    [{ workspaceId: 1, campaignSheetId: 1, archivedAt: 1, createdAt: -1 }],
    [{ workspaceId: 1, assignedTo: 1, status: 1 }],
    [{ workspaceId: 1, phone: 1, consent: 1 }],
    // Keep existing index positions stable because SQL unique guard hashes include them.
    [
      { workspaceId: 1, metaLeadId: 1 },
      { unique: true, partialFilterExpression: { metaLeadId: { $type: 'string' } } },
    ],
  ],
)
export const Note = collection('LeadNote', { leadId: String, authorId: String, text: String }, [
  [{ workspaceId: 1, leadId: 1, createdAt: -1 }],
])
export const Activity = collection(
  'ActivityLog',
  { leadId: String, actorId: String, kind: String, detail: String, eventKey: String },
  [
    [
      { workspaceId: 1, eventKey: 1 },
      { unique: true, partialFilterExpression: { eventKey: { $type: 'string' } } },
    ],
  ],
)
export const FollowUp = collection(
  'FollowUp',
  {
    leadId: String,
    assignedTo: String,
    dueAt: Date,
    description: String,
    priority: String,
    status: String,
    eventKey: String,
    notifiedAt: Date,
  },
  [
    [{ status: 1, dueAt: 1 }],
    [
      { workspaceId: 1, eventKey: 1 },
      { unique: true, partialFilterExpression: { eventKey: { $type: 'string' } } },
    ],
  ],
)
export const Integration = collection(
  'Integration',
  {
    provider: String,
    accountId: String,
    phoneId: String,
    label: String,
    credential: { type: String, select: false },
    expiresAt: Date,
    lastSyncAt: Date,
  },
  [
    [{ workspaceId: 1, provider: 1 }, { unique: true }],
    [
      { provider: 1, phoneId: 1 },
      { unique: true, partialFilterExpression: { phoneId: { $type: 'string' } } },
    ],
  ],
)
export const SheetConnection = collection(
  'SheetConnection',
  {
    workspaceId: { type: String, required: true, index: true },
    kind: { type: String, enum: ['meta'] },
    feedbackDatasetRecordId: String,
    feedbackAuthorizedAt: Date,
    spreadsheetId: {
      type: String,
      required(this: { kind?: string }) {
        return this.kind !== 'meta'
      },
    },
    sheetId: {
      type: Number,
      required(this: { kind?: string }) {
        return this.kind !== 'meta'
      },
    },
    tabName: String,
    campaignName: String,
    clientAssignmentCursor: { type: Number, default: 0 },
    legacyIds: Boolean,
    importGeneration: String,
    tabSelections: {
      type: [{ sheetId: Number, title: String, generation: String, _id: false }],
      default: undefined,
    },
    tabRevision: String,
    lastAttemptAt: Date,
    lastSyncAt: Date,
    lastImported: Number,
    lastChangedAt: Date,
    lastChangeImported: Number,
    lastChangeUpdated: Number,
    skipped: Number,
    error: String,
    leaseUntil: Date,
  },
  [[{ workspaceId: 1, spreadsheetId: 1, sheetId: 1, campaignName: 1 }, { unique: true }]],
)
export const SupportMessage = collection(
  'SupportMessage',
  { clientId: String, authorId: String, sender: String, text: String },
  [[{ workspaceId: 1, clientId: 1, createdAt: -1, _id: -1 }]],
)
export const FacebookPage = collection(
  'FacebookPage',
  { externalId: String, name: String, credential: { type: String, select: false } },
  [[{ workspaceId: 1, externalId: 1 }, { unique: true }]],
)
export const FacebookForm = collection(
  'FacebookForm',
  { externalId: String, pageId: String, name: String, selected: Boolean },
  [
    [
      { pageId: 1, externalId: 1 },
      { unique: true, partialFilterExpression: { selected: true } },
    ],
    [{ workspaceId: 1, pageId: 1, externalId: 1 }, { unique: true }],
  ],
)
export const WebhookEvent = collection(
  'WebhookEvent',
  {
    provider: String,
    eventKey: String,
    payload: fields,
    status: String,
    attempts: Number,
    nextAttemptAt: Date,
    leaseUntil: Date,
    retryGeneration: Number,
    errorClass: String,
  },
  [[{ provider: 1, eventKey: 1 }, { unique: true }], [{ status: 1, createdAt: 1 }]],
)
export const Conversation = collection(
  'Conversation',
  {
    leadId: String,
    phone: String,
    status: String,
    unread: Number,
    lastInboundAt: Date,
    lastInboundPhoneId: String,
    lastMessage: String,
  },
  [[{ workspaceId: 1, phone: 1 }, { unique: true }]],
)
export const Message = collection(
  'Message',
  {
    conversationId: String,
    direction: String,
    text: String,
    type: String,
    mediaId: String,
    status: String,
    externalId: String,
    providerTimestamp: Date,
    templateId: String,
    variables: [String],
    requestId: String,
    mediaUrl: String,
    automationExecution: String,
    providerPhoneId: String,
    startedAt: Date,
  },
  [
    [
      { workspaceId: 1, conversationId: 1, requestId: 1 },
      { unique: true, partialFilterExpression: { requestId: { $type: 'string' } } },
    ],
    [{ status: 1, createdAt: 1 }],
    [
      { workspaceId: 1, externalId: 1 },
      { unique: true, partialFilterExpression: { externalId: { $type: 'string' } } },
    ],
    [{ workspaceId: 1, conversationId: 1, createdAt: 1 }],
  ],
)
export const Template = collection(
  'MessageTemplate',
  {
    name: String,
    category: String,
    language: String,
    body: String,
    status: String,
    externalId: String,
    components: fields,
  },
  [[{ workspaceId: 1, name: 1, language: 1 }, { unique: true }]],
)
export const Automation = collection('Automation', {
  name: String,
  trigger: String,
  action: String,
  formId: String,
  templateId: String,
  templateVariables: [String],
  assignedTo: String,
  delay: Number,
  enabled: Boolean,
})
export const Execution = collection(
  'AutomationExecution',
  { automationId: String, leadId: String, eventKey: String, dueAt: Date, status: String },
  [[{ workspaceId: 1, automationId: 1, eventKey: 1 }, { unique: true }], [{ status: 1, dueAt: 1 }]],
)
export const Notification = collection(
  'Notification',
  {
    userId: String,
    leadId: String,
    text: String,
    read: Boolean,
    eventKey: String,
    batchId: String,
  },
  [
    [{ workspaceId: 1, userId: 1, createdAt: -1 }],
    [{ workspaceId: 1, userId: 1, batchId: 1 }],
    [
      { workspaceId: 1, eventKey: 1 },
      { unique: true, partialFilterExpression: { eventKey: { $type: 'string' } } },
    ],
  ],
)
export const LeadDigest = collection(
  'LeadDigest',
  {
    batchId: String,
    userId: String,
    leadIds: [String],
    deliveredEmails: [String],
    failedEmails: [String],
    availableAt: Date,
    status: String,
    attempts: Number,
    expiresAt: Date,
  },
  [
    [{ workspaceId: 1, batchId: 1, userId: 1 }, { unique: true }],
    [{ status: 1, availableAt: 1 }],
    [{ batchId: 1, status: 1 }],
    [{ expiresAt: 1 }, { expireAfterSeconds: 0 }],
  ],
)
export const Invitation = collection(
  'Invitation',
  { email: String, role: String, digest: String, expiresAt: Date },
  [[{ expiresAt: 1 }, { expireAfterSeconds: 0 }]],
)
export const MetaOAuthState = collection(
  'MetaOAuthState',
  {
    nonce: { type: String, unique: true },
    userId: String,
    clientId: String,
    expiresAt: Date,
    usedAt: Date,
    missingScopes: [String],
  },
  [[{ expiresAt: 1 }, { expireAfterSeconds: 0 }]],
)
export const MetaPendingConnection = collection(
  'MetaPendingConnection',
  {
    selectionId: { type: String, unique: true },
    userId: String,
    clientId: String,
    fbUserId: String,
    encryptedUserToken: { type: String, select: false },
    pages: [{ _id: false, id: String, name: String }],
    scopes: [String],
    tokenExpiresAt: Date,
    expiresAt: Date,
    usedAt: Date,
  },
  [[{ expiresAt: 1 }, { expireAfterSeconds: 0 }]],
)
export const MetaConnection = collection('MetaConnection', {
  clientId: String,
  fbUserId: { type: String, required: true },
  encryptedUserToken: { type: String, required: true, select: false },
  authorizedAt: Date,
  tokenExpiresAt: Date,
  status: { type: String, enum: ['active', 'expired', 'revoked', 'error'], default: 'active' },
  scopes: [String],
  leaseUntil: Date,
  health: String,
  nextHealthCheckAt: Date,
  pageTokenInvalidAt: Date,
  conversionTokenInvalidAt: Date,
  createdBy: { type: String, required: true },
})
export const MetaDeletionReceipt = collection(
  'MetaDeletionReceipt',
  { digest: { type: String, unique: true }, expiresAt: Date },
  [[{ expiresAt: 1 }, { expireAfterSeconds: 0 }]],
  false,
)
export const MetaAudit = collection('MetaAudit', {
  actorId: String,
  connectionId: String,
  action: { type: String, required: true },
  target: String,
})
export const MetaPage = collection(
  'MetaPage',
  {
    connectionId: { type: String, required: true },
    pageId: { type: String, required: true },
    name: String,
    encryptedPageToken: { type: String, required: true, select: false },
    webhookSubscribed: { type: Boolean, default: false },
    lastWebhookAt: Date,
    lastLeadAt: Date,
    lastPollRecoveryAt: Date,
    lastLatencyAlertAt: Date,
    acceptLeadsFrom: Date,
    defaultCampaignId: String,
    nextFormDiscoveryAt: Date,
  },
  [
    [{ workspaceId: 1, connectionId: 1, pageId: 1 }, { unique: true }],
    [{ pageId: 1 }, { unique: true }],
  ],
)
export const MetaLeadForm = collection(
  'MetaLeadForm',
  {
    // Internal MetaPage document ID, distinct from MetaPage.pageId (the provider ID).
    pageId: { type: String, required: true },
    formId: { type: String, required: true },
    name: String,
    campaignConnectionId: String,
    providerInactive: Boolean,
    enabled: { type: Boolean, default: false },
    lastPolledAt: Date,
    pollLeaseUntil: Date,
    nextPollAt: Date,
  },
  [[{ workspaceId: 1, pageId: 1, formId: 1 }, { unique: true }]],
)
export const MetaAdAccount = collection(
  'MetaAdAccount',
  {
    connectionId: { type: String, required: true },
    adAccountId: { type: String, required: true },
    name: String,
  },
  [[{ workspaceId: 1, connectionId: 1, adAccountId: 1 }, { unique: true }]],
)
export const MetaDataset = collection(
  'MetaDataset',
  {
    datasetId: { type: String, required: true },
    connectionId: { type: String, required: true },
    campaignIds: [String],
    connectionDefault: Boolean,
    tokenInvalidAt: Date,
    encryptedAccessToken: { type: String, select: false },
  },
  [[{ workspaceId: 1, connectionId: 1, datasetId: 1 }, { unique: true }]],
)
export const MetaStageEventMapping = collection(
  'MetaStageEventMapping',
  {
    stage: { type: String, required: true },
    eventName: { type: String, required: true },
    enabled: { type: Boolean, default: false },
  },
  [[{ workspaceId: 1, stage: 1, eventName: 1 }, { unique: true }]],
)
export const LeadEvent = collection('LeadEvent', {
  leadId: { type: String, required: true },
  type: { type: String, required: true },
  status: { type: String, enum: ['pending', 'sent', 'failed', 'skipped'], default: 'pending' },
  eventId: { type: String, required: true, unique: true },
  payloadHash: String,
  eventName: String,
  stage: String,
  occurredAt: Date,
  metaLeadId: { type: String, select: false },
  hashedEmail: { type: String, select: false },
  hashedPhone: { type: String, select: false },
  datasetRecordId: String,
  connectionId: String,
  campaignId: String,
  clientId: String,
  errorClass: String,
  fbtraceId: String,
  leaseUntil: Date,
  nextAttemptAt: Date,
  retryGeneration: Number,
  attempts: { type: Number, default: 0, min: 0 },
  error: String,
  sentAt: Date,
})
export const models = [
  User,
  Workspace,
  Member,
  Session,
  AccountToken,
  Lead,
  Note,
  Activity,
  FollowUp,
  Integration,
  SheetConnection,
  SupportMessage,
  FacebookPage,
  FacebookForm,
  WebhookEvent,
  Conversation,
  Message,
  Template,
  Automation,
  Execution,
  Notification,
  LeadDigest,
  Invitation,
  MetaOAuthState,
  MetaPendingConnection,
  MetaDeletionReceipt,
  MetaAudit,
  MetaConnection,
  MetaPage,
  MetaLeadForm,
  MetaAdAccount,
  MetaDataset,
  MetaStageEventMapping,
  LeadEvent,
]
