// src/plugin/v2-gui-module.d.ts — the OpenCode Desktop GUI plugin SDK, mirrored
// structurally (ADR-0010's mirror rule; ADR-0026): the Psychoscript contract
// 1.22 types the Rates & usage GUI half (src/rates-usage/gui/) consumes, as
// shipped by the desktop app this release targets (2.6.x).
//
// OpenCode Desktop 2.6 replaced the Electron/Solid `@opencode/plugin/gui`
// runtime with Psychoscript: a plugin is a folder with a `plugin.toml` manifest
// and plain JS/TS source (or a prebuilt CommonJS bundle) that the desktop
// injects the `@opencode/plugin` and `@opencode/ui` modules into. The official
// editor declarations live in the `@opencode/plugin/gui-experimental/
// opencode.d.ts` package export, but that package cannot become a dependency
// of this repo: `@opencode/plugin` 2.6.6 peer-requires `solid-js >=1.9.0`, a
// requirement shape `tests/dependency-pins.test.ts` deliberately cannot model
// (see ADR-0026). So this file mirrors the contract slice we use — top-level
// ambient globals (as the generated `opencode.d.ts` declares them) plus the two
// host modules.
//
// Mirrored: `@opencode/plugin` (`defineWindow`), `@opencode/ui` (the `ui.*`
// node constructors used), `WindowContext`, the contribution specs (`PanelSpec`,
// `CommandSpec`, `MenuItemSpec`), the host services used (`Sessions`, `Models`,
// `Server`, `Layout`), and the reactive primitives (`Signal`, `ScriptSignal`,
// `Contribution`, `View`, `task`). When the desktop SDK moves, widen this
// mirror deliberately — the GUI program then fails the type-check at any moved
// call site, the same loud failure the other host mirrors give.

// Semantic tokens the panel uses (`Color` is one of these or a hex literal).

type SemanticToken =
  | "bg-base"
  | "surface-1"
  | "text-strong"
  | "text-base"
  | "text-weak"
  | "text-weaker"
  | "border-weak"
  | "status-success"
  | "status-warning"
  | "status-danger"

type HexColor = `#${string}`
type Color = SemanticToken | HexColor

// Enums -------------------------------------------------------------------------

type FontWeight = "regular" | "medium" | "semibold" | "bold" | number
type UiAlign = "start" | "center" | "end" | "stretch"
type UiJustify = "start" | "center" | "end" | "between"
type UiSize = number | "full" | `${number}%`
type MemoVersion = string | number | boolean | null | undefined
type IconName = string
type PanelMobileKind = "tab" | "menu" | "drawer"
type CommandSection = "general" | "session" | "navigation" | "model" | "terminal" | "prompt"
type MenuName =
  "session.panel" | "server.add" | "server.row" | "session.message" | "session.row" | "composer.add"
type ResourceStatus = "loading" | "ready" | "error"
type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"
type PanelState = "closed" | "listed" | "selected" | "visible"
type OpenPanelMode = "open" | "preview" | "append" | "select"
type ResolvedPanelPane = "side" | "split" | "bottom"
type DisposeReason = "quit" | "reload" | "disable" | "window-close"
type UiEventKind =
  | "press"
  | "middle-press"
  | "hover"
  | "submit"
  | "change"
  | "select"
  | "visible-rows"
  | "pointer-down"
  | "pointer-move"
  | "pointer-up"
  | "scroll"
  | "key-down"
  | "key-up"
  | "drag"
  | "link"

// Opaque host types ------------------------------------------------------------

/** An element a `ui.*` constructor built. Pass it to a parent or return it from a render. */
interface UiNode {
  readonly __opencodeBrand: "UiNode"
}

/** What `plugin.defineWindow` and `plugin.defineApp` return. Export it from the entry module. */
interface PluginHalf {
  readonly __opencodeBrand: "PluginHalf"
}

// Reactive primitives -----------------------------------------------------------

/** An event source. Connections disconnect on their own when the plugin half that made them goes away. */
interface Signal<T extends unknown[] = []> {
  Connect(callback: (...args: T) => void): Connection
  Once(callback: (...args: T) => void): Connection
  Wait(): Promise<T extends [] ? void : T extends [infer Single] ? Single : T>
}

/** A signal a plugin fires itself, from `ctx.CreateSignal()`. */
interface ScriptSignal<T extends unknown[] = []> {
  Connect(callback: (...args: T) => void): Connection
  Once(callback: (...args: T) => void): Connection
  Wait(): Promise<T extends [] ? void : T extends [infer Single] ? Single : T>
  /** Fires the signal, adds 1 to its version and asks the window to redraw. */
  Fire(...args: T): void
  Version(): number
}

interface Connection {
  readonly Connected: boolean
  Disconnect(): void
}

/** A contribution a plugin added. The host withdraws it when the plugin half goes away. */
interface Contribution {
  Withdraw(): void
  Refresh(): void
}

/** A scheduled task handle returned by `task.spawn`, `task.defer`, or `task.delay`. */
interface TaskHandle {
  cancel(): void
}

/** Cooperative scheduling on the host's frame clock. */
interface TaskLibrary {
  spawn<A extends unknown[], R = unknown>(callback: (...args: A) => R, ...args: A): TaskHandle
  defer<A extends unknown[], R = unknown>(callback: (...args: A) => R, ...args: A): TaskHandle
  delay<A extends unknown[], R = unknown>(
    seconds: number,
    callback: (...args: A) => R,
    ...args: A
  ): TaskHandle
  wait(seconds?: number): Promise<number>
  cancel(handle: TaskHandle): void
}

declare const task: TaskLibrary

// View / events -----------------------------------------------------------------

interface UiEvent {
  kind: UiEventKind
  key?: string
  text?: string
  checked?: boolean
  value?: string
  [field: string]: unknown
}

type UiHandler = (event: UiEvent) => void

/** What a render callback receives first. Render callbacks must be synchronous. */
interface View {
  readonly dark: boolean
  readonly reducedMotion: boolean
  Memo(key: string, version: MemoVersion, build: () => UiNode | null | undefined): UiNode | null
  Handler(callback: UiHandler): UiHandler
}

// UI node props (the slice the panel uses) ---------------------------------------

interface UiLayoutProps {
  key?: string
  w?: UiSize
  h?: UiSize
  minW?: number
  minH?: number
  maxW?: number
  maxH?: number
  grow?: number
  shrink?: boolean
  pad?: number
  px?: number
  py?: number
  pt?: number
  pr?: number
  pb?: number
  pl?: number
  m?: number
  mx?: number
  my?: number
  mt?: number
  mr?: number
  mb?: number
  ml?: number
  opacity?: number
  label?: string
  help?: string
  role?: string
}

interface UiBoxProps extends UiLayoutProps {
  gap?: number
  align?: UiAlign
  justify?: UiJustify
  center?: boolean
  wrap?: boolean
  fill?: Color
  scrollY?: boolean
  scrollX?: boolean
  color?: Color
}

interface UiTextProps extends UiLayoutProps {
  size?: number
  weight?: FontWeight
  lineHeight?: number
  color?: Color
  mono?: boolean
  tabular?: boolean
  wrap?: boolean
  noWrap?: boolean
  truncate?: boolean
  selectable?: boolean
  textAlign?: "start" | "center" | "end"
  maxLines?: number
}

interface UiRichSegment {
  text: string | number
  color?: Color
  bold?: boolean
  weight?: FontWeight
  italic?: boolean
  mono?: boolean
  size?: number
  underline?: boolean | Color
  strike?: boolean | Color
  href?: string
}

type UiRichItem = string | number | UiRichSegment | false | null | undefined

interface UiSpacerProps extends UiLayoutProps {}

interface UiProgressBarProps extends UiLayoutProps {
  value?: number
  max?: number
  tone?: "accent" | "success" | "warning" | "danger" | "neutral"
  height?: number
  indeterminate?: boolean
  label?: string
}

type ButtonVariant =
  "neutral" | "contrast" | "primary" | "ghost" | "ghost-muted" | "outline" | "danger" | "submit"
type ControlSize = "small" | "normal" | "large"

interface UiIconButtonProps extends UiLayoutProps {
  icon: IconName
  variant?: ButtonVariant
  size?: ControlSize
  disabled?: boolean
  pressed?: boolean
  color?: Color
  keybind?: string
  onPress?: UiHandler
}

/** `require("@opencode/ui")`: the `ui.*` node constructors this plugin uses. */
interface UiLibrary {
  col(props: UiBoxProps, children?: (UiNode | string | number | null | undefined | false)[]): UiNode
  row(props: UiBoxProps, children?: (UiNode | string | number | null | undefined | false)[]): UiNode
  box(props: UiBoxProps, children?: (UiNode | string | number | null | undefined | false)[]): UiNode
  text(content: string | number, props?: UiTextProps): UiNode
  rich(items: UiRichItem[], props?: UiTextProps): UiNode
  progressBar(props: UiProgressBarProps): UiNode
  iconButton(props: UiIconButtonProps): UiNode
}

// Host services ------------------------------------------------------------------

/** A session as the app holds it (the slice the panel reads). */
interface Session {
  id: string
  serverId: string
  directory: string
  title: string
  providerId?: string
  modelId?: string
  busy: boolean
  version: number
  [field: string]: unknown
}

interface SessionsService {
  Get(sessionId: string, server?: string): Session | null
  Routed(): Session | null
  readonly Changed: Signal<[Session]>
  readonly RoutedChanged: Signal<[Session | undefined]>
}

interface ModelEntry {
  providerId: string
  modelId: string
  name: string
  free: boolean
  paid: boolean
}

interface ModelsService {
  List(): ModelEntry[]
  readonly Changed: Signal<[]>
}

interface ServerResponse<T = any> {
  ok: boolean
  status: number
  json?: T
  text: string
  error?: string
}

interface ServerRequestOptions {
  server?: string
  directory?: string
  headers?: Record<string, string>
  timeout?: number
}

interface ServerResourceOptions {
  server?: string
}

interface ServerEventOptions {
  server?: string
  allServers?: boolean
}

interface ServerEvent<T = any> {
  type: string
  data: T
  serverId: string
  server?: string
  directory?: string
}

/** One item a `items: true` resource read splits out of a list answer. */
interface ResourceItem {
  id: string
  kind: string
  created?: number
  text: string
}

interface Resource<T = any> {
  status: ResourceStatus
  json?: T
  items?: ResourceItem[]
  text?: string
  error?: string
  generation: number
}

interface ServerService {
  RequestAsync<T = any>(
    method: HttpMethod,
    path: string,
    body?: any,
    options?: ServerRequestOptions,
  ): Promise<ServerResponse<T>>
  Resource<T = any>(
    path: string,
    version: MemoVersion,
    items?: boolean,
    options?: ServerResourceOptions,
  ): Resource<T>
  Resource<T = any>(
    path: string,
    version: MemoVersion,
    options?: ServerResourceOptions,
  ): Resource<T>
  Invalidate(prefix: string): void
  OnEvent<T = any>(prefix: string, options?: ServerEventOptions): Signal<[ServerEvent<T>]>
  EncodeUri(text: string): string
  Version(): string | null
  IsLocal(): boolean
  IsLive(): boolean
  CanWrite(): boolean
  RpcAsync<T = any, TInput = any>(
    rpcId: string,
    method: string,
    input?: TInput,
    options?: ServerRequestOptions,
  ): Promise<ServerResponse<T>>
  readonly Connected: Signal<[boolean]>
}

interface OpenPanelOptions {
  sessionId?: string
  instance?: string
  background?: boolean
  transition?: "default" | "none"
  mode?: OpenPanelMode
  pane?: ResolvedPanelPane
}

interface LayoutService {
  OpenPanel(panelId: string, options?: OpenPanelOptions): void
  TogglePanel(panelId: string, options?: OpenPanelOptions): void
  ClosePanel(panelId: string, options?: OpenPanelOptions): void
  PanelState(panelId: string, sessionId?: string): PanelState
  RegionOpen(sessionId?: string): boolean
}

// Contributions ------------------------------------------------------------------

interface PanelMobileView {
  title: string
  order: number
  kind: PanelMobileKind
  icon?: IconName
  cached?: boolean
}

interface ClosedTab {
  title?: string
  icon?: IconName
  detail?: string
  data?: string
}

interface PanelProps {
  sessionId: string
  directory: string
  instance?: string
  active: boolean
  placement: "side" | "mobile"
  restored?: boolean
  width: number
  height: number
  compact?: boolean
}

interface PanelSpec {
  id: string
  title: string
  description?: string
  icon?: IconName
  order?: number
  wide?: boolean
  width?: number
  transient?: boolean
  launcher?: boolean
  first?: boolean
  fallback?: boolean
  mobile?: PanelMobileView
  enabled?: boolean | ((sessionId: string) => boolean)
  pane?: "side" | "bottom" | "dock"
  closed?: ClosedTab
  isWide?: () => boolean
  tabTitle?: (sessionId: string) => string
  render: (view: View, props: PanelProps) => UiNode | null | undefined
  onClose?: (props: PanelProps) => void
  onFocus?: (props: PanelProps) => void
}

interface CommandSpec {
  id: string
  title: string
  description?: string
  keywords?: string
  group?: string
  order?: number
  section?: CommandSection
  bind?: string
  follows?: string
  slash?: { name: string; arguments?: true }
  hidden?: boolean | (() => boolean)
  suggested?: boolean
  featured?: boolean
  enabled?: boolean | (() => boolean)
  editable?: boolean
  requiresSession?: boolean
  run: (input?: string) => any
}

interface SessionPanelMenuItemSpec {
  menu: "session.panel"
  id: string
  title: string
  order?: number
  icon?: IconName
  keybind?: string
  description?: string
  primary?: boolean
  when?: (sessionId: string) => boolean | null | undefined
  opened?: (sessionId: string) => boolean | null | undefined
  detail?: (sessionId: string) => string | null | undefined
  enabled?: (sessionId: string) => boolean | null | undefined
  hover?: (sessionId: string) => void
  run: (sessionId?: string) => void
}

interface ServerAddMenuItemSpec {
  menu: "server.add"
  id: string
  title: string
  order?: number
  run(): void
}

interface ServerRowMenuItemSpec {
  menu: "server.row"
  id: string
  title: string
  order?: number
  when?: (server: string) => boolean
  enabled?: (server: string) => boolean
  run(server: string): void
}

type MenuItemSpec = SessionPanelMenuItemSpec | ServerAddMenuItemSpec | ServerRowMenuItemSpec

// Window context and plugin library ------------------------------------------------

interface WindowContext {
  readonly id: string
  readonly half: "window" | "app"
  readonly contract: string
  readonly options: Readonly<Record<string, unknown>>
  CreateSignal<T extends unknown[] = any[]>(): ScriptSignal<T>
  BindHotState<T = any>(save: () => T, load: (state: T) => void): void
  GetService(name: "Sessions"): SessionsService
  GetService(name: "Models"): ModelsService
  GetService(name: "Server"): ServerService
  GetService(name: "Layout"): LayoutService
  AddPanel(spec: PanelSpec): Contribution
  AddCommand(spec: CommandSpec): Contribution
  AddMenuItem(spec: MenuItemSpec): Contribution
  readonly Disposing: Signal<[DisposeReason]>
}

interface PluginLibrary {
  readonly contract: string
  defineWindow<TOptions = Record<string, unknown>>(
    setup: (ctx: WindowContext & { options: Readonly<TOptions> }) => void,
  ): PluginHalf
  defineApp<TOptions = Record<string, unknown>>(
    setup: (ctx: WindowContext & { options: Readonly<TOptions> }) => void,
  ): PluginHalf
}

// Host modules -----------------------------------------------------------------------

declare module "@opencode/plugin" {
  const plugin: PluginLibrary
  export = plugin
}

declare module "@opencode/ui" {
  const ui: UiLibrary
  export = ui
}

declare module "@rune/signal" {
  const signal: { new <T extends unknown[] = any[]>(): ScriptSignal<T> }
  export = signal
}
