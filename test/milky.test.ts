import assert from "node:assert/strict"
import test from "node:test"
import { h } from "koishi"
import type { ActionExecutionContext, ChannelEventInput, ToolCallContext } from "koishi-plugin-yokai"

const defaultCharacterId = "default" as ActionExecutionContext["characterId"]
import { buildMilkyActions } from "../src/actions"
import { defaultConfig, type Config } from "../src/config"
import { createMilkyContextProvider } from "../src/context"
import { buildMilkyElements } from "../src/elements"
import { buildMilkyEventDeclarations, createMilkyEventBridge } from "../src/events"
import type { MilkyBotHandle, MilkyForwardedMessage, MilkyGroupRole, MilkyInternal } from "../src/milky/client"
import { decodeMilkyMessageId, encodeMilkyMessageId, parseChannelScene } from "../src/milky/ids"
import { formatReactionForHistory, resolveReactionInput } from "../src/milky/reactions"
import { canModerateRole, createGroupRoleCache } from "../src/milky/roles"
import { buildMilkyTools, detectForwardImageMimeType, resolveForwardMediaUrl, summarizeSegments } from "../src/tools"

const makeConfig = (override?: {
  readonly actions?: Partial<Config["actions"]>
  readonly events?: Partial<Config["events"]>
  readonly tools?: Partial<Config["tools"]>
  readonly safety?: Partial<Config["safety"]>
}): Config => {
  const base = defaultConfig()
  return {
    actions: { ...base.actions, ...override?.actions },
    events: { ...base.events, ...override?.events },
    tools: { ...base.tools, ...override?.tools },
    safety: { ...base.safety, ...override?.safety },
  }
}

interface MockCall {
  readonly method: string
  readonly args: ReadonlyArray<unknown>
}

const createMockBot = (
  roles: Readonly<Record<string, MilkyGroupRole>>,
  messageSenders: Readonly<Record<number, number>> = {},
) => {
  const calls: MockCall[] = []
  const internal: MilkyInternal = {
    sendGroupNudge: async (group_id, user_id) => {
      calls.push({ method: "sendGroupNudge", args: [group_id, user_id] })
    },
    sendFriendNudge: async (user_id, is_self) => {
      calls.push({ method: "sendFriendNudge", args: [user_id, is_self] })
    },
    sendGroupMessageReaction: async (group_id, message_seq, reaction, reaction_type, is_add) => {
      calls.push({ method: "sendGroupMessageReaction", args: [group_id, message_seq, reaction, reaction_type, is_add] })
    },
    recallGroupMessage: async (group_id, message_seq) => {
      calls.push({ method: "recallGroupMessage", args: [group_id, message_seq] })
    },
    recallPrivateMessage: async (user_id, message_seq) => {
      calls.push({ method: "recallPrivateMessage", args: [user_id, message_seq] })
    },
    sendProfileLike: async (user_id, count) => {
      calls.push({ method: "sendProfileLike", args: [user_id, count] })
    },
    setGroupMemberMute: async (group_id, user_id, duration) => {
      calls.push({ method: "setGroupMemberMute", args: [group_id, user_id, duration] })
    },
    setGroupWholeMute: async (group_id, is_mute) => {
      calls.push({ method: "setGroupWholeMute", args: [group_id, is_mute] })
    },
    setGroupEssenceMessage: async (group_id, message_seq, is_set) => {
      calls.push({ method: "setGroupEssenceMessage", args: [group_id, message_seq, is_set] })
    },
    setGroupMemberCard: async (group_id, user_id, card) => {
      calls.push({ method: "setGroupMemberCard", args: [group_id, user_id, card] })
    },
    setGroupMemberSpecialTitle: async (group_id, user_id, special_title) => {
      calls.push({ method: "setGroupMemberSpecialTitle", args: [group_id, user_id, special_title] })
    },
    kickGroupMember: async (group_id, user_id, reject_add_request) => {
      calls.push({ method: "kickGroupMember", args: [group_id, user_id, reject_add_request] })
    },
    getMessage: async (scene, peer_id, message_seq) => ({
      message: {
        message_scene: scene,
        peer_id,
        message_seq,
        sender_id: messageSenders[message_seq] ?? 10001,
        time: 1_700_000_000,
      },
    }),
    getGroupMemberInfo: async (group_id, user_id) => {
      calls.push({ method: "getGroupMemberInfo", args: [group_id, user_id] })
      return {
        member: {
          user_id,
          nickname: `user-${user_id}`,
          sex: "unknown",
          group_id,
          card: `card-${user_id}`,
          title: "",
          level: 10,
          role: roles[String(user_id)] ?? "member",
          join_time: 1_600_000_000,
          last_sent_time: 1_700_000_000,
          shut_up_end_time: null,
        },
      }
    },
    getGroupMemberList: async (group_id) => ({
      members: Object.entries(roles).map(([uid, role]) => ({
        user_id: Number(uid),
        nickname: `user-${uid}`,
        sex: "unknown",
        group_id,
        card: `card-${uid}`,
        title: "",
        level: 10,
        role,
        join_time: 1_600_000_000,
        last_sent_time: 1_700_000_000,
        shut_up_end_time: null,
      })),
    }),
    getUserProfile: async (user_id) => ({
      nickname: `profile-${user_id}`,
      qid: "",
      age: 18,
      sex: "female",
      remark: "",
      bio: "hello",
      level: 20,
      country: "",
      city: "",
      school: "",
    }),
    getGroupInfo: async (group_id) => ({
      group: {
        group_id,
        group_name: "测试群",
        member_count: 12,
        max_member_count: 200,
        remark: "",
        created_time: 1_600_000_000,
        description: "群简介",
        question: "",
        announcement: "置顶公告",
      },
    }),
    getGroupAnnouncements: async () => ({
      announcements: [{ announcement_id: "a1", user_id: 10001, time: 1_700_000_000, content: "公告正文" }],
    }),
    getGroupEssenceMessages: async () => ({
      messages: [
        {
          message_seq: 42,
          sender_id: 20001,
          sender_name: "群友",
          operator_id: 10001,
          operator_name: "管理员",
          operation_time: 1_700_000_000,
        },
      ],
      is_end: true,
    }),
    getForwardedMessages: async () => ({
      messages: [
        {
          sender_name: "张三",
          time: 1_700_000_000,
          segments: [{ type: "text", data: { text: "转发正文" } }],
        },
      ],
    }),
  }
  const bot: MilkyBotHandle = { selfId: "10001", internal }
  return { bot, calls }
}

test("Milky ID codecs round-trip 96-bit message IDs and parse channel scenes", () => {
  const groupMsgId = encodeMilkyMessageId("group", 987654, 42)
  assert.deepEqual(decodeMilkyMessageId(groupMsgId), { scene: "group", peerId: 987654, messageSeq: 42 })

  const friendMsgId = encodeMilkyMessageId("friend", 123456, 7)
  assert.deepEqual(decodeMilkyMessageId(friendMsgId), { scene: "friend", peerId: 123456, messageSeq: 7 })

  assert.equal(decodeMilkyMessageId("invalid"), undefined)
  assert.deepEqual(parseChannelScene("987654"), { scene: "group", peerId: 987654 })
  assert.deepEqual(parseChannelScene("private:123456"), { scene: "friend", peerId: 123456 })
  assert.equal(parseChannelScene("not-a-number"), undefined)
})

test("GroupRoleCache caches bot role, invalidates on demand, and enforces role hierarchy", async () => {
  let currentMs = 1000
  const { bot, calls } = createMockBot({ "10001": "admin" })
  const cache = createGroupRoleCache(() => bot, 60_000, () => currentMs)

  assert.equal(await cache.getBotRole(888), "admin")
  assert.equal(await cache.getBotRole(888), "admin")
  assert.equal(calls.filter((c) => c.method === "getGroupMemberInfo").length, 1)

  cache.invalidate(888)
  assert.equal(cache.peekBotRole(888), undefined)
  assert.equal(await cache.getBotRole(888), "admin")
  assert.equal(calls.filter((c) => c.method === "getGroupMemberInfo").length, 2)

  currentMs += 61_000
  assert.equal(cache.peekBotRole(888), undefined)

  assert.equal(canModerateRole("owner", "admin"), true)
  assert.equal(canModerateRole("owner", "owner"), false)
  assert.equal(canModerateRole("admin", "member"), true)
  assert.equal(canModerateRole("admin", "admin"), false)
  assert.equal(canModerateRole("member", "member"), false)
})

test("Milky actions enforce safety guardrails, role permissions, and execute Milky APIs", async () => {
  const groupId = 55555
  const botMsgId = encodeMilkyMessageId("group", groupId, 10)
  const otherMsgId = encodeMilkyMessageId("group", groupId, 11)
  const protectedMsgId = encodeMilkyMessageId("group", groupId, 12)
  const { bot, calls } = createMockBot(
    { "10001": "admin", "20001": "member", "20002": "admin", "99999": "member" },
    { 10: 10001, 11: 20001, 12: 99999 },
  )
  const roleCache = createGroupRoleCache(() => bot)
  await roleCache.getBotRole(groupId)

  const config = makeConfig({
    actions: { mute: true, wholeMute: true, essence: true, setCard: true, setTitle: true, kick: true },
    safety: { maxMuteSeconds: 300, recallAllowOthers: false, protectedUsers: ["99999"] },
  })
  const actions = new Map(buildMilkyActions(config, () => bot, roleCache).map((item) => [item.name, item]))

  const ctx: ActionExecutionContext = {
    characterId: defaultCharacterId,
    channel: { platform: "milky", channelId: String(groupId) },
    direct: false,
    messageIds: new Set([botMsgId, otherMsgId, protectedMsgId]),
    participantIds: new Set(["10001", "20001", "20002", "99999"]),
    readAttachment: () => undefined,
  }

  // Nudge & react
  const nudge = actions.get("nudge")
  assert.ok(nudge !== undefined)
  assert.equal(nudge.validate?.({ type: "custom", name: "nudge", attributes: { user: "20001" }, text: "" }, ctx), undefined)
  await nudge.execute({ type: "custom", name: "nudge", attributes: { user: "20001" }, text: "" }, ctx)
  assert.deepEqual(calls.at(-1), { method: "sendGroupNudge", args: [groupId, 20001] })

  const react = actions.get("react")
  assert.ok(react !== undefined)
  assert.ok(react.prompt.includes("face|76(赞)"))
  assert.ok(react.prompt.includes("👍"))
  await react.execute({ type: "custom", name: "react", attributes: { message: otherMsgId, emoji: "76" }, text: "" }, ctx)
  assert.deepEqual(calls.at(-1), { method: "sendGroupMessageReaction", args: [groupId, 11, "76", "face", true] })
  await react.execute({ type: "custom", name: "react", attributes: { message: otherMsgId, emoji: "👍" }, text: "" }, ctx)
  assert.deepEqual(calls.at(-1), { method: "sendGroupMessageReaction", args: [groupId, 11, "128077", "emoji", true] })
  assert.match(
    react.validate?.({ type: "custom", name: "react", attributes: { message: otherMsgId, emoji: "not-valid" }, text: "" }, ctx) ?? "",
    /格式无效/,
  )
  assert.deepEqual(resolveReactionInput("❤️"), { reaction: "10084", reactionType: "emoji" })
  assert.deepEqual(resolveReactionInput("doge"), { reaction: "179", reactionType: "face" })
  assert.equal(formatReactionForHistory("face", "76"), "face|76(赞)")
  assert.equal(formatReactionForHistory("emoji", "128077"), "emoji|128077(👍)")
  // 入站回应的只读回显可反查全量词表（含 QQNT 新表情），出站名称解析仍只认受限预设
  assert.equal(formatReactionForHistory("face", "21"), "face|21(可爱)")
  assert.equal(formatReactionForHistory("face", "354"), "face|354(尊嘟假嘟)")
  assert.equal(formatReactionForHistory("face", "99999"), "face|99999")
  assert.equal(resolveReactionInput("可爱"), undefined)
  assert.equal(resolveReactionInput("尊嘟假嘟"), undefined)

  // Recall: self allowed, other blocked when recallAllowOthers is false
  const recall = actions.get("recall")
  assert.ok(recall !== undefined)
  await recall.execute({ type: "custom", name: "recall", attributes: { message: botMsgId }, text: "" }, ctx)
  assert.deepEqual(calls.at(-1), { method: "recallGroupMessage", args: [groupId, 10] })
  await assert.rejects(
    Promise.resolve(recall.execute({ type: "custom", name: "recall", attributes: { message: otherMsgId }, text: "" }, ctx)),
    /仅允许撤回机器人自己/,
  )

  // Mute: duration cap, protected user, admin-vs-admin hierarchy, and valid member mute
  const mute = actions.get("mute")
  assert.ok(mute !== undefined)
  assert.match(
    mute.validate?.({ type: "custom", name: "mute", attributes: { user: "20001", seconds: "600" }, text: "" }, ctx) ?? "",
    /0 到 300/,
  )
  assert.match(
    mute.validate?.({ type: "custom", name: "mute", attributes: { user: "99999", seconds: "60" }, text: "" }, ctx) ?? "",
    /保护名单/,
  )
  await assert.rejects(
    Promise.resolve(mute.execute({ type: "custom", name: "mute", attributes: { user: "20002", seconds: "60" }, text: "" }, ctx)),
    /权限不足/,
  )
  await mute.execute({ type: "custom", name: "mute", attributes: { user: "20001", seconds: "60" }, text: "" }, ctx)
  assert.deepEqual(calls.at(-1), { method: "setGroupMemberMute", args: [groupId, 20001, 60] })

  // Set-title requires owner
  const setTitle = actions.get("set-title")
  assert.ok(setTitle !== undefined)
  assert.match(
    setTitle.validate?.({ type: "custom", name: "set-title", attributes: { user: "20001", title: "大佬" }, text: "" }, ctx) ?? "",
    /群主/,
  )
})

test("Milky event bridge emits declared events, respects nudge wake cooldown, and invalidates role cache on admin change", async () => {
  let currentMs = 10_000
  const { bot } = createMockBot({ "10001": "admin" })
  const roleCache = createGroupRoleCache(() => bot, 60_000, () => currentMs)
  await roleCache.getBotRole(777)
  assert.equal(roleCache.peekBotRole(777), "admin")

  const emitted: ChannelEventInput[] = []
  const config = makeConfig({ events: { nudgeWakeCooldownSeconds: 30 } })
  const declarations = buildMilkyEventDeclarations(config)
  assert.ok(declarations.some((item) => item.name === "nudge"))
  assert.ok(declarations.some((item) => item.name === "recall"))

  const bridge = createMilkyEventBridge(
    config,
    async (event) => {
      emitted.push(event)
      return true
    },
    roleCache,
    () => currentMs,
  )

  // Group nudge targeting bot wakes on first hit, cools down on second, wakes again after 30s
  await bridge.handleInternalEvent(
    "milky/group-nudge",
    "10001",
    { group_id: 777, sender_id: 20001, receiver_id: 10001, display_action: "拍了拍", display_suffix: "头" },
    10_000,
  )
  await bridge.handleInternalEvent(
    "milky/group-nudge",
    "10001",
    { group_id: 777, sender_id: 20001, receiver_id: 10001, display_action: "拍了拍", display_suffix: "" },
    15_000,
  )
  await bridge.handleInternalEvent(
    "milky/group-nudge",
    "10001",
    { group_id: 777, sender_id: 20001, receiver_id: 10001, display_action: "拍了拍", display_suffix: "" },
    45_000,
  )
  // Nudging another member does not wake
  await bridge.handleInternalEvent(
    "milky/group-nudge",
    "10001",
    { group_id: 777, sender_id: 20001, receiver_id: 20002, display_action: "拍了拍", display_suffix: "" },
    50_000,
  )

  assert.equal(emitted.length, 4)
  assert.equal(emitted[0]?.wake, true)
  assert.equal(emitted[0]?.debounce, true)
  assert.equal(emitted[0]?.actor, "20001")
  assert.equal(emitted[1]?.wake, undefined)
  assert.equal(emitted[2]?.wake, true)
  assert.equal(emitted[2]?.debounce, true)
  assert.equal(emitted[2]?.actor, "20001")
  assert.equal(emitted[3]?.wake, undefined)

  // Default config (nudgeWakeCooldownSeconds = 0) matches @ behavior: rapid group & private pokes all emit debounced wakes with actor
  const defaultEmitted: ChannelEventInput[] = []
  const defaultBridge = createMilkyEventBridge(
    makeConfig(),
    async (event) => {
      defaultEmitted.push(event)
      return true
    },
    roleCache,
    () => currentMs,
  )
  await defaultBridge.handleInternalEvent(
    "milky/group-nudge",
    "10001",
    { group_id: 777, sender_id: 20001, receiver_id: 10001, display_action: "拍了拍", display_suffix: "头" },
    10_000,
  )
  await defaultBridge.handleInternalEvent(
    "milky/group-nudge",
    "10001",
    { group_id: 777, sender_id: 20002, receiver_id: 10001, display_action: "戳了戳", display_suffix: "" },
    11_000,
  )
  await defaultBridge.handleInternalEvent(
    "milky/friend-nudge",
    "10001",
    { user_id: 30001, is_self_send: false, is_self_receive: true, display_action: "拍了拍", display_suffix: "肩膀" },
    12_000,
  )
  await defaultBridge.handleInternalEvent(
    "milky/friend-nudge",
    "10001",
    { user_id: 30001, is_self_send: true, is_self_receive: true, display_action: "拍了拍", display_suffix: "" },
    13_000,
  )
  assert.equal(defaultEmitted.length, 4)
  assert.deepEqual(
    defaultEmitted.map((e) => ({
      channelId: e.channel.channelId,
      wake: e.wake,
      debounce: e.debounce,
      actor: e.actor,
      autoBind: e.autoBind,
    })),
    [
      { channelId: "777", wake: true, debounce: true, actor: "20001", autoBind: undefined },
      { channelId: "777", wake: true, debounce: true, actor: "20002", autoBind: undefined },
      { channelId: "private:30001", wake: true, debounce: true, actor: "30001", autoBind: true },
      { channelId: "private:30001", wake: undefined, debounce: undefined, actor: undefined, autoBind: undefined },
    ],
  )

  // Even when nudgeWakeCooldownSeconds > 0, pokes arriving while a debounced turn is still in-flight coalesce with wake=true,
  // and post-turn cooldown begins when the in-flight turn resolves
  const pendingTurnResolvers: Array<() => void> = []
  const flushPendingTurns = () => {
    for (const resolve of pendingTurnResolvers.splice(0)) {
      resolve()
    }
  }
  const inFlightEmitted: ChannelEventInput[] = []
  const inFlightBridge = createMilkyEventBridge(
    makeConfig({ events: { nudgeWakeCooldownSeconds: 30 } }),
    (event) => {
      inFlightEmitted.push(event)
      if (!event.wake) return Promise.resolve(true)
      return new Promise<boolean>((resolve) => {
        pendingTurnResolvers.push(() => resolve(true))
      })
    },
    roleCache,
    () => currentMs,
  )
  const p1 = inFlightBridge.handleInternalEvent(
    "milky/group-nudge",
    "10001",
    { group_id: 999, sender_id: 20001, receiver_id: 10001 },
    10_000,
  )
  const p2 = inFlightBridge.handleInternalEvent(
    "milky/group-nudge",
    "10001",
    { group_id: 999, sender_id: 20001, receiver_id: 10001 },
    11_000,
  )
  assert.equal(inFlightEmitted.length, 2)
  assert.equal(inFlightEmitted[0]?.wake, true)
  assert.equal(inFlightEmitted[1]?.wake, true) // Coalesced during in-flight debounce window!
  currentMs = 15_000
  flushPendingTurns()
  await Promise.all([p1, p2])

  // Now turn finished at currentMs=15_000 -> poke at 20_000 is within 30s cooldown, poke at 46_000 wakes again
  await inFlightBridge.handleInternalEvent(
    "milky/group-nudge",
    "10001",
    { group_id: 999, sender_id: 20001, receiver_id: 10001 },
    20_000,
  )
  assert.equal(inFlightEmitted[2]?.wake, undefined)

  const p4 = inFlightBridge.handleInternalEvent(
    "milky/group-nudge",
    "10001",
    { group_id: 999, sender_id: 20001, receiver_id: 10001 },
    46_000,
  )
  assert.equal(inFlightEmitted[3]?.wake, true)
  flushPendingTurns()
  await p4

  // Admin change invalidates role cache
  await bridge.handleInternalEvent("milky/group-admin-change", "10001", { group_id: 777, user_id: 10001, operator_id: 1, is_set: false })
  assert.equal(roleCache.peekBotRole(777), undefined)
})

test("Milky tools and context provider handle milky and non-milky channels cleanly", async () => {
  const { bot } = createMockBot({ "10000": "owner", "10001": "admin", "20001": "member", "20002": "admin" })
  const roleCache = createGroupRoleCache(() => bot)
  const config = makeConfig()
  const tools = new Map(buildMilkyTools(config, () => bot).map((t) => [t.definition.name, t]))

  const milkyGroupCtx: ToolCallContext = {
    characterId: defaultCharacterId,
    channel: { platform: "milky", channelId: "888" },
    direct: false,
    triggerType: "message",
    readInboundImage: () => undefined,
  }
  const otherPlatformCtx: ToolCallContext = {
    ...milkyGroupCtx,
    channel: { platform: "onebot", channelId: "888" },
  }

  const memberTool = tools.get("milky-member-info")
  assert.ok(memberTool !== undefined)
  const memberRes = await memberTool.execute({ userId: "20001" }, milkyGroupCtx)
  assert.equal(memberRes.ok, true)
  assert.ok(memberRes.content.includes(`"card":"card-20001"`))

  const nonMilkyRes = await memberTool.execute({ userId: "20001" }, otherPlatformCtx)
  assert.equal(nonMilkyRes.ok, false)

  const groupTool = tools.get("milky-group-info")
  assert.ok(groupTool !== undefined)
  const groupRes = await groupTool.execute({ includeAnnouncements: true, includeEssence: true }, milkyGroupCtx)
  assert.equal(groupRes.ok, true)
  assert.ok(groupRes.content.includes("测试群"))
  assert.ok(groupRes.content.includes("公告正文"))

  const forwardTool = tools.get("milky-forward-read")
  assert.ok(forwardTool !== undefined)
  const forwardRes = await forwardTool.execute({ forwardId: "fwd-1" }, milkyGroupCtx)
  assert.equal(forwardRes.ok, true)
  assert.ok(forwardRes.content.includes("转发正文"))

  const contextProvider = createMilkyContextProvider(roleCache)
  assert.deepEqual(
    await contextProvider({ characterId: defaultCharacterId, channel: { platform: "milky", channelId: "888" }, direct: false }),
    [{ content: `<milky-channel scene="group" role="admin" owner="10000" admins="10001,20002" />` }],
  )
  assert.deepEqual(
    await contextProvider({ characterId: defaultCharacterId, channel: { platform: "onebot", channelId: "888" }, direct: false }),
    [],
  )
})

test("Milky forward element parser preserves <forward> semantics, extracts raw preview, and formats nested forwarded segments", async () => {
  const enabledElements = buildMilkyElements(makeConfig({ tools: { forwardRead: true } }))
  const disabledElements = buildMilkyElements(makeConfig({ tools: { forwardRead: false } }))
  const forwardSpec = enabledElements[0]
  assert.ok(forwardSpec !== undefined)
  assert.equal(forwardSpec.name, "forward")
  assert.ok(forwardSpec.prompt.includes("milky-forward-read"))
  assert.ok(!disabledElements[0]?.prompt.includes("milky-forward-read"))

  const el = h("milky:forward", {
    forwardId: "fwd-abc",
    title: "群聊的聊天记录",
    summary: "查看2条转发消息",
  })

  // History sync (no rawEvent): parses forward_id, title, summary from element attrs
  assert.deepEqual(forwardSpec.parse(el, { platform: "milky", channelId: "888" }), {
    attributes: {
      forward_id: "fwd-abc",
      title: "群聊的聊天记录",
      summary: "查看2条转发消息",
    },
  })

  // Realtime session (with Milky rawEvent): also extracts preview lines matching forward_id
  assert.deepEqual(
    forwardSpec.parse(el, {
      platform: "milky",
      channelId: "888",
      rawEvent: {
        event_type: "message_receive",
        data: {
          segments: [
            {
              type: "forward",
              data: {
                forward_id: "fwd-other",
                title: "别的记录",
                preview: ["不应命中"],
                summary: "查看1条转发消息",
              },
            },
            {
              type: "forward",
              data: {
                forward_id: "fwd-abc",
                title: "群聊的聊天记录",
                preview: ["张三: 今晚开黑吗", "李四: 来！"],
                summary: "查看2条转发消息",
              },
            },
          ],
        },
      },
    }),
    {
      attributes: {
        forward_id: "fwd-abc",
        title: "群聊的聊天记录",
        summary: "查看2条转发消息",
      },
      text: "张三: 今晚开黑吗\n李四: 来！",
    },
  )

  // Non-milky or empty element returns undefined
  assert.equal(forwardSpec.parse(el, { platform: "onebot", channelId: "888" }), undefined)
  assert.equal(forwardSpec.parse(h("milky:forward", {}), { platform: "milky", channelId: "888" }), undefined)

  // Element-level preview (adapter-milky JSON-serialized string[], h.parse roundtrip, and in-memory string[]) works WITHOUT rawEvent
  const selfContainedId = "wf1.WzIsImdfODg4ODg4IiwiNzQ5MjgzNzQ5MjgzNzQ5MjgzNyIsIjc0OTI4Mzc0OTI4Mzc0OTI4OTkiXQ"
  const adapterForwardEl = h("milky:forward", {
    forwardId: selfContainedId,
    title: "群聊的聊天记录",
    preview: JSON.stringify(["张三: 你好, 世界", "李四: <tag> & \"收到\""]),
    summary: "查看2条转发消息",
  })
  const expectedParsedForward = {
    attributes: {
      forward_id: selfContainedId,
      title: "群聊的聊天记录",
      summary: "查看2条转发消息",
    },
    text: "张三: 你好, 世界\n李四: <tag> & \"收到\"",
  }
  assert.deepEqual(forwardSpec.parse(adapterForwardEl, { platform: "milky", channelId: "888" }), expectedParsedForward)

  // Roundtrip through elements.join('') and h.parse(...) preserves exact preview lines with commas & XML special chars
  const serialized = [adapterForwardEl].join("")
  const reparsedEl = h.parse(serialized)[0]
  assert.ok(reparsedEl !== undefined)
  assert.deepEqual(forwardSpec.parse(reparsedEl, { platform: "milky", channelId: "888" }), expectedParsedForward)

  // Direct in-memory string[] preview attribute is also supported
  const inMemoryArrayEl = h("milky:forward", {
    forwardId: "fwd-mem",
    title: "聊天记录",
    preview: ["甲: 第一行, 带逗号", "乙: 第二行"],
  })
  assert.deepEqual(forwardSpec.parse(inMemoryArrayEl, { platform: "milky", channelId: "888" }), {
    attributes: { forward_id: "fwd-mem", title: "聊天记录" },
    text: "甲: 第一行, 带逗号\n乙: 第二行",
  })

  // Element-level preview takes priority over context.rawEvent when both exist
  assert.deepEqual(
    forwardSpec.parse(adapterForwardEl, {
      platform: "milky",
      channelId: "888",
      rawEvent: {
        data: {
          segments: [
            {
              type: "forward",
              data: {
                forward_id: selfContainedId,
                title: "旧标题",
                preview: ["不应覆盖元素自带预览"],
                summary: "旧摘要",
              },
            },
          ],
        },
      },
    }),
    expectedParsedForward,
  )

  // summarizeSegments formats reply, nested forward_id, and rich Milky segment types
  const summaryText = summarizeSegments([
    {
      type: "reply",
      data: {
        message_seq: 88,
        sender_id: 20001,
        sender_name: "张三",
        time: 1_700_000_000,
        segments: [{ type: "text", data: { text: "上一句原话" } }],
      },
    },
    { type: "text", data: { text: "看这个 " } },
    { type: "mention", data: { user_id: 20001, name: "张三" } },
    { type: "text", data: { text: " " } },
    { type: "mention_all", data: {} },
    { type: "face", data: { face_id: "179" } },
    { type: "face", data: { face_id: "21" } },
    { type: "face", data: { face_id: "514" } },
    { type: "face", data: { face_id: "99999" } },
    { type: "image", data: { sub_type: "sticker", summary: "" } },
    { type: "file", data: { file_name: "日志.txt" } },
    { type: "record", data: {} },
    { type: "video", data: {} },
    { type: "forward", data: { forward_id: "fwd-nested-9", title: "子聊天记录" } },
  ])
  assert.equal(
    summaryText,
    "[回复 张三(20001) #88: 上一句原话]看这个 @张三 @全体成员[表情:doge][表情:可爱][表情:王者连招][表情:99999][表情包][文件:日志.txt][语音][视频][子聊天记录｜forward_id=fwd-nested-9]",
  )

  // milky-forward-read returns soft error when backend RPC throws
  const failingBot: MilkyBotHandle = {
    ...createMockBot({}).bot,
    internal: {
      ...createMockBot({}).bot.internal,
      getForwardedMessages: async () => {
        throw new Error("forward expired")
      },
    },
  }
  const forwardTool = buildMilkyTools(makeConfig(), () => failingBot).find(
    (item) => item.definition.name === "milky-forward-read",
  )
  assert.ok(forwardTool !== undefined)
  const failedRes = await forwardTool.execute(
    { forwardId: "fwd-expired" },
    {
      characterId: defaultCharacterId,
      channel: { platform: "milky", channelId: "888" },
      direct: false,
      triggerType: "message",
      readInboundImage: () => undefined,
    },
  )
  assert.equal(failedRes.ok, false)
  assert.ok(failedRes.content.includes("forward_read_failed"))
})

test("milky-forward-read supports offset/limit pagination and enriches seq, userId, reply, and nested forwards", async () => {
  const allMessages: MilkyForwardedMessage[] = Array.from({ length: 35 }, (_, idx) => {
    if (idx === 0) {
      return {
        message_seq: 1001,
        sender_id: 20001,
        sender_name: "张三",
        time: 1_700_000_001,
        segments: [
          {
            type: "reply",
            data: {
              message_seq: 999,
              sender_id: 20002,
              sender_name: "李四",
              time: 1_700_000_000,
              segments: [{ type: "text", data: { text: "之前那条消息" } }],
            },
          },
          { type: "text", data: { text: "我来回复一下" } },
        ],
      }
    }
    if (idx === 1) {
      return {
        message_seq: 1002,
        sender_name: "王五",
        avatar_url: "https://q.qlogo.cn/headimg_dl?dst_uin=30003&spec=640",
        time: 1_700_000_002,
        segments: [
          {
            type: "forward",
            data: {
              forward_id: "v1:2:g_888:100:200",
              title: "嵌套的聊天记录",
              summary: "查看3条转发消息",
              preview: ["甲: 嵌套预览1", "乙: 嵌套预览2"],
            },
          },
        ],
      }
    }
    return {
      message_seq: 1001 + idx,
      sender_name: `群友${idx}`,
      avatar_url: "https://q1.qlogo.cn/g?b=qq&nk=0&s=640",
      time: 1_700_000_000 + idx,
      segments: [{ type: "text", data: { text: `消息#${idx}` } }],
    }
  })

  const baseMock = createMockBot({}).bot
  const bot: MilkyBotHandle = {
    ...baseMock,
    internal: {
      ...baseMock.internal,
      getForwardedMessages: async () => ({ messages: allMessages }),
    },
  }

  const forwardTool = buildMilkyTools(makeConfig(), () => bot).find(
    (item) => item.definition.name === "milky-forward-read",
  )
  assert.ok(forwardTool !== undefined)

  const ctx: ToolCallContext = {
    characterId: defaultCharacterId,
    channel: { platform: "milky", channelId: "888" },
    direct: false,
    triggerType: "message",
    readInboundImage: () => undefined,
  }

  // Default page: offset=0, limit=30 -> returned=30, hasMore=true, nextOffset=30
  const page1Res = await forwardTool.execute({ forwardId: "fwd-long" }, ctx)
  assert.equal(page1Res.ok, true)
  assert.equal(page1Res.images, undefined)
  const page1 = JSON.parse(page1Res.content)
  assert.equal(page1.total, 35)
  assert.equal(page1.offset, 0)
  assert.equal(page1.limit, 30)
  assert.equal(page1.returned, 30)
  assert.equal(page1.hasMore, true)
  assert.equal(page1.nextOffset, 30)
  assert.equal(page1.messages.length, 30)

  // Node 0 has seq, explicit userId, and structured + inline reply summary
  assert.deepEqual(page1.messages[0], {
    index: 0,
    seq: 1001,
    userId: "20001",
    sender: "张三",
    time: 1_700_000_001,
    content: "[回复 李四(20002) #999: 之前那条消息]我来回复一下",
    reply: {
      seq: 999,
      userId: "20002",
      sender: "李四",
      time: 1_700_000_000,
      content: "之前那条消息",
    },
  })

  // Node 1 extracts userId from qlogo avatar_url and preserves full nested forward metadata
  assert.deepEqual(page1.messages[1], {
    index: 1,
    seq: 1002,
    userId: "30003",
    sender: "王五",
    time: 1_700_000_002,
    content: "[嵌套的聊天记录｜查看3条转发消息｜forward_id=v1:2:g_888:100:200｜preview=甲: 嵌套预览1 / 乙: 嵌套预览2]",
    forwards: [
      {
        forward_id: "v1:2:g_888:100:200",
        title: "嵌套的聊天记录",
        summary: "查看3条转发消息",
        preview: ["甲: 嵌套预览1", "乙: 嵌套预览2"],
      },
    ],
  })

  // Node 2 has nk=0 masked avatar -> userId omitted cleanly; QQ multiForwardMsg placeholder 1094950020 is also filtered
  assert.equal("userId" in page1.messages[2], false)
  assert.equal(page1.messages[2].seq, 1003)

  const maskedBot: MilkyBotHandle = {
    ...baseMock,
    internal: {
      ...baseMock.internal,
      getForwardedMessages: async () => ({
        messages: [
          {
            message_seq: 1,
            sender_name: "脱敏群友",
            avatar_url: "https://q.qlogo.cn/headimg_dl?dst_uin=1094950020&spec=640",
            time: 1_700_000_010,
            segments: [{ type: "text", data: { text: "脱敏消息" } }],
          },
          {
            message_seq: 2,
            sender_id: 80000000,
            sender_name: "匿名群友",
            time: 1_700_000_011,
            segments: [{ type: "text", data: { text: "匿名消息" } }],
          },
        ],
      }),
    },
  }
  const maskedTool = buildMilkyTools(makeConfig(), () => maskedBot).find(
    (item) => item.definition.name === "milky-forward-read",
  )
  assert.ok(maskedTool !== undefined)
  const maskedJson = JSON.parse((await maskedTool.execute({ forwardId: "fwd-masked" }, ctx)).content)
  assert.equal("userId" in maskedJson.messages[0], false)
  assert.equal("userId" in maskedJson.messages[1], false)

  // Second page using nextOffset=30 -> returned=5, hasMore=false, nextOffset=null
  const page2Res = await forwardTool.execute({ forwardId: "fwd-long", offset: page1.nextOffset, limit: 30 }, ctx)
  assert.equal(page2Res.ok, true)
  const page2 = JSON.parse(page2Res.content)
  assert.equal(page2.total, 35)
  assert.equal(page2.offset, 30)
  assert.equal(page2.returned, 5)
  assert.equal(page2.hasMore, false)
  assert.equal(page2.nextOffset, null)
  assert.equal(page2.messages[0].index, 30)
  assert.equal(page2.messages[0].seq, 1031)

  // Out-of-range offset returns empty list cleanly; huge limit clamps to 100; invalid args return soft errors
  const emptyPage = JSON.parse((await forwardTool.execute({ forwardId: "fwd-long", offset: 100, limit: 999 }, ctx)).content)
  assert.equal(emptyPage.returned, 0)
  assert.equal(emptyPage.limit, 100)
  assert.equal(emptyPage.hasMore, false)
  assert.equal(emptyPage.nextOffset, null)

  assert.equal((await forwardTool.execute({ forwardId: "fwd-long", offset: -1 }, ctx)).ok, false)
  assert.equal((await forwardTool.execute({ forwardId: "fwd-long", limit: 0 }, ctx)).ok, false)
})

test("milky-forward-read multimodal image fetching enforces magic bytes, caps, stream size limit, timeout, concurrency, and gen_N mapping", async () => {
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
  const gifBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00])
  const webpBytes = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x20, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
  ])
  const fakeHtmlBytes = new TextEncoder().encode("<html>not an image</html>")

  assert.equal(detectForwardImageMimeType(pngBytes), "image/png")
  assert.equal(detectForwardImageMimeType(jpegBytes), "image/jpeg")
  assert.equal(detectForwardImageMimeType(gifBytes), "image/gif")
  assert.equal(detectForwardImageMimeType(webpBytes), "image/webp")
  assert.equal(detectForwardImageMimeType(fakeHtmlBytes), undefined)

  const messagesWithImages: MilkyForwardedMessage[] = [
    {
      message_seq: 201,
      sender_name: "甲",
      time: 1_700_000_101,
      segments: [
        { type: "text", data: { text: "报错图：" } },
        { type: "image", data: { temp_url: "https://cdn.example.com/slow-png", summary: "[图片]", sub_type: "normal" } },
      ],
    },
    {
      message_seq: 202,
      sender_name: "乙",
      time: 1_700_000_102,
      segments: [
        { type: "market_face", data: { url: "https://cdn.example.com/fast-webp", summary: "[吃瓜]" } },
        { type: "image", data: { temp_url: "https://cdn.example.com/sticker-gif", summary: "猫猫头", sub_type: "sticker" } },
      ],
    },
    {
      message_seq: 203,
      sender_name: "丙",
      time: 1_700_000_103,
      segments: [
        { type: "image", data: { temp_url: "https://cdn.example.com/fast-jpeg", summary: "", sub_type: "normal" } },
        { type: "image", data: { temp_url: "https://cdn.example.com/over-cap", summary: "", sub_type: "normal" } },
      ],
    },
  ]

  let activeFetches = 0
  let peakConcurrency = 0
  const fetchedUrls: string[] = []

  const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  const mockFetch: typeof globalThis.fetch = async (input) => {
    const url = String(input)
    fetchedUrls.push(url)
    activeFetches += 1
    peakConcurrency = Math.max(peakConcurrency, activeFetches)
    try {
      if (url.endsWith("/slow-png")) {
        // Slower than /fast-webp to prove deterministic node-order slot assignment!
        await delay(30)
        return new Response(pngBytes, {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        })
      }
      if (url.endsWith("/fast-webp")) {
        await delay(5)
        return new Response(webpBytes, {
          status: 200,
          headers: { "content-type": "text/plain" },
        })
      }
      if (url.endsWith("/sticker-gif")) {
        await delay(10)
        return new Response(gifBytes, { status: 200 })
      }
      if (url.endsWith("/fast-jpeg")) {
        await delay(5)
        return new Response(jpegBytes, { status: 200 })
      }
      return new Response("not found", { status: 404 })
    } finally {
      activeFetches -= 1
    }
  }

  const baseMock = createMockBot({}).bot
  const bot: MilkyBotHandle = {
    ...baseMock,
    internal: {
      ...baseMock.internal,
      getForwardedMessages: async () => ({ messages: messagesWithImages }),
    },
  }

  const forwardTool = buildMilkyTools(makeConfig(), () => bot, {
    fetch: mockFetch,
    maxImagesPerCall: 4,
    maxImageBytes: 256,
    imageFetchConcurrency: 2,
    imageFetchTimeoutMs: 80,
  }).find((item) => item.definition.name === "milky-forward-read")
  assert.ok(forwardTool !== undefined)

  const baseCtx: ToolCallContext = {
    characterId: defaultCharacterId,
    channel: { platform: "milky", channelId: "888" },
    direct: false,
    triggerType: "message",
    readInboundImage: () => undefined,
  }

  // 1. Default call (includeImages omitted, no seqs/indices) does NOT fetch any images
  const textOnlyRes = await forwardTool.execute({ forwardId: "fwd-img" }, baseCtx)
  assert.equal(textOnlyRes.ok, true)
  assert.equal(textOnlyRes.images, undefined)
  assert.equal(fetchedUrls.length, 0)
  const textOnlyJson = JSON.parse(textOnlyRes.content)
  assert.equal(textOnlyJson.messages[0].imageCount, 1)
  assert.equal(textOnlyJson.messages[1].imageCount, 2)

  // 2. Filtered by seqs: only fetches seq 202 (and honors existing gen_1 in turn context -> assigns gen_2, gen_3!)
  const ctxWithExistingGen1: ToolCallContext = {
    ...baseCtx,
    readInboundImage: (ref) =>
      ref === "gen_1"
        ? { ref: "gen_1", sha256: "0".repeat(64), mimeType: "image/png", byteLength: pngBytes.byteLength, bytes: pngBytes }
        : undefined,
  }
  const filteredRes = await forwardTool.execute({ forwardId: "fwd-img", seqs: [202] }, ctxWithExistingGen1)
  assert.equal(filteredRes.ok, true)
  assert.equal(filteredRes.images?.length, 2)
  assert.equal(filteredRes.images?.[0]?.mimeType, "image/webp")
  assert.equal(filteredRes.images?.[1]?.mimeType, "image/gif")
  assert.deepEqual(fetchedUrls, ["https://cdn.example.com/fast-webp", "https://cdn.example.com/sticker-gif"])
  const filteredJson = JSON.parse(filteredRes.content)
  assert.deepEqual(filteredJson.imageRefs, ["gen_2", "gen_3"])
  assert.equal(filteredJson.messages[0].images, undefined)
  assert.match(filteredJson.messages[1].content, /ref=gen_2 \(images\[0\]\)/)
  assert.match(filteredJson.messages[1].content, /ref=gen_3 \(images\[1\]\)/)

  // 3. Full includeImages=true across all nodes enforces concurrency <= 2, deterministic ordering, and maxImages cap = 4
  fetchedUrls.length = 0
  peakConcurrency = 0
  const allImgRes = await forwardTool.execute({ forwardId: "fwd-img", includeImages: true }, baseCtx)
  assert.equal(allImgRes.ok, true)
  assert.equal(peakConcurrency, 2)
  assert.equal(fetchedUrls.length, 4) // 5th image (/over-cap) skipped before fetch!
  assert.ok(!fetchedUrls.some((u) => u.endsWith("/over-cap")))
  assert.equal(allImgRes.images?.length, 4)
  // Even though /slow-png took 30ms and /fast-webp took 5ms, images[0] is PNG (node 0) and images[1] is WEBP (node 1)
  assert.deepEqual(
    allImgRes.images?.map((img) => img.mimeType),
    ["image/png", "image/webp", "image/gif", "image/jpeg"],
  )
  const allImgJson = JSON.parse(allImgRes.content)
  assert.deepEqual(allImgJson.imageRefs, ["gen_1", "gen_2", "gen_3", "gen_4"])
  assert.deepEqual(allImgJson.messages[2].images[1], {
    status: "skipped",
    reason: "max_images_exceeded",
    kind: "image",
    summary: "图片",
  })
  assert.match(allImgJson.messages[2].content, /未附带:max_images_exceeded/)

  // 4. Safety guards & graceful degradation: oversized stream abort (no OOM), timeout, fake magic bytes, bad scheme, data URL
  let streamChunksEmitted = 0
  let streamCancelled = false
  const validDataUrl = `data:image/png;base64,${Buffer.from(pngBytes).toString("base64")}`
  const hazardMessages: MilkyForwardedMessage[] = [
    {
      message_seq: 0,
      sender_name: "测试A",
      time: 1_700_000_200,
      segments: [
        { type: "image", data: { temp_url: "https://cdn.example.com/oversized-stream", summary: "超大图", sub_type: "normal" } },
        { type: "image", data: { temp_url: "https://cdn.example.com/oversized-header", summary: "声明超大图", sub_type: "normal" } },
        { type: "image", data: { temp_url: "https://cdn.example.com/hanging", summary: "超时图", sub_type: "normal" } },
      ],
    },
    {
      message_seq: 0,
      sender_name: "测试B",
      time: 1_700_000_201,
      segments: [
        { type: "image", data: { temp_url: "https://cdn.example.com/fake-png", summary: "伪装图", sub_type: "normal" } },
        { type: "image", data: { temp_url: "file:///etc/passwd", summary: "本地路径", sub_type: "normal" } },
        { type: "image", data: { temp_url: validDataUrl, summary: "内联图", sub_type: "normal" } },
      ],
    },
  ]

  const hazardFetch: typeof globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.endsWith("/oversized-stream")) {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          streamChunksEmitted += 1
          if (streamChunksEmitted > 10_000) {
            controller.close()
            return
          }
          controller.enqueue(new Uint8Array(60))
        },
        cancel() {
          streamCancelled = true
        },
      })
      return new Response(stream, { status: 200 })
    }
    if (url.endsWith("/oversized-header")) {
      return new Response(pngBytes, { status: 200, headers: { "content-length": "999999" } })
    }
    if (url.endsWith("/hanging")) {
      return await new Promise<Response>(() => {})
    }
    if (url.endsWith("/fake-png")) {
      return new Response(fakeHtmlBytes, { status: 200, headers: { "content-type": "image/png" } })
    }
    return new Response("err", { status: 500 })
  }

  const hazardBot: MilkyBotHandle = {
    ...baseMock,
    internal: {
      ...baseMock.internal,
      getForwardedMessages: async () => ({ messages: hazardMessages }),
    },
  }

  const hazardTool = buildMilkyTools(makeConfig(), () => hazardBot, {
    fetch: hazardFetch,
    maxImagesPerCall: 6,
    maxImageBytes: 128,
    imageFetchConcurrency: 2,
    imageFetchTimeoutMs: 40,
  }).find((item) => item.definition.name === "milky-forward-read")
  assert.ok(hazardTool !== undefined)

  // Both nodes have seq=0; verify indices filtering targets individual node first, then full run degrades each hazard gracefully
  const indexFilteredRes = await hazardTool.execute({ forwardId: "fwd-hazard", indices: [1] }, baseCtx)
  assert.equal(indexFilteredRes.ok, true)
  assert.equal(indexFilteredRes.images?.length, 1)
  const indexFilteredJson = JSON.parse(indexFilteredRes.content)
  assert.equal(indexFilteredJson.messages[0].images, undefined)
  assert.deepEqual(
    indexFilteredJson.messages[1].images.map((i: { status: string; reason?: string; ref?: string }) =>
      i.status === "attached" ? `attached:${i.ref}` : `${i.status}:${i.reason}`,
    ),
    ["failed:unsupported_image_format", "failed:unsupported_url_scheme", "attached:gen_1"],
  )

  // Full hazard run across both nodes (maxImages=6 up to configured cap)
  const fullHazardRes = await hazardTool.execute({ forwardId: "fwd-hazard", includeImages: true, maxImages: 6 }, baseCtx)
  assert.equal(fullHazardRes.ok, true)
  assert.equal(streamCancelled, true)
  assert.ok(streamChunksEmitted <= 4) // 10,000-chunk stream cancelled immediately right after crossing 128 bytes!
  assert.equal(fullHazardRes.images?.length, 1)
  const fullHazardJson = JSON.parse(fullHazardRes.content)
  assert.deepEqual(
    fullHazardJson.messages[0].images.map((i: { status: string; reason?: string }) => `${i.status}:${i.reason}`),
    ["failed:image_too_large", "failed:image_too_large", "failed:download_timeout"],
  )
  assert.equal(fullHazardJson.messages[1].images[2].status, "attached")
  assert.equal(fullHazardJson.messages[1].images[2].ref, "gen_1")

  // 5. Total attached byte cap (maxTotalImageBytes) and outOfPageTargetOffsets hint
  const totalByteCapTool = buildMilkyTools(makeConfig(), () => bot, {
    fetch: mockFetch,
    maxImagesPerCall: 4,
    maxImageBytes: 64,
    maxTotalImageBytes: 20, // First PNG (12 bytes) fits; second WEBP (16 bytes) exceeds 20-byte total cap!
  }).find((item) => item.definition.name === "milky-forward-read")
  assert.ok(totalByteCapTool !== undefined)

  const totalCapRes = await totalByteCapTool.execute({ forwardId: "fwd-img", includeImages: true }, baseCtx)
  assert.equal(totalCapRes.ok, true)
  assert.equal(totalCapRes.images?.length, 1)
  const totalCapJson = JSON.parse(totalCapRes.content)
  assert.equal(totalCapJson.messages[0].images[0].status, "attached")
  assert.equal(totalCapJson.messages[1].images[0].status, "skipped")
  assert.equal(totalCapJson.messages[1].images[0].reason, "total_image_bytes_exceeded")

  // Requesting seq=203 while viewing page limit=2 (indices 0..1) surfaces outOfPageTargetOffsets=[2]
  const outOfPageRes = await forwardTool.execute({ forwardId: "fwd-img", offset: 0, limit: 2, seqs: [203] }, baseCtx)
  assert.equal(outOfPageRes.ok, true)
  const outOfPageJson = JSON.parse(outOfPageRes.content)
  assert.deepEqual(outOfPageJson.outOfPageTargetOffsets, [2])

  // 6. Loopback & relative media temp_url normalization against remote bot.endpoint
  assert.equal(
    resolveForwardMediaUrl("http://127.0.0.1:8082/media/tok1", "http://192.168.5.203:8082"),
    "http://192.168.5.203:8082/media/tok1",
  )
  assert.equal(
    resolveForwardMediaUrl("/media/tok2", "http://192.168.5.203:8082/api"),
    "http://192.168.5.203:8082/media/tok2",
  )
  assert.equal(
    resolveForwardMediaUrl("https://gchat.qpic.cn/gchatpic_new/1/2/3/0", "http://192.168.5.203:8082"),
    "https://gchat.qpic.cn/gchatpic_new/1/2/3/0",
  )
})
