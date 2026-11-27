import type { ToolDef } from '../tool_registry.js';
import { hostStatusTool } from './host_status.js';
import { layoutSweepTool, layoutSweepStatusTool, layoutSweepCancelTool } from './layout_sweep.js';
import { hostRegisterExtensionTool } from './host_register_extension.js';
import { hostUnregisterExtensionTool } from './host_unregister_extension.js';
import { hostListRegistrationsTool } from './host_list_registrations.js';
import { hostResetTool } from './host_reset.js';
import { sessionPingTool } from './session_ping.js';
import { recentEventsTool } from './recent_events.js';
import { consoleTailTool } from './console_tail.js';
import { evaluateTool } from './evaluate.js';
import { networkTailTool } from './network_tail.js';
import { popupTailTool } from './popup_tail.js';
import { popupFailuresTool } from './popup_failures.js';
import { errorTailTool } from './error_tail.js';
import { popupRecordTool } from './popup_record.js';
import { popupReplayTool } from './popup_replay.js';
import { reactTreeTool } from './react_tree.js';
import { reactGetStateTool } from './react_get_state.js';
import { reactFindByTextTool } from './react_find_by_text.js';
import { reactFindByRoleTool } from './react_find_by_role.js';
import { vueTreeTool } from './vue_tree.js';
import { vueGetStateTool } from './vue_get_state.js';
import { vueFindByTextTool } from './vue_find_by_text.js';
import { vueFindByRoleTool } from './vue_find_by_role.js';
import { svelteComponentsTool } from './svelte_components.js';
import { svelteFindByTextTool } from './svelte_find_by_text.js';
import { svelteFindByRoleTool } from './svelte_find_by_role.js';
import { solidDetectTool } from './solid_detect.js';
import { solidFindByTextTool } from './solid_find_by_text.js';
import { solidFindByRoleTool } from './solid_find_by_role.js';
import { reduxGetStateTool } from './redux_get_state.js';
import { reduxSubscribeTool } from './redux_subscribe.js';
import { reduxTailTool } from './redux_tail.js';
import { reduxDispatchTool } from './redux_dispatch.js';
import { storeGetStateTool } from './store_get_state.js';
import { storeSubscribeTool } from './store_subscribe.js';
import { storeTailTool } from './store_tail.js';
import { storeDispatchTool } from './store_dispatch.js';
import { sourceMapResolveTool } from './source_map_resolve.js';
import { sessionRecordTool } from './session_record.js';
import { sessionReplayTool } from './session_replay.js';
import { swStatusTool } from './sw_status.js';
import { swLifecycleTailTool } from './sw_lifecycle_tail.js';
import { cacheListTool } from './cache_list.js';
import { cacheInspectTool } from './cache_inspect.js';
import { cacheMatchTool } from './cache_match.js';
import { pwaStatusTool } from './pwa_status.js';
import { pwaInstallabilityTool } from './pwa_installability.js';
import { pwaUpdateAnalyzeTool } from './pwa_update_analyze.js';
import { pwaSnapshotTool } from './pwa_snapshot.js';
import { storageGetTool } from './storage_get.js';
import { idbListTool } from './idb_list.js';
import { idbQueryTool } from './idb_query.js';
import { settingsListSchemaTool } from './settings_list_schema.js';
import { settingsGetTool } from './settings_get.js';
import { settingsSetTool } from './settings_set.js';
import { launchBrowserTool } from './launch_browser.js';
import { browserStatusTool } from './browser_status.js';
import { closeBrowserTool } from './close_browser.js';
import { checkSetupTool } from './check_setup.js';
import { installExtensionTool } from './install_extension.js';
import { registerChromeDevtoolsTool } from './register_chrome_devtools.js';
import { navigateTool, newTabTool } from './navigation.js';
import { interactionActionTools } from './interaction_actions.js';
import { createHelpTool } from './help.js';
import { CDP_TOOLS } from './cdp.js';
import { nameConnectionTool } from './name_connection.js';
import { androidLoadExtensionTool } from './android_extension.js';
import { ANDROID_TOOLS } from './android.js';

// Each per-tool ToolDef<X> is variant-incompatible with ToolDef<ZodRawShape>
// (handler arg is contravariant). The runtime contract is identical, so we
// cast at this boundary; registerTools only reads the description+inputSchema
// and forwards the parsed args back to the handler unchanged.
const BASE_TOOLS: readonly ToolDef[] = Object.freeze([
  hostStatusTool,
  hostRegisterExtensionTool,
  hostUnregisterExtensionTool,
  hostListRegistrationsTool,
  hostResetTool,
  sessionPingTool,
  recentEventsTool,
  consoleTailTool,
  networkTailTool,
  popupTailTool,
  popupFailuresTool,
  errorTailTool,
  popupRecordTool,
  popupReplayTool,
  evaluateTool,
  settingsListSchemaTool,
  settingsGetTool,
  settingsSetTool,
  reactTreeTool,
  reactGetStateTool,
  reactFindByTextTool,
  reactFindByRoleTool,
  vueTreeTool,
  vueGetStateTool,
  vueFindByTextTool,
  vueFindByRoleTool,
  svelteComponentsTool,
  svelteFindByTextTool,
  svelteFindByRoleTool,
  solidDetectTool,
  solidFindByTextTool,
  solidFindByRoleTool,
  storeGetStateTool,
  storeSubscribeTool,
  storeTailTool,
  storeDispatchTool,
  reduxGetStateTool,
  reduxSubscribeTool,
  reduxTailTool,
  reduxDispatchTool,
  sourceMapResolveTool,
  sessionRecordTool,
  sessionReplayTool,
  swStatusTool,
  swLifecycleTailTool,
  cacheListTool,
  cacheInspectTool,
  cacheMatchTool,
  pwaStatusTool,
  pwaInstallabilityTool,
  pwaUpdateAnalyzeTool,
  pwaSnapshotTool,
  storageGetTool,
  idbListTool,
  idbQueryTool,
  navigateTool,
  newTabTool,
  launchBrowserTool,
  browserStatusTool,
  closeBrowserTool,
  checkSetupTool,
  installExtensionTool,
  registerChromeDevtoolsTool,
  layoutSweepTool,
  layoutSweepStatusTool,
  layoutSweepCancelTool,
  ...CDP_TOOLS,
  nameConnectionTool,
  ...ANDROID_TOOLS,
  androidLoadExtensionTool,
  ...interactionActionTools,
] as unknown as readonly ToolDef[]);

// pdl_help documents the registry it belongs to, so it reads TOOLS lazily.
export const TOOLS: readonly ToolDef[] = Object.freeze([
  createHelpTool(() => TOOLS) as unknown as ToolDef,
  ...BASE_TOOLS,
]);
