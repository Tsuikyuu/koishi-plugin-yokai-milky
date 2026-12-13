import { faceName } from "./faces"

export interface ReactionPreset {
  readonly key: string
  readonly reaction: string
  readonly reactionType: "face" | "emoji"
  readonly label: string
}

// 群消息贴表情仅支持有限子集：出站 <react> 的名称解析只认这份预设，不放开为全量 qface 词表。
export const CommonReactionPresets: ReadonlyArray<ReactionPreset> = [
  { key: "face|76", reaction: "76", reactionType: "face", label: "赞" },
  { key: "face|66", reaction: "66", reactionType: "face", label: "爱心" },
  { key: "face|124", reaction: "124", reactionType: "face", label: "OK" },
  { key: "face|179", reaction: "179", reactionType: "face", label: "doge" },
  { key: "face|182", reaction: "182", reactionType: "face", label: "笑哭" },
  { key: "face|264", reaction: "264", reactionType: "face", label: "捂脸" },
  { key: "face|277", reaction: "277", reactionType: "face", label: "汪汪" },
  { key: "face|281", reaction: "281", reactionType: "face", label: "无眼笑" },
  { key: "face|285", reaction: "285", reactionType: "face", label: "摸鱼" },
  { key: "face|318", reaction: "318", reactionType: "face", label: "崇拜" },
  { key: "face|319", reaction: "319", reactionType: "face", label: "比心" },
  { key: "face|320", reaction: "320", reactionType: "face", label: "庆祝" },
  { key: "face|350", reaction: "350", reactionType: "face", label: "贴贴" },
  { key: "face|99", reaction: "99", reactionType: "face", label: "鼓掌" },
  { key: "face|123", reaction: "123", reactionType: "face", label: "抱拳" },
  { key: "face|63", reaction: "63", reactionType: "face", label: "玫瑰" },
  { key: "face|5", reaction: "5", reactionType: "face", label: "流泪" },
  { key: "face|18", reaction: "18", reactionType: "face", label: "抓狂" },
  { key: "face|20", reaction: "20", reactionType: "face", label: "偷笑" },
]

export const CommonEmojiExamples: ReadonlyArray<string> = ["👍", "😂", "❤️", "🔥", "🎉", "👀", "🤔", "😭", "🙏", "✨"]

const faceLabelById = new Map(CommonReactionPresets.map((item) => [item.reaction, item.label]))
const presetByLabel = new Map(CommonReactionPresets.map((item) => [item.label.toLowerCase(), item]))

export interface ResolvedReaction {
  readonly reaction: string
  readonly reactionType: "face" | "emoji"
}

const singleEmojiCodePoint = (raw: string): number | undefined => {
  // 去掉常见变体选择符 U+FE0F，检查是否可表示为单个非 ASCII Unicode Emoji 码点。
  const cleaned = [...raw.replace(/\uFE0F/gu, "")]
  if (cleaned.length !== 1) return undefined
  const cp = cleaned[0]?.codePointAt(0)
  if (cp === undefined || cp < 0x2000) return undefined
  return cp
}

export const resolveReactionInput = (raw: string): ResolvedReaction | undefined => {
  const trimmed = raw.trim()
  if (trimmed === "") return undefined
  if (trimmed.startsWith("face|")) {
    const id = trimmed.slice("face|".length).trim()
    return /^\d+$/.test(id) ? { reaction: id, reactionType: "face" } : undefined
  }
  if (trimmed.startsWith("emoji|")) {
    const body = trimmed.slice("emoji|".length).trim()
    if (/^\d+$/.test(body)) return { reaction: body, reactionType: "emoji" }
    const cp = singleEmojiCodePoint(body)
    return cp === undefined ? undefined : { reaction: String(cp), reactionType: "emoji" }
  }
  if (/^\d+$/.test(trimmed)) {
    return { reaction: trimmed, reactionType: "face" }
  }
  const byLabel = presetByLabel.get(trimmed.toLowerCase())
  if (byLabel !== undefined) {
    return { reaction: byLabel.reaction, reactionType: byLabel.reactionType }
  }
  const cp = singleEmojiCodePoint(trimmed)
  if (cp !== undefined) {
    return { reaction: String(cp), reactionType: "emoji" }
  }
  return undefined
}

export const formatReactionForHistory = (reactionType: string, faceId: string): string => {
  if (reactionType === "face") {
    // 入站回应可能使用预设之外的表情，只读回显时用全量词表反查名称
    const label = faceLabelById.get(faceId) ?? faceName(faceId)
    return label === undefined ? `face|${faceId}` : `face|${faceId}(${label})`
  }
  if (reactionType === "emoji" && /^\d+$/.test(faceId)) {
    const cp = Number(faceId)
    if (Number.isSafeInteger(cp) && cp >= 0x2000 && cp <= 0x10ffff) {
      return `emoji|${faceId}(${String.fromCodePoint(cp)})`
    }
  }
  return `${reactionType}|${faceId}`
}

export const reactionPromptHint = (): string => {
  const faces = CommonReactionPresets.map((item) => `${item.key}(${item.label})`).join("、")
  const emojis = CommonEmojiExamples.join(" ")
  return `可用表情：QQ系统表情如 ${faces}；或直接填单个 Emoji（如 ${emojis}，会自动转码）`
}
