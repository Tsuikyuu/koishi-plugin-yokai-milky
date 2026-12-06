import type { ExtensionTool, ToolCallOutput } from "koishi-plugin-yokai"
import type { Config } from "./config"
import type { MilkyBotResolver, MilkyForwardedMessage } from "./milky/client"
import { parseChannelScene, parsePositiveInt } from "./milky/ids"

const asArgsRecord = (args: unknown): Readonly<Record<string, unknown>> =>
  typeof args === "object" && args !== null ? Object.fromEntries(Object.entries(args)) : {}

const softError = (error: string, detail?: string): ToolCallOutput => ({
  ok: false,
  content: JSON.stringify(detail === undefined ? { ok: false, error } : { ok: false, error, detail }),
})

const summarizeSegments = (segments: MilkyForwardedMessage["segments"]): string =>
  segments
    .map((segment) => {
      if (segment.type === "text" && typeof segment.data?.text === "string") return segment.data.text
      if (segment.type === "mention") {
        const name = typeof segment.data?.name === "string" ? segment.data.name : String(segment.data?.user_id ?? "")
        return `@${name}`
      }
      if (segment.type === "image") {
        const summary = typeof segment.data?.summary === "string" && segment.data.summary !== "" ? segment.data.summary : "图片"
        return `[${summary}]`
      }
      if (segment.type === "forward") {
        const title = typeof segment.data?.title === "string" ? segment.data.title : "合并转发"
        return `[${title}]`
      }
      return `[${segment.type}]`
    })
    .join("")

export const buildMilkyTools = (config: Config, getBot: MilkyBotResolver): ReadonlyArray<ExtensionTool> => {
  const tools: ExtensionTool[] = []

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
        description: "按 forward_id 读取 Milky 合并转发聊天记录的内容",
        parameters: {
          type: "object",
          properties: {
            forwardId: { type: "string", description: "合并转发消息的 forward_id" },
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
        if (forwardId === "") return softError("invalid_forward_id")
        const { messages } = await bot.internal.getForwardedMessages(forwardId)
        return {
          ok: true,
          content: JSON.stringify({
            ok: true,
            count: messages.length,
            messages: messages.slice(0, 30).map((item) => ({
              sender: item.sender_name,
              time: item.time,
              content: summarizeSegments(item.segments),
            })),
          }),
        }
      },
    })
  }

  return tools
}
