const RPC_LAZY_TABLES = new Map([
  ['api_bootstrap', ['ChangeLog', 'OpsDedup']],
  ['api_deviceContext', ['ChangeLog']],
  ['api_e1rmTrend', ['ChangeLog']],
  ['api_getJob', ['LlmUsage']],
  ...[
    'api_getSettings',
    'api_llmDebug',
    'api_weekVolume',
    'api_bodyState',
    'api_weekHistory',
    'api_formCatalog',
    'api_healthFlags',
    'api_listPreferences',
    'api_listProposals',
    'api_listGymDevices',
    'api_catalogSearch',
    'api_listProviders',
    'api_getRouting',
    'api_listModels',
    'api_modelMeta',
    'api_exerciseOptions',
    'api_getOutlook',
  ].map((name) => [name, []]),
]);

export function lazyTablesForRpc(fnName) {
  const tables = RPC_LAZY_TABLES.get(fnName);
  return tables ? tables.slice() : null;
}
