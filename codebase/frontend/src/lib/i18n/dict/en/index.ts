// Structural contract — `Dict` is derived from `ko/index.ts` but exported via `types.ts`
// so non-reference locales don't take a direct dependency on the reference file.
import type { Dict } from "../types";
import { common } from "./common";
import { sidebar } from "./sidebar";
import { auth } from "./auth";
import { profile } from "./profile";
import { workspace } from "./workspace";
import { invitations } from "./invitations";
import { dashboard } from "./dashboard";
import { workflows } from "./workflows";
import { editor } from "./editor";
import { nodeConfigs } from "./nodeConfigs";
import { triggers } from "./triggers";
import { schedules } from "./schedules";
import { webChat } from "./webChat";
import { integrations } from "./integrations";
import { cafe24Catalog } from "./cafe24Catalog";
import { makeshopCatalog } from "./makeshopCatalog";
import { knowledgeBases } from "./knowledgeBases";
import { procedureBooks } from "./procedureBooks";
import { models } from "./models";
import { llmConfigs } from "./llmConfigs";
import { rerankConfigs } from "./rerankConfigs";
import { authentication } from "./authentication";
import { statistics } from "./statistics";
import { systemStatus } from "./systemStatus";
import { executions } from "./executions";
import { history } from "./history";
import { docs } from "./docs";
import { time } from "./time";
import { errors } from "./errors";
import { errorPage } from "./errorPage";
import { assistant } from "./assistant";
import { agentMemory } from "./agentMemory";

export const en: Dict = {
  common,
  sidebar,
  auth,
  profile,
  workspace,
  invitations,
  dashboard,
  workflows,
  editor,
  nodeConfigs,
  triggers,
  schedules,
  webChat,
  integrations,
  cafe24Catalog,
  makeshopCatalog,
  knowledgeBases,
  procedureBooks,
  models,
  llmConfigs,
  rerankConfigs,
  authentication,
  statistics,
  systemStatus,
  executions,
  history,
  docs,
  time,
  errors,
  errorPage,
  assistant,
  agentMemory,
};
