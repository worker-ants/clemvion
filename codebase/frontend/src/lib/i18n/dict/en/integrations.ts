import type { Dict } from "../types";

export const integrations: Dict["integrations"] = {
  title: "Integrations",
  description: "Connect external services to your workflows",
  new: "New integration",
  marketplace: "Marketplace",
  connected: "Connected",
  notConnected: "Not connected",
  connect: "Connect",
  disconnect: "Disconnect",
  configure: "Configure",
  credentials: "Credentials",
  scopes: "Scopes",
  provider: "Provider",
  status: "Status",
  statusConnected: "Connected",
  statusDisconnected: "Disconnected",
  statusExpired: "Expired",
  reauthorize: "Reauthorize",
  reauthorized: "Reauthorized",
  reauthorizeFailed: "Failed to reauthorize",
  oauthCompleted: "OAuth completed",
  oauthFailed: "OAuth failed",
  created: "Integration created",
  createFailed: "Failed to create integration",
  updated: "Integration updated",
  updateFailed: "Failed to update integration",
  deleted: "Integration deleted",
  deleteFailed: "Failed to delete integration",
  deleteConfirm: "Delete this integration?",
  connectionTest: "Test connection",
  connectionTestSuccess: "Connection test succeeded",
  connectionTestFailed: "Connection failed: {{error}}",
  deletedMcpLabel: "Removed MCP ({{idShort}}…)",
  missingIntegration: "Integration not found (deleted)",
  loadFailed: "Failed to load integrations",
  empty: "No integrations yet",
  addIntegration: "Add Integration",
  searchPlaceholder: "Search integrations...",
  scopeAll: "All",
  statusAll: "All",
  scopePersonal: "Personal",
  scopeOrganization: "Organization",
  refreshAria: "Refresh",
  allServices: "All services",
  statusExpiring: "Expiring",
  statusError: "Error",
  statusAttention: "Attention",
  attentionTitlePlural: "{{count}} integrations need attention",
  attentionTitleSingle: "1 integration needs attention",
  attentionBreakdownExpired: "Expired {{count}}",
  attentionBreakdownExpiring: "Expiring {{count}}",
  attentionBreakdownError: "Error {{count}}",
  attentionClickToFilter: "Click to filter",
  attentionClickToOpen: "Click to open",
  loadFailedHint: "Failed to load integrations.",
  retry: "Retry",
  emptyTitle: "No integrations yet",
  emptyDescription: "Connect external services to use them from your workflows.",
  sectionOrg: "Organization",
  sectionPersonal: "Personal",
  paginationSummary: "Page {{page}} of {{totalPages}} · {{totalItems}} total",
  backToList: "Back to integrations",
  notFound: "Integration not found.",
  inUseError: "Integration is still in use. See the Usage tab for details.",
  tabOverview: "Overview",
  tabSecurity: "Security",
  tabScope: "Scope",
  tabUsage: "Usage",
  tabActivity: "Activity",
  tabDanger: "Danger zone",
  lastUsedRel: "Last used {{relative}}",
  serviceLabel: "Service",
  authTypeLabel: "Auth type",
  nameLabel: "Name",
  saveBtn: "Save",
  cancelBtn: "Cancel",
  editBtn: "Edit",
  createdAtLabel: "Created at",
  lastUsedLabel: "Last used",
  lastRotatedLabel: "Last rotated",
  tokenExpiresLabel: "Token expires",
  tokenExpiresAuto: "Auto-renews · next in {{duration}}",
  testConnectionBtn: "Test connection",
  nameUpdated: "Name updated",
  nameUpdateFailed: "Failed to update name",
  connectionPassed: "Connection test passed",
  webhookReached: "Reached the server (HTTP {{status}}). The path and credentials were not checked.",
  connectionFailedMsg: "Test failed: {{error}}",
  testFailedToast: "Test failed",
  authenticationSection: "Authentication",
  reauthorizeSection: "Reauthorize",
  reauthorizeHint: "Open the provider in a new window to refresh tokens.",
  reauthorizeBtn: "Reauthorize",
  reauthorizeDisabledPendingInstall:
    "You can't reauthorize an integration that hasn't finished installing. Complete the install first.",
  statusInstallTimedOutDetail: "Install timed out — register the store again",
  reauthorizeDisabledInstallTimeout:
    "This integration expired because the install timed out, so it can't be reauthorized. You can register the same store again without deleting this one. If the name is taken, use a different name.",
  reauthorizeDisabledNoAppUrl:
    "This Cafe24 Private integration has no App URL, so a reinstall can't be requested. Delete it and register it again.",
  reauthorizeDisabledMakeshop:
    "MakeShop integrations can't be reauthorized. If something goes wrong, delete the integration and register it again. Reinstalling the app from the shop does not restore an existing integration.",
  reauthorizeHintCafe24Private:
    "Request a reinstall, then click \"Test run\" in Cafe24 Developers to refresh the token.",
  cafe24ReinstallRequestedTitle: "Click \"Test run\" in Cafe24 Developers",
  cafe24ReinstallRequestedDesc:
    "Reinstall requested. Click \"Test run\" on your app in Cafe24 Developers to open the consent screen; once you approve, the integration switches to the new token. The request stays valid for 24 hours.",
  cafe24ReinstallRequestedAt: "Requested at: {{at}}",
  reauthorizeOpened: "Reauthorization window opened",
  integrationReset: "Integration reset",
  reauthorizeFailedToast: "Failed to start reauthorization",
  rotateSection: "Rotate credentials",
  rotateBtn: "Rotate",
  rotateHint: "Existing values are masked. Enter new values to replace; leave untouched fields blank.",
  credentialsRotated: "Credentials rotated",
  rotateFailedDefault: "Rotation failed",
  never: "Never",
  currentScopes: "Current scopes",
  noScopes: "No scopes recorded.",
  missingScopesDetected: "Missing scopes detected",
  requestScopesTitle: "Request additional scopes",
  requestScopesHint: "Selecting scopes already granted has no effect. Triggers a new OAuth flow.",
  alreadyGranted: "(already granted)",
  requestScopesBtn: "Request scopes",
  scopeRequestOpened: "Scope request window opened",
  requestScopesFailed: "Failed to request scopes",
  requestScopesDisabledMakeshop:
    "MakeShop integrations can't be granted new scopes. If you need more, delete the integration and register it again with the scopes you need.",
  requestScopesDisabledInstallTimeout:
    "This integration expired because the install timed out, so it can't be granted new scopes. You can register the same store again with the scopes you need without deleting this one. If the name is taken, use a different name.",
  requestScopesDisabledNoAppUrl:
    "This Cafe24 Private integration has no App URL, so a scope request can't be made. Delete it and register it again.",
  cafe24PrivateScopeRequestTitle:
    "Grant the additional scopes in Cafe24 Developers",
  cafe24PrivateScopeRequestDesc:
    "Enable the additional scopes in your Cafe24 Developers app permission settings, then click \"Test run\" again to refresh the token with the new scopes. (Private apps cannot initiate the OAuth flow externally, so the action must happen on Cafe24.)",
  cafe24PrivateScopeRequestScopesAdded: "Scopes added",
  noScopeOptionsAvailable: "No additional scopes are available for this service.",
  scopeOnlyOauth: "Scope management is only available for OAuth integrations.",
  usageEmpty: "No workflow nodes currently use this integration.",
  usageSummary: "Used by {{nodes}} nodes across {{workflows}} workflows.",
  usageMcpBadge: "MCP",
  usageSopBadge: "SOP",
  usageOpenWorkflow: "Open workflow",
  // Delete-blocked dialog (§7.2)
  deleteBlockedTitle: 'Cannot delete "{{name}}"',
  deleteBlockedDescription:
    "This integration is still referenced by the following workflow nodes.",
  deleteBlockedHint:
    "Please replace or remove these node references before deleting.",
  deleteBlockedClose: "Close",
  activityEmpty: "No calls recorded in the last 7 days.",
  activitySummary: "Last 7 days: {{total}} calls · {{rate}}% success",
  activityDisconnectedTitle: "New activity isn't being recorded",
  activityDisconnectedHint:
    "This integration isn't connected, so new calls aren't being logged. Check its status and reconnect on the Overview tab.",
  activityDisconnectedAction: "View status",
  activityWhen: "When",
  activityApi: "API",
  activityApiUnknown: "—",
  activityStatus: "Status",
  activityDuration: "Duration",
  activityError: "Error",
  scopeChangeTitle: "Change scope",
  scopeChangeHint: "Moving between Personal and Organization shares or un-shares the underlying credentials. Admin only.",
  scopeApply: "Apply",
  scopeChangeConfirm: "Existing credentials will be shared with all workspace members. Continue?",
  scopeUpdated: "Scope updated",
  scopeUpdateFailedDefault: "Failed to update scope",
  scopeToPersonalConfirm: "After switching to Personal, only the person who created this integration can see and use it. Continue?",
  scopeToPersonalWarningTitle: "Some workflows will fail after switching to Personal",
  scopeToPersonalWarningDescription: "The workflows below weren't created by the person who created this integration. After switching, these nodes can't use the integration and their runs will fail.",
  scopeToPersonalWarningConfirm: "Switch to Personal",
  scopeUsagesFailed: "Couldn't check where this integration is used, so the scope wasn't changed",
  dangerDeleteTitle: "Delete integration",
  dangerDeleteHint: "Deletion is blocked if any workflow node references this integration.",
  dangerDeleteBtn: "Delete integration",
  confirmDeleteBtn: "Confirm delete",
  timeJustNow: "just now",
  timeMinutesAgo: "{{minutes}}m ago",
  timeHoursAgo: "{{hours}}h ago",
  timeDaysAgo: "{{days}}d ago",
  unknownService: "Unknown service type: {{type}}",
  stepCounter: "Step {{current}} of 2",
  connectWith: "Connect with {{name}}",
  nameRequired: "Integration name is required",
  selectAtLeastOneScope: "Select at least one scope",
  completeOauth: "Complete OAuth authorization before continuing",
  selectAuthType: "Select an authentication type",
  fieldRequired: "{{label}} is required",
  namePlaceholderWithService: "My {{name}}",
  scopeHint: "Organization scope requires Admin role.",
  authTypeLabel2: "Authentication Type",
  oauthScopesLabel: "OAuth Scopes",
  recommendedBadge: "Recommended",
  approvalRequiredBadge: "Approval required",
  approvalRequiredTooltip:
    "This permission requires separate approval from Cafe24. Without approval, the OAuth flow may reject it as invalid_scope, or API calls may return 403.",
  approvalInquiryLink: "Contact Cafe24 Developer Center →",
  cafe24RestrictedScopeNotice:
    "{{count}} of your selected scopes require separate approval from Cafe24. Without approval, the OAuth flow or subsequent API calls may fail.",
  cafe24RestrictedApprovalApiError:
    "This permission requires separate approval from Cafe24 — {{scopes}}",
  cafe24ScopeWarning:
    "Cafe24 only allows OAuth requests for scopes pre-registered on the app. Every scope you tick here must also be enabled at Cafe24 Developers → My App → Permissions (Scope) — if even one is missing, the OAuth call is rejected with invalid_scope. Start with a single scope and add more once it works.",
  cafe24PrivatePendingTitle: "Complete the Cafe24 Developers setup",
  cafe24PrivatePendingDesc:
    "Your integration has been created in pending state. Once you register the URLs below in Cafe24 Developers and complete Test Run, it will activate automatically.",
  cafe24AppUrlLabel: "App URL (register in Cafe24 Developers → Development Info)",
  cafe24CallbackUrlLabel: "Redirect URI (register in Cafe24 Developers → Development Info)",
  cafe24PrivatePendingSteps:
    "① In Cafe24 Developers → My App → Development Info, copy the full URLs above and paste them into App URL and Redirect URI (the App URL value includes the 22-char install_token at the end — paste the whole thing, don't trim). ② Confirm that Permissions (Scope) match the scopes you requested. ③ Click Test Run and enter your mall ID. After consent, the integration activates.",
  cafe24PrivatePendingViewList: "View integration details",
  cafe24PrivatePendingWaiting:
    "Waiting for Cafe24 Test Run to complete… (auto-refresh)",
  cafe24PrivatePendingTimedOut:
    "Still pending after 10 minutes. Reload this page to keep checking, or open the integration details.",
  cafe24PrivatePendingExpired:
    "Install timed out (24h). You can register the same store again without deleting this integration. If the name is taken, use a different name.",
  cafe24PrivatePendingTerminal:
    "This integration is no longer pending. Open the details for status and next steps.",
  cafe24PrivatePendingLastErrorLabel: "Last callback error",
  cafe24DetailAppUrlTitle: "Cafe24 App URL",
  cafe24DetailAppUrlDesc:
    "Register this URL as the App URL in Cafe24 Developers → My App → Development Info. Cafe24 admin's 'Open app' button and the Developers 'Test run' button both call this URL. If it doesn't match, HMAC verification fails and the call is rejected.",
  oauthPopupClosedNoResult:
    "OAuth popup closed without returning a result. Try again or reload this page.",
  copied: "Copied",
  waitingPopup: "Waiting for the provider popup…",
  oauthComplete: "OAuth authorization complete.",
  authorizePrompt: "Authorize this integration with the provider.",
  timesOutHint: "Times out after 5 minutes.",
  continueBtn: "Continue",
  backToAuth: "Back to auth",
  saveIntegration: "Save integration",
  testingCredentials: "Testing credentials...",
  validationFailed: "Validation failed",
  readyToSave: "Ready to save",
  runningProbe: "Running a preview test against the service registry.",
  checkAuthRetry: "Check the auth step and try again.",
  readyMessage: "{{service}} \"{{name}}\" credentials are ready. Connection will be verified on first use.",
  integrationCreatedToast: "Integration created",
  integrationCreateFailedDefault: "Failed to create integration",
  oauthStartFailed: "Failed to start OAuth",
  oauthContinueInPopup: "Continue in the popup. This window will update when you are done.",
  oauthTimedOutMessage: "OAuth timed out — popup did not return within 5 minutes.",
  oauthTimedOutShort: "Authorization timed out. Please try again.",
  oauthFailedShort: "OAuth failed",
  oauthCompletedToast: "OAuth completed. Continue to save.",
  // OAuth callback popup failure messages by code (CLE-INT-OAUTH-CALLBACK "Error mapping", Task CLE-T-3WGPC0)
  oauthCallbackDenied: "Authorization was cancelled. Try again to connect.",
  oauthCallbackStateInvalid: "We could not verify the authorization request. Start the connection again.",
  oauthCallbackStateExpired: "The authorization request expired. Please try again.",
  oauthCallbackCodeMissing: "No authorization code was received. Please try again.",
  oauthCallbackTokenExchangeFailed: "Could not get a token from the service. Please try again later.",
  oauthCallbackInvalidScope: "Cafe24 rejected the requested scopes. Check the app's scope settings.",
  oauthCallbackInstallExpired: "This integration expired because its install window passed. Connect it again.",
  reauthorizeBtn2: "Reauthorize",
  // ----- Cafe24 mall_id duplicate pre-detection (2026-05-16) -----
  cafe24DuplicateMallTitle: "This mall ID is already connected",
  cafe24DuplicateMallConnectedDesc:
    "A Cafe24 integration for the same mall_id is already active in this workspace. Use the existing integration or delete it first.",
  cafe24DuplicateMallPendingDesc:
    "A Cafe24 integration for the same mall_id is already pending installation. Finish the install on the existing integration, or delete it from integration details and re-register.",
  cafe24DuplicateMallExpiredDesc:
    "A Cafe24 integration for the same mall_id already exists but is expired. Delete the existing one before registering a new one.",
  cafe24DuplicateMallErrorDesc:
    "A Cafe24 integration for the same mall_id already exists in error state. Reauthorize from integration details, or delete it first.",
  cafe24DuplicateMallViewExisting: "Open existing integration",
  cafe24DuplicateMallToast:
    "This mall ID is already connected and cannot be added",
  // Add-integration error toasts (CLE-T-EDQYGH). Install-pending 409s append the retry sentence.
  cafe24InstallPendingByOtherToast:
    "Another member's Cafe24 Private install for this mall is still pending.",
  makeshopInstallPendingByOtherToast:
    "Another member's MakeShop install for this client_id is still pending.",
  retryAfterPendingInstallExpiry:
    "Try again after {{expiresAt}}.",
  editorRequiredToast:
    "Only Editors and above can add or change integrations.",
  adminRequiredToast:
    "Only Admins and above can add or change organization integrations.",
  // Name conflict (INTEGRATION_NAME_TAKEN) and the rejected switch to personal when the creator has left
  // (INTEGRATION_OWNER_NOT_MEMBER). NERV CLE-INT-MANAGE "Error codes" · REQ-INTMGMT-067, Task CLE-T-PS7JQY.
  nameTakenToast:
    "An integration with this name already exists. Enter a different name.",
  ownerNotMemberToast:
    "The person who created this integration is no longer in the workspace, so it can't be made personal. Keep it as an organization integration or delete it.",
  addIntegrationForbidden:
    "Only Editors and above can add integrations.",
  pendingInstallScopeKept:
    "Continuing an integration that was already waiting for install. Its scope stays {{scope}}.",
  cafe24DuplicateMallChecking: "Checking…",
  // ----- Cafe24 begin-time validation (frontend pre-check) -----
  cafe24ValidateMallIdPattern:
    "Mall ID must be 3–50 lowercase letters, digits, or hyphens.",
  cafe24ValidateAppType: "Cafe24 app type must be 'public' or 'private'.",
  cafe24ValidatePrivateClientIdRequired: "Private apps require client_id.",
  cafe24ValidatePrivateClientSecretRequired:
    "Private apps require client_secret.",
  // ----- MakeShop (install-first confidential client) -----
  makeshopExtraFieldsHint:
    "Enter the OAuth client_id / client_secret issued in MakeShop Partner Center. You do not enter the shop identifier (shop_uid) — it is delivered automatically when the ShopStore app is installed.",
  makeshopValidateClientIdRequired: "MakeShop client_id is required.",
  makeshopValidateClientSecretRequired: "MakeShop client_secret is required.",
  makeshopPendingTitle: "Finish setup in MakeShop Partner Center",
  makeshopPendingDesc:
    "The integration was created in a pending state. Register the URLs below on your ShopStore app in MakeShop Partner Center, then install the app from your store to activate it automatically.",
  makeshopAppUrlLabel: "App URL (register on the ShopStore app in MakeShop Partner Center)",
  makeshopCallbackUrlLabel: "Redirect URI (register in MakeShop Partner Center)",
  makeshopPendingSteps:
    "① In MakeShop Partner Center → ShopStore app settings, copy and register the App URL and Redirect URI exactly as shown above (the App URL includes the trailing install token). ② Confirm the requested scopes match the app's permissions. ③ Install the app from your store to activate the integration.",
  makeshopPendingViewList: "View integration",
  makeshopPendingWaiting: "Waiting for the MakeShop app install to complete… (auto-refresh)",
  makeshopPendingTimedOut:
    "Still not active after 10 minutes. Refresh the page to re-check or open the integration detail.",
  makeshopPendingExpired:
    "The install expired before it completed. You can register the same store again without deleting this integration. If the name is taken, use a different name.",
  makeshopPendingTerminal:
    "This integration is no longer pending. Check its status and next steps on the detail page.",
  makeshopPendingLastErrorLabel: "Last callback error",
  // Known statusReason → user-safe messages (W7: prevent raw internal error exposure)
  makeshopErrorOauthTokenExchangeFailed:
    "OAuth token exchange failed. Check your app settings in MakeShop Partner Center and reinstall the app.",
  makeshopErrorOauthStateMismatch:
    "OAuth state mismatch. Please restart the install flow.",
  makeshopErrorOauthStateExpired:
    "OAuth state expired. Please restart the install flow.",
  makeshopErrorOauthInvalidScope:
    "The requested scopes do not match the app permissions. Check the scope settings in Partner Center.",
  makeshopErrorGenericCallback:
    "A problem occurred during install. Check your Partner Center settings and try again.",
  makeshopDetailAppUrlTitle: "MakeShop App URL",
  makeshopDetailAppUrlDesc:
    "Register this value as the 'App URL' of your ShopStore app in MakeShop Partner Center. Installing the app from a store calls this URL. If the URL does not match, HMAC verification fails and the call is rejected.",
};
