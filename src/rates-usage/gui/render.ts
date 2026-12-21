// src/rates-usage/gui/render.ts — maps the shared row view model
// (`GuiRowView[]`, src/rates-usage/gui/rows.ts) onto the desktop host's
// `ui.*` node tree (contract 1.22, ADR-0026).
//
// The `ui` library is passed in as a structural subset (`PanelUi`), so the
// unit tests drive this mapping directly with a fake node factory, while
// init.ts hands it the real `@opencode/ui` module. Colours are the host's
// semantic tokens (they follow the user's theme); the usage meters render as
// the app's native `ui.progressBar` in the shared row's tone.
import type { GuiRowView } from "./rows.js"

/** The `@opencode/ui` constructors the panel uses (structurally typed for tests). */
export interface PanelUi {
  col(props: UiBoxProps, children?: (UiNode | string | number | null | undefined | false)[]): UiNode
  row(props: UiBoxProps, children?: (UiNode | string | number | null | undefined | false)[]): UiNode
  box(props: UiBoxProps, children?: (UiNode | string | number | null | undefined | false)[]): UiNode
  text(content: string | number, props?: UiTextProps): UiNode
  rich(items: UiRichItem[], props?: UiTextProps): UiNode
  progressBar(props: UiProgressBarProps): UiNode
  iconButton(props: UiIconButtonProps): UiNode
}

/** What the panel frame needs from the host render call. */
export interface PanelRenderOptions {
  /** The panel heading, above the rows. */
  readonly title: string
  /** The refresh button's accessible label. */
  readonly refreshLabel: string
  /** Runs when the user presses the refresh button (the host handler). */
  readonly onRefresh: UiHandler
}

/** Maps the shared row tones onto the host's progress-bar tones. */
const PROGRESS_TONE: Readonly<Record<string, "success" | "warning" | "danger">> = {
  success: "success",
  warning: "warning",
  error: "danger",
}

/** One row as a host node; every sibling carries a stable key for the memo tree. */
export function renderRow(ui: PanelUi, row: GuiRowView, index: number): UiNode {
  const key = `row-${index}`
  switch (row.kind) {
    case "gap":
      return ui.box({ key, h: 6 })
    case "heading":
      return ui.rich([{ text: row.label, weight: "semibold", underline: true }], {
        key,
        size: 12,
        color: "text-strong",
        mt: 2,
      })
    case "strong":
      return ui.text(row.label, {
        key,
        size: 12,
        weight: "semibold",
        color: "text-base",
        wrap: true,
      })
    case "value":
      return ui.text(row.label, {
        key,
        size: 12,
        mono: true,
        color: "text-weak",
        wrap: true,
      })
    case "row":
      return ui.row({ key, gap: 10, align: "start" }, [
        ui.text(row.label, { key: `${key}-label`, size: 12, color: "text-weak" }),
        ui.text(row.detail, {
          key: `${key}-detail`,
          size: 12,
          color: "text-base",
          selectable: true,
          wrap: true,
          grow: 1,
        }),
      ])
    case "bar": {
      const percent = Number.parseFloat(row.detail)
      const percentText = row.detail.trim()
      return ui.row({ key, w: "full", gap: 8, align: "center", py: 1 }, [
        ui.progressBar({
          key: `${key}-bar`,
          value: Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0,
          max: 100,
          tone: PROGRESS_TONE[row.tone ?? "success"] ?? "success",
          height: 6,
          grow: 1,
          ...(percentText === "" ? {} : { label: `${percentText} used` }),
        }),
        ui.text(percentText, {
          key: `${key}-pct`,
          size: 11,
          mono: true,
          tabular: true,
          color: "text-weak",
          minW: 34,
          textAlign: "end",
        }),
      ])
    }
  }
}

/**
 * The whole panel column: the heading row (title + refresh button) over one
 * node per rendered row, inside the scrolled padded container.
 */
export function renderPanelColumn(
  ui: PanelUi,
  views: readonly GuiRowView[],
  options: PanelRenderOptions,
): UiNode {
  const children: Array<UiNode | null | undefined | false> = [
    ui.row({ key: "head", w: "full", align: "center", justify: "between", mb: 6 }, [
      ui.text(options.title, {
        key: "head-title",
        size: 13,
        weight: "semibold",
        color: "text-strong",
      }),
      ui.iconButton({
        key: "refresh",
        icon: "refresh",
        label: options.refreshLabel,
        size: "small",
        variant: "ghost-muted",
        onPress: options.onRefresh,
      }),
    ]),
  ]
  for (let index = 0; index < views.length; index += 1) {
    const view = views[index]
    if (view !== undefined) children.push(renderRow(ui, view, index))
  }
  return ui.col({ w: "full", h: "full", pad: 14, gap: 3, scrollY: true, fill: "bg-base" }, children)
}
