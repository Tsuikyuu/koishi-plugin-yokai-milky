import { Universal, type Context } from "koishi"
import type { MilkyScene } from "./ids"

export type MilkyGroupRole = "owner" | "admin" | "member"

export interface MilkyGroupMemberInfo {
  readonly user_id: number
  readonly nickname: string
  readonly sex: "unknown" | "male" | "female"
  readonly group_id: number
  readonly card: string
  readonly title: string
  readonly level: number
  readonly role: MilkyGroupRole
  readonly join_time: number
  readonly last_sent_time: number
  readonly shut_up_end_time?: number | null | undefined
}

export interface MilkyUserProfile {
  readonly nickname: string
  readonly qid: string
  readonly age: number
  readonly sex: "unknown" | "male" | "female"
  readonly remark: string
  readonly bio: string
  readonly level: number
  readonly country: string
  readonly city: string
  readonly school: string
}

export interface MilkyGroupInfo {
  readonly group_id: number
  readonly group_name: string
  readonly member_count: number
  readonly max_member_count: number
  readonly remark: string
  readonly created_time: number
  readonly description: string
  readonly question: string
  readonly announcement: string
}

export interface MilkyGroupAnnouncement {
  readonly announcement_id: string
  readonly user_id: number
  readonly time: number
  readonly content: string
}

export interface MilkyEssenceMessage {
  readonly message_seq: number
  readonly sender_id: number
  readonly sender_name: string
  readonly operator_id: number
  readonly operator_name: string
  readonly operation_time: number
}

export interface MilkyForwardedSegment {
  readonly type: string
  readonly data?: Readonly<Record<string, unknown>>
}

export interface MilkyForwardedMessage {
  readonly message_seq?: number | undefined
  readonly sender_id?: number | string | undefined
  readonly user_id?: number | string | undefined
  readonly sender_name: string
  readonly avatar_url?: string | undefined
  readonly time: number
  readonly segments: ReadonlyArray<MilkyForwardedSegment>
}

export interface MilkyMessageSummary {
  readonly message_scene: MilkyScene
  readonly peer_id: number
  readonly message_seq: number
  readonly sender_id: number
  readonly time: number
}

export interface MilkyInternal {
  readonly sendGroupNudge: (group_id: number, user_id: number) => Promise<unknown>
  readonly sendFriendNudge: (user_id: number, is_self?: boolean) => Promise<unknown>
  readonly sendGroupMessageReaction: (
    group_id: number,
    message_seq: number,
    reaction: string,
    reaction_type?: "face" | "emoji",
    is_add?: boolean,
  ) => Promise<unknown>
  readonly recallGroupMessage: (group_id: number, message_seq: number) => Promise<unknown>
  readonly recallPrivateMessage: (user_id: number, message_seq: number) => Promise<unknown>
  readonly sendProfileLike: (user_id: number, count?: number) => Promise<unknown>
  readonly setGroupMemberMute: (group_id: number, user_id: number, duration?: number) => Promise<unknown>
  readonly setGroupWholeMute: (group_id: number, is_mute?: boolean) => Promise<unknown>
  readonly setGroupEssenceMessage: (group_id: number, message_seq: number, is_set?: boolean) => Promise<unknown>
  readonly setGroupMemberCard: (group_id: number, user_id: number, card: string) => Promise<unknown>
  readonly setGroupMemberSpecialTitle: (group_id: number, user_id: number, special_title: string) => Promise<unknown>
  readonly kickGroupMember: (group_id: number, user_id: number, reject_add_request?: boolean) => Promise<unknown>
  readonly getMessage: (
    message_scene: MilkyScene,
    peer_id: number,
    message_seq: number,
  ) => Promise<{ readonly message: MilkyMessageSummary }>
  readonly getGroupMemberInfo: (
    group_id: number,
    user_id: number,
    no_cache?: boolean,
  ) => Promise<{ readonly member: MilkyGroupMemberInfo }>
  readonly getGroupMemberList?: (
    group_id: number,
    no_cache?: boolean,
  ) => Promise<{ readonly members: ReadonlyArray<MilkyGroupMemberInfo> }>
  readonly getUserProfile: (user_id: number) => Promise<MilkyUserProfile>
  readonly getGroupInfo: (group_id: number, no_cache?: boolean) => Promise<{ readonly group: MilkyGroupInfo }>
  readonly getGroupAnnouncements: (
    group_id: number,
  ) => Promise<{ readonly announcements: ReadonlyArray<MilkyGroupAnnouncement> }>
  readonly getGroupEssenceMessages: (
    group_id: number,
    page_index: number,
    page_size: number,
  ) => Promise<{ readonly messages: ReadonlyArray<MilkyEssenceMessage>; readonly is_end: boolean }>
  readonly getForwardedMessages: (
    forward_id: string,
  ) => Promise<{ readonly messages: ReadonlyArray<MilkyForwardedMessage> }>
}

export interface MilkyBotHandle {
  readonly selfId: string
  readonly endpoint?: string | undefined
  readonly internal: MilkyInternal
}

export type MilkyBotResolver = () => MilkyBotHandle | undefined

const hasFunction = (target: object, key: string): boolean =>
  key in target && typeof Reflect.get(target, key) === "function"

const isMilkyInternal = (value: unknown): value is MilkyInternal => {
  if (typeof value !== "object" || value === null) return false
  return (
    hasFunction(value, "sendGroupNudge") &&
    hasFunction(value, "recallGroupMessage") &&
    hasFunction(value, "setGroupMemberMute") &&
    hasFunction(value, "getGroupMemberInfo")
  )
}

export const resolveOnlineMilkyBot = (ctx: Context): MilkyBotHandle | undefined => {
  for (const bot of ctx.bots) {
    if (bot.platform !== "milky") continue
    if (bot.status !== Universal.Status.ONLINE) continue
    if (!isMilkyInternal(bot.internal)) continue
    const rawEndpoint =
      typeof bot.config === "object" && bot.config !== null ? Reflect.get(bot.config, "endpoint") : undefined
    const endpoint = typeof rawEndpoint === "string" && rawEndpoint.trim() !== "" ? rawEndpoint.trim() : undefined
    return {
      selfId: bot.selfId,
      ...(endpoint === undefined ? {} : { endpoint }),
      internal: bot.internal,
    }
  }
  return undefined
}
