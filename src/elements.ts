import type { ExtensionElement, ParsedCustomElement } from "koishi-plugin-yokai"
import type { Config } from "./config"

const MaxAttrChars = 500
const MaxPreviewChars = 1000

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const cleanText = (value: unknown, maxChars = MaxAttrChars): string | undefined => {
  if (typeof value !== "string") return undefined
  const normalized = value.replace(/\r\n?/g, "\n").trim()
  if (normalized === "") return undefined
  return normalized.length > maxChars ? normalized.slice(0, maxChars) : normalized
}

const cleanOpaqueId = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed === "" || trimmed.length > MaxAttrChars ? undefined : trimmed
}

interface RawForwardSegmentMeta {
  readonly forwardId?: string
  readonly title?: string
  readonly summary?: string
  readonly preview?: string
}

const extractRawForwardMeta = (rawEvent: unknown, targetForwardId: string | undefined): RawForwardSegmentMeta | undefined => {
  if (!isRecord(rawEvent)) return undefined
  const eventData = isRecord(rawEvent.data) ? rawEvent.data : rawEvent
  const segments = eventData.segments
  if (!Array.isArray(segments)) return undefined

  for (const segment of segments) {
    if (!isRecord(segment) || segment.type !== "forward" || !isRecord(segment.data)) continue
    const segForwardId = cleanOpaqueId(segment.data.forward_id)
    if (targetForwardId !== undefined && segForwardId !== targetForwardId) continue

    const previewItems = Array.isArray(segment.data.preview)
      ? segment.data.preview
          .map((line) => cleanText(line, MaxAttrChars))
          .filter((line): line is string => line !== undefined)
      : []
    const preview = cleanText(previewItems.join("\n"), MaxPreviewChars)
    const title = cleanText(segment.data.title)
    const summary = cleanText(segment.data.summary)

    return {
      ...(segForwardId === undefined ? {} : { forwardId: segForwardId }),
      ...(title === undefined ? {} : { title }),
      ...(summary === undefined ? {} : { summary }),
      ...(preview === undefined ? {} : { preview }),
    }
  }
  return undefined
}

export const parseMilkyForwardElement: ExtensionElement["parse"] = (element, context): ParsedCustomElement | undefined => {
  if (context.platform !== "milky" || element.type !== "milky:forward") return undefined

  const attrForwardId = cleanOpaqueId(element.attrs.forwardId ?? element.attrs.forward_id)
  const rawMeta = extractRawForwardMeta(context.rawEvent, attrForwardId)

  const forwardId = attrForwardId ?? rawMeta?.forwardId
  const title = cleanText(element.attrs.title) ?? rawMeta?.title
  const summary = cleanText(element.attrs.summary) ?? rawMeta?.summary
  const preview = rawMeta?.preview

  if (forwardId === undefined && title === undefined && summary === undefined && preview === undefined) {
    return undefined
  }

  const attributes: Record<string, string> = {
    ...(forwardId === undefined ? {} : { forward_id: forwardId }),
    ...(title === undefined ? {} : { title }),
    ...(summary === undefined ? {} : { summary }),
  }

  return {
    ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
    ...(preview === undefined ? {} : { text: preview }),
  }
}

export const buildMilkyElements = (config: Config): ReadonlyArray<ExtensionElement> => [
  {
    name: "forward",
    platform: "milky",
    matchTypes: ["milky:forward"],
    attributes: ["forward_id", "title", "summary"],
    prompt: config.tools.forwardRead
      ? `<forward forward_id="转发ID" title="标题" summary="条数摘要">预览内容</forward>：群友或对方发来的合并转发聊天记录；仅看标题与预览不足以回应时，传入 forward_id 调用 milky-forward-read 工具读取完整聊天记录`
      : `<forward forward_id="转发ID" title="标题" summary="条数摘要">预览内容</forward>：群友或对方发来的合并转发聊天记录（仅展示标题、摘要与预览）`,
    parse: parseMilkyForwardElement,
  },
]
