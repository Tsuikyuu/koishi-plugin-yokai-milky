import type { Context } from "koishi"
import type { ChannelEventInput, ExtensionEventDeclaration } from "koishi-plugin-yokai"
import type { Config } from "./config"
import { encodeMilkyMessageId, type MilkyScene } from "./milky/ids"
import { formatReactionForHistory } from "./milky/reactions"
import type { GroupRoleCache } from "./milky/roles"

const asRecord = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)) : undefined

const readNumber = (record: Readonly<Record<string, unknown>>, key: string): number | undefined => {
  const value = record[key]
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

const readString = (record: Readonly<Record<string, unknown>>, key: string): string | undefined => {
  const value = record[key]
  return typeof value === "string" ? value : undefined
}

const readBoolean = (record: Readonly<Record<string, unknown>>, key: string): boolean | undefined => {
  const value = record[key]
  return typeof value === "boolean" ? value : undefined
}

const readScene = (record: Readonly<Record<string, unknown>>, key: string): MilkyScene | undefined => {
  const value = record[key]
  return value === "friend" || value === "group" || value === "temp" ? value : undefined
}

export const buildMilkyEventDeclarations = (config: Config): ReadonlyArray<ExtensionEventDeclaration> => {
  const declarations: ExtensionEventDeclaration[] = []
  if (config.events.nudge) {
    declarations.push({
      name: "nudge",
      attributes: ["from", "to"],
      prompt: `<nudge time="..." from="发起者ID" to="目标ID">...</nudge>：Milky 群聊或私聊中的戳一戳互动`,
    })
  }
  if (config.events.recall) {
    declarations.push({
      name: "recall",
      attributes: ["sender", "operator", "message_id"],
      prompt: `<recall time="..." sender="原发送者ID" operator="操作者ID" message_id="消息ID">...</recall>：有消息被撤回`,
    })
  }
  if (config.events.reaction) {
    declarations.push({
      name: "reaction",
      attributes: ["user", "message_id", "emoji", "action"],
      prompt: `<reaction time="..." user="用户ID" message_id="消息ID" emoji="表情" action="add|remove" />：群友给消息贴上或取消了表情回应`,
    })
  }
  if (config.events.mute) {
    declarations.push({
      name: "mute",
      attributes: ["user", "operator", "duration"],
      prompt: `<mute time="..." user="成员ID" operator="操作者ID" duration="秒数">...</mute>：群成员被禁言或解除禁言（duration="0" 为解禁）`,
    })
  }
  if (config.events.wholeMute) {
    declarations.push({
      name: "whole-mute",
      attributes: ["operator", "enabled"],
      prompt: `<whole-mute time="..." operator="操作者ID" enabled="true|false" />：群全员禁言状态变更`,
    })
  }
  if (config.events.essence) {
    declarations.push({
      name: "essence",
      attributes: ["message_id", "operator", "enabled"],
      prompt: `<essence time="..." message_id="消息ID" operator="操作者ID" enabled="true|false" />：群精华消息变更`,
    })
  }
  if (config.events.memberChange) {
    declarations.push(
      {
        name: "member-join",
        attributes: ["user", "operator", "invitor"],
        prompt: `<member-join time="..." user="新成员ID" />：有新成员加入群聊`,
      },
      {
        name: "member-leave",
        attributes: ["user", "operator"],
        prompt: `<member-leave time="..." user="离开成员ID" />：有成员离开或被移出群聊`,
      },
    )
  }
  return declarations
}

export interface MilkyEventBridge {
  readonly handleInternalEvent: (
    eventType: string,
    selfId: string,
    rawData: unknown,
    timestampMs?: number,
  ) => Promise<void>
}

export const createMilkyEventBridge = (
  config: Config,
  emitEvent: (event: ChannelEventInput) => Promise<boolean>,
  roleCache: GroupRoleCache,
  now: () => number = () => Date.now(),
): MilkyEventBridge => {
  const lastNudgeWakeByChannel = new Map<string, number>()
  const inFlightNudgeWakeByChannel = new Map<string, number>()

  const shouldWakeForNudge = (channelKey: string, currentMs: number): boolean => {
    if (!config.events.wakeOnNudge) return false
    const cooldownMs = config.events.nudgeWakeCooldownSeconds * 1000
    if (cooldownMs <= 0) return true
    if ((inFlightNudgeWakeByChannel.get(channelKey) ?? 0) > 0) return true
    const prev = lastNudgeWakeByChannel.get(channelKey)
    if (prev !== undefined && currentMs - prev < cooldownMs) return false
    return true
  }

  const emitNudge = async (
    channelKey: string,
    eventTime: number,
    wake: boolean,
    input: ChannelEventInput,
  ): Promise<void> => {
    if (!wake) {
      await emitEvent(input)
      return
    }
    const prevInFlight = inFlightNudgeWakeByChannel.get(channelKey) ?? 0
    inFlightNudgeWakeByChannel.set(channelKey, prevInFlight + 1)
    lastNudgeWakeByChannel.set(channelKey, Math.max(lastNudgeWakeByChannel.get(channelKey) ?? 0, eventTime))
    try {
      await emitEvent(input)
    } finally {
      const remaining = (inFlightNudgeWakeByChannel.get(channelKey) ?? 1) - 1
      if (remaining <= 0) {
        inFlightNudgeWakeByChannel.delete(channelKey)
        lastNudgeWakeByChannel.set(
          channelKey,
          Math.max(lastNudgeWakeByChannel.get(channelKey) ?? 0, eventTime, now()),
        )
      } else {
        inFlightNudgeWakeByChannel.set(channelKey, remaining)
      }
    }
  }

  const handleInternalEvent: MilkyEventBridge["handleInternalEvent"] = async (
    eventType,
    selfId,
    rawData,
    timestampMs,
  ) => {
    const data = asRecord(rawData)
    if (data === undefined) return
    const time = timestampMs ?? now()

    if (eventType === "milky/group-admin-change") {
      const groupId = readNumber(data, "group_id")
      if (groupId !== undefined) roleCache.invalidate(groupId)
      return
    }

    if (eventType === "milky/group-nudge" && config.events.nudge) {
      const groupId = readNumber(data, "group_id")
      const senderId = readNumber(data, "sender_id")
      const receiverId = readNumber(data, "receiver_id")
      if (groupId === undefined || senderId === undefined || receiverId === undefined) return
      const actionText = readString(data, "display_action") ?? "拍了拍"
      const suffix = readString(data, "display_suffix") ?? ""
      const from = String(senderId)
      const to = String(receiverId)
      const channelId = String(groupId)
      const isTargetBot = to === selfId && from !== selfId
      const wake = isTargetBot && shouldWakeForNudge(`milky:${channelId}`, time)
      const text = `${from} ${actionText} ${to}${suffix ? ` ${suffix}` : ""}`.trim()
      await emitNudge(`milky:${channelId}`, time, wake, {
        channel: { platform: "milky", channelId },
        name: "nudge",
        attributes: { from, to },
        text,
        time,
        ...(wake ? { wake: true, wakeReason: text, debounce: true, actor: from } : {}),
      })
      return
    }

    if (eventType === "milky/friend-nudge" && config.events.nudge) {
      const userId = readNumber(data, "user_id")
      const isSelfSend = readBoolean(data, "is_self_send") ?? false
      const isSelfReceive = readBoolean(data, "is_self_receive") ?? false
      if (userId === undefined) return
      const actionText = readString(data, "display_action") ?? "拍了拍"
      const suffix = readString(data, "display_suffix") ?? ""
      const from = isSelfSend ? selfId : String(userId)
      const to = isSelfReceive ? selfId : String(userId)
      const channelId = `private:${userId}`
      const isTargetBot = isSelfReceive && !isSelfSend
      const wake = isTargetBot && shouldWakeForNudge(`milky:${channelId}`, time)
      const text = `${from} ${actionText} ${to}${suffix ? ` ${suffix}` : ""}`.trim()
      await emitNudge(`milky:${channelId}`, time, wake, {
        channel: { platform: "milky", channelId },
        name: "nudge",
        attributes: { from, to },
        text,
        time,
        ...(wake ? { wake: true, wakeReason: text, debounce: true, actor: from, autoBind: true } : {}),
      })
      return
    }

    if (eventType === "milky/message-recall" && config.events.recall) {
      const scene = readScene(data, "message_scene")
      const peerId = readNumber(data, "peer_id")
      const messageSeq = readNumber(data, "message_seq")
      const senderId = readNumber(data, "sender_id")
      const operatorId = readNumber(data, "operator_id")
      if (
        scene === undefined ||
        peerId === undefined ||
        messageSeq === undefined ||
        senderId === undefined ||
        operatorId === undefined
      ) {
        return
      }
      const channelId =
        scene === "group" ? String(peerId) : scene === "friend" ? `private:${peerId}` : `temporary:${peerId}`
      const messageId = encodeMilkyMessageId(scene, peerId, messageSeq)
      const suffix = readString(data, "display_suffix") ?? ""
      const text =
        senderId === operatorId
          ? `${senderId} 撤回了一条消息${suffix ? `（${suffix}）` : ""}`
          : `${operatorId} 撤回了 ${senderId} 的一条消息${suffix ? `（${suffix}）` : ""}`
      await emitEvent({
        channel: { platform: "milky", channelId },
        name: "recall",
        attributes: { sender: String(senderId), operator: String(operatorId), message_id: messageId },
        text,
        time,
      })
      return
    }

    if (eventType === "milky/group-message-reaction" && config.events.reaction) {
      const groupId = readNumber(data, "group_id")
      const userId = readNumber(data, "user_id")
      const messageSeq = readNumber(data, "message_seq")
      const faceId = readString(data, "face_id")
      const reactionType = readString(data, "reaction_type") ?? "face"
      const isAdd = readBoolean(data, "is_add") ?? true
      if (groupId === undefined || userId === undefined || messageSeq === undefined || faceId === undefined) return
      const messageId = encodeMilkyMessageId("group", groupId, messageSeq)
      await emitEvent({
        channel: { platform: "milky", channelId: String(groupId) },
        name: "reaction",
        attributes: {
          user: String(userId),
          message_id: messageId,
          emoji: formatReactionForHistory(reactionType, faceId),
          action: isAdd ? "add" : "remove",
        },
        time,
      })
      return
    }

    if (eventType === "milky/group-mute" && config.events.mute) {
      const groupId = readNumber(data, "group_id")
      const userId = readNumber(data, "user_id")
      const operatorId = readNumber(data, "operator_id")
      const duration = readNumber(data, "duration")
      if (groupId === undefined || userId === undefined || operatorId === undefined || duration === undefined) return
      const text =
        duration === 0
          ? `${operatorId} 解除了 ${userId} 的禁言`
          : `${operatorId} 将 ${userId} 禁言了 ${duration} 秒`
      await emitEvent({
        channel: { platform: "milky", channelId: String(groupId) },
        name: "mute",
        attributes: { user: String(userId), operator: String(operatorId), duration: String(duration) },
        text,
        time,
      })
      return
    }

    if (eventType === "milky/group-whole-mute" && config.events.wholeMute) {
      const groupId = readNumber(data, "group_id")
      const operatorId = readNumber(data, "operator_id")
      const isMute = readBoolean(data, "is_mute")
      if (groupId === undefined || operatorId === undefined || isMute === undefined) return
      await emitEvent({
        channel: { platform: "milky", channelId: String(groupId) },
        name: "whole-mute",
        attributes: { operator: String(operatorId), enabled: isMute ? "true" : "false" },
        time,
      })
      return
    }

    if (eventType === "milky/group-essence-message-change" && config.events.essence) {
      const groupId = readNumber(data, "group_id")
      const messageSeq = readNumber(data, "message_seq")
      const operatorId = readNumber(data, "operator_id")
      const isSet = readBoolean(data, "is_set")
      if (groupId === undefined || messageSeq === undefined || operatorId === undefined || isSet === undefined) return
      const messageId = encodeMilkyMessageId("group", groupId, messageSeq)
      await emitEvent({
        channel: { platform: "milky", channelId: String(groupId) },
        name: "essence",
        attributes: {
          message_id: messageId,
          operator: String(operatorId),
          enabled: isSet ? "true" : "false",
        },
        time,
      })
      return
    }

    if (eventType === "milky/group-member-increase" && config.events.memberChange) {
      const groupId = readNumber(data, "group_id")
      const userId = readNumber(data, "user_id")
      if (groupId === undefined || userId === undefined) return
      const operatorId = readNumber(data, "operator_id")
      const invitorId = readNumber(data, "invitor_id")
      const attrs: Record<string, string> = { user: String(userId) }
      if (operatorId !== undefined) attrs.operator = String(operatorId)
      if (invitorId !== undefined) attrs.invitor = String(invitorId)
      await emitEvent({
        channel: { platform: "milky", channelId: String(groupId) },
        name: "member-join",
        attributes: attrs,
        text: `新成员 ${userId} 加入了群聊`,
        time,
        ...(config.events.wakeOnMemberJoin && String(userId) !== selfId
          ? { wake: true, wakeReason: `新成员 ${userId} 加入了群聊` }
          : {}),
      })
      return
    }

    if (eventType === "milky/group-member-decrease" && config.events.memberChange) {
      const groupId = readNumber(data, "group_id")
      const userId = readNumber(data, "user_id")
      if (groupId === undefined || userId === undefined) return
      const operatorId = readNumber(data, "operator_id")
      const attrs: Record<string, string> = { user: String(userId) }
      if (operatorId !== undefined) attrs.operator = String(operatorId)
      await emitEvent({
        channel: { platform: "milky", channelId: String(groupId) },
        name: "member-leave",
        attributes: attrs,
        text:
          operatorId !== undefined && operatorId !== userId
            ? `${userId} 被 ${operatorId} 移出了群聊`
            : `${userId} 退出了群聊`,
        time,
      })
    }
  }

  return { handleInternalEvent }
}

export const bindMilkyInternalSessionListener = (ctx: Context, bridge: MilkyEventBridge): (() => boolean) =>
  ctx.on("internal/session", (session) => {
    if (session.platform !== "milky") return
    const eventType = session.event._type
    if (typeof eventType !== "string" || !eventType.startsWith("milky/")) return
    const rawData: unknown = session.event._data
    const timestampMs =
      typeof session.timestamp === "number" && Number.isFinite(session.timestamp) ? session.timestamp : undefined
    void bridge.handleInternalEvent(eventType, session.selfId, rawData, timestampMs).catch((error) => {
      ctx.logger("yokai-milky").warn("处理 Milky 入站事件失败：%s", error instanceof Error ? error.message : String(error))
    })
  })
