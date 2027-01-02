import type { Dict } from "../types";

export const webChat: Dict["webChat"] = {
  title: "Web Chat",
  description:
    "Create an embeddable web chat widget, style it, grab the install script for your site, and preview it",
  create: "New web chat",
  empty: {
    title: "No web chats yet",
    description:
      "Create a web chat linked to a workflow and install it on your site",
  },
  list: {
    workflowLabel: "Workflow",
    loadError: "Failed to load web chats",
    inactive: "Inactive",
    lastTriggered: "Last triggered {{when}}",
    neverTriggered: "No calls yet",
  },
  createDialog: {
    title: "New web chat",
    workflowLabel: "Workflow",
    workflowPlaceholder: "Select a workflow to link",
    noWorkflows: "Create a workflow first",
    nameLabel: "Name",
    namePlaceholder: "e.g. Support bot",
    submit: "Create",
    cancel: "Cancel",
    success: "Web chat created",
    error: "Failed to create web chat",
  },
  appearance: {
    title: "Appearance & content",
    note: "These settings are saved on the server and reflected in the install script and preview",
    save: "Save",
    saved: "Appearance saved",
    saveError: "Failed to save appearance",
    unsaved: "You have unsaved changes",
    primaryColor: "Primary color",
    position: "Position",
    positionBottomRight: "Bottom right",
    positionBottomLeft: "Bottom left",
    headerTitle: "Bot name",
    headerTitlePlaceholder: "e.g. AI Assistant",
    welcomeText: "Welcome message",
    welcomeTextPlaceholder: "e.g. Hi! How can I help you?",
    suggestions: "Suggested questions",
    suggestionsHint: "One per line",
    disclaimer: "Disclaimer",
    disclaimerPlaceholder: "e.g. AI responses are based on limited data",
  },
  snippet: {
    title: "Install script",
    description: "Paste this script right before </body> on your site",
    copy: "Copy",
    copied: "Install script copied",
    copyError: "Failed to copy",
  },
  preview: {
    title: "Live preview",
    unavailable:
      "Live preview becomes available once the widget bundle is co-deployed",
    reset: "New session",
    resetHint: "Restart the conversation from the beginning",
    identityRequired:
      "Live preview can't start in Required mode. Test with Optional mode instead",
  },
  manage: {
    active: "Active",
    inactive: "Inactive",
    menu: "Manage menu",
    history: "Call history",
    rename: "Rename",
    activate: "Activate",
    deactivate: "Deactivate",
    delete: "Delete",
    activated: "Web chat activated",
    deactivated: "Web chat deactivated",
    toggleError: "Failed to change status",
    renameTitle: "Rename",
    renameLabel: "Name",
    renameSubmit: "Save",
    renamed: "Name updated",
    renameError: "Failed to rename",
  },
  identity: {
    title: "Customer identity verification",
    description:
      "Verify signed-in members with a signature made by your host server. Workflows use the verified member ID as customer info",
    mode: {
      label: "Mode",
      off: "Off",
      offHint: "Start anonymously without checking signatures",
      optional: "Optional",
      optionalHint: "Start anonymously when the signature is missing or wrong, and record why it failed",
      required: "Required",
      requiredHint: "Don't start the conversation unless the signature is verified",
      needsSecret: "Issue a secret first",
    },
    memberSource: {
      label: "Member ID source",
      hint: "Choose which Cafe24 store the signed member ID belongs to. Only organization integrations are listed",
      none: "None",
      missing: "Integration not found ({{id}})",
      loadError: "Failed to load Cafe24 integrations",
    },
    save: "Save identity settings",
    saved: "Customer identity settings saved",
    saveError: "Failed to save customer identity settings",
    unsaved: "You have unsaved changes",
    secret: {
      label: "Secret",
      none: "Not issued yet",
      issuedAt: "Issued {{when}}",
      previousValidUntil: "The previous secret is also accepted until {{when}}",
      issue: "Issue secret",
      rotate: "Rotate secret",
      issued: "Secret issued",
      rotated: "Secret rotated",
      rotateError: "Failed to issue the secret",
      adminOnly: "Only admins can issue or rotate the secret",
    },
    rotateDialog: {
      title: "Rotate the secret?",
      description:
        "A new secret will be issued. The previous secret is still accepted for 24 hours, so update your host server within that time",
      revokePrevious: "Revoke the previous secret now",
      revokePreviousHint:
        "Choose this if the secret leaked. Signatures fail until your host server uses the new value",
      graceNotice: "The older secret that is still accepted will be deleted right away when you rotate",
      confirm: "Rotate",
      cancel: "Cancel",
    },
    plaintext: {
      title: "New secret",
      notice: "Shown only once. It is hidden after 30 seconds, and you can't see it again after closing",
      copy: "Copy",
      copied: "Secret copied",
      copyError: "Failed to copy",
      close: "Close",
      concealed: "The secret is hidden and can't be shown again. Rotate it if you lost it",
    },
    guide: {
      show: "Show setup guide",
      hide: "Hide setup guide",
      stepsTitle: "Setup steps",
      step1: "Issue a secret on this screen. The plaintext is shown only once",
      step2:
        "Store the secret in an environment variable on your host server (e.g. CLEMVION_WEBCHAT_SECRET). Never put it in browser code, repositories, or the install script",
      step3:
        "Create a signature when rendering pages for signed-in members and add it to the boot config. SPAs fetch a new signature and send boot again before 24 hours pass",
      step4:
        "When a member signs out or changes, send boot again with the new identity. On sign-out, leave identity out",
      step5:
        "Turn on Optional mode first, check that identity.verified is true in the execution history, then switch to Required",
      step6:
        "After rotating, update the value on your host server within 24 hours. If the secret leaked, choose \"Revoke the previous secret now\"",
      serverTitle: "Host server examples",
      serverHint:
        "Signatures are made on your host server. If the secret reaches the browser, anyone can make signatures. Sign the string v1.{userId}.{issuedAt}, where issuedAt is in unix seconds",
      bootTitle: "Install script with identity",
      bootHint:
        "Add identity only for signed-in members. Leave it out for visitors who are not signed in",
      cafe24Title: "Cafe24 stores",
      cafe24Intro:
        "Cafe24 store owners can't run server code. A third-party Cafe24 app installed on the store signs on its server in place of your host server",
      cafe24Secret:
        "Hand the issued secret to the app developer. Keep it only on the app server, never in browser code or the store theme",
      cafe24MemberId:
        "The app server signs the signed-in member's Cafe24 member_id as userId. The signature format and examples are the same as above",
      cafe24Source:
        "Choose the store's organization Cafe24 integration in \"Member ID source\" above. Without it, the SOP agent can't handle this widget's customers' Cafe24 orders",
      copy: "Copy",
      copied: "Example copied",
      copyError: "Failed to copy",
    },
  },
  workflowInactive: {
    badge: "Workflow inactive",
    title: "New chats can't start",
    description:
      'The connected workflow "{{workflow}}" is inactive. Activate it to let visitors start chats again',
    open: "Open workflow",
  },
  onboarding: {
    hint: "Set up the appearance and save it, then copy the install script and paste it right before </body> on your site",
  },
};
