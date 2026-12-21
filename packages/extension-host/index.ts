// The manifest schema, contribution points, contracts, and Disposable have
// moved to `folyn-extension-sdk` (publishable, no runtime). This package keeps
// only the runtime — `ExtensionHost` + `ExtensionRuntime` + the legacy
// `Extension`→`Extension` adapter — and re-exports the SDK surface so existing
// `import from '@folyn/extension-host'` keeps working.
export type { Disposable } from 'folyn-extension-sdk';
export { disposable, validateManifest, defineExtension } from 'folyn-extension-sdk';
export { DisposableStore, combineSignals, OwnedRegistry, FOLYN_CORE_OWNER } from 'folyn-extension-sdk';
export type { Registry } from 'folyn-extension-sdk';
export type { Extension, ExtensionApi, ExtensionContext, ExtensionUIContext, ExtensionLoader, ToolExtensionUIContext, FileTypeExtensionUIContext, VaultContext, VaultApi, FileApi, EditorApi, WorkspaceContextApi, CommandRegistryApi, EventApi, ExtensionStorageApi, AiApi, TerminalApi, ProcessApi, ExtensionExecResult, SystemApi, ExtensionFrontWindow, ExportService, FileTypeRegistryApi, ExporterRegistryApi, ExtensionLogger, DialogApi, NotificationApi, WorkspaceApi, WorkspaceContribution, PresentationApi } from 'folyn-extension-sdk';
export { ExtensionHost, extensionHost } from './src/ExtensionHost';
export type { ExtensionState, ExtensionRecord, ExtensionHostHooks, ExtensionApiHandle } from './src/ExtensionHost';
export { ExtensionRuntime, consoleLogger } from './src/ExtensionRuntime';
export {
  registerCapability,
  buildExtensionApi,
  getCapabilityProviders,
  clearCapabilityProviders,
} from './src/capabilityRegistry';
export type { CapabilityProvider } from './src/capabilityRegistry';
export {
  registerContributionAdapter,
  getContributionAdapters,
  clearContributionAdapters,
} from './src/contributionAdapterRegistry';
export type { ContributionAdapter } from './src/contributionAdapterRegistry';
export type {
  ExtensionManifest,
  ExtensionPermissions,
  ExtensionTier,
  ContributionPoints,
  CommandContribution,
  FileTypeContribution,
  ContainerContribution,
  FeatureContribution,
  PageContribution,
  ToolContribution,
  ExporterContribution,
  FileTemplateContribution,
  KeybindingContribution,
  ExportEnhancerContribution,
  MarkdownCodeRendererContribution,
  EditorLanguageContribution,
  HighlightGrammarContribution,
  StorageProviderContribution,
  CollectorContribution,
  CollectorAuthSchema,
  ActivityCollectorMode,
  ActivityDisplayContribution,
  ActivityChipBadge,
  ActivityDetailFormat,
  ActivityMetricAggregate,
  ActivityPaletteColor,
  EntityTypeContribution,
  CollectorExtension,
  CollectorConfigFormProps,
  CollectorEvent,
  CollectorEventEntity,
  CollectorEntityRef,
  CollectorContext,
  ExtensionAiCapability,
  ExtensionAiChatParams,
  ExtensionAiPair,
  ExtensionAiAgentParams,
  ExtensionAiEditFileParams,
  ExtensionAiCreateFileParams,
  ExtensionAiStreamEvent,
  ExtensionAiEventType,
  ExtensionAiEventHandler,
  ExtensionEnv,
  ExtensionTheme,
  ExtensionLocale,
  ExtensionHttpCapability,
  ExtensionSocket,
  ExtensionTcpSocket,
  ExtensionHttpInit,
  ExtensionHttpResponse,
  ExtensionHttpBytesResponse,
  ExtensionAssetResolver,
  ExtensionDirLister,
  ExtensionDownloadResult,
  ExtensionDownloadOptions,
  ExtensionDownloadsCapability,
  ExtensionFileViewProps,
  ExtensionFileViewCapability,
  ExtensionDownloadedFile,
  ExtensionIconsCapability,
  ExtensionIcon,
  ViewMode,
  EditorAccessoryProps,
  EditorProps,
  PreviewProps,
  FileTypeProvider,
  ContainerProps,
  ContainerCategory,
  ContainerExtension,
  ExtensionModule,
  ExporterContext,
  ExporterHandler,
  ExportEnhancerHandler,
  MarkdownCodeRendererProps,
  EditorLanguageFactory,
  HighlightGrammarFn,
  StorageConfigFormProps,
} from 'folyn-extension-sdk';
