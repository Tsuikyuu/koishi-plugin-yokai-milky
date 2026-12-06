import type { ActionValidationContext, ExtensionAction } from "koishi-plugin-yokai"
import type { Config } from "./config"
import type { MilkyBotResolver } from "./milky/client"
import { decodeMilkyMessageId, parseChannelScene, parseNonNegativeInt, parsePositiveInt } from "./milky/ids"
import { reactionPromptHint, resolveReactionInput } from "./milky/reactions"
import { canModerateRole, isGroupManager, type GroupRoleCache } from "./milky/roles"

const requireMilkyChannel = (ctx: ActionValidationContext): string | undefined => {
  if (ctx.channel.platform !== "milky") return "当前频道不是 Milky 平台，无法执行 Milky 动作"
  if (parseChannelScene(ctx.channel.channelId) === undefined) return "无法解析 Milky 频道标识"
  return undefined
}

const requireMilkyGroup = (ctx: ActionValidationContext): { readonly groupId: number } | { readonly error: string } => {
  const baseError = requireMilkyChannel(ctx)
  if (baseError !== undefined) return { error: baseError }
  if (ctx.direct) return { error: "该动作仅支持在 Milky 群聊中使用" }
  const scene = parseChannelScene(ctx.channel.channelId)
  if (scene === undefined || scene.scene !== "group") return { error: "该动作仅支持在 Milky 群聊中使用" }
  return { groupId: scene.peerId }
}

export const buildMilkyActions = (
  config: Config,
  getBot: MilkyBotResolver,
  roleCache: GroupRoleCache,
): ReadonlyArray<ExtensionAction> => {
  const protectedUsers = new Set(config.safety.protectedUsers.map((id) => id.trim()).filter((id) => id !== ""))
  const actions: ExtensionAction[] = []

  const requireBot = () => {
    const bot = getBot()
    if (bot === undefined) throw new Error("当前没有在线的 Milky 机器人")
    return bot
  }

  if (config.actions.nudge) {
    actions.push({
      name: "nudge",
      requiredAttributes: ["user"],
      body: "empty",
      outbound: true,
      prompt: `<nudge user="用户ID" />：在 Milky 群聊或私聊中戳一戳指定成员`,
      validate: (action, ctx) => {
        const err = requireMilkyChannel(ctx)
        if (err !== undefined) return err
        const user = action.attributes.user
        if (parsePositiveInt(user) === undefined) return "nudge 的 user 必须是有效数字 ID"
        if (user === undefined || !ctx.participantIds.has(user)) return "nudge 目标用户不在当前上下文中"
        return undefined
      },
      execute: async (action, ctx) => {
        const bot = requireBot()
        const scene = parseChannelScene(ctx.channel.channelId)
        const userId = parsePositiveInt(action.attributes.user)
        if (scene === undefined || userId === undefined) throw new Error("无效的戳一戳目标")
        if (scene.scene === "group") {
          await bot.internal.sendGroupNudge(scene.peerId, userId)
        } else {
          await bot.internal.sendFriendNudge(scene.peerId, String(userId) === bot.selfId)
        }
      },
    })
  }

  if (config.actions.react) {
    actions.push({
      name: "react",
      requiredAttributes: ["message", "emoji"],
      optionalAttributes: ["action"],
      body: "empty",
      prompt: `<react message="消息ID" emoji="表情" action="add|remove(可选,默认add)" />：给群消息贴上或取消表情回应。${reactionPromptHint()}`,
      validate: (action, ctx) => {
        const group = requireMilkyGroup(ctx)
        if ("error" in group) return group.error
        const msgId = action.attributes.message
        if (msgId === undefined || !ctx.messageIds.has(msgId)) return "react 目标消息不在当前上下文中"
        const decoded = decodeMilkyMessageId(msgId)
        if (decoded === undefined || decoded.scene !== "group") return "react 目标消息不是有效的 Milky 群消息"
        if (resolveReactionInput(action.attributes.emoji ?? "") === undefined) {
          return "react 的 emoji 格式无效（请使用 face|ID、单个 Unicode Emoji 或内置表情名称）"
        }
        const mode = action.attributes.action
        if (mode !== undefined && mode !== "add" && mode !== "remove") return "react 的 action 仅支持 add 或 remove"
        return undefined
      },
      execute: async (action) => {
        const bot = requireBot()
        const decoded = decodeMilkyMessageId(action.attributes.message ?? "")
        const resolved = resolveReactionInput(action.attributes.emoji ?? "")
        if (decoded === undefined || decoded.scene !== "group" || resolved === undefined) {
          throw new Error("无效的表情回应参数")
        }
        const isAdd = action.attributes.action !== "remove"
        await bot.internal.sendGroupMessageReaction(
          decoded.peerId,
          decoded.messageSeq,
          resolved.reaction,
          resolved.reactionType,
          isAdd,
        )
      },
    })
  }

  if (config.actions.recall) {
    actions.push({
      name: "recall",
      requiredAttributes: ["message"],
      body: "empty",
      prompt: config.safety.recallAllowOthers
        ? `<recall message="消息ID" />：撤回自己发错的消息（或在具备群管权限时撤回群友违规消息）`
        : `<recall message="消息ID" />：撤回自己刚发错的消息`,
      validate: (action, ctx) => {
        const err = requireMilkyChannel(ctx)
        if (err !== undefined) return err
        const msgId = action.attributes.message
        if (msgId === undefined || !ctx.messageIds.has(msgId)) return "recall 目标消息不在当前上下文中"
        if (decodeMilkyMessageId(msgId) === undefined) return "recall 目标消息不是有效的 Milky 消息 ID"
        return undefined
      },
      execute: async (action, ctx) => {
        const bot = requireBot()
        const decoded = decodeMilkyMessageId(action.attributes.message ?? "")
        if (decoded === undefined) throw new Error("无效的消息 ID")
        const fetched = await bot.internal.getMessage(decoded.scene, decoded.peerId, decoded.messageSeq)
        const senderId = String(fetched.message.sender_id)
        if (senderId !== bot.selfId) {
          if (!config.safety.recallAllowOthers) {
            throw new Error("当前配置仅允许撤回机器人自己发送的消息")
          }
          if (protectedUsers.has(senderId)) {
            throw new Error(`用户 ${senderId} 在保护名单中，禁止撤回其消息`)
          }
          if (decoded.scene !== "group") {
            throw new Error("私聊无法撤回对方消息")
          }
          const botRole = await roleCache.getBotRole(decoded.peerId)
          const targetRole = await roleCache.getMemberRole(decoded.peerId, fetched.message.sender_id)
          if (!canModerateRole(botRole, targetRole)) {
            throw new Error("当前群权限不足，无法撤回该成员消息")
          }
        }
        if (decoded.scene === "group") {
          await bot.internal.recallGroupMessage(decoded.peerId, decoded.messageSeq)
        } else {
          await bot.internal.recallPrivateMessage(decoded.peerId, decoded.messageSeq)
        }
      },
    })
  }

  if (config.actions.like) {
    actions.push({
      name: "like",
      requiredAttributes: ["user"],
      optionalAttributes: ["count"],
      body: "empty",
      prompt: `<like user="用户ID" count="1-${config.safety.maxLikeCount}(可选,默认1)" />：给对方 QQ 名片点赞`,
      validate: (action, ctx) => {
        const err = requireMilkyChannel(ctx)
        if (err !== undefined) return err
        const user = action.attributes.user
        if (parsePositiveInt(user) === undefined) return "like 的 user 必须是有效数字 ID"
        if (user === undefined || !ctx.participantIds.has(user)) return "like 目标用户不在当前上下文中"
        if (action.attributes.count !== undefined) {
          const count = parsePositiveInt(action.attributes.count)
          if (count === undefined || count > config.safety.maxLikeCount) {
            return `like 的 count 必须是 1 到 ${config.safety.maxLikeCount} 之间的整数`
          }
        }
        return undefined
      },
      execute: async (action) => {
        const bot = requireBot()
        const userId = parsePositiveInt(action.attributes.user)
        const count = action.attributes.count === undefined ? 1 : parsePositiveInt(action.attributes.count)
        if (userId === undefined || count === undefined) throw new Error("无效的点赞参数")
        await bot.internal.sendProfileLike(userId, count)
      },
    })
  }

  if (config.actions.mute) {
    actions.push({
      name: "mute",
      requiredAttributes: ["user", "seconds"],
      body: "empty",
      prompt: `<mute user="用户ID" seconds="0-${config.safety.maxMuteSeconds}" />：禁言群成员（seconds="0" 表示解除禁言，需群管权限；管理员不可禁言 <milky-channel> 中的 owner 或其他 admins）`,
      validate: (action, ctx) => {
        const group = requireMilkyGroup(ctx)
        if ("error" in group) return group.error
        const user = action.attributes.user
        if (parsePositiveInt(user) === undefined) return "mute 的 user 必须是有效数字 ID"
        if (user === undefined || !ctx.participantIds.has(user)) return "mute 目标用户不在当前上下文中"
        if (protectedUsers.has(user)) return `用户 ${user} 在保护名单中，禁止禁言`
        const seconds = parseNonNegativeInt(action.attributes.seconds)
        if (seconds === undefined || seconds > config.safety.maxMuteSeconds) {
          return `mute 的 seconds 必须在 0 到 ${config.safety.maxMuteSeconds} 之间`
        }
        const cachedRole = roleCache.peekBotRole(group.groupId)
        if (cachedRole !== undefined && !isGroupManager(cachedRole)) {
          return "当前在群内不是管理员或群主，无法执行禁言"
        }
        return undefined
      },
      execute: async (action, ctx) => {
        const bot = requireBot()
        const group = requireMilkyGroup(ctx)
        if ("error" in group) throw new Error(group.error)
        const userId = parsePositiveInt(action.attributes.user)
        const seconds = parseNonNegativeInt(action.attributes.seconds)
        if (userId === undefined || seconds === undefined) throw new Error("无效的禁言参数")
        const botRole = await roleCache.getBotRole(group.groupId)
        const targetRole = await roleCache.getMemberRole(group.groupId, userId)
        if (!canModerateRole(botRole, targetRole)) {
          throw new Error("群管理权限不足，无法禁言该成员")
        }
        await bot.internal.setGroupMemberMute(group.groupId, userId, seconds)
      },
    })
  }

  if (config.actions.wholeMute) {
    actions.push({
      name: "whole-mute",
      requiredAttributes: ["enabled"],
      body: "empty",
      prompt: `<whole-mute enabled="true|false" />：开启或关闭当前群全员禁言（需群管权限）`,
      validate: (action, ctx) => {
        const group = requireMilkyGroup(ctx)
        if ("error" in group) return group.error
        const enabled = action.attributes.enabled
        if (enabled !== "true" && enabled !== "false") return "whole-mute 的 enabled 必须为 true 或 false"
        const cachedRole = roleCache.peekBotRole(group.groupId)
        if (cachedRole !== undefined && !isGroupManager(cachedRole)) {
          return "当前在群内不是管理员或群主，无法设置全员禁言"
        }
        return undefined
      },
      execute: async (action, ctx) => {
        const bot = requireBot()
        const group = requireMilkyGroup(ctx)
        if ("error" in group) throw new Error(group.error)
        const botRole = await roleCache.getBotRole(group.groupId)
        if (!isGroupManager(botRole)) throw new Error("群管理权限不足，无法设置全员禁言")
        await bot.internal.setGroupWholeMute(group.groupId, action.attributes.enabled === "true")
      },
    })
  }

  if (config.actions.essence) {
    actions.push({
      name: "essence",
      requiredAttributes: ["message"],
      optionalAttributes: ["enabled"],
      body: "empty",
      prompt: `<essence message="消息ID" enabled="true|false(可选,默认true)" />：将群消息设为或取消精华（需群管权限）`,
      validate: (action, ctx) => {
        const group = requireMilkyGroup(ctx)
        if ("error" in group) return group.error
        const msgId = action.attributes.message
        if (msgId === undefined || !ctx.messageIds.has(msgId)) return "essence 目标消息不在当前上下文中"
        const decoded = decodeMilkyMessageId(msgId)
        if (decoded === undefined || decoded.scene !== "group") return "essence 目标消息不是有效的 Milky 群消息"
        const enabled = action.attributes.enabled
        if (enabled !== undefined && enabled !== "true" && enabled !== "false") {
          return "essence 的 enabled 必须为 true 或 false"
        }
        const cachedRole = roleCache.peekBotRole(group.groupId)
        if (cachedRole !== undefined && !isGroupManager(cachedRole)) {
          return "当前在群内不是管理员或群主，无法设置精华消息"
        }
        return undefined
      },
      execute: async (action, ctx) => {
        const bot = requireBot()
        const group = requireMilkyGroup(ctx)
        if ("error" in group) throw new Error(group.error)
        const decoded = decodeMilkyMessageId(action.attributes.message ?? "")
        if (decoded === undefined || decoded.scene !== "group") throw new Error("无效的群消息 ID")
        const botRole = await roleCache.getBotRole(group.groupId)
        if (!isGroupManager(botRole)) throw new Error("群管理权限不足，无法设置精华消息")
        await bot.internal.setGroupEssenceMessage(decoded.peerId, decoded.messageSeq, action.attributes.enabled !== "false")
      },
    })
  }

  if (config.actions.setCard) {
    actions.push({
      name: "set-card",
      requiredAttributes: ["user", "card"],
      body: "empty",
      prompt: `<set-card user="用户ID" card="新群名片" />：修改自己或群成员的群名片（改他人需群管权限）`,
      validate: (action, ctx) => {
        const group = requireMilkyGroup(ctx)
        if ("error" in group) return group.error
        const user = action.attributes.user
        if (parsePositiveInt(user) === undefined) return "set-card 的 user 必须是有效数字 ID"
        if (user === undefined || !ctx.participantIds.has(user)) return "set-card 目标用户不在当前上下文中"
        const bot = getBot()
        if (bot !== undefined && user !== bot.selfId) {
          if (protectedUsers.has(user)) return `用户 ${user} 在保护名单中，禁止修改其群名片`
          const cachedRole = roleCache.peekBotRole(group.groupId)
          if (cachedRole !== undefined && !isGroupManager(cachedRole)) {
            return "当前在群内不是管理员或群主，无法修改他人群名片"
          }
        }
        return undefined
      },
      execute: async (action, ctx) => {
        const bot = requireBot()
        const group = requireMilkyGroup(ctx)
        if ("error" in group) throw new Error(group.error)
        const userId = parsePositiveInt(action.attributes.user)
        if (userId === undefined) throw new Error("无效的用户 ID")
        if (String(userId) !== bot.selfId) {
          if (protectedUsers.has(String(userId))) {
            throw new Error(`用户 ${userId} 在保护名单中，禁止修改其群名片`)
          }
          const botRole = await roleCache.getBotRole(group.groupId)
          const targetRole = await roleCache.getMemberRole(group.groupId, userId)
          if (!canModerateRole(botRole, targetRole)) {
            throw new Error("群管理权限不足，无法修改该成员群名片")
          }
        }
        await bot.internal.setGroupMemberCard(group.groupId, userId, action.attributes.card ?? "")
      },
    })
  }

  if (config.actions.setTitle) {
    actions.push({
      name: "set-title",
      requiredAttributes: ["user", "title"],
      body: "empty",
      prompt: `<set-title user="用户ID" title="专属头衔" />：给群成员设置专属头衔（仅群主可用）`,
      validate: (action, ctx) => {
        const group = requireMilkyGroup(ctx)
        if ("error" in group) return group.error
        const user = action.attributes.user
        if (parsePositiveInt(user) === undefined) return "set-title 的 user 必须是有效数字 ID"
        if (user === undefined || !ctx.participantIds.has(user)) return "set-title 目标用户不在当前上下文中"
        const cachedRole = roleCache.peekBotRole(group.groupId)
        if (cachedRole !== undefined && cachedRole !== "owner") {
          return "当前在群内不是群主，无法设置专属头衔"
        }
        return undefined
      },
      execute: async (action, ctx) => {
        const bot = requireBot()
        const group = requireMilkyGroup(ctx)
        if ("error" in group) throw new Error(group.error)
        const userId = parsePositiveInt(action.attributes.user)
        if (userId === undefined) throw new Error("无效的用户 ID")
        const botRole = await roleCache.getBotRole(group.groupId)
        if (botRole !== "owner") throw new Error("仅群主可设置专属头衔")
        await bot.internal.setGroupMemberSpecialTitle(group.groupId, userId, action.attributes.title ?? "")
      },
    })
  }

  if (config.actions.kick) {
    actions.push({
      name: "kick",
      requiredAttributes: ["user"],
      optionalAttributes: ["reject_add"],
      body: "empty",
      prompt: `<kick user="用户ID" reject_add="true|false(可选,默认false)" />：将违规成员移出当前群（高危，需群管权限）`,
      validate: (action, ctx) => {
        const group = requireMilkyGroup(ctx)
        if ("error" in group) return group.error
        const user = action.attributes.user
        if (parsePositiveInt(user) === undefined) return "kick 的 user 必须是有效数字 ID"
        if (user === undefined || !ctx.participantIds.has(user)) return "kick 目标用户不在当前上下文中"
        if (protectedUsers.has(user)) return `用户 ${user} 在保护名单中，禁止移出群聊`
        const rejectAdd = action.attributes.reject_add
        if (rejectAdd !== undefined && rejectAdd !== "true" && rejectAdd !== "false") {
          return "kick 的 reject_add 必须为 true 或 false"
        }
        const cachedRole = roleCache.peekBotRole(group.groupId)
        if (cachedRole !== undefined && !isGroupManager(cachedRole)) {
          return "当前在群内不是管理员或群主，无法移出成员"
        }
        return undefined
      },
      execute: async (action, ctx) => {
        const bot = requireBot()
        const group = requireMilkyGroup(ctx)
        if ("error" in group) throw new Error(group.error)
        const userId = parsePositiveInt(action.attributes.user)
        if (userId === undefined) throw new Error("无效的用户 ID")
        const botRole = await roleCache.getBotRole(group.groupId)
        const targetRole = await roleCache.getMemberRole(group.groupId, userId)
        if (!canModerateRole(botRole, targetRole)) {
          throw new Error("群管理权限不足，无法移出该成员")
        }
        await bot.internal.kickGroupMember(group.groupId, userId, action.attributes.reject_add === "true")
      },
    })
  }

  return actions
}
