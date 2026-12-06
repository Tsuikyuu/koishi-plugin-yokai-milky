export type MilkyScene = "friend" | "group" | "temp"

export interface ParsedChannelScene {
  readonly scene: MilkyScene
  readonly peerId: number
}

export interface DecodedMilkyMessageId {
  readonly scene: "friend" | "group"
  readonly peerId: number
  readonly messageSeq: number
}

const CHAT_TYPE_SHIFT = 64n
const PEER_ID_SHIFT = 32n
const CHAT_TYPE_MASK = 0xffn
const PEER_ID_MASK = 0xffffffffn
const MESSAGE_SEQ_MASK = 0xffffffffn

export const parsePositiveInt = (raw: string | undefined): number | undefined => {
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined
  const num = Number(raw)
  return Number.isSafeInteger(num) && num > 0 ? num : undefined
}

export const parseNonNegativeInt = (raw: string | undefined): number | undefined => {
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined
  const num = Number(raw)
  return Number.isSafeInteger(num) && num >= 0 ? num : undefined
}

export const parseChannelScene = (channelId: string): ParsedChannelScene | undefined => {
  if (channelId.startsWith("private:")) {
    const peerId = parsePositiveInt(channelId.slice("private:".length))
    return peerId === undefined ? undefined : { scene: "friend", peerId }
  }
  if (channelId.startsWith("temporary:")) {
    const peerId = parsePositiveInt(channelId.slice("temporary:".length))
    return peerId === undefined ? undefined : { scene: "temp", peerId }
  }
  const peerId = parsePositiveInt(channelId)
  return peerId === undefined ? undefined : { scene: "group", peerId }
}

export const encodeMilkyMessageId = (scene: MilkyScene, peerId: number, messageSeq: number): string => {
  const chatType = scene === "group" ? 2n : 1n
  const id =
    ((chatType & CHAT_TYPE_MASK) << CHAT_TYPE_SHIFT) |
    ((BigInt(peerId) & PEER_ID_MASK) << PEER_ID_SHIFT) |
    (BigInt(messageSeq) & MESSAGE_SEQ_MASK)
  return id.toString()
}

export const decodeMilkyMessageId = (messageId: string): DecodedMilkyMessageId | undefined => {
  if (!/^\d+$/.test(messageId)) return undefined
  let value: bigint
  try {
    value = BigInt(messageId)
  } catch {
    return undefined
  }
  if (value < 1n << CHAT_TYPE_SHIFT) return undefined
  const chatType = (value >> CHAT_TYPE_SHIFT) & CHAT_TYPE_MASK
  if (chatType !== 1n && chatType !== 2n) return undefined
  return {
    scene: chatType === 2n ? "group" : "friend",
    peerId: Number((value >> PEER_ID_SHIFT) & PEER_ID_MASK),
    messageSeq: Number(value & MESSAGE_SEQ_MASK),
  }
}
