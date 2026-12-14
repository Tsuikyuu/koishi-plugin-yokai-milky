import { createHash } from "node:crypto"
import type { ExtensionTool, GeneratedImage, ToolCallContext, ToolCallOutput } from "koishi-plugin-yokai"
import type { Config } from "./config"
import type { MilkyBotResolver, MilkyForwardedMessage, MilkyForwardedSegment } from "./milky/client"
import { faceName } from "./milky/faces"
import { parseChannelScene, parseNonNegativeInt, parsePositiveInt } from "./milky/ids"

export const DefaultForwardReadLimit = 30
export const MaxForwardReadLimit = 100
export const DefaultForwardMaxImages = 4
export const MaxForwardImagesPerCall = 6
export const DefaultForwardMaxImageBytes = 8 * 1024 * 1024
export const DefaultForwardMaxTotalImageBytes = 12 * 1024 * 1024
export const DefaultForwardImageConcurrency = 2
export const DefaultForwardImageTimeoutMs = 10_000

const MaxForwardIdChars = 500
const MaxReplyPreviewChars = 120
const MaxNestedPreviewLines = 4
const MaxNestedPreviewLineChars = 80
// QQ 合并转发脱敏占位 UIN（1094950020）与群匿名占位 UIN（80000000），并非真实用户 QQ 号
const MaskedPlaceholderUins: ReadonlySet<number> = new Set([1094950020, 80000000])
const LoopbackHosts: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "0.0.0.0", "[::1]", "::1"])

export type ForwardImageMimeType = GeneratedImage["mimeType"]
export type ForwardVisualKind = "image" | "sticker" | "market_face"

export interface BuildMilkyToolsOptions {
  readonly fetch?: typeof globalThis.fetch | undefined
  readonly maxImagesPerCall?: number | undefined
  readonly maxImageBytes?: number | undefined
  readonly maxTotalImageBytes?: number | undefined
  readonly imageFetchConcurrency?: number | undefined
  readonly imageFetchTimeoutMs?: number | undefined
}

export interface ForwardReplySummary {
  readonly seq?: number
  readonly userId?: string
  readonly sender?: string
  readonly time?: number
  readonly content?: string
}

export interface ForwardNestedSummary {
  readonly forward_id: string
  readonly title?: string
  readonly summary?: string
  readonly preview?: ReadonlyArray<string>
}

export type ForwardNodeImageInfo =
  | {
      readonly status: "attached"
      readonly slot: number
      readonly ref: string
      readonly kind: ForwardVisualKind
      readonly summary: string
      readonly mimeType: ForwardImageMimeType
      readonly byteLength: number
    }
  | {
      readonly status: "failed" | "skipped"
      readonly reason: string
      readonly kind: ForwardVisualKind
      readonly summary: string
    }

export type SegmentImageAnnotation =
  | {
      readonly status: "attached"
      readonly slot: number
      readonly ref: string
    }
  | {
      readonly status: "failed" | "skipped"
      readonly reason: string
    }

const asArgsRecord = (args: unknown): Readonly<Record<string, unknown>> =>
  typeof args === "object" && args !== null ? Object.fromEntries(Object.entries(args)) : {}

const softError = (error: string, detail?: string): ToolCallOutput => ({
  ok: false,
  content: JSON.stringify(detail === undefined ? { ok: false, error } : { ok: false, error, detail }),
})

const parseSafeNonNegativeIntArg = (value: unknown): number | undefined => {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined
  }
  if (typeof value === "string") {
    return parseNonNegativeInt(value.trim())
  }
  return undefined
}

const parseSafePositiveIntArg = (value: unknown): number | undefined => {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : undefined
  }
  if (typeof value === "string") {
    return parsePositiveInt(value.trim())
  }
  return undefined
}

const parseNonNegativeIntArrayArg = (value: unknown): ReadonlyArray<number> | undefined => {
  if (!Array.isArray(value)) return undefined
  const parsed: number[] = []
  for (const item of value) {
    const num = parseSafeNonNegativeIntArg(item)
    if (num === undefined) return undefined
    parsed.push(num)
  }
  return parsed
}

const asciiSlice = (bytes: Uint8Array, offset: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(offset, offset + length))

const hasPrefix = (bytes: Uint8Array, signature: ReadonlyArray<number>): boolean =>
  bytes.byteLength >= signature.length && signature.every((byte, idx) => bytes[idx] === byte)

export const detectForwardImageMimeType = (bytes: Uint8Array): ForwardImageMimeType | undefined => {
  if (hasPrefix(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png"
  if (hasPrefix(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg"
  if (bytes.byteLength >= 12 && asciiSlice(bytes, 0, 4) === "RIFF" && asciiSlice(bytes, 8, 4) === "WEBP") {
    return "image/webp"
  }
  if (
    bytes.byteLength >= 6 &&
    (asciiSlice(bytes, 0, 6) === "GIF87a" || asciiSlice(bytes, 0, 6) === "GIF89a")
  ) {
    return "image/gif"
  }
  return undefined
}

const stripOuterBrackets = (text: string): string => {
  if (text.length > 2 && text.startsWith("[") && text.endsWith("]")) {
    const inner = text.slice(1, -1).trim()
    if (inner !== "") return inner
  }
  return text
}

const clampInlineText = (text: string, maxChars: number): string => {
  const singleLine = text.replace(/\r?\n+/g, " ").trim()
  if (singleLine.length <= maxChars) return singleLine
  return `${singleLine.slice(0, maxChars)}...`
}

interface VisualSegmentCandidate {
  readonly segmentIndex: number
  readonly kind: ForwardVisualKind
  readonly summary: string
  readonly url: string
}

const describeVisualSegment = (
  segment: MilkyForwardedSegment,
): { readonly kind: ForwardVisualKind; readonly summary: string; readonly url: string } | undefined => {
  if (segment.type === "image") {
    const kind: ForwardVisualKind = segment.data?.sub_type === "sticker" ? "sticker" : "image"
    const fallback = kind === "sticker" ? "表情包" : "图片"
    const rawSummary = typeof segment.data?.summary === "string" ? segment.data.summary.trim() : ""
    const summary = rawSummary !== "" ? stripOuterBrackets(rawSummary) : fallback
    const rawUrl =
      typeof segment.data?.temp_url === "string" && segment.data.temp_url.trim() !== ""
        ? segment.data.temp_url.trim()
        : typeof segment.data?.url === "string"
          ? segment.data.url.trim()
          : ""
    return { kind, summary, url: rawUrl }
  }
  if (segment.type === "market_face") {
    const rawSummary = typeof segment.data?.summary === "string" ? segment.data.summary.trim() : ""
    const summary = rawSummary !== "" ? stripOuterBrackets(rawSummary) : "商城表情"
    const rawUrl =
      typeof segment.data?.url === "string" && segment.data.url.trim() !== ""
        ? segment.data.url.trim()
        : typeof segment.data?.temp_url === "string"
          ? segment.data.temp_url.trim()
          : ""
    return { kind: "market_face", summary, url: rawUrl }
  }
  return undefined
}

const extractReplySummary = (
  data: Readonly<Record<string, unknown>> | undefined,
  depth = 0,
): ForwardReplySummary | undefined => {
  if (data === undefined) return undefined
  const rawSeq = parseSafeNonNegativeIntArg(data.message_seq)
  const seq = rawSeq !== undefined && rawSeq > 0 ? rawSeq : undefined
  const rawUserId = parseSafePositiveIntArg(data.sender_id)
  const userId = rawUserId !== undefined ? String(rawUserId) : undefined
  const rawSender = typeof data.sender_name === "string" ? data.sender_name.trim() : ""
  const sender = rawSender !== "" ? rawSender : undefined
  const rawTime = parseSafeNonNegativeIntArg(data.time)
  const time = rawTime !== undefined && rawTime > 0 ? rawTime : undefined
  const rawSegments = Array.isArray(data.segments) ? (data.segments as ReadonlyArray<MilkyForwardedSegment>) : []
  const content =
    depth < 2 && rawSegments.length > 0
      ? clampInlineText(summarizeSegmentsInternal(rawSegments, undefined, depth + 1), MaxReplyPreviewChars)
      : ""

  if (
    seq === undefined &&
    userId === undefined &&
    sender === undefined &&
    time === undefined &&
    content === ""
  ) {
    return undefined
  }

  return {
    ...(seq === undefined ? {} : { seq }),
    ...(userId === undefined ? {} : { userId }),
    ...(sender === undefined ? {} : { sender }),
    ...(time === undefined ? {} : { time }),
    ...(content === "" ? {} : { content }),
  }
}

const formatReplyInline = (reply: ForwardReplySummary | undefined): string => {
  if (reply === undefined) return "[回复]"
  const author =
    reply.sender !== undefined && reply.userId !== undefined
      ? `${reply.sender}(${reply.userId})`
      : reply.sender !== undefined
        ? reply.sender
        : reply.userId !== undefined
          ? `UID:${reply.userId}`
          : ""
  const target = [author, reply.seq !== undefined ? `#${reply.seq}` : ""].filter((part) => part !== "").join(" ")
  const content = reply.content ?? ""
  if (target !== "" && content !== "") return `[回复 ${target}: ${content}]`
  if (target !== "") return `[回复 ${target}]`
  if (content !== "") return `[回复: ${content}]`
  return "[回复]"
}

const extractNestedForwardSummary = (
  data: Readonly<Record<string, unknown>> | undefined,
): ForwardNestedSummary | undefined => {
  if (data === undefined) return undefined
  const forwardId = typeof data.forward_id === "string" ? data.forward_id.trim() : ""
  if (forwardId === "" || forwardId.length > MaxForwardIdChars) return undefined
  const title = typeof data.title === "string" && data.title.trim() !== "" ? data.title.trim() : undefined
  const summary = typeof data.summary === "string" && data.summary.trim() !== "" ? data.summary.trim() : undefined
  const previewLines = Array.isArray(data.preview)
    ? data.preview
        .filter((line): line is string => typeof line === "string")
        .map((line) => line.replace(/\r\n?/g, "\n").trim())
        .filter((line) => line !== "")
    : []
  return {
    forward_id: forwardId,
    ...(title === undefined ? {} : { title }),
    ...(summary === undefined ? {} : { summary }),
    ...(previewLines.length > 0 ? { preview: previewLines } : {}),
  }
}

const summarizeSegmentsInternal = (
  segments: MilkyForwardedMessage["segments"],
  imageNotes?: ReadonlyMap<number, SegmentImageAnnotation>,
  depth = 0,
): string =>
  segments
    .map((segment, segmentIndex) => {
      if (segment.type === "text" && typeof segment.data?.text === "string") return segment.data.text
      if (segment.type === "markdown" && typeof segment.data?.content === "string") return segment.data.content
      if (segment.type === "mention") {
        const rawName = typeof segment.data?.name === "string" ? segment.data.name.trim() : ""
        const target = rawName !== "" ? rawName : String(segment.data?.user_id ?? "")
        return `@${target}`
      }
      if (segment.type === "mention_all") return "@全体成员"
      if (segment.type === "face") {
        const faceId = typeof segment.data?.face_id === "string" ? segment.data.face_id : ""
        return faceId === "" ? "[表情]" : `[表情:${faceName(faceId) ?? faceId}]`
      }
      if (segment.type === "reply") {
        return formatReplyInline(extractReplySummary(segment.data, depth))
      }
      const visual = describeVisualSegment(segment)
      if (visual !== undefined) {
        const note = imageNotes?.get(segmentIndex)
        if (note === undefined) return `[${visual.summary}]`
        if (note.status === "attached") {
          return `[${visual.summary} -> attachment ref=${note.ref} (images[${note.slot}])]`
        }
        return `[${visual.summary}｜未附带:${note.reason}]`
      }
      if (segment.type === "file") {
        const fileName =
          typeof segment.data?.file_name === "string" && segment.data.file_name.trim() !== ""
            ? segment.data.file_name.trim()
            : ""
        return fileName === "" ? "[文件]" : `[文件:${fileName}]`
      }
      if (segment.type === "record") return "[语音]"
      if (segment.type === "video") return "[视频]"
      if (segment.type === "forward") {
        const title =
          typeof segment.data?.title === "string" && segment.data.title.trim() !== ""
            ? segment.data.title.trim()
            : "合并转发"
        const summary = typeof segment.data?.summary === "string" ? segment.data.summary.trim() : ""
        const nestedId = typeof segment.data?.forward_id === "string" ? segment.data.forward_id.trim() : ""
        const previewLines = Array.isArray(segment.data?.preview)
          ? segment.data.preview
              .filter((line): line is string => typeof line === "string")
              .map((line) => clampInlineText(line, MaxNestedPreviewLineChars))
              .filter((line) => line !== "")
          : []
        const parts = [
          title,
          ...(summary !== "" ? [summary] : []),
          ...(nestedId !== "" ? [`forward_id=${nestedId}`] : []),
          ...(previewLines.length > 0
            ? [`preview=${previewLines.slice(0, MaxNestedPreviewLines).join(" / ")}`]
            : []),
        ]
        return `[${parts.join("｜")}]`
      }
      return `[${segment.type}]`
    })
    .join("")

export const summarizeSegments = (
  segments: MilkyForwardedMessage["segments"],
  imageNotes?: ReadonlyMap<number, SegmentImageAnnotation>,
): string => summarizeSegmentsInternal(segments, imageNotes, 0)

const extractNodeSeq = (item: MilkyForwardedMessage): number | null => {
  const parsed = parseSafeNonNegativeIntArg(item.message_seq)
  return parsed ?? null
}

const extractNodeUserId = (item: MilkyForwardedMessage): string | undefined => {
  const directId = parseSafePositiveIntArg(item.sender_id ?? item.user_id)
  if (directId !== undefined && !MaskedPlaceholderUins.has(directId)) return String(directId)
  if (typeof item.avatar_url === "string" && item.avatar_url.trim() !== "") {
    try {
      const parsed = new URL(item.avatar_url)
      const host = parsed.hostname.toLowerCase()
      if (host === "qlogo.cn" || host.endsWith(".qlogo.cn")) {
        const candidate = parsed.searchParams.get("dst_uin") ?? parsed.searchParams.get("nk") ?? undefined
        const avatarUid = parsePositiveInt(candidate)
        if (avatarUid !== undefined && !MaskedPlaceholderUins.has(avatarUid)) return String(avatarUid)
      }
    } catch {
      // 忽略无效头像 URL
    }
  }
  return undefined
}

export const resolveForwardMediaUrl = (rawUrl: string, botEndpoint: string | undefined): string => {
  if (rawUrl === "" || rawUrl.startsWith("data:") || botEndpoint === undefined || botEndpoint.trim() === "") {
    return rawUrl
  }
  let endpointUrl: URL
  try {
    endpointUrl = new URL(botEndpoint.trim())
  } catch {
    return rawUrl
  }
  if (endpointUrl.protocol !== "http:" && endpointUrl.protocol !== "https:") {
    return rawUrl
  }
  if (rawUrl.startsWith("/")) {
    return new URL(rawUrl, endpointUrl.origin).toString()
  }
  try {
    const parsed = new URL(rawUrl)
    if (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      LoopbackHosts.has(parsed.hostname.toLowerCase()) &&
      !LoopbackHosts.has(endpointUrl.hostname.toLowerCase())
    ) {
      parsed.protocol = endpointUrl.protocol
      parsed.host = endpointUrl.host
      return parsed.toString()
    }
  } catch {
    // 交由下游统一校验无效 URL
  }
  return rawUrl
}

type ImageDownloadOutcome =
  | {
      readonly ok: true
      readonly bytes: Uint8Array
      readonly mimeType: ForwardImageMimeType
    }
  | {
      readonly ok: false
      readonly reason: string
    }

const decodeDataUrlImage = (url: string, maxBytes: number): ImageDownloadOutcome => {
  const match = /^data:([^,]*?);base64,([A-Za-z0-9+/=\s]*)$/s.exec(url)
  const payload = match?.[2]
  if (payload === undefined) {
    return { ok: false, reason: "invalid_data_url" }
  }
  const normalized = payload.replace(/\s+/g, "")
  if (normalized === "") {
    return { ok: false, reason: "empty_image" }
  }
  const padding = normalized.endsWith("==") ? 2 : normalized.endsWith("=") ? 1 : 0
  const estimatedBytes = Math.floor((normalized.length * 3) / 4) - padding
  if (estimatedBytes > maxBytes) {
    return { ok: false, reason: "image_too_large" }
  }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(Buffer.from(normalized, "base64"))
  } catch {
    return { ok: false, reason: "invalid_data_url" }
  }
  if (bytes.byteLength === 0) return { ok: false, reason: "empty_image" }
  if (bytes.byteLength > maxBytes) return { ok: false, reason: "image_too_large" }
  const mimeType = detectForwardImageMimeType(bytes)
  if (mimeType === undefined) return { ok: false, reason: "unsupported_image_format" }
  return { ok: true, bytes, mimeType }
}

const downloadForwardImage = async (
  url: string,
  fetchImpl: typeof globalThis.fetch,
  maxBytes: number,
  timeoutMs: number,
): Promise<ImageDownloadOutcome> => {
  if (url === "") return { ok: false, reason: "missing_url" }
  if (url.startsWith("data:")) {
    return decodeDataUrlImage(url, maxBytes)
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
  } catch {
    return { ok: false, reason: "invalid_url" }
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return { ok: false, reason: "unsupported_url_scheme" }
  }

  const controller = new AbortController()
  let timedOut = false
  let abortedForSize = false
  const abortRace = new Promise<never>((_, reject) => {
    controller.signal.addEventListener(
      "abort",
      () => reject(controller.signal.reason ?? new Error("aborted")),
      { once: true },
    )
  })
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error("timeout"))
  }, timeoutMs)

  try {
    const response = await Promise.race([
      fetchImpl(url, {
        method: "GET",
        signal: controller.signal,
        redirect: "follow",
      }),
      abortRace,
    ])
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      return { ok: false, reason: `http_${response.status}` }
    }

    const contentLengthHeader = response.headers.get("content-length")
    if (contentLengthHeader !== null && contentLengthHeader.trim() !== "") {
      const declared = Number(contentLengthHeader)
      if (Number.isFinite(declared) && declared > maxBytes) {
        abortedForSize = true
        void response.body?.cancel().catch(() => {})
        controller.abort()
        return { ok: false, reason: "image_too_large" }
      }
    }

    let bytes: Uint8Array
    if (response.body !== null && typeof response.body.getReader === "function") {
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let total = 0
      try {
        for (;;) {
          const { done, value } = await Promise.race([reader.read(), abortRace])
          if (done) break
          if (value === undefined || value.byteLength === 0) continue
          total += value.byteLength
          if (total > maxBytes) {
            abortedForSize = true
            void reader.cancel().catch(() => {})
            controller.abort()
            return { ok: false, reason: "image_too_large" }
          }
          chunks.push(value)
        }
      } catch (innerError) {
        void reader.cancel().catch(() => {})
        throw innerError
      } finally {
        try {
          reader.releaseLock()
        } catch {
          // 忽略挂起读取导致的释放锁异常
        }
      }
      bytes = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
    } else {
      const buffer = await Promise.race([response.arrayBuffer(), abortRace])
      if (buffer.byteLength > maxBytes) {
        return { ok: false, reason: "image_too_large" }
      }
      bytes = new Uint8Array(buffer)
    }

    if (bytes.byteLength === 0) {
      return { ok: false, reason: "empty_image" }
    }
    const mimeType = detectForwardImageMimeType(bytes)
    if (mimeType === undefined) {
      return { ok: false, reason: "unsupported_image_format" }
    }
    return { ok: true, bytes, mimeType }
  } catch {
    if (abortedForSize) return { ok: false, reason: "image_too_large" }
    if (timedOut) return { ok: false, reason: "download_timeout" }
    return { ok: false, reason: "download_failed" }
  } finally {
    clearTimeout(timer)
  }
}

const runWithConcurrency = async <T, R>(
  items: ReadonlyArray<T>,
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> => {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  const limit = Math.max(1, Math.min(concurrency, items.length))
  let cursor = 0
  const runners = Array.from({ length: limit }, async () => {
    for (;;) {
      const idx = cursor++
      if (idx >= items.length) return
      const item = items[idx]
      if (item === undefined) continue
      results[idx] = await worker(item, idx)
    }
  })
  await Promise.all(runners)
  return results
}

const resolveNextGenRefBase = (ctx: ToolCallContext): number => {
  let index = 1
  while (index <= 256 && ctx.readInboundImage(`gen_${index}`) !== undefined) {
    index += 1
  }
  return index
}

export const buildMilkyTools = (
  config: Config,
  getBot: MilkyBotResolver,
  options?: BuildMilkyToolsOptions,
): ReadonlyArray<ExtensionTool> => {
  const tools: ExtensionTool[] = []
  const fetchImpl = options?.fetch ?? globalThis.fetch
  const maxImagesCap = Math.max(1, options?.maxImagesPerCall ?? MaxForwardImagesPerCall)
  const defaultMaxImages = Math.min(DefaultForwardMaxImages, maxImagesCap)
  const maxImageBytes = Math.max(1, options?.maxImageBytes ?? DefaultForwardMaxImageBytes)
  const maxTotalImageBytes = Math.max(1, options?.maxTotalImageBytes ?? DefaultForwardMaxTotalImageBytes)
  const imageFetchConcurrency = Math.max(1, options?.imageFetchConcurrency ?? DefaultForwardImageConcurrency)
  const imageFetchTimeoutMs = Math.max(1, options?.imageFetchTimeoutMs ?? DefaultForwardImageTimeoutMs)

  if (config.tools.memberInfo) {
    tools.push({
      definition: {
        name: "milky-member-info",
        description: "查询 Milky 平台指定用户的群成员信息（名片、头衔、角色、等级、禁言状态）或个人资料",
        parameters: {
          type: "object",
          properties: {
            userId: { type: "string", description: "目标用户数字 ID" },
          },
          required: ["userId"],
          additionalProperties: false,
        },
      },
      execute: async (rawArgs, ctx) => {
        if (ctx.channel.platform !== "milky") return softError("not_milky_channel")
        const bot = getBot()
        if (bot === undefined) return softError("milky_bot_offline")
        const args = asArgsRecord(rawArgs)
        const userId = parsePositiveInt(typeof args.userId === "string" ? args.userId : undefined)
        if (userId === undefined) return softError("invalid_user_id")
        const scene = parseChannelScene(ctx.channel.channelId)
        if (!ctx.direct && scene?.scene === "group") {
          const { member } = await bot.internal.getGroupMemberInfo(scene.peerId, userId)
          return {
            ok: true,
            content: JSON.stringify({
              ok: true,
              scope: "group",
              userId: String(member.user_id),
              nickname: member.nickname,
              card: member.card,
              title: member.title,
              role: member.role,
              level: member.level,
              joinTime: member.join_time,
              lastSentTime: member.last_sent_time,
              shutUpEndTime: member.shut_up_end_time ?? null,
            }),
          }
        }
        const profile = await bot.internal.getUserProfile(userId)
        return {
          ok: true,
          content: JSON.stringify({
            ok: true,
            scope: "profile",
            userId: String(userId),
            nickname: profile.nickname,
            remark: profile.remark,
            bio: profile.bio,
            sex: profile.sex,
            age: profile.age,
            level: profile.level,
          }),
        }
      },
    })
  }

  if (config.tools.groupInfo) {
    tools.push({
      definition: {
        name: "milky-group-info",
        description: "查询当前 Milky 群聊的基本资料、近期群公告与精华消息摘要",
        parameters: {
          type: "object",
          properties: {
            includeAnnouncements: { type: "boolean", description: "是否附带群公告列表（默认 true）" },
            includeEssence: { type: "boolean", description: "是否附带近期精华消息（默认 false）" },
          },
          additionalProperties: false,
        },
      },
      execute: async (rawArgs, ctx) => {
        if (ctx.channel.platform !== "milky") return softError("not_milky_channel")
        const scene = parseChannelScene(ctx.channel.channelId)
        if (ctx.direct || scene?.scene !== "group") return softError("not_group_channel")
        const bot = getBot()
        if (bot === undefined) return softError("milky_bot_offline")
        const args = asArgsRecord(rawArgs)
        const includeAnnouncements = args.includeAnnouncements !== false
        const includeEssence = args.includeEssence === true
        const { group } = await bot.internal.getGroupInfo(scene.peerId)
        const announcements = includeAnnouncements
          ? (await bot.internal.getGroupAnnouncements(scene.peerId)).announcements.slice(0, 5).map((item) => ({
              id: item.announcement_id,
              userId: String(item.user_id),
              time: item.time,
              content: item.content,
            }))
          : undefined
        const essence = includeEssence
          ? (await bot.internal.getGroupEssenceMessages(scene.peerId, 0, 10)).messages.map((item) => ({
              messageSeq: item.message_seq,
              senderId: String(item.sender_id),
              senderName: item.sender_name,
              operatorName: item.operator_name,
              operationTime: item.operation_time,
            }))
          : undefined
        return {
          ok: true,
          content: JSON.stringify({
            ok: true,
            groupId: String(group.group_id),
            name: group.group_name,
            memberCount: group.member_count,
            maxMemberCount: group.max_member_count,
            description: group.description,
            announcement: group.announcement,
            ...(announcements === undefined ? {} : { announcements }),
            ...(essence === undefined ? {} : { essence }),
          }),
        }
      },
    })
  }

  if (config.tools.forwardRead) {
    tools.push({
      definition: {
        name: "milky-forward-read",
        description:
          "按消息 <forward> 标签（或嵌套转发节点）中的 forward_id 分页读取 Milky 合并转发聊天记录；返回 total、offset、returned、hasMore、nextOffset 与每条节点的 seq/userId/reply/嵌套 forward 信息，并支持按需附带转发内的图片或商城表情画面（作为 <attachment ref=\"gen_N\" source=\"tool\" /> 输入视觉模型）",
        parameters: {
          type: "object",
          properties: {
            forwardId: {
              type: "string",
              description: "合并转发消息 <forward> 或子转发节点上的 forward_id",
            },
            offset: {
              type: "integer",
              description: "分页起始索引（从 0 开始，默认 0；hasMore 为 true 时传入 nextOffset 续读下一页）",
            },
            limit: {
              type: "integer",
              description: `单次最多返回的消息条数（默认 ${DefaultForwardReadLimit}，上限 ${MaxForwardReadLimit}）`,
            },
            includeImages: {
              type: "boolean",
              description:
                "是否下载并附带转发记录内的图片与商城表情供视觉查看（默认 false；传入非空 seqs 或 indices 且未显式设为 false 时自动开启）",
            },
            seqs: {
              type: "array",
              items: { type: "integer" },
              description: "可选：仅附带当前页中指定 seq（消息序列号）节点内的图片，便于先读文字再按需看图",
            },
            indices: {
              type: "array",
              items: { type: "integer" },
              description: "可选：仅附带当前页中指定 index（0 基节点序号）节点内的图片（适合多条节点 seq 相同时精确定位）",
            },
            maxImages: {
              type: "integer",
              description: `本次最多附带的图片张数（默认 ${defaultMaxImages}，上限 ${maxImagesCap}）`,
            },
          },
          required: ["forwardId"],
          additionalProperties: false,
        },
      },
      execute: async (rawArgs, ctx) => {
        if (ctx.channel.platform !== "milky") return softError("not_milky_channel")
        const bot = getBot()
        if (bot === undefined) return softError("milky_bot_offline")
        const args = asArgsRecord(rawArgs)
        const forwardId = typeof args.forwardId === "string" ? args.forwardId.trim() : ""
        if (forwardId === "" || forwardId.length > MaxForwardIdChars) {
          return softError("invalid_forward_id")
        }

        let offset = 0
        if (args.offset !== undefined) {
          const parsedOffset = parseSafeNonNegativeIntArg(args.offset)
          if (parsedOffset === undefined) return softError("invalid_offset")
          offset = parsedOffset
        }

        let limit = DefaultForwardReadLimit
        if (args.limit !== undefined) {
          const parsedLimit = parseSafePositiveIntArg(args.limit)
          if (parsedLimit === undefined) return softError("invalid_limit")
          limit = Math.min(parsedLimit, MaxForwardReadLimit)
        }

        if (args.includeImages !== undefined && typeof args.includeImages !== "boolean") {
          return softError("invalid_include_images")
        }

        let seqSet: ReadonlySet<number> | undefined
        if (args.seqs !== undefined) {
          const parsedSeqs = parseNonNegativeIntArrayArg(args.seqs)
          if (parsedSeqs === undefined) return softError("invalid_seqs")
          seqSet = new Set(parsedSeqs)
        }

        let indexSet: ReadonlySet<number> | undefined
        if (args.indices !== undefined) {
          const parsedIndices = parseNonNegativeIntArrayArg(args.indices)
          if (parsedIndices === undefined) return softError("invalid_indices")
          indexSet = new Set(parsedIndices)
        }

        let requestedMaxImages = defaultMaxImages
        if (args.maxImages !== undefined) {
          const parsedMaxImages = parseSafePositiveIntArg(args.maxImages)
          if (parsedMaxImages === undefined) return softError("invalid_max_images")
          requestedMaxImages = Math.min(parsedMaxImages, maxImagesCap)
        }

        const hasTargetFilter = seqSet !== undefined || indexSet !== undefined
        const hasNonEmptyFilter = (seqSet !== undefined && seqSet.size > 0) || (indexSet !== undefined && indexSet.size > 0)
        const shouldFetchImages =
          args.includeImages === true ? true : args.includeImages === false ? false : hasNonEmptyFilter

        const matchesTarget = (nodeIndex: number, nodeSeq: number | null): boolean => {
          if (!hasTargetFilter) return true
          if (seqSet !== undefined && nodeSeq !== null && seqSet.has(nodeSeq)) return true
          if (indexSet !== undefined && indexSet.has(nodeIndex)) return true
          return false
        }

        try {
          const { messages } = await bot.internal.getForwardedMessages(forwardId)
          const total = messages.length
          const sliced = offset >= total ? [] : messages.slice(offset, offset + limit)
          const returned = sliced.length
          const hasMore = offset + returned < total
          const nextOffset = hasMore ? offset + returned : null

          interface PreparedNode {
            readonly item: MilkyForwardedMessage
            readonly globalIndex: number
            readonly seq: number | null
            readonly userId: string | undefined
            readonly reply: ForwardReplySummary | undefined
            readonly forwards: ReadonlyArray<ForwardNestedSummary>
            readonly visuals: ReadonlyArray<VisualSegmentCandidate>
            readonly targetedForImages: boolean
          }

          const preparedNodes: PreparedNode[] = sliced.map((item, localIdx) => {
            const globalIndex = offset + localIdx
            const seq = extractNodeSeq(item)
            const userId = extractNodeUserId(item)
            let reply: ForwardReplySummary | undefined
            const forwards: ForwardNestedSummary[] = []
            const visuals: VisualSegmentCandidate[] = []

            for (const [segmentIndex, segment] of item.segments.entries()) {
              if (segment.type === "reply" && reply === undefined) {
                reply = extractReplySummary(segment.data, 0)
              } else if (segment.type === "forward") {
                const nested = extractNestedForwardSummary(segment.data)
                if (nested !== undefined) forwards.push(nested)
              } else {
                const visual = describeVisualSegment(segment)
                if (visual !== undefined) {
                  visuals.push({ segmentIndex, ...visual })
                }
              }
            }

            return {
              item,
              globalIndex,
              seq,
              userId,
              reply,
              forwards,
              visuals,
              targetedForImages: shouldFetchImages && matchesTarget(globalIndex, seq),
            }
          })

          interface PendingVisualSlot {
            readonly nodeLocalIndex: number
            readonly visual: VisualSegmentCandidate
            readonly precheckError?: string
            readonly downloadTaskIndex?: number
          }

          const pendingSlots: PendingVisualSlot[] = []
          const downloadUrls: string[] = []

          if (shouldFetchImages) {
            for (const [nodeLocalIndex, node] of preparedNodes.entries()) {
              if (!node.targetedForImages) continue
              for (const visual of node.visuals) {
                const resolvedUrl = resolveForwardMediaUrl(visual.url, bot.endpoint)
                if (resolvedUrl === "") {
                  pendingSlots.push({ nodeLocalIndex, visual, precheckError: "missing_url" })
                  continue
                }
                if (!resolvedUrl.startsWith("data:")) {
                  let schemeOk = false
                  let validUrl = false
                  try {
                    const u = new URL(resolvedUrl)
                    validUrl = true
                    schemeOk = u.protocol === "http:" || u.protocol === "https:"
                  } catch {
                    validUrl = false
                  }
                  if (!validUrl) {
                    pendingSlots.push({ nodeLocalIndex, visual, precheckError: "invalid_url" })
                    continue
                  }
                  if (!schemeOk) {
                    pendingSlots.push({ nodeLocalIndex, visual, precheckError: "unsupported_url_scheme" })
                    continue
                  }
                }
                if (downloadUrls.length >= requestedMaxImages) {
                  pendingSlots.push({ nodeLocalIndex, visual, precheckError: "max_images_exceeded" })
                  continue
                }
                const downloadTaskIndex = downloadUrls.length
                downloadUrls.push(resolvedUrl)
                pendingSlots.push({ nodeLocalIndex, visual, downloadTaskIndex })
              }
            }
          }

          const downloadOutcomes =
            downloadUrls.length > 0
              ? await runWithConcurrency(downloadUrls, imageFetchConcurrency, (url) =>
                  downloadForwardImage(url, fetchImpl, maxImageBytes, imageFetchTimeoutMs),
                )
              : []

          const baseGenIndex = downloadUrls.length > 0 ? resolveNextGenRefBase(ctx) : 1
          const attachedImages: GeneratedImage[] = []
          const attachedImageRefs: string[] = []
          let totalAttachedBytes = 0

          const perNodeImageInfos = new Map<number, ForwardNodeImageInfo[]>()
          const perNodeSegmentNotes = new Map<number, Map<number, SegmentImageAnnotation>>()

          const recordNodeImage = (
            nodeLocalIndex: number,
            segmentIndex: number,
            info: ForwardNodeImageInfo,
            note: SegmentImageAnnotation,
          ) => {
            let infos = perNodeImageInfos.get(nodeLocalIndex)
            if (infos === undefined) {
              infos = []
              perNodeImageInfos.set(nodeLocalIndex, infos)
            }
            infos.push(info)

            let notes = perNodeSegmentNotes.get(nodeLocalIndex)
            if (notes === undefined) {
              notes = new Map()
              perNodeSegmentNotes.set(nodeLocalIndex, notes)
            }
            notes.set(segmentIndex, note)
          }

          for (const slotEntry of pendingSlots) {
            const { nodeLocalIndex, visual } = slotEntry
            if (slotEntry.precheckError !== undefined) {
              const status = slotEntry.precheckError === "max_images_exceeded" ? "skipped" : "failed"
              recordNodeImage(
                nodeLocalIndex,
                visual.segmentIndex,
                {
                  status,
                  reason: slotEntry.precheckError,
                  kind: visual.kind,
                  summary: visual.summary,
                },
                { status, reason: slotEntry.precheckError },
              )
              continue
            }

            const outcome =
              slotEntry.downloadTaskIndex !== undefined ? downloadOutcomes[slotEntry.downloadTaskIndex] : undefined
            if (outcome === undefined || !outcome.ok) {
              const reason = outcome === undefined ? "download_failed" : outcome.reason
              recordNodeImage(
                nodeLocalIndex,
                visual.segmentIndex,
                {
                  status: "failed",
                  reason,
                  kind: visual.kind,
                  summary: visual.summary,
                },
                { status: "failed", reason },
              )
              continue
            }

            if (totalAttachedBytes + outcome.bytes.byteLength > maxTotalImageBytes) {
              const reason = "total_image_bytes_exceeded"
              recordNodeImage(
                nodeLocalIndex,
                visual.segmentIndex,
                {
                  status: "skipped",
                  reason,
                  kind: visual.kind,
                  summary: visual.summary,
                },
                { status: "skipped", reason },
              )
              continue
            }

            const slot = attachedImages.length
            const ref = `gen_${baseGenIndex + slot}`
            const sha256 = createHash("sha256").update(outcome.bytes).digest("hex")
            totalAttachedBytes += outcome.bytes.byteLength
            attachedImages.push({
              mimeType: outcome.mimeType,
              bytes: outcome.bytes,
              sha256,
            })
            attachedImageRefs.push(ref)

            recordNodeImage(
              nodeLocalIndex,
              visual.segmentIndex,
              {
                status: "attached",
                slot,
                ref,
                kind: visual.kind,
                summary: visual.summary,
                mimeType: outcome.mimeType,
                byteLength: outcome.bytes.byteLength,
              },
              {
                status: "attached",
                slot,
                ref,
              },
            )
          }

          const outOfPageTargetOffsets: number[] = []
          if (shouldFetchImages && hasNonEmptyFilter) {
            for (const [idx, msg] of messages.entries()) {
              if (idx >= offset && idx < offset + returned) continue
              if (matchesTarget(idx, extractNodeSeq(msg))) {
                outOfPageTargetOffsets.push(idx)
              }
            }
          }

          const formattedMessages = preparedNodes.map((node, localIdx) => {
            const notes = perNodeSegmentNotes.get(localIdx)
            const nodeImages = perNodeImageInfos.get(localIdx)
            return {
              index: node.globalIndex,
              seq: node.seq,
              ...(node.userId === undefined ? {} : { userId: node.userId }),
              sender: node.item.sender_name,
              time: node.item.time,
              content: summarizeSegments(node.item.segments, notes),
              ...(node.reply === undefined ? {} : { reply: node.reply }),
              ...(node.forwards.length > 0 ? { forwards: node.forwards } : {}),
              ...(node.visuals.length > 0 ? { imageCount: node.visuals.length } : {}),
              ...(nodeImages !== undefined && nodeImages.length > 0 ? { images: nodeImages } : {}),
            }
          })

          return {
            ok: true,
            content: JSON.stringify({
              ok: true,
              forwardId,
              total,
              offset,
              limit,
              returned,
              hasMore,
              nextOffset,
              ...(shouldFetchImages
                ? {
                    attachedImageCount: attachedImages.length,
                    imageRefs: attachedImageRefs,
                    ...(outOfPageTargetOffsets.length > 0 ? { outOfPageTargetOffsets } : {}),
                  }
                : {}),
              messages: formattedMessages,
            }),
            ...(attachedImages.length > 0 ? { images: attachedImages } : {}),
          }
        } catch (error) {
          return softError("forward_read_failed", error instanceof Error ? error.message : String(error))
        }
      },
    })
  }

  return tools
}
